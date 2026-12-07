"use strict";

// 月間予定の閲覧・一括入力・特定日の空き一覧・複数人比較・CSV取込・開催登録を同じカレンダー状態で調整する。
(() => {

let currentDate = new Date(); // 再描画や前後月移動でも表示月を共有する。
let allSessions = [];         // フィルタ変更ごとの再取得を避けるため、取得結果を保持する。
let compareMode = false;
let comparisonData = {};
const comparisonRequestToken = Utils.createLatestRequestToken();
const freePlayersRequestToken = Utils.createLatestRequestToken();
let inputStatusOpen = false;
let inputStatusPlayerIds = null;
const inputStatusRequestToken = Utils.createLatestRequestToken();
const INPUT_STATUS_LABELS = {
  unset: "未入力",
  partial: "入力済",
  complete: "入力完了"
};

let globalPlayers = [];
let parsedCsvData = null;
// 比較モーダル用（進行中・計画中のみ）
let globalRuns = [];
// カレンダー表示用（全卓。セッションの卓名解決に使う）
let allRunsById = new Map();

// 時間帯表示用の辞書
const TIME_SLOT_LABELS = { afternoon: "昼", night: "夜"};

// 取得完了後だけ描画し、通信中の古い状態をカレンダーへ混在させない。
async function fetchScheduleData() {
  try {
    const [sessions, runs] = await Promise.all([
      Utils.apiGet("sessions"),
      Utils.apiGet("runs")
    ]);
    allSessions = Array.isArray(sessions) ? sessions : [];
    allRunsById = new Map(
      (Array.isArray(runs) ? runs : [])
        .filter(run => run?.id != null)
        .map(run => [String(run.id), run])
    );
    renderCalendar();
  } catch (err) {
    console.error("セッションの取得に失敗しました", err);
  }
}

// 通常表示と比較表示が同じ月境界・曜日配置を使うよう、描画を一か所に集約する。
function renderCalendar() {
  const year = currentDate.getFullYear();
  const month = currentDate.getMonth();
  const titleEl = document.getElementById("calendar-month-title");
  if (titleEl) titleEl.textContent = `${year}年 ${month + 1}月`;
  const grid = document.getElementById("calendar-grid");
  if (!grid) return;

  Utils.renderCalendar(grid, year, month, {
    events: allSessions,
    getEventTitle: session => {
      const run = allRunsById.get(String(session.run_id));
      const runTitle = (run?.title && String(run.title).trim()) || "";
      const sessionTitle = (session?.title && String(session.title).trim()) || "";
      if (runTitle && sessionTitle && sessionTitle !== runTitle) {
        return `${runTitle} / ${sessionTitle}`;
      }
      return runTitle || sessionTitle || "名称未設定";
    },
    getEventHref: session => `../sessions/detail.html?id=${encodeURIComponent(session.run_id || session.id)}`,
    onCellRender: (cell, context) => {
      if (!compareMode) return;

      ["afternoon", "night"].forEach(slot => {
        const key = `${context.dateStr}_${slot}`;
        const match = comparisonData[key];
        if (!match) return;

        const matchBadge = document.createElement("button");
        matchBadge.type = "button";
        matchBadge.className = `schedule-match-badge ${match.color}`;
        matchBadge.title = match.label || "";
        matchBadge.textContent = `${TIME_SLOT_LABELS[slot]}:${match.symbol}`;
        matchBadge.addEventListener("click", () => {
          const selectedRunId = document.getElementById("compare-run-select")?.value;
          if (!selectedRunId) {
            Utils.showToast("セッションを登録する「卓」を比較モーダルのプルダウンから選択してください。", "error");
            return;
          }

          const params = new URLSearchParams({
            id: selectedRunId,
            date: context.dateStr,
            slot
          });
          window.location.href = `../sessions/detail.html?${params.toString()}`;
        });
        cell.appendChild(matchBadge);
      });
    },
    onDateClick: (dateStr) => {
      void openFreePlayersModal(dateStr);
    }
  });
}

async function renderBulkInputGrid() {
  const playerId = document.getElementById("modal-player-id")?.value;
  if (!playerId) return;

  await Utils.loadAndRenderAvailabilityGrid(
    document.getElementById("bulk-input-container"),
    playerId,
    currentDate.getFullYear(),
    currentDate.getMonth(),
    { monthLabel: document.getElementById("bulk-month-label") }
  );
}

async function saveBulkAvailability() {
  const playerId = document.getElementById("modal-player-id")?.value;
  if (!playerId) {
    Utils.showToast("プレイヤーを選択してください", "error");
    return;
  }

  try {
    const saved = await Utils.saveAvailabilityFromGrid(
      document.getElementById("bulk-input-container"),
      playerId,
      { successMessage: "予定を保存しました" }
    );
    if (!saved) {
      closeModal("availability-modal");
      return;
    }
    closeModal("availability-modal");
    if (compareMode) {
      await runComparison();
    } else {
      await fetchScheduleData();
      await refreshInputStatusIfOpen();
    }
  } catch (err) {
    console.error("一括保存エラー:", err);
    Utils.showToast("保存に失敗しました: " + err.message, "error");
  }
}

async function initPlayerList() {
  try {
    const data = await Utils.getPlayers();
    globalPlayers = Array.isArray(data) ? data : [];

    const listEl = document.getElementById("player-checkbox-list");
    const inputPlayerSelect = document.getElementById("modal-player-id");

    if (listEl) listEl.innerHTML = "";

    globalPlayers.forEach(p => {
      if (listEl) {
        const label = document.createElement("label");
        label.innerHTML = `<input type="checkbox" name="compare-player" value="${p.player_id}"> ${p.player_name}`;
        listEl.appendChild(label);
      }
    });

    if (inputPlayerSelect) {
        await Utils.setupPlayerSelect(inputPlayerSelect);
    }
  } catch (err) {
    console.error("プレイヤー一覧初期化エラー:", err);
  }
}

// 照合処理をフロントエンド側で完全に処理するように改修
async function runComparison() {
  const selectedIds = Array.from(document.querySelectorAll('input[name="compare-player"]:checked')).map(cb => cb.value);
  if (selectedIds.length === 0) {
    Utils.showToast("プレイヤーを選択してください", "error");
    return;
  }

  const year = currentDate.getFullYear();
  const month = currentDate.getMonth();
  const lastDay = new Date(year, month + 1, 0).getDate();

  const start = `${year}-${String(month + 1).padStart(2, "0")}-01`;
  const end = `${year}-${String(month + 1).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
  const requestToken = comparisonRequestToken.issue();

  try {
    const encodedIds = selectedIds.map(id => encodeURIComponent(id)).join(",");
    const nextComparisonData = await Utils.apiGetWithFallback(
      `schedule_match?player_ids=${encodedIds}&start_date=${encodeURIComponent(start)}&end_date=${encodeURIComponent(end)}`,
      async () => {
        const raw = await Utils.apiGet(`player_availability?select=*,players(player_name)&player_id=in.(${encodedIds})&target_date=gte.${start}&target_date=lte.${end}`);
        return Utils.aggregateScheduleMatches(raw, selectedIds, year, month);
      }
    );
    if (!comparisonRequestToken.isLatest(requestToken)) return false;
    comparisonData = nextComparisonData;
    compareMode = true;
    closeModal('compare-modal');
    renderCalendar();
    await openInputStatus(selectedIds);
    return true;
  } catch (err) {
    if (!comparisonRequestToken.isLatest(requestToken)) return false;
    console.error("比較エラー:", err);
    Utils.showToast("比較データの取得に失敗しました", "error");
    return false;
  }
}

function toIsoDate(year, monthIndex, day) {
  return `${year}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function defaultFreePlayersDate() {
  const today = new Date();
  if (today.getFullYear() === currentDate.getFullYear() && today.getMonth() === currentDate.getMonth()) {
    return toIsoDate(today.getFullYear(), today.getMonth(), today.getDate());
  }
  return toIsoDate(currentDate.getFullYear(), currentDate.getMonth(), 1);
}

function renderFreePlayerGroup(title, symbol, players, extraClass) {
  const wrap = document.createElement("section");
  wrap.className = `schedule-free-group${extraClass ? ` ${extraClass}` : ""}`;
  const heading = document.createElement("h5");
  heading.textContent = `${symbol} ${title}（${players.length}）`;
  const list = document.createElement("ul");
  if (players.length === 0) {
    const empty = document.createElement("li");
    empty.className = "u-muted";
    empty.textContent = "なし";
    list.appendChild(empty);
  } else {
    players.forEach(player => {
      const item = document.createElement("li");
      item.textContent = player.player_name || player.player_id;
      list.appendChild(item);
    });
  }
  wrap.append(heading, list);
  return wrap;
}

function renderFreePlayersResult(data) {
  const resultEl = document.getElementById("free-players-result");
  const allDayEl = document.getElementById("free-players-all-day");
  if (!resultEl) return;

  const bothOk = Array.isArray(data?.both_ok) ? data.both_ok : [];
  if (allDayEl) {
    allDayEl.textContent = bothOk.length
      ? `昼も夜も○: ${bothOk.map(player => player.player_name).join("、")}`
      : "昼も夜も○の人はいません";
  }

  resultEl.replaceChildren();
  [
    { key: "afternoon", label: "昼" },
    { key: "night", label: "夜" }
  ].forEach(({ key, label }) => {
    const slot = data?.[key] || { ok: [], maybe: [], ng: [], unset: [] };
    const column = document.createElement("div");
    column.className = "schedule-free-slot";
    const heading = document.createElement("h4");
    heading.textContent = label;
    column.append(
      heading,
      renderFreePlayerGroup("空き", "○", slot.ok || []),
      renderFreePlayerGroup("調整中", "△", slot.maybe || []),
      renderFreePlayerGroup("不可", "×", slot.ng || [], "schedule-free-group--muted"),
      renderFreePlayerGroup("未入力", "-", slot.unset || [], "schedule-free-group--muted")
    );
    resultEl.appendChild(column);
  });
}

async function loadFreePlayers(dateStr) {
  const date = String(dateStr || "").trim();
  const resultEl = document.getElementById("free-players-result");
  const allDayEl = document.getElementById("free-players-all-day");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    Utils.showToast("日付を選んでください", "error");
    return false;
  }
  if (resultEl) resultEl.replaceChildren();
  if (allDayEl) allDayEl.textContent = "読み込み中…";
  const requestToken = freePlayersRequestToken.issue();
  try {
    const data = await Utils.apiGetWithFallback(
      `schedule_free?date=${encodeURIComponent(date)}`,
      async () => {
        const [players, rows] = await Promise.all([
          Utils.getPlayers(),
          Utils.apiGet(`player_availability?select=player_id,time_slot,status,players(player_name)&target_date=eq.${encodeURIComponent(date)}`)
        ]);
        return Utils.aggregateScheduleFree(players, rows, date);
      }
    );
    if (!freePlayersRequestToken.isLatest(requestToken)) return false;
    renderFreePlayersResult(data);
    return true;
  } catch (err) {
    if (!freePlayersRequestToken.isLatest(requestToken)) return false;
    console.error("空き一覧の取得に失敗しました", err);
    if (allDayEl) allDayEl.textContent = "";
    Utils.showToast("空き一覧の取得に失敗しました", "error");
    return false;
  }
}

async function openFreePlayersModal(dateStr) {
  const dateInput = document.getElementById("free-players-date");
  const nextDate = dateStr || dateInput?.value || defaultFreePlayersDate();
  if (dateInput) dateInput.value = nextDate;
  document.getElementById("free-players-modal")?.showModal();
  await loadFreePlayers(nextDate);
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal && typeof modal.close === "function") modal.close();
}
// HTML のインライン onclick から呼ばれる公開契約のため、明示的に window へ残す。
window.closeModal = closeModal;

function setInputStatusPanelOpen(open) {
  inputStatusOpen = open;
  const board = document.getElementById("schedule-board");
  const aside = document.getElementById("schedule-input-status");
  if (board) board.classList.toggle("is-status-open", open);
  if (aside) aside.hidden = !open;
}

function closeInputStatus() {
  inputStatusOpen = false;
  inputStatusPlayerIds = null;
  setInputStatusPanelOpen(false);
}

function renderInputStatus(data, playerIds) {
  const body = document.getElementById("schedule-input-status-body");
  const scopeEl = document.getElementById("schedule-input-status-scope");
  const countsEl = document.getElementById("schedule-input-status-counts");
  if (!body) return;

  const players = Array.isArray(data?.players) ? data.players : [];
  const counts = data?.counts || { unset: 0, partial: 0, complete: 0 };
  if (scopeEl) {
    scopeEl.textContent = playerIds
      ? `比較メンバー（${players.length}人）`
      : `名簿全員（${players.length}人）`;
  }
  if (countsEl) {
    countsEl.textContent = `${INPUT_STATUS_LABELS.unset} ${counts.unset || 0} / ${INPUT_STATUS_LABELS.partial} ${counts.partial || 0} / ${INPUT_STATUS_LABELS.complete} ${counts.complete || 0}`;
  }

  body.replaceChildren();
  if (players.length === 0) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 2;
    cell.textContent = "表示できるメンバーがいません";
    row.appendChild(cell);
    body.appendChild(row);
    return;
  }

  players.forEach(player => {
    const row = document.createElement("tr");
    const nameCell = document.createElement("td");
    nameCell.textContent = player.player_name || player.player_id || "";
    const statusCell = document.createElement("td");
    const status = INPUT_STATUS_LABELS[player.status] ? player.status : "unset";
    statusCell.className = `schedule-input-status-status schedule-input-status-status--${status}`;
    statusCell.textContent = INPUT_STATUS_LABELS[status];
    row.append(nameCell, statusCell);
    body.appendChild(row);
  });
}

async function refreshInputStatus() {
  const aside = document.getElementById("schedule-input-status");
  if (!inputStatusOpen || !aside) return false;

  const year = currentDate.getFullYear();
  const month = currentDate.getMonth();
  const { start, end } = Utils.getMonthDateRange(year, month);
  const playerIds = Array.isArray(inputStatusPlayerIds) ? inputStatusPlayerIds.slice() : null;
  const encodedIds = playerIds
    ? playerIds.map(id => encodeURIComponent(id)).join(",")
    : "";
  const query = playerIds
    ? `schedule_input_status?start_date=${encodeURIComponent(start)}&end_date=${encodeURIComponent(end)}&player_ids=${encodedIds}`
    : `schedule_input_status?start_date=${encodeURIComponent(start)}&end_date=${encodeURIComponent(end)}`;

  const scopeEl = document.getElementById("schedule-input-status-scope");
  const countsEl = document.getElementById("schedule-input-status-counts");
  const body = document.getElementById("schedule-input-status-body");
  if (scopeEl) scopeEl.textContent = "読み込み中…";
  if (countsEl) countsEl.textContent = "";
  if (body) body.replaceChildren();

  const requestToken = inputStatusRequestToken.issue();
  try {
    if (!globalPlayers.length) {
      const players = await Utils.getPlayers();
      globalPlayers = Array.isArray(players) ? players : [];
    }
    const data = await Utils.apiGetWithFallback(
      query,
      async () => {
        const roster = playerIds
          ? globalPlayers.filter(player => playerIds.includes(String(player.player_id)))
          : globalPlayers;
        const availabilityQuery = playerIds
          ? `player_availability?select=player_id,target_date,time_slot,status&player_id=in.(${encodedIds})&target_date=gte.${start}&target_date=lte.${end}&limit=5000`
          : `player_availability?select=player_id,target_date,time_slot,status&target_date=gte.${start}&target_date=lte.${end}&limit=5000`;
        const rows = await Utils.apiGet(availabilityQuery);
        return Utils.aggregateScheduleInputStatus(roster, rows, year, month);
      }
    );
    if (!inputStatusRequestToken.isLatest(requestToken)) return false;
    renderInputStatus(data, playerIds);
    return true;
  } catch (err) {
    if (!inputStatusRequestToken.isLatest(requestToken)) return false;
    console.error("入力状況の取得に失敗しました", err);
    if (scopeEl) scopeEl.textContent = "";
    Utils.showToast("入力状況の取得に失敗しました", "error");
    return false;
  }
}

async function refreshInputStatusIfOpen() {
  if (!inputStatusOpen) return false;
  return refreshInputStatus();
}

async function openInputStatus(playerIds) {
  inputStatusPlayerIds = Array.isArray(playerIds) && playerIds.length
    ? playerIds.map(String)
    : null;
  setInputStatusPanelOpen(true);
  return refreshInputStatus();
}

async function toggleInputStatus() {
  const moreMenu = document.querySelector(".calendar-toolbar-more");
  if (moreMenu) moreMenu.open = false;
  if (inputStatusOpen && !inputStatusPlayerIds) {
    closeInputStatus();
    return false;
  }
  return openInputStatus(null);
}

async function initCompareModalData() {
  try {
    const playersData = await Utils.getPlayers();
    globalPlayers = Array.isArray(playersData) ? playersData : [];
    renderPlayerCheckboxes();

    const runs = await Utils.apiGet("runs");
    globalRuns = Array.isArray(runs) ? runs.filter(r => r.status === 'active' || r.status === 'planning') : [];

    const runSelect = document.getElementById("compare-run-select");
    const addSessionRunSelect = document.getElementById("add-session-run-id");

    if (runSelect) {
      runSelect.innerHTML = '<option value="">-- 卓を選択 --</option>';
      globalRuns.forEach(run => {
        const option = document.createElement("option");
        option.value = run.id;
        option.textContent = `${run.title} (${run.status === 'active' ? '進行中' : '計画中'})`;
        runSelect.appendChild(option);
      });
      runSelect.addEventListener("change", handleRunSelection);
    }

    if (addSessionRunSelect) {
      addSessionRunSelect.innerHTML = '<option value="">-- 卓を選択 --</option>';
      globalRuns.forEach(run => {
        const option = document.createElement("option");
        option.value = run.id;
        option.textContent = `${run.title} (${run.status === 'active' ? '進行中' : '計画中'})`;
        addSessionRunSelect.appendChild(option);
      });
    }

  } catch (err) {
    console.error("比較モーダルの初期化に失敗:", err);
  }
}

function renderPlayerCheckboxes() {
  const listEl = document.getElementById("player-checkbox-list");
  const modalSelect = document.getElementById("modal-player-id");

  if (listEl) {
    listEl.innerHTML = "";
    globalPlayers.forEach(p => {
      const label = document.createElement("label");
      label.innerHTML = `<input type="checkbox" name="compare-player" value="${p.player_id}" data-name="${p.player_name}"> ${p.player_name}`;
      listEl.appendChild(label);
    });
  }

  if (modalSelect) {
    modalSelect.innerHTML = '<option value="">-- プレイヤーを選択 --</option>';
    globalPlayers.forEach(p => {
      const option = document.createElement("option");
      option.value = p.player_id;
      option.textContent = p.player_name;
      modalSelect.appendChild(option);
    });
  }
}

function handleRunSelection(e) {
  const runId = e.target.value;
  if (!runId) return;

  const selectedRun = globalRuns.find(r => r.id == runId);
  if (!selectedRun) return;

  const checkboxes = document.querySelectorAll('input[name="compare-player"]');
  checkboxes.forEach(cb => cb.checked = false);

  const targetIds = [];
  if (selectedRun.gm_id) targetIds.push(selectedRun.gm_id);
  if (Array.isArray(selectedRun.player_ids)) targetIds.push(...selectedRun.player_ids);

  // 表示名は Worker が付与する player_names / gm_name を使う。
  const targetNames = [];
  if (selectedRun.gm_name) targetNames.push(selectedRun.gm_name);
  if (Array.isArray(selectedRun.player_names)) targetNames.push(...selectedRun.player_names);

  checkboxes.forEach(cb => {
    const pName = cb.getAttribute("data-name");
    const pId = cb.value;
    if (targetIds.includes(pId) || targetNames.includes(pName)) {
      cb.checked = true;
    }
  });
}

async function handleAddSessionSubmit(e) {
  e.preventDefault();

  const runId = document.getElementById("add-session-run-id").value;
  const title = document.getElementById("add-session-title").value;
  const startStr = document.getElementById("add-session-start").value;
  const streamUrl = document.getElementById("add-session-stream")?.value || null;

  if (!runId || !startStr) {
    Utils.showToast("必須項目が入力されていません。", "error");
    return;
  }

  const isoStart = new Date(startStr).toISOString();

  try {
    const btn = e.target.querySelector('button[type="submit"]');
    btn.disabled = true;
    const payload = {
      run_id: runId,
      title: title || null,
      start: isoStart,
      stream_url: streamUrl,
      status: "scheduled"
    };

    await Utils.apiPost("sessions", payload);
    Utils.showToast("セッション予定を追加しました！", "success");
    window.location.href = `../sessions/detail.html?id=${encodeURIComponent(runId)}`;
  } catch (err) {
    console.error("セッション追加エラー:", err);
    Utils.showToast("セッションの追加に失敗しました: " + err.message, "error");
    e.target.querySelector('button[type="submit"]').disabled = false;
  }
}

// 起動時の処理とイベントリスナー
async function main() {
  await Utils.initAuthAndHeader('common-nav', '../');

  const prevBtn = document.getElementById("prev-month-btn");
  const nextBtn = document.getElementById("next-month-btn");

  if (prevBtn) {
    prevBtn.addEventListener("click", () => {
      currentDate.setMonth(currentDate.getMonth() - 1);
      if (compareMode) runComparison();
      else {
        renderCalendar();
        void refreshInputStatusIfOpen();
      }
    });
  }

  if (nextBtn) {
    nextBtn.addEventListener("click", () => {
      currentDate.setMonth(currentDate.getMonth() + 1);
      if (compareMode) runComparison();
      else {
        renderCalendar();
        void refreshInputStatusIfOpen();
      }
    });
  }

  document.getElementById("bulk-input-btn")?.addEventListener("click", async () => {
    await renderBulkInputGrid();
    document.getElementById("availability-modal")?.showModal();
  });

  document.getElementById("compare-btn")?.addEventListener("click", () => {
    document.getElementById("compare-modal")?.showModal();
  });

  document.getElementById("free-players-btn")?.addEventListener("click", () => {
    void openFreePlayersModal();
  });
  document.getElementById("close-free-players-btn")?.addEventListener("click", () => {
    closeModal("free-players-modal");
  });
  document.getElementById("free-players-date")?.addEventListener("change", () => {
    const date = document.getElementById("free-players-date")?.value;
    if (date) void loadFreePlayers(date);
  });

  document.getElementById("close-modal-btn")?.addEventListener("click", () => closeModal("availability-modal"));
  document.getElementById("save-availability-btn")?.addEventListener("click", saveBulkAvailability);
  document.getElementById("run-compare-btn")?.addEventListener("click", runComparison);
  document.getElementById("input-status-btn")?.addEventListener("click", () => {
    void toggleInputStatus();
  });
  document.getElementById("schedule-input-status-close")?.addEventListener("click", closeInputStatus);
  document.getElementById("modal-player-id")?.addEventListener("change", () => {
    renderBulkInputGrid();
  });

  document.getElementById("btn-add-session")?.addEventListener("click", () => {
      const now = new Date();
      now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
      document.getElementById("add-session-start").value = now.toISOString().slice(0, 16);

      document.getElementById("add-session-modal")?.showModal();
  });

  document.getElementById("close-add-session-btn")?.addEventListener("click", () => {
      closeModal("add-session-modal");
  });

  document.getElementById("add-session-form")?.addEventListener("submit", handleAddSessionSubmit);


  // ==========================================
  // 調整さんCSV スマートインポート機能
  // ==========================================

  document.getElementById("btn-import-csv")?.addEventListener("click", () => {
      document.getElementById("csv-upload").value = "";
      document.getElementById("csv-upload").click();
  });

  document.getElementById("csv-upload")?.addEventListener("change", (e) => {
      const file = e.target.files[0];
      if (!file) return;

      const reader = new FileReader();
      reader.readAsText(file, 'Shift_JIS');

      reader.onload = (event) => {
          const text = event.target.result;
          const lines = text.split('\n').filter(l => l.trim() !== '');

          const headerIndex = lines.findIndex(line => line.replace(/^"|"$/g, '').startsWith("日程"));

          if (headerIndex === -1) {
              Utils.showToast("CSV内に「日程」の行が見つかりません。正しい調整さんのCSVか確認してください。", "error");
              return;
          }

          const headers = lines[headerIndex].split(',').map(s => s.replace(/^"|"$/g, '').trim());
          const dataRows = lines.slice(headerIndex + 1).map(line => line.split(',').map(s => s.replace(/^"|"$/g, '').trim()));

          parsedCsvData = { headers, dataRows };
          showMappingModal();
      };
  });

  document.getElementById("btn-execute-import")?.addEventListener("click", async () => {
      const selects = document.querySelectorAll(".csv-player-select");
      const payload = [];
      const currentYear = currentDate.getFullYear();
      const columnMap = {};

      selects.forEach(sel => {
          if (sel.value) columnMap[sel.dataset.csvIndex] = sel.value;
      });

      if (Object.keys(columnMap).length === 0) {
          Utils.showToast("取り込むプレイヤーが選択されていません", "error");
          return;
      }

      const statusMap = {
        "○": "ok",
        "◯": "ok",
        "△": "maybe",
        "×": "ng",
        "-": "none",
        "－": "none",
        "−": "none",
        "ー": "none"
      };

      parsedCsvData.dataRows.forEach(row => {
          const rawDateStr = row[0];
          if (!rawDateStr) return;

          let targetDate = null;
          let timeSlot = "night";
          const rawText = rawDateStr.trim();

          const dateMatch = rawDateStr.match(/(\d{1,2})\/(\d{1,2})/);
          if (dateMatch) {
              targetDate = `${currentYear}-${String(dateMatch[1]).padStart(2, "0")}-${String(dateMatch[2]).padStart(2, "0")}`;
          }
          if (!targetDate) return;

          const timeMatch = rawDateStr.match(/(\d{1,2}):(\d{2})/);
          if (timeMatch) {
              const hour = parseInt(timeMatch[1], 10);
              if (hour < 18) timeSlot = "afternoon";
              else timeSlot = "night";
          } else {
              if (rawDateStr.includes("昼")) timeSlot = "afternoon";
              else if (rawDateStr.includes("夜")) timeSlot = "night";
          }

          Object.entries(columnMap).forEach(([colIndex, playerId]) => {
              const rawStatus = String(row[colIndex] ?? "").trim();
              const status = statusMap[rawStatus];

              if (status) {
                  payload.push({
                      player_id: playerId,
                      target_date: targetDate,
                      time_slot: timeSlot,
                      status: status,
                      raw_text: rawText
                  });
              }
          });
      });

      // 同一プレイヤー・日付・時間帯がCSV内で重複しても1件に畳む（後勝ち）。
      const dedupedPayload = [...payload.reduce((map, row) => {
          map.set(`${row.player_id}|${row.target_date}|${row.time_slot}`, row);
          return map;
      }, new Map()).values()];

      if (dedupedPayload.length === 0) {
          Utils.showToast("取り込む予定データがありませんでした", "error");
          return closeModal("csv-mapping-modal");
      }

      try {
          const btn = document.getElementById("btn-execute-import");
          btn.disabled = true;
          btn.textContent = "インポート中...";

          const res = await Utils.apiPost("player_availability", dedupedPayload);
          if (res) {
              closeModal("csv-mapping-modal");
              Utils.showToast(`${dedupedPayload.length}件の予定データをインポートしました！`, "success");
              if (compareMode) await runComparison();
              else {
                await fetchScheduleData();
                await refreshInputStatusIfOpen();
              }
          }
      } catch (err) {
          console.error("CSVインポートエラー:", err);
          Utils.showToast("インポートに失敗しました: " + err.message, "error");
      } finally {
          const btn = document.getElementById("btn-execute-import");
          btn.disabled = false;
          btn.textContent = "インポート実行";
      }
  });

  // 初回読み込み
  await initCompareModalData();
  await fetchScheduleData();
}

// モーダルの背景（外側）をクリックした時に閉じる処理
window.addEventListener("click", (e) => {
  if (e.target.tagName === "DIALOG" && e.target.classList.contains("modal")) {
    e.target.close();
  }
});

document.addEventListener("DOMContentLoaded", main);

function showMappingModal() {
    const container = document.getElementById("csv-mapping-container");
    container.innerHTML = "";

    const csvNames = parsedCsvData.headers.slice(1);
    let playerOptionsHtml = `<option value="">-- 取り込まない --</option>`;
    globalPlayers.forEach(p => {
        playerOptionsHtml += `<option value="${Utils.escapeHtml(p.player_id)}">${Utils.escapeHtml(p.player_name)}</option>`;
    });

    csvNames.forEach((csvName, index) => {
        if (!csvName) return;

        const matchedPlayer = globalPlayers.find(p => p.player_name === csvName);
        const selectedId = matchedPlayer ? matchedPlayer.player_id : "";

        const rowDiv = document.createElement("div");
        rowDiv.style.display = "flex";
        rowDiv.style.alignItems = "center";
        rowDiv.style.marginBottom = "10px";
        rowDiv.style.gap = "10px";

        rowDiv.innerHTML = `
            <div style="flex: 1; font-weight: bold;">${Utils.escapeHtml(csvName)}</div>
            <div style="flex: 1;">
                <select class="form-control csv-player-select" data-csv-index="${index + 1}">
                    ${playerOptionsHtml}
                </select>
            </div>
        `;

        container.appendChild(rowDiv);
        if (selectedId) rowDiv.querySelector("select").value = selectedId;
    });

    document.getElementById("csv-mapping-modal")?.showModal();
}
})();