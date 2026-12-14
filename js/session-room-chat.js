"use strict";

/**
 * セッションルームのチャット描画・投稿・パレット（Issue #9 / #31）。
 */
(function (global) {
  const CHAT_BODY_MAX = 2000;
  const DOCUMENT_TITLE_MAX = 100;
  const DOCUMENT_BODY_MAX = 20000;
  // Issue #8 表示ラベル表に合わせる（hard → 「ハード」）
  const OUTCOME_JA = Object.freeze({
    critical: "クリティカル",
    special: "スペシャル",
    hard: "ハード",
    success: "成功",
    failure: "失敗",
    fumble: "ファンブル"
  });

  /**
   * 資料投稿のクライアント側検証（Worker の assertDocumentPayload と同条件）。
   * 超過時は切り捨てずエラーにする。
   */
  function assertDocumentCompose(title, body) {
    const titleText = title != null ? String(title).trim() : "";
    const bodyText = body != null ? String(body) : "";
    if (!titleText) {
      return { ok: false, error: "タイトルを入力してください" };
    }
    if (titleText.length > DOCUMENT_TITLE_MAX) {
      return {
        ok: false,
        error: `タイトルは${DOCUMENT_TITLE_MAX}字以内にしてください（現在 ${titleText.length} 字）`
      };
    }
    if (!bodyText || bodyText.length < 1) {
      return { ok: false, error: "本文を入力してください" };
    }
    if (bodyText.length > DOCUMENT_BODY_MAX) {
      return {
        ok: false,
        error: `本文は${DOCUMENT_BODY_MAX.toLocaleString("ja-JP")}字以内にしてください（現在 ${bodyText.length.toLocaleString("ja-JP")} 字）`
      };
    }
    return { ok: true, title: titleText, body: bodyText };
  }

  function looksLikeDiceCommand(text) {
    const raw = String(text || "").trim();
    if (!raw) return false;
    const body = raw.split(/\s*【/)[0].trim();
    if (!body) return false;
    // ダイス記法。S 接頭辞付きもサーバーへ渡し、秘匿かどうかは公開範囲だけで決める。
    if (/^s?\d*d\d/i.test(body)) return true;
    if (/^\{[^}]+\}/.test(body) && /d/i.test(body)) return true;
    if (/^\(/.test(body) && /d/i.test(body)) return true;
    // BCDice の CoC コマンドと choice。受理しない CCB / CCP はサーバーが通常発言にする。
    if (/^s?choice\s*\[/i.test(body)) return true;
    if (/^s?cc(?:b|p)?\b/i.test(body)) return true;
    if (/^s?(?:cbrb?|resb?|far|bmr|bms|fcl|fcm|ph|ma)\b/i.test(body)) return true;
    if (/^s?c\(/i.test(body)) return true;
    return false;
  }

  /**
   * 保存ラベル全体が【】の1組で包まれているか。
   * 先頭の【が末尾の】まで閉じるときだけ true。
   * 保存側 worker/session-dice.cjs の isWholeLabelWrapped と同じ判定。
   */
  function isWholeDiceLabelWrapped(label) {
    const text = label != null ? String(label) : "";
    if (text.length < 2 || text[0] !== "【" || text[text.length - 1] !== "】") return false;
    let depth = 0;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === "【") {
        depth += 1;
      } else if (ch === "】") {
        depth -= 1;
        if (depth < 0) return false;
        if (depth === 0 && i !== text.length - 1) return false;
      }
    }
    return depth === 0;
  }

  /**
   * 表示用ラベル。保存本文を【】で1回だけ包む。
   * 過去行のように全体が既に【】なら、そのまま出して二重にしない。
   */
  function formatDiceLabel(label) {
    if (label == null || label === "") return "";
    const text = String(label);
    if (isWholeDiceLabelWrapped(text)) return ` ${text}`;
    return ` 【${text}】`;
  }

  /**
   * v2 は四フラグだけを色クラスにする。critical / fumble を success / failure より優先する。
   * v1（coc_check / generic）は色を付けない。
   */
  function diceResultToneClass(diceResult) {
    if (!diceResult || Number(diceResult.version) !== 2) return "";
    if (diceResult.critical === true) return " is-critical";
    if (diceResult.fumble === true) return " is-fumble";
    if (diceResult.success === true) return " is-success";
    if (diceResult.failure === true) return " is-failure";
    return "";
  }

  function formatDiceResult(diceResult) {
    if (!diceResult || typeof diceResult !== "object") return "";
    // v2 は BCDice の text をそのまま出す。thresholds のチップは出さない。
    if (Number(diceResult.version) === 2) {
      return diceResult.text != null ? String(diceResult.text) : "";
    }
    if (diceResult.type === "coc_check") {
      const outcome = OUTCOME_JA[diceResult.outcome] || String(diceResult.outcome || "");
      const label = formatDiceLabel(diceResult.label);
      return `1d100<=${diceResult.target}${label} ＞ ${diceResult.roll} ＞ ${outcome}`;
    }
    if (diceResult.type === "generic") {
      // #8 §8.2: term は { sign, dice: { count, sides, rolls } } または { sign, const }
      const parts = (Array.isArray(diceResult.terms) ? diceResult.terms : []).map((term, index) => {
        const sign = term.sign < 0 ? "-" : (index === 0 ? "" : "+");
        if (term.dice && typeof term.dice === "object") {
          const count = Number(term.dice.count) || 0;
          const sides = Number(term.dice.sides) || 0;
          const rolls = Array.isArray(term.dice.rolls) ? term.dice.rolls.join(",") : "";
          return `${sign}${count}d${sides}${rolls ? `(${rolls})` : ""}`;
        }
        const constVal = term.const ?? term.value ?? 0;
        return `${sign}${constVal}`;
      });
      const label = formatDiceLabel(diceResult.label);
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

  function pendingStampHtml(message) {
    if (!message?.optimistic_pending) return "";
    const kind = String(message.kind || "");
    const label = kind === "dice" || kind === "secret_dice" ? "送信した" : "送信中";
    return `<span class="session-room-line-pending">${label}</span>`;
  }

  function renderMessageHtml(message, {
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

    if (kind === "chat" || kind === "secret_chat") {
      // 本文が無い secret_chat は範囲外。話者と時刻は残し、本文の位置だけ「秘匿」。
      const hidden = kind === "secret_chat" && (message.body == null || String(message.body) === "");
      const bodyHtml = hidden
        ? `<div class="session-room-line-secret">秘匿</div>`
        : `<div class="session-room-line-body">${Utils.renderMultilineText(message.body || "")}</div>`;
      return `<div class="session-room-line${mine ? " is-mine" : ""}${message.optimistic_pending ? " is-pending" : ""}" data-seq="${Utils.escapeHtml(String(message.seq))}">
        <div class="session-room-line-meta">
          <span class="session-room-line-name ${nameClass}">${Utils.escapeHtml(speaker || "地の文")}</span>
          ${pendingStampHtml(message)}
          ${stamp}
        </div>
        ${bodyHtml}
      </div>`;
    }

    if (kind === "dice" || kind === "secret_dice") {
      const cmd = Utils.escapeHtml(message.dice_command || "");
      const pending = Boolean(message.optimistic_pending);
      let resultHtml = "";
      if (pending) {
        resultHtml = "";
      } else if (kind === "secret_dice") {
        // 結果の有無は API が可視ルールで決める。GM 以外（本人・開示先）にも出る。
        if (message.dice_result) {
          const tone = diceResultToneClass(message.dice_result);
          resultHtml = `<div class="session-room-line-dice${tone}">${Utils.escapeHtml(formatDiceResult(message.dice_result))}</div>`;
        } else {
          resultHtml = `<div class="session-room-line-secret">秘匿</div>`;
        }
      } else if (message.dice_result) {
        const tone = diceResultToneClass(message.dice_result);
        resultHtml = `<div class="session-room-line-dice${tone}">${Utils.escapeHtml(formatDiceResult(message.dice_result))}</div>`;
      }
      return `<div class="session-room-line${mine ? " is-mine" : ""}${pending ? " is-pending" : ""}" data-seq="${Utils.escapeHtml(String(message.seq))}">
        <div class="session-room-line-meta">
          <span class="session-room-line-name ${nameClass}">${Utils.escapeHtml(speaker || "地の文")}</span>
          ${pendingStampHtml(message)}
          ${stamp}
        </div>
        <div class="session-room-line-cmd">${cmd}</div>
        ${resultHtml}
      </div>`;
    }

    if (kind === "document") {
      const title = Utils.escapeHtml(message.title || "資料");
      const pending = Boolean(message.optimistic_pending);
      const disabled = pending ? " disabled" : "";
      return `<button type="button" class="session-room-doc-card${pending ? " is-pending" : ""}" data-message-id="${Utils.escapeHtml(String(message.id))}" data-seq="${Utils.escapeHtml(String(message.seq))}"${disabled}>
        <div class="session-room-line-meta">
          <span class="session-room-doc-badge">資料</span>
          <span class="session-room-doc-title">${title}</span>
          ${pendingStampHtml(message)}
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

  /**
   * 資料タブの行。チャットの資料カードと同じ HTML（展開は既存の .session-room-doc-card）。
   * 一覧では時刻を常に出す。本文は渡さない。
   */
  function renderDocumentIndexHtml(documents) {
    const list = Array.isArray(documents) ? documents : [];
    return list.map((row) => renderMessageHtml({
      id: row?.message_id,
      seq: row?.seq,
      kind: "document",
      title: row?.title,
      speaker_label: row?.speaker_label,
      created_at: row?.created_at
    }, { showTime: true, showDate: true })).join("");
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
   * 発言者セレクトの候補（Issue #31 M-3）。
   * PL: 自分のキャラ＋地の文のみ。GM: 地の文＋NPC＋卓の全キャラ。
   */
  function buildSpeakerOptions({
    isGm = false,
    myCharacterIds = [],
    charactersById = new Map()
  } = {}) {
    const options = [{ value: "narration", label: "地の文" }];
    if (isGm) {
      options.push({ value: "npc", label: "NPC名…" });
    }

    const pushChar = (id) => {
      const key = String(id);
      const c = charactersById.get(key) || charactersById.get(id);
      if (!c) return false;
      options.push({ value: `char:${key}`, label: c.name || key });
      return true;
    };

    if (isGm) {
      // GM: 自分のキャラを先に、続けて卓の全キャラ（代行発言）
      const preferred = (myCharacterIds && myCharacterIds.length)
        ? myCharacterIds
        : [...charactersById.keys()];
      const seen = new Set();
      for (const id of preferred) {
        if (seen.has(String(id))) continue;
        if (pushChar(id)) seen.add(String(id));
      }
      for (const id of charactersById.keys()) {
        if (seen.has(String(id))) continue;
        if (pushChar(id)) seen.add(String(id));
      }
    } else {
      // PL: 自分のキャラ＋地の文のみ（Issue #31 M-3）
      const seen = new Set();
      for (const id of myCharacterIds || []) {
        if (seen.has(String(id))) continue;
        if (pushChar(id)) seen.add(String(id));
      }
    }
    return options;
  }

  /**
   * ツールメニュー用（Issue #42）。
   * 卓の run_characters に載っているキャラだけを、キャラシート（別タブ）へのリンクにする。
   * 0件なら空配列（一覧自体を出さない）。渡された ID 以外（NPC 名、statuses にだけ残るキャラ）は含めない。
   * GM / PL では分岐しない。並びは引数の順（空と重複は除く）。
   */
  function listRunCharacterSheetLinks(characterIds, nameById) {
    const ids = Array.isArray(characterIds) ? characterIds : [];
    const seen = new Set();
    const links = [];
    for (const raw of ids) {
      if (raw == null) continue;
      const id = String(raw).trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      let row = null;
      if (nameById instanceof Map) row = nameById.get(id);
      else if (nameById && typeof nameById === "object") row = nameById[id];
      const name = typeof row === "string" ? row : row?.name;
      const label = name != null ? String(name).trim() : "";
      links.push({
        id,
        label: label || id,
        href: `../character/detail.html?id=${encodeURIComponent(id)}`,
        target: "_blank",
        rel: "noopener"
      });
    }
    return links;
  }

  function buildCocPaletteCommands(character, {
    skills = [],
    statusParams = [],
    attributes = []
  } = {}) {
    const palette = global.CcfoliaPalette;
    if (!palette) return [];
    return palette.buildCocPaletteCommandsFromRows({
      character,
      skills,
      statusParams,
      attributes
    });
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

  const api = Object.freeze({
    CHAT_BODY_MAX,
    DOCUMENT_TITLE_MAX,
    DOCUMENT_BODY_MAX,
    OUTCOME_JA,
    assertDocumentCompose,
    looksLikeDiceCommand,
    diceResultToneClass,
    formatDiceResult,
    formatMessageTime,
    messageDayKey,
    renderMessageHtml,
    renderMessagesHtml,
    renderDocumentIndexHtml,
    mergeMessages,
    buildSpeakerOptions,
    listRunCharacterSheetLinks,
    buildCocPaletteCommands,
    loadPaletteCommands
  });

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.SessionRoomChat = api;
})(typeof window !== "undefined" ? window : globalThis);
