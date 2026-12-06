// 年末人気投票。ナビ非掲載の /vote/ から操作する。
"use strict";

(() => {
  const VOTE_LIMIT = 3;
  const selectedCharacters = new Set();
  const selectedScenarios = new Set();
  let characters = [];
  let scenarios = [];
  let characterQuery = "";
  let scenarioQuery = "";

  function formatVoteDate(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return String(iso || "");
    return date.toLocaleString("ja-JP", {
      timeZone: "Asia/Tokyo",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
  }

  function setMsg(id, text, isError = false) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text || "";
    el.classList.toggle("vote-msg--error", Boolean(isError && text));
  }

  function optionMatches(item, query, fields) {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return true;
    return fields.some(field => String(item[field] || "").toLowerCase().includes(q));
  }

  function renderSelected(kind) {
    const isCharacter = kind === "character";
    const selected = isCharacter ? selectedCharacters : selectedScenarios;
    const source = isCharacter ? characters : scenarios;
    const wrap = document.getElementById(isCharacter ? "vote-character-selected" : "vote-scenario-selected");
    const countEl = document.getElementById(isCharacter ? "vote-character-count" : "vote-scenario-count");
    if (countEl) countEl.textContent = `${selected.size} / ${VOTE_LIMIT}`;
    if (!wrap) return;
    wrap.replaceChildren();
    selected.forEach(id => {
      const item = source.find(row => String(row.id) === id);
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "vote-chip";
      chip.textContent = `${item?.name || item?.title || id} ×`;
      chip.addEventListener("click", () => {
        selected.delete(id);
        renderSelected(kind);
        renderOptions(kind);
      });
      wrap.appendChild(chip);
    });
  }

  function renderOptions(kind) {
    const isCharacter = kind === "character";
    const selected = isCharacter ? selectedCharacters : selectedScenarios;
    const query = isCharacter ? characterQuery : scenarioQuery;
    const listEl = document.getElementById(isCharacter ? "vote-character-list" : "vote-scenario-list");
    if (!listEl) return;
    listEl.replaceChildren();
    if (!String(query || "").trim()) {
      const hint = document.createElement("p");
      hint.className = "u-muted";
      hint.textContent = isCharacter ? "名前を入力すると候補が出ます" : "タイトルを入力すると候補が出ます";
      listEl.appendChild(hint);
      return;
    }
    const rows = (isCharacter ? characters : scenarios).filter(item => (
      isCharacter
        ? optionMatches(item, query, ["name", "player_name"])
        : optionMatches(item, query, ["title"])
    ));
    rows.forEach(item => {
      const id = String(item.id);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `vote-option${selected.has(id) ? " is-selected" : ""}`;
      const img = document.createElement("img");
      img.alt = "";
      img.loading = "lazy";
      img.src = isCharacter
        ? Utils.getCharacterImagePath(item.id, item.image_url)
        : Utils.getScenarioCoverPath(item.id, item.image_url);
      const label = document.createElement("span");
      label.className = "vote-option-label";
      const title = document.createElement("strong");
      title.textContent = isCharacter ? (item.name || id) : (item.title || id);
      const sub = document.createElement("small");
      sub.textContent = isCharacter
        ? (item.player_name || item.players?.player_name || "")
        : (Utils.systemDisplayName(item.system) || "");
      label.append(title, sub);
      btn.append(img, label);
      btn.addEventListener("click", () => {
        if (selected.has(id)) selected.delete(id);
        else if (selected.size >= VOTE_LIMIT) {
          Utils.showToast(`${isCharacter ? "キャラクター" : "シナリオ"}は${VOTE_LIMIT}つまでです`, "error");
          return;
        } else selected.add(id);
        renderSelected(kind);
        renderOptions(kind);
      });
      listEl.appendChild(btn);
    });
  }

  function renderQuotes(items) {
    const list = document.getElementById("vote-quote-list");
    if (!list) return;
    list.replaceChildren();
    if (!items.length) {
      const empty = document.createElement("li");
      empty.className = "u-muted";
      empty.textContent = "まだ送ったセリフはありません";
      list.appendChild(empty);
      return;
    }
    items.forEach(item => {
      const li = document.createElement("li");
      const when = item.created_at ? new Date(item.created_at).toLocaleString("ja-JP") : "";
      const time = document.createElement("time");
      time.textContent = when;
      const body = document.createElement("div");
      body.textContent = item.body || "";
      li.append(time, body);
      list.appendChild(li);
    });
  }

  async function saveBallot() {
    if (selectedCharacters.size > VOTE_LIMIT || selectedScenarios.size > VOTE_LIMIT) {
      setMsg("vote-submit-msg", `キャラクターとシナリオはそれぞれ${VOTE_LIMIT}つまでです`, true);
      return;
    }
    if (selectedCharacters.size === 0 && selectedScenarios.size === 0) {
      setMsg("vote-submit-msg", "キャラクターかシナリオを1つ以上選んでください", true);
      return;
    }
    setMsg("vote-submit-msg", "保存しています…");
    try {
      await Utils.apiPost("vote", {
        character_ids: [...selectedCharacters],
        scenario_ids: [...selectedScenarios],
        npc_scenario: document.getElementById("vote-npc-scenario")?.value || "",
        npc_name: document.getElementById("vote-npc-name")?.value || ""
      });
      setMsg("vote-submit-msg", "投票を保存しました");
      Utils.showToast("投票を保存しました", "success");
    } catch (err) {
      setMsg("vote-submit-msg", err.message || "保存に失敗しました", true);
    }
  }

  async function submitQuote(event) {
    event.preventDefault();
    const textarea = document.getElementById("vote-quote-body");
    const body = String(textarea?.value || "").trim();
    if (!body) {
      setMsg("vote-quote-msg", "セリフを入力してください", true);
      return;
    }
    setMsg("vote-quote-msg", "送信しています…");
    try {
      await Utils.apiPost("vote/quotes", { body });
      if (textarea) textarea.value = "";
      setMsg("vote-quote-msg", "セリフを送りました");
      const me = await Utils.apiGet("vote/me");
      renderQuotes(Array.isArray(me?.quotes) ? me.quotes : []);
    } catch (err) {
      setMsg("vote-quote-msg", err.message || "送信に失敗しました", true);
    }
  }

  async function init() {
    Utils.initAuthAndHeader("common-nav", "../");
    const windowEl = document.getElementById("vote-window");
    const gateEl = document.getElementById("vote-gate");
    const mainEl = document.getElementById("vote-main");

    let status;
    try {
      status = await Utils.apiGet("vote");
    } catch (err) {
      if (windowEl) windowEl.textContent = "受付情報の取得に失敗しました";
      if (gateEl) gateEl.textContent = err.message || "読み込みに失敗しました";
      return;
    }

    if (windowEl) {
      windowEl.textContent = `受付期間: ${formatVoteDate(status.starts_at)} 〜 ${formatVoteDate(status.ends_at)}（日本時間）`;
    }

    const { session, player } = await Utils.getCurrentUserPlayerContext({ loadProfile: false });
    if (!session) {
      if (gateEl) {
        gateEl.innerHTML = `<p>投票とセリフ投稿には Discord ログインと名簿連携が必要です。右上からログインし、終わったらこのページ（<code>/vote/</code>）へ戻ってください。</p>`;
      }
      return;
    }
    if (!player) {
      if (gateEl) {
        gateEl.innerHTML = `<p>名簿連携が必要です。ホームの案内から自分のプレイヤー名を連携してから、このページへ戻ってください。</p>`;
      }
      return;
    }

    if (gateEl) gateEl.replaceChildren();
    if (mainEl) mainEl.hidden = false;

    try {
      const [characterRows, scenarioRows, me] = await Promise.all([
        Utils.apiGet("characters"),
        Utils.apiGetWithFallback("scenario_summary", "scenarios"),
        Utils.apiGet("vote/me")
      ]);
      characters = (Array.isArray(characterRows) ? characterRows : [])
        .map(row => ({
          ...row,
          player_name: row.player_name || row.players?.player_name || ""
        }))
        .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "ja"));
      scenarios = (Array.isArray(scenarioRows) ? scenarioRows : [])
        .slice()
        .sort((a, b) => String(a.title || "").localeCompare(String(b.title || ""), "ja"));

      (me?.ballot?.character_ids || []).forEach(id => selectedCharacters.add(String(id)));
      (me?.ballot?.scenario_ids || []).forEach(id => selectedScenarios.add(String(id)));
      const npcScenarioInput = document.getElementById("vote-npc-scenario");
      const npcNameInput = document.getElementById("vote-npc-name");
      if (npcScenarioInput) npcScenarioInput.value = me?.ballot?.npc_scenario || "";
      if (npcNameInput) npcNameInput.value = me?.ballot?.npc_name || "";
      renderSelected("character");
      renderSelected("scenario");
      renderOptions("character");
      renderOptions("scenario");
      renderQuotes(Array.isArray(me?.quotes) ? me.quotes : []);
    } catch (err) {
      if (gateEl) gateEl.textContent = `候補の取得に失敗しました: ${err.message || err}`;
      if (mainEl) mainEl.hidden = true;
    }

    document.getElementById("vote-character-q")?.addEventListener("input", event => {
      characterQuery = event.target.value;
      renderOptions("character");
    });
    document.getElementById("vote-scenario-q")?.addEventListener("input", event => {
      scenarioQuery = event.target.value;
      renderOptions("scenario");
    });
    document.getElementById("vote-submit-btn")?.addEventListener("click", () => {
      void saveBallot();
    });
    document.getElementById("vote-quote-form")?.addEventListener("submit", event => {
      void submitQuote(event);
    });
  }

  Utils.domReady(init);
})();
