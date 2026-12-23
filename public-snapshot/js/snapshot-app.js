"use strict";

/** 外部公開スナップショット（読み取り専用・APIなし）共通 UI */
(() => {
  const DATA_BASE = new URL("../data/", window.location.href);
  const MAIN_SITE_FEEDBACK = "https://fctzs.daruji.workers.dev/feedback/";
  const MAIN_SITE_TOOLS = "https://fctzs.daruji.workers.dev/tools/";

  const SYSTEM_LABELS = Object.freeze({
    coc6: "クトゥルフ神話TRPG 6版",
    coc7: "クトゥルフ神話TRPG 7版",
    shinobigami: "シノビガミ",
    swordworld: "ソードワールド2.5",
    other: "その他"
  });

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function systemDisplayName(system) {
    const key = String(system ?? "").trim();
    return SYSTEM_LABELS[key] || key || "—";
  }

  /** public-snapshot-lib.cjs の filterSnapshot* と同等（ブラウザ用） */
  function normalizeSnapshotSearchKeyword(keyword) {
    return String(keyword ?? "").trim().toLowerCase();
  }

  function formatSnapshotListCount(shown, total) {
    const n = Number(shown) || 0;
    const t = Number(total) || 0;
    if (n === t) return `全 ${t} 件`;
    return `${n} 件 / 全 ${t} 件`;
  }

  function scenarioMatchesSnapshotKeyword(scenario, keywordLower) {
    if (!keywordLower) return true;
    const title = String(scenario?.title ?? "").toLowerCase();
    const author = String(scenario?.author ?? "").toLowerCase();
    const systemKey = String(scenario?.system ?? "").toLowerCase();
    const systemLabel = systemDisplayName(scenario?.system).replace(/—/g, "").toLowerCase();
    return (
      title.includes(keywordLower) ||
      author.includes(keywordLower) ||
      systemKey.includes(keywordLower) ||
      (systemLabel && systemLabel.includes(keywordLower))
    );
  }

  function filterSnapshotScenarios(scenarios, keyword) {
    const list = Array.isArray(scenarios) ? scenarios : [];
    const kw = normalizeSnapshotSearchKeyword(keyword);
    if (!kw) return list.slice();
    return list.filter((row) => scenarioMatchesSnapshotKeyword(row, kw));
  }

  function characterMatchesSnapshotKeyword(character, keywordLower) {
    if (!keywordLower) return true;
    const name = String(character?.name ?? "").toLowerCase();
    const job = String(character?.job ?? "").toLowerCase();
    const systemKey = String(character?.system ?? "").toLowerCase();
    const systemLabel = systemDisplayName(character?.system).replace(/—/g, "").toLowerCase();
    return (
      name.includes(keywordLower) ||
      job.includes(keywordLower) ||
      systemKey.includes(keywordLower) ||
      (systemLabel && systemLabel.includes(keywordLower))
    );
  }

  function filterSnapshotCharacters(characters, keyword) {
    const list = Array.isArray(characters) ? characters : [];
    const kw = normalizeSnapshotSearchKeyword(keyword);
    if (!kw) return list.slice();
    return list.filter((row) => characterMatchesSnapshotKeyword(row, kw));
  }

  function renderScenarioCards(scenarios) {
    return scenarios
      .map(
        (s) => `
      <article class="scenarios-card">
        <img class="scenarios-cover" src="img/scenario_default.png" alt="${escapeHtml(s.title)}" loading="lazy">
        <h2 class="scenarios-title"><a class="scenarios-link" href="scenarios.html?id=${encodeURIComponent(s.id)}">${escapeHtml(s.title)}</a></h2>
        <div class="scenarios-meta">
          ${s.system ? `<div>System: ${escapeHtml(systemDisplayName(s.system))}</div>` : ""}
          <div>Players: ${s.min_players === s.max_players ? `${escapeHtml(s.min_players)}人` : `${escapeHtml(s.min_players)}〜${escapeHtml(s.max_players)}人`}</div>
          ${s.play_time_minutes ? `<div>Time: ${escapeHtml(s.play_time_minutes)}分</div>` : ""}
        </div>
      </article>`
      )
      .join("");
  }

  function renderCharacterCards(characters) {
    return characters
      .map((c) => {
        const passed = (c.passed_scenario_names || []).filter(Boolean);
        const passedHtml = passed.length
          ? `<div>通過: ${escapeHtml(passed.join("、"))}</div>`
          : "";
        return `
      <article class="character-card ${escapeHtml(c.state || "")}">
        <img class="character-thumb" src="img/character_default.png" alt="${escapeHtml(c.name)}" loading="lazy">
        <h2 class="character-title">${escapeHtml(c.name)}</h2>
        <div class="character-meta">
          <div>職業: ${escapeHtml(c.job || "—")}</div>
          <div>状態: ${escapeHtml(stateLabel(c.state))}</div>
          <div>System: ${escapeHtml(systemDisplayName(c.system))}</div>
          ${passedHtml}
        </div>
      </article>`;
      })
      .join("");
  }

  function formatDateTime(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return escapeHtml(iso);
    return escapeHtml(d.toLocaleString("ja-JP", { hour12: false }));
  }

  function formatDateShort(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return escapeHtml(iso);
    return escapeHtml(
      d.toLocaleDateString("ja-JP", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        weekday: "short"
      })
    );
  }

  function formatTimeShort(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
  }

  async function loadData(name) {
    const res = await fetch(new URL(`${name}.json`, DATA_BASE), { cache: "no-cache" });
    if (!res.ok) throw new Error(`${name}.json: ${res.status}`);
    return res.json();
  }

  let moreMenuBound = false;

  function closeMoreMenu() {
    const menu = document.getElementById("nav-more-menu");
    const btn = document.getElementById("nav-more-btn");
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    if (btn) btn.setAttribute("aria-expanded", "false");
  }

  function bindMoreMenu() {
    if (moreMenuBound) return;
    moreMenuBound = true;
    document.addEventListener("click", (e) => {
      const wrap = document.getElementById("nav-more-wrap");
      if (!wrap || wrap.contains(e.target)) return;
      closeMoreMenu();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeMoreMenu();
    });
    const btn = document.getElementById("nav-more-btn");
    const menu = document.getElementById("nav-more-menu");
    if (btn && menu) {
      btn.onclick = (ev) => {
        ev.stopPropagation();
        const willOpen = menu.hidden;
        menu.hidden = !willOpen;
        btn.setAttribute("aria-expanded", willOpen ? "true" : "false");
      };
    }
  }

  function renderNav(active) {
    const root = document.getElementById("snapshot-nav");
    if (!root) return;
    closeMoreMenu();

    const mainLinks = [
      ["index.html", "Home"],
      ["characters.html", "Characters"],
      ["sessions.html", "Sessions"],
      ["scenarios.html", "Scenarios"],
      ["recruit.html", "Recruit"],
      ["schedule.html", "Schedule"]
    ];
    const moreLinks = [
      ["feedback.html", "Feedback"],
      ["players.html", "Players"],
      ["impressions.html", "Impressions"],
      ["tools.html", "Tools"],
      ["docs.html", "使い方"]
    ];

    const linksHtml = mainLinks
      .map(([href, label]) => {
        const cls = href === active ? ' class="active"' : "";
        return `<a href="${escapeHtml(href)}"${cls}>${escapeHtml(label)}</a>`;
      })
      .join(" | ");

    const moreItemsHtml = moreLinks
      .map(([href, label]) => {
        return `<a role="menuitem" href="${escapeHtml(href)}">${escapeHtml(label)}</a>`;
      })
      .join("");

    root.innerHTML = `<div class="top-nav-row">
      <span class="top-nav-links">${linksHtml} |</span>
      <div class="nav-more-wrap" id="nav-more-wrap">
        <button type="button" id="nav-more-btn" class="nav-more-btn" aria-haspopup="true" aria-expanded="false" aria-controls="nav-more-menu">その他</button>
        <div id="nav-more-menu" class="nav-more-menu" role="menu" hidden>${moreItemsHtml}</div>
      </div>
    </div>`;
    bindMoreMenu();
  }

  function renderMultiline(text) {
    return escapeHtml(text).replace(/\n/g, "<br>");
  }

  function getQueryParam(key) {
    return new URLSearchParams(window.location.search).get(key);
  }

  function scenarioTitleById(scenarios, id) {
    const row = (scenarios || []).find((s) => String(s.id) === String(id));
    return row?.title || "（不明）";
  }

  function stateLabel(state) {
    const s = String(state ?? "").trim();
    if (s === "survived") return "生存";
    if (s === "dead") return "死亡";
    if (s === "missing") return "行方不明";
    if (s === "retired") return "引退";
    return s || "—";
  }

  async function initIndexPage() {
    renderNav("index.html");
    const root = document.getElementById("snapshot-main");
    const [ongoing, schedule] = await Promise.all([
      loadData("ongoing").catch(() => []),
      loadData("schedule").catch(() => [])
    ]);

    const now = Date.now();
    const upcoming = (Array.isArray(schedule) ? schedule : [])
      .filter((s) => s?.start && new Date(s.start).getTime() > now)
      .sort((a, b) => new Date(a.start) - new Date(b.start));

    let nextHtml;
    if (upcoming.length === 0) {
      nextHtml = "<p>直近の予定はありません</p>";
    } else {
      const ses = upcoming[0];
      const dateStr = formatDateShort(ses.start);
      const timeStr = escapeHtml(formatTimeShort(ses.start));
      const scenarioTitle = escapeHtml(ses.scenario_title || "（シナリオ未設定）");
      nextHtml = `
        <p><strong>${dateStr} ${timeStr}</strong></p>
        <ul><li><p>${scenarioTitle}</p></li></ul>`;
    }

    const ongoingList = Array.isArray(ongoing) ? ongoing : [];
    let ongoingHtml;
    if (ongoingList.length === 0) {
      ongoingHtml = "<p>進行中のシナリオはありません</p>";
    } else {
      const items = ongoingList.slice(0, 5).map((r) => {
        const runTitle = escapeHtml(r.title || "（卓）");
        const scenarioTitle = escapeHtml(r.scenario_title || "（不明）");
        let nextText = "未定";
        if (r.next_start) {
          nextText = `${formatDateShort(r.next_start)} ${escapeHtml(formatTimeShort(r.next_start))}`;
        }
        return `<li>
          <strong>${runTitle}</strong>
          <div><small>シナリオ: ${scenarioTitle}</small></div>
          <div><small>次回予定: ${nextText}</small></div>
        </li>`;
      });
      ongoingHtml = `<ul>${items.join("")}</ul>`;
    }

    root.innerHTML = `
      <h1>FCTZS TRPG部</h1>
      <section class="dashboard-login-card" aria-labelledby="snapshot-guest-title">
        <div>
          <h2 id="snapshot-guest-title">TRPG部の活動状況</h2>
          <p>読み取り専用の公開コピーです。ログイン・投稿・画像の取得は行いません。</p>
          <p class="u-muted" style="font-size: 0.9rem; margin-top: 8px;">
            お問い合わせは <a href="feedback.html">Feedback</a>（本サイト窓口へリンク）からどうぞ。
          </p>
        </div>
      </section>

      <section aria-labelledby="next-session-title">
        <h2 id="next-session-title">直近の予定</h2>
        <div id="next-session">${nextHtml}</div>
      </section>

      <hr />

      <section aria-labelledby="ongoing-title">
        <h2 id="ongoing-title">進行中のセッション</h2>
        <div id="ongoing-scenarios">${ongoingHtml}</div>
      </section>

      <hr />
      <p class="u-muted"><a href="terms.html">利用規約</a></p>
    `;
  }

  async function initScenariosPage() {
    renderNav("scenarios.html");
    const root = document.getElementById("snapshot-main");
    const id = getQueryParam("id");
    const scenarios = await loadData("scenarios");
    if (id) {
      const s = scenarios.find((row) => String(row.id) === String(id));
      if (!s) {
        root.innerHTML = "<p>シナリオが見つかりません。</p>";
        return;
      }
      const trends = Object.entries(s)
        .filter(([k]) => k.startsWith("trend_"))
        .map(([k, v]) => `<li>${escapeHtml(k)}: ${escapeHtml(v)}</li>`)
        .join("");
      root.innerHTML = `
        <p><a href="scenarios.html">← 一覧へ</a></p>
        <img class="scenarios-cover" src="img/scenario_default.png" alt="${escapeHtml(s.title || "")}">
        <h1>${escapeHtml(s.title || "（無題）")}</h1>
        <p><strong>システム:</strong> ${escapeHtml(systemDisplayName(s.system))} · <strong>作者:</strong> ${escapeHtml(s.author)}</p>
        <p><strong>人数:</strong> ${escapeHtml(s.min_players)}〜${escapeHtml(s.max_players)} · <strong>目安時間:</strong> ${escapeHtml(s.play_time_minutes)} 分</p>
        ${s.official_url ? `<p><strong>公式:</strong> <a href="${escapeHtml(s.official_url)}" rel="noopener noreferrer">${escapeHtml(s.official_url)}</a></p>` : ""}
        ${s.notes ? `<div class="detail-panel"><strong>基本情報</strong><br>${renderMultiline(s.notes)}</div>` : ""}
        ${trends ? `<div class="detail-panel"><strong>傾向</strong><ul>${trends}</ul></div>` : ""}
        ${s.description ? `<div class="detail-panel"><strong>紹介</strong><br>${renderMultiline(s.description)}</div>` : "<p class=\"u-muted\">紹介文は公開されていません。</p>"}
      `;
      document.title = `${s.title || "シナリオ"} | FCTZS TRPG部（公開）`;
      return;
    }
    const allScenarios = Array.isArray(scenarios) ? scenarios : [];
    const updateScenarioList = (keyword) => {
      const filtered = filterSnapshotScenarios(allScenarios, keyword);
      const countEl = document.getElementById("snapshot-scenarios-count");
      const gridEl = document.getElementById("snapshot-scenarios-grid");
      if (countEl) countEl.textContent = formatSnapshotListCount(filtered.length, allScenarios.length);
      if (gridEl) {
        gridEl.innerHTML =
          filtered.length > 0 ? renderScenarioCards(filtered) : "<p>該当するシナリオがありません</p>";
      }
    };

    root.innerHTML = `
      <h1>シナリオ集</h1>
      <p>この部活動で遊んだシナリオたち</p>
      <div class="search-filter-panel">
        <h3 style="margin-top: 0; margin-bottom: 10px; font-size: 16px;">検索・絞り込み</h3>
        <div class="filter-controls" style="margin-bottom: 15px;">
          <div class="form-group" style="margin-bottom: 0; flex: 1; min-width: 200px;">
            <label for="filter-keyword" style="display: block; font-weight: bold; margin-bottom: 5px;">キーワード (タイトル・作者・システム)</label>
            <input type="text" id="filter-keyword" placeholder="キーワードを入力" class="form-control" style="width: 100%;" autocomplete="off">
          </div>
        </div>
      </div>
      <p id="snapshot-scenarios-count" class="u-muted" style="font-size: 0.85rem; margin: 0 0 10px;">${escapeHtml(formatSnapshotListCount(allScenarios.length, allScenarios.length))}</p>
      <div class="scenarios-grid" id="snapshot-scenarios-grid">${
        allScenarios.length > 0 ? renderScenarioCards(allScenarios) : "<p>データがありません</p>"
      }</div>
    `;

    const filterKeyword = document.getElementById("filter-keyword");
    if (filterKeyword) {
      filterKeyword.addEventListener("input", () => updateScenarioList(filterKeyword.value));
    }
  }

  async function initCharactersPage() {
    renderNav("characters.html");
    const root = document.getElementById("snapshot-main");
    const characters = await loadData("characters");
    const allCharacters = Array.isArray(characters) ? characters : [];

    const updateCharacterList = (keyword) => {
      const filtered = filterSnapshotCharacters(allCharacters, keyword);
      const countEl = document.getElementById("snapshot-characters-count");
      const gridEl = document.getElementById("snapshot-characters-grid");
      if (countEl) countEl.textContent = formatSnapshotListCount(filtered.length, allCharacters.length);
      if (gridEl) {
        gridEl.innerHTML =
          filtered.length > 0 ? renderCharacterCards(filtered) : "<p>該当するキャラクターがありません</p>";
      }
    };

    root.innerHTML = `
      <h1>キャラクター</h1>
      <div class="search-filter-panel">
        <h3 style="margin-top: 0; margin-bottom: 10px; font-size: 16px;">検索</h3>
        <div class="filter-controls" style="margin-bottom: 15px;">
          <div class="form-group" style="margin-bottom: 0; flex: 1; min-width: 200px;">
            <label for="filter-keyword" style="display: block; font-weight: bold; margin-bottom: 5px;">キーワード (名前・システム・職業)</label>
            <input type="text" id="filter-keyword" placeholder="キーワードを入力" class="form-control" style="width: 100%;" autocomplete="off">
          </div>
        </div>
      </div>
      <p id="snapshot-characters-count" class="u-muted" style="font-size: 0.85rem; margin: 0 0 10px;">${escapeHtml(formatSnapshotListCount(allCharacters.length, allCharacters.length))}</p>
      <div class="character-grid" id="snapshot-characters-grid">${
        allCharacters.length > 0 ? renderCharacterCards(allCharacters) : "<p>データがありません</p>"
      }</div>
    `;

    const filterKeyword = document.getElementById("filter-keyword");
    if (filterKeyword) {
      filterKeyword.addEventListener("input", () => updateCharacterList(filterKeyword.value));
    }
  }

  async function initSessionsPage() {
    renderNav("sessions.html");
    const root = document.getElementById("snapshot-main");
    const id = getQueryParam("id");
    const [sessions, scenarios] = await Promise.all([loadData("sessions"), loadData("scenarios")]);
    if (id) {
      const row = sessions.find((s) => String(s.id) === String(id));
      if (!row) {
        root.innerHTML = "<p>セッション記録が見つかりません。</p>";
        return;
      }
      const recs = (row.records || [])
        .map(
          (r) =>
            `<li>${formatDateTime(r.start)} — ${escapeHtml(r.title || "（無題）")}</li>`
        )
        .join("");
      root.innerHTML = `
        <p><a href="sessions.html">← 一覧へ</a></p>
        <h1>${escapeHtml(row.title || "（無題）")}</h1>
        <p><strong>シナリオ:</strong> ${escapeHtml(scenarioTitleById(scenarios, row.scenario_id))}</p>
        <p><strong>参加キャラ:</strong> ${escapeHtml((row.character_names || []).join("、")) || "—"}</p>
        <h2>開催記録（終了分のみ）</h2>
        <ul>${recs || "<li>記録なし</li>"}</ul>
      `;
      return;
    }
    const cards = sessions
      .map(
        (s) => `
      <article class="sessions-card">
        <img class="scenarios-cover" src="img/scenario_default.png" alt="${escapeHtml(s.title)}" loading="lazy">
        <h2 class="scenarios-title"><a class="scenarios-link" href="sessions.html?id=${encodeURIComponent(s.id)}">${escapeHtml(s.title)}</a></h2>
        <div class="scenarios-meta">
          <div>${escapeHtml(scenarioTitleById(scenarios, s.scenario_id))}</div>
          <div>${escapeHtml((s.character_names || []).join("、"))}</div>
        </div>
      </article>`
      )
      .join("");
    root.innerHTML = `
      <h1>セッション記録</h1>
      <p class="u-muted">終了した卓のみ掲載しています（予定・進行中は含みません）。</p>
      <div class="sessions-grid">${cards || "<p>データがありません</p>"}</div>
    `;
  }

  async function initRecruitPage() {
    renderNav("recruit.html");
    const root = document.getElementById("snapshot-main");
    const recruitments = await loadData("recruit");
    const statusLabels = { open: "募集中", fulfilled: "満員", closed: "終了" };

    const cards = (Array.isArray(recruitments) ? recruitments : [])
      .map((r) => {
        const ownerRole = String(r.owner_role || "PL").toUpperCase();
        const gmWanted = ownerRole === "GM";
        const gmLine = r.gm_open ? "GM: 募集中" : "GM: 確定";
        const plLine = `PL: ${escapeHtml(r.pl_filled)} / ${escapeHtml(r.pl_need)}人`;
        const status = statusLabels[r.status] || r.status || "—";
        return `
        <article class="scenarios-card recruit-card ${gmWanted ? "gm-wanted" : ""}" style="border-left: 4px solid var(--primary-color); padding-left: 12px;">
          <img class="scenarios-cover" src="img/scenario_default.png" alt="" loading="lazy">
          <h2 class="scenarios-title">${escapeHtml(r.scenario_title || "未定")}</h2>
          <div class="scenarios-meta">
            <div><span class="recruit-role-badge">募集主: ${escapeHtml(ownerRole)}</span></div>
            <div>締切: ${formatDateTime(r.deadline)}</div>
            <div>${gmLine} ／ ${plLine}</div>
            <div>枠: ${escapeHtml(r.capacity_label || "—")} · ${escapeHtml(status)}</div>
          </div>
        </article>`;
      })
      .join("");

    root.innerHTML = `
      <h1>募集</h1>
      <p class="u-muted">応募操作はできません。状況の閲覧のみです。</p>
      <div class="scenarios-grid">${cards || "<p class='u-muted' style='text-align:center;padding:40px 0;'>現在、募集はありません。</p>"}</div>
    `;
  }

  async function initSchedulePage() {
    renderNav("schedule.html");
    const root = document.getElementById("snapshot-main");
    const schedule = await loadData("schedule");
    const rows = (Array.isArray(schedule) ? schedule : [])
      .map(
        (row) => `
      <tr>
        <td>${formatDateTime(row.start)}</td>
        <td>${escapeHtml(row.scenario_title || "（不明）")}</td>
      </tr>`
      )
      .join("");

    root.innerHTML = `
      <h1>セッションカレンダー</h1>
      <p class="u-muted">予定の一覧です（日時・シナリオ名のみ）。入力・比較機能はありません。</p>
      <div class="detail-panel" style="overflow-x: auto;">
        <table class="table" style="width: 100%; border-collapse: collapse;">
          <thead>
            <tr><th style="text-align:left;padding:8px;">日時</th><th style="text-align:left;padding:8px;">シナリオ</th></tr>
          </thead>
          <tbody>${rows || '<tr><td colspan="2">予定がありません</td></tr>'}</tbody>
        </table>
      </div>
    `;
  }

  async function initPlayersPage() {
    renderNav("players.html");
    const root = document.getElementById("snapshot-main");
    const players = await loadData("players");
    const cards = (Array.isArray(players) ? players : [])
      .map((p) => {
        const passed = (p.passed_scenarios || []).filter(Boolean);
        const list = passed.length
          ? `<ul>${passed.map((t) => `<li>${escapeHtml(t)}</li>`).join("")}</ul>`
          : "<p class=\"u-muted\">通過記録なし</p>";
        return `
        <article class="detail-panel" style="margin-bottom: 1rem;">
          <h2 style="margin-top:0;">${escapeHtml(p.name)}</h2>
          <h3 style="font-size: 1rem;">通過シナリオ</h3>
          ${list}
        </article>`;
      })
      .join("");

    root.innerHTML = `
      <h1>プレイヤー</h1>
      <p class="u-muted">名前と通過記録のみ掲載しています。</p>
      <div class="card-grid">${cards || "<p>データがありません</p>"}</div>
    `;
  }

  async function initImpressionsPage() {
    renderNav("impressions.html");
    const root = document.getElementById("snapshot-main");
    const [impressions, scenarios] = await Promise.all([loadData("impressions"), loadData("scenarios")]);
    const rows = impressions
      .map((imp) => {
        const body = imp.is_spoiler
          ? '<span class="u-muted">（ネタバレのため本文非公開）</span>'
          : renderMultiline(imp.body || "");
        return `
      <article class="detail-panel" style="margin-bottom: 1rem;">
        <header><strong>${escapeHtml(imp.author || "匿名")}</strong> · ${formatDateTime(imp.created_at)} · ${escapeHtml(scenarioTitleById(scenarios, imp.scenario_id))}</header>
        <div style="margin-top: 0.5rem;">${body}</div>
      </article>`;
      })
      .join("");
    root.innerHTML = `
      <h1>感想</h1>
      <p class="u-muted">ネタバレ指定の感想は本文を掲載していません。投稿はできません。</p>
      <div>${rows || "<p>データがありません</p>"}</div>
    `;
  }

  function initToolsPage() {
    renderNav("tools.html");
    const root = document.getElementById("snapshot-main");
    const tools = [
      { slug: "npc-token.html", title: "NPCコマ作成", desc: "ココフォリア用 JSON を端末内で作成します。" },
      { slug: "dice-table.html", title: "オリジナル表", desc: "/roll-table 形式のテキストを作成します。" },
      { slug: "ccfolia-log.html", title: "ココフォリアログ抽出", desc: "判定結果行の絞り込みなど。" },
      { slug: "room-zip.html", title: "部屋zip作成", desc: "ココフォリア部屋 ZIP の試作ツール。" },
      { slug: "map-maker.html", title: "マップ作成", desc: "方眼マップ画像（PNG）の作成。" }
    ];
    const cards = tools
      .map(
        (t) => `
      <a class="tools-card" href="${escapeHtml(MAIN_SITE_TOOLS + t.slug)}" target="_blank" rel="noopener noreferrer">
        <h2>${escapeHtml(t.title)}</h2>
        <p>${escapeHtml(t.desc)}</p>
      </a>`
      )
      .join("");

    root.innerHTML = `
      <header class="page-header">
        <h1>便利ツール</h1>
        <p class="u-muted">端末内で動く道具は本サイト（ログイン不要のもの）へリンクしています。セッションルーム連携ツールは含みません。</p>
      </header>
      <div class="tools-card-grid">${cards}</div>
    `;
  }

  function initDocsPage() {
    renderNav("docs.html");
    const root = document.getElementById("snapshot-main");
    root.innerHTML = `
      <main class="user-guide">
        <header class="page-header">
          <h1>使い方ガイド（公開コピー）</h1>
          <p class="u-muted">このページは読み取り専用の公開スナップショットです。Discordログイン・作成・編集・応募・コメント投稿は行えません。</p>
        </header>
        <section>
          <h2>閲覧できる内容</h2>
          <ul>
            <li><strong>Home</strong> — 直近予定と進行中セッションの概要</li>
            <li><strong>Characters / Sessions / Scenarios</strong> — 部の記録（画像は共通プレースホルダ）</li>
            <li><strong>Recruit / Schedule</strong> — 募集状況・予定一覧（応募・入力なし）</li>
            <li><strong>Players / Impressions</strong> — 通過記録・感想（ネタバレ本文は非公開）</li>
          </ul>
        </section>
        <section>
          <h2>お問い合わせ</h2>
          <p>不具合・削除依頼などは <a href="feedback.html">Feedback</a> から本サイトの窓口へどうぞ。</p>
        </section>
        <section>
          <h2>本サイトの詳しい使い方</h2>
          <p>部内メンバー向けの完全版は <a href="https://fctzs.daruji.workers.dev/docs.html" target="_blank" rel="noopener noreferrer">本サイトの使い方ガイド</a> を参照してください。</p>
        </section>
      </main>
    `;
  }

  function initFeedbackPage() {
    renderNav("feedback.html");
    const root = document.getElementById("snapshot-main");
    root.innerHTML = `
      <h1>バグ報告・要望・権利依頼</h1>
      <p>この公開コピーからはフォームを送信できません。本サイトの窓口をご利用ください（ログイン不要）。</p>
      <p><a class="btn-primary" href="${escapeHtml(MAIN_SITE_FEEDBACK)}" target="_blank" rel="noopener noreferrer">本サイトの Feedback を開く</a></p>
      <p class="u-muted">URL: <a href="${escapeHtml(MAIN_SITE_FEEDBACK)}">${escapeHtml(MAIN_SITE_FEEDBACK)}</a></p>
    `;
  }

  function initTermsPage() {
    renderNav("terms.html");
    const root = document.getElementById("snapshot-main");
    root.innerHTML = `
      <h1>利用規約</h1>
      <div class="detail-panel">
        <h2>このサイトについて</h2>
        <p>FCTZS TRPG部が、活動記録の一部を公開するために用意した<strong>読み取り専用</strong>のページです。非営利・非公式のファン活動であり、各ゲームシステム・作品の権利者とは関係ありません。</p>
        <h2>権利・削除依頼の窓口</h2>
        <p>権利侵害の申告、掲載内容の削除依頼、個人情報に関する問い合わせは、<a href="${escapeHtml(MAIN_SITE_FEEDBACK)}">本サイトの Feedback</a>（種別「権利・削除依頼」）からお送りください。ログインは不要です。</p>
        <h2>運営について</h2>
        <p>運営は個人が行っており、対応が遅れる場合があります。開発・運営には<strong>AIアシスタントが参加しています</strong>。フィードバックの内容は運営者とAIアシスタントが確認し、最終的な判断は運営者が行います。</p>
        <h2>プライバシーについて</h2>
        <p>この公開ページ自体は、閲覧者の個人情報を取得しません。</p>
        <h2>免責・変更</h2>
        <p>掲載内容の正確さや保存を保証するものではありません。この規約は予告なく変更する場合があります。</p>
      </div>
    `;
  }

  async function boot() {
    const page = document.body.dataset.page;
    try {
      if (page === "scenarios") await initScenariosPage();
      else if (page === "characters") await initCharactersPage();
      else if (page === "sessions") await initSessionsPage();
      else if (page === "recruit") await initRecruitPage();
      else if (page === "schedule") await initSchedulePage();
      else if (page === "players") await initPlayersPage();
      else if (page === "impressions") await initImpressionsPage();
      else if (page === "tools") initToolsPage();
      else if (page === "docs") initDocsPage();
      else if (page === "feedback") initFeedbackPage();
      else if (page === "terms") initTermsPage();
      else await initIndexPage();
    } catch (err) {
      const root = document.getElementById("snapshot-main");
      if (root) {
        root.innerHTML = `<p class="error">データの読み込みに失敗しました。先に <code>node scripts/build-public-snapshot.mjs</code> で JSON を生成するか、<code>data/*.json</code> が空配列であることを確認してください。</p><pre>${escapeHtml(err.message)}</pre>`;
      }
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();