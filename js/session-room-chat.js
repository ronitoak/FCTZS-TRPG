"use strict";

/**
 * セッションルームのチャット描画・投稿・パレット（Issue #9）。
 */
(() => {
  const CHAT_BODY_MAX = 2000;
  const OUTCOME_JA = Object.freeze({
    critical: "クリティカル",
    special: "スペシャル",
    hard: "ハード成功",
    success: "成功",
    failure: "失敗",
    fumble: "ファンブル"
  });

  function looksLikeDiceCommand(text) {
    const raw = String(text || "").trim();
    if (!raw) return false;
    const body = raw.split(/\s*【/)[0].trim();
    if (/^CC[BP]?\s*<=/i.test(body)) return true;
    if (/^\d*d\d/i.test(body)) return true;
    if (/^\{[^}]+\}/.test(body) && /d/i.test(body)) return true;
    if (/^\(/.test(body) && /d/i.test(body)) return true;
    return false;
  }

  function formatDiceResult(diceResult) {
    if (!diceResult || typeof diceResult !== "object") return "";
    if (diceResult.type === "coc_check") {
      const outcome = OUTCOME_JA[diceResult.outcome] || String(diceResult.outcome || "");
      const label = diceResult.label ? ` 【${diceResult.label}】` : "";
      return `1d100<=${diceResult.target}${label} ＞ ${diceResult.roll} ＞ ${outcome}`;
    }
    if (diceResult.type === "generic") {
      const parts = (Array.isArray(diceResult.terms) ? diceResult.terms : []).map((term, index) => {
        const sign = term.sign < 0 ? "-" : (index === 0 ? "" : "+");
        if (term.dice) {
          const rolls = Array.isArray(term.rolls) ? term.rolls.join(",") : "";
          return `${sign}${term.dice}${rolls ? `(${rolls})` : ""}`;
        }
        return `${sign}${term.const ?? term.value ?? 0}`;
      });
      const label = diceResult.label ? ` 【${diceResult.label}】` : "";
      return `${parts.join("") || "?"} = ${diceResult.total}${label}`;
    }
    try {
      return JSON.stringify(diceResult);
    } catch (_) {
      return String(diceResult);
    }
  }

  /**
   * ログ行の時刻。日付境界では M/D を添える（Issue #11）。
   */
  function formatMessageTime(iso, { showDate = false } = {}) {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    if (!showDate) return `${hh}:${mm}`;
    return `${date.getMonth() + 1}/${date.getDate()} ${hh}:${mm}`;
  }

  function messageDayKey(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
  }

  function timeHtml(message, { showTime = false, showDate = false } = {}) {
    if (!showTime) return "";
    const label = formatMessageTime(message?.created_at, { showDate });
    if (!label) return "";
    return `<time class="session-room-line-time" datetime="${Utils.escapeHtml(String(message.created_at || ""))}">${Utils.escapeHtml(label)}</time>`;
  }

  function renderMessageHtml(message, {
    isGm = false,
    myPlayerId = null,
    showTime = false,
    showDate = false
  } = {}) {
    const kind = String(message?.kind || "");
    const speaker = message?.speaker_label != null ? String(message.speaker_label) : "";
    const isNarration = !speaker || speaker === "地の文";
    const nameClass = isNarration || kind === "document" ? "is-gm" : "is-pl";
    const mine = myPlayerId && String(message?.sender_player_id || "") === String(myPlayerId);
    const stamp = timeHtml(message, { showTime, showDate });

    if (kind === "chat") {
      const body = Utils.renderMultilineText(message.body || "");
      return `<div class="session-room-line${mine ? " is-mine" : ""}" data-seq="${Utils.escapeHtml(String(message.seq))}">
        <div class="session-room-line-meta">
          <span class="session-room-line-name ${nameClass}">${Utils.escapeHtml(speaker || "地の文")}</span>
          ${stamp}
        </div>
        <div class="session-room-line-body">${body}</div>
      </div>`;
    }

    if (kind === "dice" || kind === "secret_dice") {
      const cmd = Utils.escapeHtml(message.dice_command || "");
      let resultHtml = "";
      if (kind === "secret_dice") {
        if (isGm && message.dice_result) {
          resultHtml = `<div class="session-room-line-dice">${Utils.escapeHtml(formatDiceResult(message.dice_result))}</div>`;
        } else {
          resultHtml = `<div class="session-room-line-secret">秘匿</div>`;
        }
      } else if (message.dice_result) {
        resultHtml = `<div class="session-room-line-dice">${Utils.escapeHtml(formatDiceResult(message.dice_result))}</div>`;
      }
      return `<div class="session-room-line${mine ? " is-mine" : ""}" data-seq="${Utils.escapeHtml(String(message.seq))}">
        <div class="session-room-line-meta">
          <span class="session-room-line-name ${nameClass}">${Utils.escapeHtml(speaker || "地の文")}</span>
          ${stamp}
        </div>
        <div class="session-room-line-cmd">${cmd}</div>
        ${resultHtml}
      </div>`;
    }

    if (kind === "document") {
      const title = Utils.escapeHtml(message.title || "資料");
      return `<button type="button" class="session-room-doc-card" data-message-id="${Utils.escapeHtml(String(message.id))}" data-seq="${Utils.escapeHtml(String(message.seq))}">
        <div class="session-room-line-meta">
          <span class="session-room-doc-badge">資料</span>
          <span class="session-room-doc-title">${title}</span>
          ${stamp}
        </div>
        <span class="session-room-doc-by">${Utils.escapeHtml(speaker || "")}</span>
      </button>`;
    }

    if (kind === "system") {
      // ログ閲覧専用の場面切替目印（進行中チャットには出さない）
      return `<div class="session-room-line is-system" data-seq="${Utils.escapeHtml(String(message.seq))}">
        <div class="session-room-line-system">${Utils.escapeHtml(message.body || "")}</div>
        ${stamp}
      </div>`;
    }

    return "";
  }

  /**
   * 連続行の日付境界を見て時刻 HTML 用の showDate を決める。
   */
  function renderMessagesHtml(messages, options = {}) {
    const list = Array.isArray(messages) ? messages : [];
    let prevDay = "";
    return list.map((msg) => {
      const day = messageDayKey(msg?.created_at);
      const showDate = Boolean(options.showTime) && day && day !== prevDay;
      if (day) prevDay = day;
      return renderMessageHtml(msg, { ...options, showDate });
    }).join("");
  }

  function mergeMessages(existing, incoming) {
    const map = new Map();
    for (const row of existing || []) {
      if (row?.id) map.set(String(row.id), row);
    }
    for (const row of incoming || []) {
      if (row?.id) map.set(String(row.id), row);
    }
    return [...map.values()].sort((a, b) => Number(a.seq) - Number(b.seq));
  }

  /**
   * CoC 系パレット行をシート側 generateCcfoliaData と同じ方針で組み立てる。
   * 正気度は常に CC<={SAN}（Issue #9 §6.4）。
   */
  function buildCocPaletteCommands(character, {
    skills = [],
    statusParams = [],
    attributes = []
  } = {}) {
    const system = String(character?.system || "");
    const isCoc6 = system === "CoC6" || system === "クトゥルフ神話TRPG(6版)";
    const isCoc7 = system === "CoC7" || system === "新クトゥルフ神話TRPG(7版)";
    if (!isCoc6 && !isCoc7) return [];

    const attrMap = new Map();
    for (const row of attributes || []) {
      if (row?.key != null) attrMap.set(String(row.key).toUpperCase(), Number(row.value_int));
    }
    const paramMap = new Map();
    for (const row of statusParams || []) {
      if (!row || String(row.kind) !== "param") continue;
      if (row.label != null) paramMap.set(String(row.label), Number(row.value));
    }
    const cocStat = (key) => {
      if (paramMap.has(key) && Number.isFinite(paramMap.get(key))) return paramMap.get(key);
      const fromAttr = attrMap.get(key);
      return Number.isFinite(fromAttr) ? fromAttr : 0;
    };

    const int = cocStat("INT");
    const pow = cocStat("POW");
    const edu = cocStat("EDU");
    const commands = [];
    commands.push(`CC<={SAN} 【正気度ロール】`);

    if (isCoc6) {
      commands.push(`CCB<=${int * 5} 【アイデア】`);
      commands.push(`CCB<=${pow * 5} 【幸運】`);
      commands.push(`CCB<=${edu * 5} 【知識】`);
      for (const s of skills || []) {
        const v = s.display_value ?? s.override_value ?? s.base_value;
        if (v != null && s.name) commands.push(`CCB<=${v} 【${s.name}】`);
      }
      ["STR", "CON", "POW", "DEX", "APP", "SIZ", "INT", "EDU"].forEach((k) => {
        commands.push(`CCB<={${k}}*5 【${k} × 5】`);
      });
    } else {
      commands.push(`CC<=${int} 【アイデア】`);
      const luck = [...(statusParams || [])].find((r) => String(r.label) === "幸運");
      if (luck && Number.isFinite(Number(luck.value))) {
        commands.push(`CC<={幸運} 【幸運】`);
      } else {
        commands.push(`CC<=${pow} 【幸運】`);
      }
      commands.push(`CC<=${edu} 【知識】`);
      for (const s of skills || []) {
        const v = s.display_value ?? s.override_value ?? s.base_value;
        if (v != null && s.name) commands.push(`CC<=${v} 【${s.name}】`);
      }
      ["STR", "CON", "POW", "DEX", "APP", "SIZ", "INT", "EDU"].forEach((k) => {
        commands.push(`CC<={${k}}　【${k}】`);
      });
    }

    commands.push(`1d3 【ダメージ判定】`);
    commands.push(`1d4 【ダメージ判定】`);
    commands.push(`1d6 【ダメージ判定】`);
    return commands;
  }

  async function loadPaletteCommands(characterId) {
    if (!characterId) return [];
    const [characters, skills, statusParams, attributes] = await Promise.all([
      Utils.apiGet(`characters?id=${encodeURIComponent(characterId)}`).catch(() => []),
      Utils.apiGet(`character_skill_list?character_id=${encodeURIComponent(characterId)}`).catch(() => []),
      Utils.apiGet(`character_status_params?character_id=${encodeURIComponent(characterId)}`).catch(() => []),
      Utils.apiGet(`character_attributes?character_id=${encodeURIComponent(characterId)}`).catch(() => [])
    ]);
    const character = Array.isArray(characters) ? characters[0] : characters;
    if (!character) return [];
    return buildCocPaletteCommands(character, {
      skills: Array.isArray(skills) ? skills : [],
      statusParams: Array.isArray(statusParams) ? statusParams : [],
      attributes: Array.isArray(attributes) ? attributes : []
    });
  }

  window.SessionRoomChat = Object.freeze({
    CHAT_BODY_MAX,
    looksLikeDiceCommand,
    formatDiceResult,
    formatMessageTime,
    messageDayKey,
    renderMessageHtml,
    renderMessagesHtml,
    mergeMessages,
    buildCocPaletteCommands,
    loadPaletteCommands
  });
})();
