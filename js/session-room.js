"use strict";

/**
 * セッションルーム画面本体（Issue #9）。
 * mode=log で終了後ログ閲覧（Issue #11）。
 */
(() => {
  const MOBILE_MQ = "(max-width: 767px)";
  const DEFAULT_LAYOUT = Object.freeze({
    x: null,
    y: null,
    width: 360,
    heightRatio: 0.78,
    minimized: false,
    anchor: "right"
  });

  const state = {
    runId: null,
    playerId: null,
    playerName: null,
    snapshot: null,
    charactersById: new Map(),
    playersById: new Map(),
    myCharacterIds: [],
    runCharacterIds: [],
    scenarioSystem: "",
    messages: [],
    documents: [],
    chatTab: "chat",
    unread: 0,
    writable: false,
    isGm: false,
    roomId: null,
    subscription: null,
    selectedSpeaker: null,
    npcName: "",
    imageInputSceneId: null,
    layout: { ...DEFAULT_LAYOUT },
    chatDragging: false,
    layoutSyncing: false,
    boardLayout: {
      x: null,
      y: null,
      width: 320,
      heightRatio: 0.62,
      open: false,
      anchor: "left"
    },
    boardDragging: false,
    boardLayoutSyncing: false,
    boardTitleTargetId: null,
    selectedPanelId: null,
    panelEditId: null,
    panelInteracting: false,
    panelAspect: new Map(),
    panelUnbinds: [],
    logMode: false,
    diceOnly: false,
    hasMore: false,
    audioLayout: {
      x: null,
      y: null,
      width: 320,
      heightRatio: 0.62,
      open: false,
      anchor: "right"
    },
    audioDragging: false,
    audioLayoutSyncing: false,
    audioEnabled: false,
    audioPrefs: { volume: 50, muted: false },
    seSyncReady: false,
    bgmSyncToken: "",
    bgmEl: null,
    seEl: null,
    gmScenes: [],
    realtimeLive: false,
    realtimeNeedsResync: false,
    resyncing: false,
    pendingBgmUi: null,
    seUiFlash: null,
    roomClosing: false
  };

  const AUDIO_ENABLED_KEY = "fctzs_session_room_audio_enabled_v1";
  const AUDIO_PREFS_KEY = "fctzs_session_room_audio_prefs_v1";
  const AUDIO_LAYOUT_KEY = "fctzs_session_room_audio_layout_v1";
  const AUDIO_VOLUME_DEFAULT = 50;

  function liveRoomHref() {
    return `./session-room.html?run_id=${encodeURIComponent(state.runId || "")}`;
  }

  /** 進行中（部屋 open かつ卓が未終了）はログを出さず部屋へ誘導する */
  function isSessionInProgress() {
    const roomStatus = String(state.snapshot?.room?.status || "");
    const runStatus = String(state.snapshot?.run?.status || "");
    return roomStatus === "open" && runStatus !== "done";
  }

  function logFetchKinds() {
    return state.diceOnly ? [...SessionRoomApi.DICE_FILTER_KINDS] : null;
  }

  function $(id) {
    return document.getElementById(id);
  }

  function isMobile() {
    return window.matchMedia(MOBILE_MQ).matches;
  }

  function loadLayout() {
    try {
      return StageFloat.loadChatFloatLayout(localStorage);
    } catch (_) {
      return { ...DEFAULT_LAYOUT };
    }
  }

  function saveLayout() {
    if (!Number.isFinite(state.layout.x) || !Number.isFinite(state.layout.y)) return;
    StageFloat.saveChatFloatLayout(localStorage, state.layout);
  }

  function loadBoardLayout() {
    try {
      if (typeof StageFloat.loadBoardFloatLayout !== "function") return state.boardLayout;
      return StageFloat.loadBoardFloatLayout(localStorage);
    } catch (_) {
      return state.boardLayout;
    }
  }

  function saveBoardLayout() {
    if (typeof StageFloat.saveBoardFloatLayout !== "function") return;
    StageFloat.saveBoardFloatLayout(localStorage, state.boardLayout);
  }

  function canEditBoard() {
    return Boolean(state.isGm && state.writable && !state.logMode);
  }

  function canEditPanels() {
    return Boolean(state.isGm && state.writable && !state.logMode);
  }

  /** CSS resize が書いた幅・高さを読む。枠線込みの offset を保存すると毎回数px太る。 */
  function readInlinePx(el, prop, fallback) {
    const n = parseFloat(el?.style?.[prop]);
    if (Number.isFinite(n) && n > 0) return n;
    return fallback;
  }

  function showGate(message, actionsHtml = "") {
    const gate = $("sr-gate");
    const app = $("sr-app");
    if (app) app.hidden = true;
    if (gate) gate.hidden = false;
    if ($("sr-gate-message")) $("sr-gate-message").textContent = message;
    if ($("sr-gate-actions")) $("sr-gate-actions").innerHTML = actionsHtml;
  }

  function showApp() {
    if ($("sr-gate")) $("sr-gate").hidden = true;
    if ($("sr-app")) $("sr-app").hidden = false;
  }

  function backHref() {
    return `../sessions/detail.html?id=${encodeURIComponent(state.runId || "")}`;
  }

  function applyHeader() {
    const run = state.snapshot?.run || {};
    const title = run.title || state.runId || "卓";
    const systemLabel = Utils.systemDisplayName(state.scenarioSystem) || state.scenarioSystem || "";
    const titleEl = $("sr-run-title");
    if (titleEl) {
      const text = systemLabel ? `卓名：${title}（${systemLabel}）` : `卓名：${title}`;
      titleEl.textContent = text;
      titleEl.title = text;
    }
    const back = $("sr-back");
    if (back) back.href = backHref();

    const badge = $("sr-status-badge");
    if (badge) {
      const showDone = state.logMode || String(run.status) === "done"
        || String(state.snapshot?.room?.status) === "closed";
      badge.hidden = !showDone;
      badge.textContent = "終了";
    }

    const scenesBtn = $("sr-scenes-btn");
    if (scenesBtn) scenesBtn.hidden = state.logMode || !state.isGm;

    const settingsWrap = $("sr-settings-wrap");
    if (settingsWrap) settingsWrap.hidden = state.logMode || !(state.isGm && state.writable);

    renderToolCharacterLinks();
  }

  /** run_characters の全キャラ。0件ならリンクを置かず、一覧自体を出さない。 */
  function renderToolCharacterLinks() {
    const menu = $("sr-tools-menu");
    if (!menu) return;
    menu.querySelectorAll("[data-sr-tool-char]").forEach((node) => node.remove());
    const links = SessionRoomChat.listRunCharacterSheetLinks(
      state.runCharacterIds,
      state.charactersById
    );
    if (!links.length) return;
    for (const link of links) {
      const anchor = document.createElement("a");
      anchor.dataset.srToolChar = link.id;
      anchor.href = link.href;
      anchor.target = link.target;
      anchor.rel = link.rel;
      anchor.textContent = link.label;
      menu.appendChild(anchor);
    }
  }

  function resolveActiveCharacterId() {
    if (state.selectedSpeaker && state.selectedSpeaker.startsWith("char:")) {
      return state.selectedSpeaker.slice(5);
    }
    return state.myCharacterIds[0] || null;
  }

  function currentScene() {
    return state.snapshot?.current_scene || null;
  }

  function applySceneBackground() {
    const scene = currentScene();
    const sceneEl = $("sr-scene");
    const nameEl = $("sr-scene-name");
    const errEl = $("sr-scene-error");
    if (!sceneEl) return;

    if (state.isGm && nameEl) {
      nameEl.hidden = false;
      nameEl.textContent = scene?.name || "（シーンなし）";
    } else if (nameEl) {
      nameEl.hidden = true;
      nameEl.textContent = "";
    }

    const url = scene?.image_url || null;
    if (!url) {
      sceneEl.style.backgroundImage = "";
      if (errEl) errEl.hidden = true;
      return;
    }

    const img = new Image();
    img.onload = () => {
      sceneEl.style.backgroundImage = `url("${url.replace(/"/g, '\\"')}")`;
      if (errEl) errEl.hidden = true;
    };
    img.onerror = () => {
      sceneEl.style.backgroundImage = "";
      if (errEl) errEl.hidden = false;
    };
    img.src = url;
  }

  function groupStatusesByCharacter() {
    const map = new Map();
    for (const row of state.snapshot?.statuses || []) {
      const cid = row?.character_id != null ? String(row.character_id) : "";
      if (!cid) continue;
      if (!map.has(cid)) map.set(cid, []);
      map.get(cid).push(row);
    }
    for (const rows of map.values()) {
      rows.sort((a, b) => Number(a.sort_order) - Number(b.sort_order) || String(a.label).localeCompare(String(b.label), "ja"));
    }
    return map;
  }

  function formatStatusSummary(rows) {
    return (rows || []).map((row) => {
      const label = Utils.escapeHtml(row.label);
      if (row.max_value == null) {
        return `${label} <b>${Utils.escapeHtml(String(row.value))}</b>`;
      }
      return `${label} <b>${Utils.escapeHtml(String(row.value))}/${Utils.escapeHtml(String(row.max_value))}</b>`;
    }).join("　");
  }

  function canEditCharacter(characterId) {
    if (!state.writable) return false;
    if (state.isGm) return true;
    return state.myCharacterIds.includes(String(characterId));
  }

  function renderCast() {
    const cast = $("sr-cast");
    if (!cast) return;
    const byChar = groupStatusesByCharacter();
    const ids = [...byChar.keys()];
    const mine = ids.filter((id) => state.myCharacterIds.includes(id));
    const others = ids.filter((id) => !state.myCharacterIds.includes(id));
    const ordered = [...others, ...mine];

    if (ordered.length === 0) {
      cast.innerHTML = "";
      return;
    }

    cast.innerHTML = ordered.map((cid) => {
      const character = state.charactersById.get(cid);
      const name = character?.name || "？";
      const initial = Array.from(name)[0] || "?";
      const image = Utils.getCharacterImagePath(cid, character?.image_url);
      const isSelf = state.myCharacterIds.includes(cid);
      const summary = formatStatusSummary(byChar.get(cid));
      return `<button type="button" class="session-room-cast-member${isSelf ? " is-self" : ""}" data-character-id="${Utils.escapeHtml(cid)}" title="${Utils.escapeHtml(name)}">
        <span class="session-room-cast-icon" style="background-image:url('${Utils.escapeHtml(image)}')">${character?.image_url ? "" : Utils.escapeHtml(initial)}</span>
        <span class="session-room-cast-status">${summary}</span>
      </button>`;
    }).join("");
  }

  function openStatusModal(characterId) {
    const byChar = groupStatusesByCharacter();
    const rows = byChar.get(String(characterId)) || [];
    const character = state.charactersById.get(String(characterId));
    const editable = canEditCharacter(characterId);
    $("sr-status-title").textContent = `${character?.name || "キャラ"}のステータス`;
    $("sr-status-rows").innerHTML = rows.map((row) => {
      const maxPart = row.max_value == null ? "" : ` / ${Utils.escapeHtml(String(row.max_value))}`;
      if (!editable) {
        return `<div class="session-room-status-row"><span>${Utils.escapeHtml(row.label)}</span><span>${Utils.escapeHtml(String(row.value))}${maxPart}</span></div>`;
      }
      return `<div class="session-room-status-row" data-label="${Utils.escapeHtml(row.label)}">
        <span>${Utils.escapeHtml(row.label)}</span>
        <span class="session-room-status-controls">
          <button type="button" class="session-room-status-btn" data-delta="-1" aria-label="減らす">−</button>
          <input type="number" class="session-room-status-input" value="${Utils.escapeHtml(String(row.value))}">
          <span>${maxPart}</span>
          <button type="button" class="session-room-status-btn" data-delta="1" aria-label="増やす">＋</button>
        </span>
      </div>`;
    }).join("") || `<p class="u-muted">ステータスがありません</p>`;

    const note = $("sr-status-permission-note");
    if (note) {
      if (editable) {
        note.hidden = true;
        note.textContent = "";
      } else {
        note.hidden = false;
        note.textContent = state.isGm
          ? "このキャラのステータスは操作できません"
          : "GM のみ操作できます（自分のキャラ以外）";
      }
    }

    const modal = $("sr-status-modal");
    modal.dataset.characterId = String(characterId);
    modal.showModal();
  }

  async function sendStatusValue(characterId, label, value) {
    const list = state.snapshot?.statuses || [];
    const previous = SessionOptimistic.findStatus(list, characterId, label);
    const prevValue = previous ? previous.value : null;
    state.snapshot.statuses = SessionOptimistic.patchStatusValue(list, characterId, label, value);
    renderCast();
    const input = document.querySelector(
      `#sr-status-rows .session-room-status-row[data-label="${CSS.escape(label)}"] .session-room-status-input`
    );
    if (input) input.value = String(value);
    try {
      const res = await SessionRoomApi.patchStatus(state.roomId, characterId, label, value);
      if (res?.status) {
        state.snapshot.statuses = SessionRealtime.applyStatusRow(state.snapshot.statuses, res.status);
        renderCast();
        const confirmed = document.querySelector(
          `#sr-status-rows .session-room-status-row[data-label="${CSS.escape(label)}"] .session-room-status-input`
        );
        if (confirmed) confirmed.value = String(res.status.value);
      }
    } catch (err) {
      console.error(err);
      Utils.showToast("ステータスの更新に失敗しました", "error");
      if (previous) {
        state.snapshot.statuses = SessionRealtime.applyStatusRow(state.snapshot.statuses, previous);
      } else {
        state.snapshot.statuses = SessionOptimistic.patchStatusValue(
          state.snapshot.statuses || [],
          characterId,
          label,
          prevValue != null ? prevValue : 0
        );
      }
      renderCast();
      if (input) input.value = String(previous ? previous.value : prevValue);
    }
  }

  function applyWritableUi() {
    const closed = state.logMode || !state.writable;
    document.body.classList.toggle("session-room-readonly", closed);
    document.body.classList.toggle("session-room-log-mode", Boolean(state.logMode));
    if ($("sr-chat-input-row")) $("sr-chat-input-row").hidden = closed;
    if ($("sr-palette")) $("sr-palette").hidden = closed || !$("sr-palette").dataset.hasItems;
    if ($("sr-closed-note")) {
      $("sr-closed-note").hidden = !closed;
      $("sr-closed-note").textContent = state.logMode
        ? "ログ閲覧（読み取り専用）"
        : "この部屋は終了済みです（読み取り専用）";
    }
    if ($("sr-settings-wrap")) $("sr-settings-wrap").hidden = state.logMode || !(state.isGm && state.writable);
    if ($("sr-scenes-create")) $("sr-scenes-create").hidden = closed || !state.isGm;
    if ($("sr-log-filter-wrap")) $("sr-log-filter-wrap").hidden = !state.logMode;
    if ($("sr-load-older")) $("sr-load-older").hidden = state.logMode || state.messages.length === 0;
    if ($("sr-load-more")) $("sr-load-more").hidden = !(state.logMode && state.hasMore);
    const compose = $("sr-board-compose");
    if (compose) compose.hidden = !canEditBoard();
    const bannerEnd = $("sr-spotlight-end");
    if (bannerEnd) bannerEnd.hidden = !canEditBoard();
    const addPanel = $("sr-panel-add");
    if (addPanel) addPanel.hidden = !canEditPanels();
    renderPanels();
    syncRoomAudio();
  }

  function renderChatLog({ stickToBottom = true, stickToTop = false } = {}) {
    const log = $("sr-chat-log");
    if (!log) return;
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    if (!state.messages.length) {
      log.innerHTML = `<p class="session-room-empty-log">まだ発言がありません</p>`;
    } else {
      log.innerHTML = SessionRoomChat.renderMessagesHtml(state.messages, {
        isGm: state.isGm,
        myPlayerId: state.playerId,
        showTime: Boolean(state.logMode)
      });
    }
    const loadOlder = $("sr-load-older");
    if (loadOlder) {
      loadOlder.hidden = state.logMode || state.messages.length === 0;
    }
    const loadMore = $("sr-load-more");
    if (loadMore) {
      loadMore.hidden = !(state.logMode && state.hasMore);
    }
    if (stickToTop) {
      log.scrollTop = 0;
    } else if (stickToBottom || nearBottom) {
      log.scrollTop = log.scrollHeight;
    }
  }

  function updateDocumentsTabCount() {
    const btn = $("sr-tab-docs");
    if (!btn) return;
    btn.textContent = `資料 (${state.documents.length})`;
  }

  function renderDocumentsList() {
    updateDocumentsTabCount();
    const list = $("sr-docs-list");
    if (!list) return;
    if (!state.documents.length) {
      list.innerHTML = `<p class="session-room-empty-log">資料はまだありません</p>`;
      return;
    }
    list.innerHTML = SessionRoomChat.renderDocumentIndexHtml(state.documents);
  }

  function applyChatTab() {
    const showDocs = state.chatTab === "docs";
    const chatBtn = $("sr-tab-chat");
    const docsBtn = $("sr-tab-docs");
    const chatPanel = $("sr-chat-panel");
    const docsPanel = $("sr-docs-panel");
    if (chatPanel) chatPanel.hidden = showDocs;
    if (docsPanel) docsPanel.hidden = !showDocs;
    if (chatBtn) {
      chatBtn.classList.toggle("is-active", !showDocs);
      chatBtn.setAttribute("aria-selected", showDocs ? "false" : "true");
    }
    if (docsBtn) {
      docsBtn.classList.toggle("is-active", showDocs);
      docsBtn.setAttribute("aria-selected", showDocs ? "true" : "false");
    }
  }

  async function loadDocuments() {
    if (!state.roomId) return;
    try {
      const rows = await SessionRoomApi.listDocuments(state.roomId);
      const list = Array.isArray(rows) ? rows.slice() : [];
      list.sort((a, b) => Number(b.seq) - Number(a.seq));
      state.documents = list;
      renderDocumentsList();
    } catch (err) {
      console.warn("document list failed", err);
    }
  }

  function applyChatLayout() {
    const chat = $("sr-chat");
    if (!chat) return;
    chat.classList.toggle("is-minimized", Boolean(state.layout.minimized));
    const minBtn = $("sr-chat-minimize");
    if (minBtn) minBtn.textContent = state.layout.minimized ? "展開" : "最小化";

    if (isMobile()) {
      chat.style.left = "";
      chat.style.top = "";
      chat.style.right = "";
      chat.style.bottom = "";
      chat.style.width = "";
      chat.style.height = "";
      return;
    }

    const main = document.querySelector(".session-room-main");
    const stageW = main ? main.clientWidth : 0;
    const stageH = main ? main.clientHeight : 0;
    if (!main || stageW <= 0 || stageH <= 0) return;

    chat.style.width = `${state.layout.width}px`;
    chat.style.right = "auto";
    chat.style.bottom = "auto";
    let height = Math.round(stageH * state.layout.heightRatio);
    const minH = Math.round(stageH * 0.4);
    const maxH = stageH - 8;
    height = Math.min(maxH, Math.max(minH, height));
    if (height < 0) height = 0;
    if (!state.layout.minimized) chat.style.height = `${height}px`;
    else chat.style.height = "";

    const placed = StageFloat.resolveChatFloatPosition(
      state.layout,
      { width: stageW, height: stageH },
      { width: chat.offsetWidth, height: chat.offsetHeight }
    );
    state.layout.x = placed.x;
    state.layout.y = placed.y;
    state.layout.anchor = null;
    chat.style.left = `${placed.x}px`;
    chat.style.top = `${placed.y}px`;
    saveLayout();
  }

  function applyBoardLayout() {
    const board = $("sr-board");
    if (!board) return;
    const open = Boolean(state.boardLayout.open);
    board.hidden = !open;
    const toggle = $("sr-board-btn");
    if (toggle) toggle.setAttribute("aria-expanded", open ? "true" : "false");
    if (!open) return;

    if (isMobile()) {
      board.style.left = "";
      board.style.top = "";
      board.style.right = "";
      board.style.bottom = "";
      board.style.width = "";
      board.style.height = "";
      return;
    }

    const main = document.querySelector(".session-room-main");
    const stageW = main ? main.clientWidth : 0;
    const stageH = main ? main.clientHeight : 0;
    if (!main || stageW <= 0 || stageH <= 0) return;

    board.style.width = `${state.boardLayout.width}px`;
    board.style.right = "auto";
    board.style.bottom = "auto";
    let height = Math.round(stageH * state.boardLayout.heightRatio);
    const minH = Math.round(stageH * 0.35);
    const maxH = stageH - 8;
    height = Math.min(maxH, Math.max(minH, height));
    if (height < 0) height = 0;
    board.style.height = `${height}px`;

    const placed = StageFloat.resolveChatFloatPosition(
      state.boardLayout,
      { width: stageW, height: stageH },
      { width: board.offsetWidth, height: board.offsetHeight }
    );
    state.boardLayout.x = placed.x;
    state.boardLayout.y = placed.y;
    state.boardLayout.anchor = null;
    board.style.left = `${placed.x}px`;
    board.style.top = `${placed.y}px`;
    saveBoardLayout();
  }

  function rememberBoardPosition(pos) {
    const same = state.boardLayout.x === pos.x && state.boardLayout.y === pos.y && state.boardLayout.anchor == null;
    state.boardLayout.x = pos.x;
    state.boardLayout.y = pos.y;
    state.boardLayout.anchor = null;
    const board = $("sr-board");
    if (!board || same) return;
    board.style.left = `${pos.x}px`;
    board.style.top = `${pos.y}px`;
    board.style.right = "auto";
    board.style.bottom = "auto";
  }

  function setBoardOpen(open) {
    state.boardLayout.open = Boolean(open);
    saveBoardLayout();
    applyBoardLayout();
    if (open) renderBoard();
  }

  function boardImages() {
    return Array.isArray(state.snapshot?.board_images) ? state.snapshot.board_images : [];
  }

  function renderBoard() {
    const list = $("sr-board-list");
    if (!list) return;
    const compose = $("sr-board-compose");
    if (compose) compose.hidden = !canEditBoard();
    const images = boardImages();
    if (!images.length) {
      list.innerHTML = `<p class="session-room-board-empty">まだ画像がありません</p>`;
      return;
    }
    const editable = canEditBoard();
    list.innerHTML = images.map((image) => {
      const id = Utils.escapeHtml(image.id);
      const title = image.title ? Utils.escapeHtml(image.title) : "無題";
      const src = Utils.sanitizeUrlForAttr(image.image_url || "");
      const actions = editable
        ? `<div class="session-room-board-card-actions">
            <button type="button" data-board-rename="${id}">タイトル変更</button>
            <button type="button" data-board-delete="${id}">削除</button>
            <button type="button" data-board-spot="${id}">スポット表示</button>
          </div>`
        : "";
      return `<article class="session-room-board-card">
        <button type="button" class="session-room-board-open" data-board-open="${id}">
          ${src ? `<img src="${src}" alt="${title}">` : ""}
          <span class="session-room-board-card-title">${title}</span>
        </button>
        ${actions}
      </article>`;
    }).join("");
  }

  function openBoardImage(boardImageId) {
    const image = boardImages().find((row) => String(row.id) === String(boardImageId));
    if (!image) return;
    const title = $("sr-board-viewer-title");
    const img = $("sr-board-viewer-image");
    if (title) title.textContent = image.title || "無題";
    if (img) {
      img.src = Utils.sanitizeUrlForAttr(image.image_url || "");
      img.alt = image.title || "掲示画像";
    }
    $("sr-board-viewer")?.showModal();
  }

  function spotlightStorageKey() {
    return `fctzs_session_room_spotlight_dismissed_v1:${state.roomId || ""}`;
  }

  function readDismissedSpotlightId() {
    try {
      return localStorage.getItem(spotlightStorageKey()) || "";
    } catch (_) {
      return "";
    }
  }

  function dismissSpotlightLocally() {
    const current = state.logMode ? null : state.snapshot?.spotlight;
    if (current?.id) {
      try {
        localStorage.setItem(spotlightStorageKey(), String(current.id));
      } catch (_) { /* 保存できない環境ではこの表示だけ閉じる */ }
    }
    const modal = $("sr-spotlight-modal");
    if (modal?.open) modal.close();
  }

  function syncSpotlight() {
    const modal = $("sr-spotlight-modal");
    const banner = $("sr-spotlight-banner");
    const spotlight = state.logMode ? null : (state.snapshot?.spotlight || null);
    if (banner) banner.hidden = !(spotlight && state.isGm && !state.logMode);
    if (!modal) return;
    if (!spotlight) {
      if (modal.open) modal.close();
      return;
    }
    if (readDismissedSpotlightId() === String(spotlight.id)) {
      if (modal.open) modal.close();
      return;
    }
    const title = $("sr-spotlight-title");
    const img = $("sr-spotlight-image");
    if (title) title.textContent = spotlight.title || "スポット表示";
    if (img) {
      img.src = Utils.sanitizeUrlForAttr(spotlight.image_url || "");
      img.alt = spotlight.title || "スポット画像";
    }
    if (!modal.open && typeof modal.showModal === "function") modal.showModal();
  }

  async function refreshBoardAndSpotlight() {
    const snap = await SessionRoomApi.getRoom(state.runId, { limit: 1 });
    if (!state.snapshot || !snap) return;
    state.snapshot.board_images = Array.isArray(snap.board_images) ? snap.board_images : [];
    state.snapshot.spotlight = snap.spotlight || null;
    renderBoard();
    syncSpotlight();
  }

  function boardErrorMessage(err, fallback) {
    const parsed = SessionRoomApi.parseApiError(err);
    const text = `${parsed.error || ""} ${parsed.detail || ""} ${err?.bodyText || ""}`;
    if (text.includes("Board image limit reached")) return "掲示は30件までです";
    if (text.includes("Room is read-only") || parsed.status === 409) return "終了した部屋では変更できません";
    if (parsed.status === 403) return "GM だけが変更できます";
    return fallback;
  }

  function canEditAudio() {
    return Boolean(state.isGm && state.writable && !state.logMode);
  }

  function clampAudioVolume(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n)) return AUDIO_VOLUME_DEFAULT;
    return Math.min(100, Math.max(0, Math.round(n)));
  }

  function readAudioEnabled() {
    try {
      return localStorage.getItem(AUDIO_ENABLED_KEY) === "1";
    } catch (_) {
      return false;
    }
  }

  function writeAudioEnabled(enabled) {
    state.audioEnabled = Boolean(enabled);
    try {
      localStorage.setItem(AUDIO_ENABLED_KEY, state.audioEnabled ? "1" : "0");
    } catch (_) { /* 保持できない環境ではこの表示だけ */ }
  }

  function readAudioPrefs() {
    try {
      const parsed = JSON.parse(localStorage.getItem(AUDIO_PREFS_KEY) || "");
      return {
        volume: clampAudioVolume(parsed?.volume),
        muted: Boolean(parsed?.muted)
      };
    } catch (_) {
      return { volume: AUDIO_VOLUME_DEFAULT, muted: false };
    }
  }

  function writeAudioPrefs(prefs) {
    state.audioPrefs = {
      volume: clampAudioVolume(prefs?.volume),
      muted: Boolean(prefs?.muted)
    };
    try {
      localStorage.setItem(AUDIO_PREFS_KEY, JSON.stringify(state.audioPrefs));
    } catch (_) { /* 音量は画面内だけ */ }
  }

  function seHeardKey() {
    return `fctzs_session_room_se_heard_v1:${state.roomId || ""}`;
  }

  function readHeardSeId() {
    try {
      return localStorage.getItem(seHeardKey()) || "";
    } catch (_) {
      return "";
    }
  }

  function writeHeardSeId(id) {
    if (!id) return;
    try {
      localStorage.setItem(seHeardKey(), String(id));
    } catch (_) { /* このタブの中だけ鳴り止め */ }
  }

  function loadAudioLayout() {
    const fallback = {
      x: null,
      y: null,
      width: 320,
      heightRatio: 0.62,
      open: false,
      anchor: "right"
    };
    try {
      const parsed = JSON.parse(localStorage.getItem(AUDIO_LAYOUT_KEY) || "");
      if (!parsed || typeof parsed !== "object") return fallback;
      return {
        x: Number.isFinite(Number(parsed.x)) ? Number(parsed.x) : null,
        y: Number.isFinite(Number(parsed.y)) ? Number(parsed.y) : null,
        width: Math.min(720, Math.max(260, Number(parsed.width) || 320)),
        heightRatio: Math.min(0.95, Math.max(0.35, Number(parsed.heightRatio) || 0.62)),
        open: Boolean(parsed.open),
        anchor: parsed.anchor === "left" ? "left" : "right"
      };
    } catch (_) {
      return fallback;
    }
  }

  function saveAudioLayout() {
    try {
      const layout = state.audioLayout || {};
      const stored = {
        width: layout.width,
        heightRatio: layout.heightRatio,
        open: Boolean(layout.open),
        anchor: layout.anchor || "right"
      };
      if (Number.isFinite(layout.x)) stored.x = layout.x;
      if (Number.isFinite(layout.y)) stored.y = layout.y;
      localStorage.setItem(AUDIO_LAYOUT_KEY, JSON.stringify(stored));
    } catch (_) { /* 位置は捨ててよい */ }
  }

  function roomAudio() {
    return state.logMode ? null : (state.snapshot?.audio || null);
  }

  function effectiveBgmUi() {
    if (state.pendingBgmUi) return state.pendingBgmUi;
    return roomAudio()?.bgm || {};
  }

  function audioTrackTitle(title) {
    const text = title != null ? String(title).trim() : "";
    return text || "（無題）";
  }

  function ensureAudioElements() {
    if (!state.bgmEl && typeof Audio === "function") {
      state.bgmEl = new Audio();
      state.bgmEl.loop = true;
      state.bgmEl.preload = "auto";
    }
    if (!state.seEl && typeof Audio === "function") {
      state.seEl = new Audio();
      state.seEl.loop = false;
      state.seEl.preload = "auto";
    }
    return { bgm: state.bgmEl, se: state.seEl };
  }

  function effectiveAudioVolume() {
    if (state.audioPrefs.muted) return 0;
    return clampAudioVolume(state.audioPrefs.volume) / 100;
  }

  function applyAudioElementVolume() {
    const volume = effectiveAudioVolume();
    if (state.bgmEl) state.bgmEl.volume = volume;
    if (state.seEl) state.seEl.volume = volume;
  }

  function stopAudioOutput() {
    if (state.bgmEl) {
      state.bgmEl.pause();
    }
    if (state.seEl) {
      state.seEl.pause();
    }
    state.bgmSyncToken = "";
  }

  /** started_at と base から現在位置。ファイル長があるときだけループで折る。 */
  function clientPlaybackPosition(bgm, nowMs, durationSec) {
    const baseRaw = Number(bgm?.base_position_sec);
    const base = Number.isFinite(baseRaw) && baseRaw > 0 ? baseRaw : 0;
    let pos = base;
    if (bgm?.playing && bgm.started_at) {
      const started = Date.parse(bgm.started_at);
      if (Number.isFinite(started)) pos += Math.max(0, (Number(nowMs) - started) / 1000);
    }
    const duration = Number(durationSec);
    if (Number.isFinite(duration) && duration > 0) return pos % duration;
    return pos;
  }

  function renderAudioChrome() {
    const bar = $("sr-audio-bar");
    if (bar) bar.hidden = Boolean(state.logMode);
    const bgm = effectiveBgmUi();
    const now = $("sr-audio-now");
    const showTitle = Boolean(bgm?.playing) || Boolean(state.seUiFlash);
    if (now) {
      now.hidden = !showTitle;
      if (state.seUiFlash) {
        now.textContent = "鳴らした";
      } else {
        now.textContent = showTitle ? audioTrackTitle(bgm.title) : "";
      }
    }
    const enable = $("sr-audio-enable");
    if (enable) enable.hidden = state.logMode || state.audioEnabled;
    const volume = $("sr-audio-volume");
    if (volume && document.activeElement !== volume) {
      volume.value = String(clampAudioVolume(state.audioPrefs.volume));
    }
    const mute = $("sr-audio-mute");
    if (mute) {
      const muted = Boolean(state.audioPrefs.muted);
      mute.setAttribute("aria-pressed", muted ? "true" : "false");
      mute.textContent = muted ? "ミュート解除" : "ミュート";
    }
  }

  function renderAudioTrackList(listEl, tracks, kind) {
    if (!listEl) return;
    const rows = Array.isArray(tracks) ? tracks : [];
    if (!rows.length) {
      listEl.innerHTML = `<p class="session-room-board-empty">まだありません</p>`;
      return;
    }
    const playingId = effectiveBgmUi()?.playing ? String(effectiveBgmUi().track_id || "") : "";
    const editable = canEditAudio();
    listEl.innerHTML = rows.map((track) => {
      const id = Utils.escapeHtml(track.id);
      const title = Utils.escapeHtml(audioTrackTitle(track.title));
      const playing = kind === "bgm" && String(track.id) === playingId;
      const actions = editable
        ? (kind === "bgm"
          ? `<button type="button" data-audio-play="${id}">${playing ? "停止" : "再生"}</button>
             ${playing ? `<button type="button" data-audio-pause="${id}">一時停止</button>` : ""}
             <button type="button" data-audio-rename="${id}">タイトル変更</button>
             <button type="button" data-audio-delete="${id}">削除</button>`
          : `<button type="button" data-audio-se="${id}">鳴らす</button>
             <button type="button" data-audio-rename="${id}">タイトル変更</button>
             <button type="button" data-audio-delete="${id}">削除</button>`)
        : "";
      return `<div class="session-room-audio-row${playing ? " is-playing" : ""}">
        <span class="session-room-audio-title">${title}</span>
        ${actions}
      </div>`;
    }).join("");
  }

  function renderAudioList() {
    const bgmCompose = $("sr-audio-bgm-compose");
    const seCompose = $("sr-audio-se-compose");
    if (bgmCompose) bgmCompose.hidden = !canEditAudio();
    if (seCompose) seCompose.hidden = !canEditAudio();
    const audio = roomAudio();
    renderAudioTrackList($("sr-audio-bgm-list"), audio?.bgm_tracks, "bgm");
    renderAudioTrackList($("sr-audio-se-list"), audio?.se_tracks, "se");
  }

  function seekBgm(el, bgm) {
    const apply = () => {
      const pos = clientPlaybackPosition(bgm, Date.now(), el.duration);
      try {
        if (Number.isFinite(pos)) el.currentTime = pos;
      } catch (_) { /* まだシークできない */ }
      el.play().catch(() => {});
    };
    if (el.readyState >= 1) apply();
    else el.addEventListener("loadedmetadata", apply, { once: true });
  }

  function syncAudioPlayback() {
    const { bgm: bgmEl, se: seEl } = ensureAudioElements();
    if (state.logMode || !roomAudio()) {
      stopAudioOutput();
      return;
    }
    const audio = roomAudio();
    const bgm = audio.bgm || {};
    const canHear = state.audioEnabled && bgmEl;
    if (!canHear || !bgm.playing || !bgm.audio_url) {
      if (bgmEl) bgmEl.pause();
      state.bgmSyncToken = "";
    } else {
      const token = `${bgm.audio_url}|${bgm.track_id}|${bgm.started_at}|${bgm.base_position_sec}`;
      bgmEl.loop = true;
      bgmEl.volume = effectiveAudioVolume();
      const src = bgm.audio_url;
      if (!String(bgmEl.src || "").endsWith(src) && bgmEl.src !== src) {
        bgmEl.src = src;
      }
      if (state.bgmSyncToken !== token) {
        state.bgmSyncToken = token;
        seekBgm(bgmEl, bgm);
      } else if (bgmEl.paused) {
        bgmEl.play().catch(() => {});
      }
    }

    const event = audio.se_event;
    const eventId = event?.id ? String(event.id) : "";
    if (!state.seSyncReady) {
      state.seSyncReady = true;
      if (eventId) writeHeardSeId(eventId);
      return;
    }
    if (!eventId || readHeardSeId() === eventId) return;
    writeHeardSeId(eventId);
    if (!state.audioEnabled || !seEl || !event.audio_url) return;
    seEl.loop = false;
    seEl.volume = effectiveAudioVolume();
    seEl.src = event.audio_url;
    seEl.play().catch(() => {});
  }

  function syncRoomAudio() {
    renderAudioChrome();
    renderAudioList();
    syncAudioPlayback();
  }

  /** 表示だけ先に切り替え、音は応答の bgm をスナップショットへ書いてから始める。 */
  async function commitBgm(action, trackId) {
    const prevUi = state.pendingBgmUi ? { ...state.pendingBgmUi } : null;
    state.pendingBgmUi = SessionOptimistic.bgmUiFromIntent(roomAudio(), {
      action,
      trackId
    });
    renderAudioChrome();
    renderAudioList();
    try {
      const res = await SessionRoomApi.setBgm(state.roomId, {
        action,
        trackId: action === "stop" ? null : trackId
      });
      if (res?.bgm && state.snapshot) {
        const audio = state.snapshot.audio && typeof state.snapshot.audio === "object"
          ? state.snapshot.audio
          : {};
        state.snapshot.audio = { ...audio, bgm: res.bgm };
      }
      state.pendingBgmUi = null;
      syncRoomAudio();
    } catch (err) {
      state.pendingBgmUi = prevUi;
      renderAudioChrome();
      renderAudioList();
      console.error(err);
      Utils.showToast(audioErrorMessage(err, "BGM を操作できませんでした"), "error");
    }
  }

  function applyAudioLayout() {
    const panel = $("sr-audio");
    if (!panel) return;
    const open = Boolean(state.audioLayout.open) && !state.logMode;
    panel.hidden = !open;
    const toggle = $("sr-audio-btn");
    if (toggle) toggle.setAttribute("aria-expanded", open ? "true" : "false");
    if (!open) return;
    if (isMobile()) {
      panel.style.left = "";
      panel.style.top = "";
      panel.style.right = "";
      panel.style.bottom = "";
      panel.style.width = "";
      panel.style.height = "";
      return;
    }
    const main = document.querySelector(".session-room-main");
    const stageW = main ? main.clientWidth : 0;
    const stageH = main ? main.clientHeight : 0;
    if (!main || stageW <= 0 || stageH <= 0) return;
    panel.style.width = `${state.audioLayout.width}px`;
    panel.style.right = "auto";
    panel.style.bottom = "auto";
    let height = Math.round(stageH * state.audioLayout.heightRatio);
    const minH = Math.round(stageH * 0.35);
    const maxH = stageH - 8;
    height = Math.min(maxH, Math.max(minH, height));
    if (height < 0) height = 0;
    panel.style.height = `${height}px`;
    const placed = StageFloat.resolveChatFloatPosition(
      state.audioLayout,
      { width: stageW, height: stageH },
      { width: panel.offsetWidth, height: panel.offsetHeight }
    );
    state.audioLayout.x = placed.x;
    state.audioLayout.y = placed.y;
    state.audioLayout.anchor = null;
    panel.style.left = `${placed.x}px`;
    panel.style.top = `${placed.y}px`;
    saveAudioLayout();
  }

  function setAudioOpen(open) {
    state.audioLayout.open = Boolean(open) && !state.logMode;
    saveAudioLayout();
    applyAudioLayout();
    if (state.audioLayout.open) renderAudioList();
  }

  function audioErrorMessage(err, fallback) {
    const parsed = SessionRoomApi.parseApiError(err);
    const text = `${parsed.error || ""} ${parsed.detail || ""} ${err?.bodyText || ""}`;
    if (text.includes("Audio track limit reached")) return "BGM と SE はそれぞれ20件までです";
    if (text.includes("File too large")) return "1ファイル20MBまでです";
    if (text.includes("Unsupported")) return "mp3 / ogg / m4a / wav のみ追加できます";
    if (text.includes("Title too long")) return "タイトルは100字までです";
    if (text.includes("Room is read-only") || parsed.status === 409) return "終了した部屋では変更できません";
    if (parsed.status === 403) return "GM だけが変更できます";
    return fallback;
  }

  async function refreshAudio() {
    const snap = await SessionRoomApi.getRoom(state.runId, { limit: 1 });
    if (!state.snapshot || !snap) return;
    state.snapshot.audio = snap.audio || null;
    state.snapshot.writable = snap.writable;
    state.writable = state.logMode ? false : Boolean(snap.writable);
    syncRoomAudio();
  }

  async function submitAudioAdd(kind) {
    if (!canEditAudio()) return;
    const file = $(kind === "bgm" ? "sr-audio-bgm-file" : "sr-audio-se-file")?.files?.[0];
    if (!file) {
      Utils.showToast("ファイルを選んでください", "error");
      return;
    }
    const title = $(kind === "bgm" ? "sr-audio-bgm-title" : "sr-audio-se-title")?.value || "";
    try {
      await SessionRoomApi.uploadAudioTrack(file, { roomId: state.roomId, kind, title });
      const input = $(kind === "bgm" ? "sr-audio-bgm-file" : "sr-audio-se-file");
      const titleInput = $(kind === "bgm" ? "sr-audio-bgm-title" : "sr-audio-se-title");
      if (input) input.value = "";
      if (titleInput) titleInput.value = "";
      Utils.showToast(kind === "bgm" ? "BGM を追加しました" : "SE を追加しました", "success");
    } catch (err) {
      console.error(err);
      Utils.showToast(audioErrorMessage(err, "音源の追加に失敗しました"), "error");
    }
  }

  function sceneBgmOptions(scene, tracks) {
    const current = scene?.bgm_action === "play" && scene.bgm_track_id
      ? `play:${scene.bgm_track_id}`
      : (scene?.bgm_action === "stop" ? "stop" : "keep");
    const options = [
      `<option value="keep"${current === "keep" ? " selected" : ""}>変えない</option>`,
      `<option value="stop"${current === "stop" ? " selected" : ""}>無音</option>`
    ];
    for (const track of tracks) {
      const value = `play:${track.id}`;
      options.push(
        `<option value="${Utils.escapeHtml(value)}"${current === value ? " selected" : ""}>${Utils.escapeHtml(audioTrackTitle(track.title))}</option>`
      );
    }
    return options.join("");
  }

  function sceneSeOptions(scene, tracks) {
    const current = scene?.se_track_id ? String(scene.se_track_id) : "";
    const options = [`<option value=""${current === "" ? " selected" : ""}>なし</option>`];
    for (const track of tracks) {
      const id = String(track.id);
      options.push(
        `<option value="${Utils.escapeHtml(id)}"${current === id ? " selected" : ""}>${Utils.escapeHtml(audioTrackTitle(track.title))}</option>`
      );
    }
    return options.join("");
  }

  function rememberChatPosition(pos) {
    const same = state.layout.x === pos.x && state.layout.y === pos.y && state.layout.anchor == null;
    state.layout.x = pos.x;
    state.layout.y = pos.y;
    state.layout.anchor = null;
    const chat = $("sr-chat");
    if (!chat || same) return;
    chat.style.left = `${pos.x}px`;
    chat.style.top = `${pos.y}px`;
    chat.style.right = "auto";
    chat.style.bottom = "auto";
  }

  function updateUnreadBadge() {
    const badge = $("sr-unread-badge");
    if (!badge) return;
    if (state.layout.minimized && state.unread > 0 && !isMobile()) {
      badge.hidden = false;
      badge.textContent = String(state.unread);
    } else {
      badge.hidden = true;
      state.unread = 0;
    }
  }

  function fillSpeakerSelect() {
    const select = $("sr-speaker");
    if (!select) return;
    const built = SessionRoomChat.buildSpeakerOptions({
      isGm: state.isGm,
      myCharacterIds: state.myCharacterIds,
      charactersById: state.charactersById
    });
    select.innerHTML = built.map((opt) => (
      `<option value="${Utils.escapeHtml(opt.value)}">${Utils.escapeHtml(opt.label)}</option>`
    )).join("");

    let initial = "narration";
    if (state.myCharacterIds.length >= 1) initial = `char:${state.myCharacterIds[0]}`;
    select.value = state.selectedSpeaker && [...select.options].some((o) => o.value === state.selectedSpeaker)
      ? state.selectedSpeaker
      : initial;
    state.selectedSpeaker = select.value;
    syncNpcUi();
  }

  function syncNpcUi() {
    const npc = $("sr-npc-name");
    if (!npc) return;
    const show = state.selectedSpeaker === "npc";
    npc.hidden = !show;
    if (show) npc.value = state.npcName || "";
  }

  function resolveSpeakerPayload() {
    const select = $("sr-speaker");
    const value = select?.value || "narration";
    if (value === "npc") {
      const name = ($("sr-npc-name")?.value || state.npcName || "").trim() || "NPC";
      state.npcName = name;
      return { senderCharacterId: null, speakerLabel: name };
    }
    if (value.startsWith("char:")) {
      const id = value.slice(5);
      // PL は自分のキャラ以外を選べない（M-3）。万一選択が残っていても拒否する
      if (!state.isGm && !state.myCharacterIds.map(String).includes(String(id))) {
        return { senderCharacterId: null, speakerLabel: "地の文" };
      }
      const c = state.charactersById.get(id);
      return { senderCharacterId: id, speakerLabel: c?.name || "キャラ" };
    }
    // 地の文（キャラなし PL も定義どおり「地の文」。Issue #31 R-3）
    return { senderCharacterId: null, speakerLabel: "地の文" };
  }

  async function refreshPalette() {
    const palette = $("sr-palette");
    if (!palette) return;
    if (!state.writable) {
      palette.hidden = true;
      palette.dataset.hasItems = "";
      return;
    }
    const charId = resolveActiveCharacterId();
    if (!charId) {
      palette.innerHTML = "";
      palette.hidden = true;
      palette.dataset.hasItems = "";
      return;
    }
    try {
      const commands = await SessionRoomChat.loadPaletteCommands(charId);
      if (!commands.length) {
        palette.innerHTML = "";
        palette.hidden = true;
        palette.dataset.hasItems = "";
        return;
      }
      palette.dataset.hasItems = "1";
      palette.hidden = false;
      // 上限打ち切りなし（シート書き出しと一致。Issue #31 R-4）
      palette.innerHTML = commands.map((cmd) => {
        const short = cmd.length > 28 ? `${cmd.slice(0, 26)}…` : cmd;
        return `<button type="button" class="session-room-palette-btn" data-command="${Utils.escapeHtml(cmd)}" title="${Utils.escapeHtml(cmd)}">${Utils.escapeHtml(short)}</button>`;
      }).join("");
    } catch (err) {
      console.warn("palette load failed", err);
      palette.innerHTML = "";
      palette.hidden = true;
    }
  }

  /** 自分以外の参加者（GM + PL）。自分は常に結果が見えるので一覧に出さない。 */
  function otherParticipants() {
    const self = String(state.playerId || "");
    const ids = new Set();
    const gmId = state.snapshot?.run?.gm_id;
    if (gmId) ids.add(String(gmId));
    for (const id of state.snapshot?.member_player_ids || []) {
      if (id) ids.add(String(id));
    }
    ids.delete(self);
    return [...ids].map((id) => ({
      id,
      name: state.playersById.get(id)?.player_name || id
    })).sort((a, b) => a.name.localeCompare(b.name, "ja"));
  }

  function renderVisibilityTargets() {
    const box = $("sr-visibility-targets");
    if (!box) return;
    const previously = new Set(
      [...box.querySelectorAll("input[type=checkbox]:checked")].map((el) => el.value)
    );
    const participants = otherParticipants();
    if (!participants.length) {
      box.innerHTML = `<p class="session-room-visibility-empty">選べる参加者がいません</p>`;
      return;
    }
    box.innerHTML = participants.map((person) => {
      const checked = previously.has(person.id) ? " checked" : "";
      return `<label class="session-room-visibility-target">
        <input type="checkbox" value="${Utils.escapeHtml(person.id)}"${checked}>
        ${Utils.escapeHtml(person.name)}
      </label>`;
    }).join("");
  }

  function readDiceVisibility() {
    const value = $("sr-visibility")?.value || "all";
    if (value === "gm") return { visibility: "gm", visibleToPlayerIds: [] };
    if (value !== "selected") return { visibility: "all", visibleToPlayerIds: [] };
    const visibleToPlayerIds = [...document.querySelectorAll("#sr-visibility-targets input[type=checkbox]:checked")]
      .map((el) => el.value)
      .filter(Boolean);
    return { visibility: "selected", visibleToPlayerIds };
  }

  function resetDiceVisibility() {
    const select = $("sr-visibility");
    if (select) select.value = "all";
    const box = $("sr-visibility-targets");
    if (!box) return;
    box.hidden = true;
    box.querySelectorAll("input[type=checkbox]").forEach((el) => {
      el.checked = false;
    });
  }

  function syncVisibilityTargets() {
    const box = $("sr-visibility-targets");
    if (!box) return;
    const open = $("sr-visibility")?.value === "selected";
    box.hidden = !open;
    if (open) renderVisibilityTargets();
  }

  function r2PublicUrl() {
    return String(window.FCTZS_CONFIG?.R2_PUBLIC_URL || "").replace(/\/+$/, "");
  }

  function adoptPostedMessage(message, clientNonce) {
    if (!message || message.id == null) return;
    const beforeCount = state.messages.length;
    state.messages = SessionOptimistic.adoptServerMessage(state.messages, message, clientNonce);
    renderChatLog();
    if (state.layout.minimized && !isMobile() && state.messages.length > beforeCount) {
      state.unread += state.messages.length - beforeCount;
      updateUnreadBadge();
    }
  }

  function pushOptimisticMessage(row) {
    const beforeCount = state.messages.length;
    state.messages = SessionRealtime.mergeMessages(state.messages, [row]);
    noteNewMessages(beforeCount);
  }

  function noteNewMessages(beforeCount) {
    renderChatLog();
    if (state.layout.minimized && !isMobile() && state.messages.length > beforeCount) {
      state.unread += state.messages.length - beforeCount;
      updateUnreadBadge();
    }
  }

  async function sendCurrentInput() {
    if (!state.writable) return;
    const input = $("sr-input");
    const text = (input?.value || "").trim();
    if (!text) return;
    if (text.length > SessionRoomChat.CHAT_BODY_MAX) {
      Utils.showToast(`本文は${SessionRoomChat.CHAT_BODY_MAX}字以内にしてください`, "error");
      return;
    }
    const speaker = resolveSpeakerPayload();
    const isDice = SessionRoomChat.looksLikeDiceCommand(text);
    const visibilityChoice = readDiceVisibility();
    if (visibilityChoice.visibility === "selected" && visibilityChoice.visibleToPlayerIds.length < 1) {
      Utils.showToast("公開する参加者を1人以上選んでください", "error");
      return;
    }
    const sendBtn = $("sr-send");
    if (sendBtn) sendBtn.disabled = true;
    const clientNonce = isDice ? null : SessionRealtime.newClientNonce();
    const diceLocalId = isDice ? SessionOptimistic.newLocalId() : null;
    if (isDice) {
      pushOptimisticMessage(SessionOptimistic.buildPendingDice({
        localId: diceLocalId,
        command: text,
        visibility: visibilityChoice.visibility,
        speakerLabel: speaker.speakerLabel,
        senderPlayerId: state.playerId,
        senderCharacterId: speaker.senderCharacterId,
        messages: state.messages
      }));
    } else {
      pushOptimisticMessage(SessionOptimistic.buildPendingChat({
        clientNonce,
        body: text,
        visibility: visibilityChoice.visibility,
        speakerLabel: speaker.speakerLabel,
        senderPlayerId: state.playerId,
        senderCharacterId: speaker.senderCharacterId,
        messages: state.messages
      }));
    }
    if (input) input.value = "";
    resetDiceVisibility();
    try {
      const posted = isDice
        ? await SessionRoomApi.postDice(state.roomId, {
          command: text,
          visibility: visibilityChoice.visibility,
          visibleToPlayerIds: visibilityChoice.visibleToPlayerIds,
          senderCharacterId: speaker.senderCharacterId,
          speakerLabel: speaker.speakerLabel
        })
        : await SessionRoomApi.postChat(state.roomId, {
          body: text,
          visibility: visibilityChoice.visibility,
          visibleToPlayerIds: visibilityChoice.visibleToPlayerIds,
          senderCharacterId: speaker.senderCharacterId,
          speakerLabel: speaker.speakerLabel,
          clientNonce
        });
      if (isDice) {
        state.messages = SessionOptimistic.adoptDiceMessage(
          state.messages,
          diceLocalId,
          posted?.message
        );
        renderChatLog();
      } else {
        adoptPostedMessage(posted?.message, clientNonce);
      }
    } catch (err) {
      console.error(err);
      if (isDice) {
        state.messages = SessionOptimistic.removeMessageById(state.messages, SessionOptimistic.localRowId(diceLocalId));
        renderChatLog();
      } else {
        state.messages = SessionOptimistic.removeMessageByClientNonce(state.messages, clientNonce);
        renderChatLog();
      }
      if (isDice) {
        const parsed = SessionRoomApi.parseApiError(err);
        Utils.showToast(parsed.detail || parsed.error || "送信に失敗した", "error");
      } else {
        Utils.showToast("送信に失敗した", "error");
      }
    } finally {
      if (sendBtn) sendBtn.disabled = false;
    }
  }

  function setDocumentComposeError(message) {
    const el = $("sr-doc-compose-error");
    if (!el) return;
    if (message) {
      el.hidden = false;
      el.textContent = message;
    } else {
      el.hidden = true;
      el.textContent = "";
    }
  }

  function openDocumentComposeModal() {
    if (!state.writable) return;
    setDocumentComposeError("");
    if ($("sr-doc-compose-title")) $("sr-doc-compose-title").value = "";
    if ($("sr-doc-compose-body")) $("sr-doc-compose-body").value = "";
    $("sr-document-compose-modal")?.showModal();
    $("sr-doc-compose-title")?.focus();
  }

  async function submitDocumentCompose() {
    if (!state.writable) return;
    const titleRaw = $("sr-doc-compose-title")?.value ?? "";
    const bodyRaw = $("sr-doc-compose-body")?.value ?? "";
    const checked = SessionRoomChat.assertDocumentCompose(titleRaw, bodyRaw);
    if (!checked.ok) {
      setDocumentComposeError(checked.error);
      return;
    }
    setDocumentComposeError("");
    const speaker = resolveSpeakerPayload();
    const submitBtn = $("sr-doc-compose-submit");
    if (submitBtn) submitBtn.disabled = true;
    const clientNonce = SessionRealtime.newClientNonce();
    pushOptimisticMessage(SessionOptimistic.buildPendingDocument({
      clientNonce,
      title: checked.title,
      speakerLabel: speaker.speakerLabel,
      senderPlayerId: state.playerId,
      senderCharacterId: speaker.senderCharacterId,
      messages: state.messages
    }));
    $("sr-document-compose-modal")?.close();
    try {
      const posted = await SessionRoomApi.postDocument(state.roomId, {
        title: checked.title,
        body: checked.body,
        senderCharacterId: speaker.senderCharacterId,
        speakerLabel: speaker.speakerLabel,
        clientNonce
      });
      Utils.showToast("資料を投稿しました", "success");
      adoptPostedMessage(posted?.message, clientNonce);
      await loadDocuments();
    } catch (err) {
      console.error(err);
      state.messages = SessionOptimistic.removeMessageByClientNonce(state.messages, clientNonce);
      renderChatLog();
      const parsed = SessionRoomApi.parseApiError(err);
      Utils.showToast(parsed.detail || parsed.error || "資料の投稿に失敗しました", "error");
      setDocumentComposeError(parsed.detail || parsed.error || "資料の投稿に失敗しました");
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  async function pullNewMessages() {
    if (!state.roomId) return;
    const lastSeq = SessionRealtime.maxMessageSeq(state.messages);
    try {
      const res = await SessionRoomApi.fetchMessages(state.roomId, {
        afterSeq: lastSeq > 0 ? lastSeq : null,
        latest: lastSeq <= 0,
        limit: SessionRoomApi.INITIAL_MESSAGE_LIMIT,
        includeSystem: !state.writable && String(state.snapshot?.room?.status) === "closed"
      });
      const incoming = Array.isArray(res?.messages) ? res.messages : [];
      if (!incoming.length) return;
      const beforeCount = state.messages.length;
      state.messages = SessionRealtime.mergeMessages(state.messages, incoming);
      renderChatLog();
      if (state.layout.minimized && !isMobile() && state.messages.length > beforeCount) {
        state.unread += state.messages.length - beforeCount;
        updateUnreadBadge();
      }
    } catch (err) {
      console.warn("message pull failed", err);
    }
  }

  async function loadOlderMessages() {
    const confirmed = state.messages.filter((row) => row && row.optimistic_pending !== true);
    if (!confirmed.length) return;
    const minSeq = Math.min(...confirmed.map((row) => Number(row.seq) || 0));
    if (!Number.isFinite(minSeq) || minSeq <= 1) {
      Utils.showToast("これより前のログはありません", "info");
      return;
    }
    try {
      const res = await SessionRoomApi.fetchMessages(state.roomId, {
        beforeSeq: minSeq,
        limit: SessionRoomApi.INITIAL_MESSAGE_LIMIT,
        includeSystem: String(state.snapshot?.room?.status) === "closed"
      });
      const incoming = Array.isArray(res?.messages) ? res.messages : [];
      if (!incoming.length) {
        Utils.showToast("これより前のログはありません", "info");
        return;
      }
      const log = $("sr-chat-log");
      const prevHeight = log ? log.scrollHeight : 0;
      state.messages = SessionRoomChat.mergeMessages(state.messages, incoming);
      renderChatLog({ stickToBottom: false });
      if (log) log.scrollTop = log.scrollHeight - prevHeight;
    } catch (err) {
      console.error(err);
      Utils.showToast("過去ログの取得に失敗しました", "error");
    }
  }

  async function reloadSnapshot({ preferEnsure = false, neverEnsure = false } = {}) {
    let snap;
    try {
      if (preferEnsure && !neverEnsure) {
        snap = await SessionRoomApi.ensureRoom(state.runId, {
          limit: SessionRoomApi.INITIAL_MESSAGE_LIMIT
        });
      } else {
        try {
          snap = await SessionRoomApi.getRoom(state.runId, {
            limit: state.logMode ? 1 : SessionRoomApi.INITIAL_MESSAGE_LIMIT
          });
        } catch (err) {
          const parsed = SessionRoomApi.parseApiError(err);
          if (parsed.status === 404) {
            if (neverEnsure || state.logMode) {
              // ログ閲覧では部屋を作らない（Issue #11 §4）
              showGate(
                "この卓ではセッションルームが使われませんでした。",
                `<a class="btn-primary" href="${backHref()}">卓詳細へ戻る</a>`
              );
              return false;
            }
            snap = await SessionRoomApi.ensureRoom(state.runId, {
              limit: SessionRoomApi.INITIAL_MESSAGE_LIMIT
            });
          } else {
            throw err;
          }
        }
      }
    } catch (err) {
      const parsed = SessionRoomApi.parseApiError(err);
      if (parsed.status === 403) {
        showGate(
          state.logMode
            ? "この卓の参加者ではありません。"
            : "参加者だけが部屋に入れます。",
          `<a class="btn-primary" href="${backHref()}">卓詳細へ戻る</a>`
        );
        return false;
      }
      if (parsed.status === 409) {
        showGate(
          "この卓ではセッションルームが使われませんでした。",
          `<a class="btn-primary" href="${backHref()}">卓詳細へ戻る</a>`
        );
        return false;
      }
      throw err;
    }

    state.snapshot = snap;
    state.roomId = snap?.room?.id || null;
    state.isGm = Boolean(snap?.is_gm);
    if (state.isGm && Array.isArray(snap?.scenes)) state.gmScenes = snap.scenes.slice();
    state.writable = state.logMode ? false : Boolean(snap?.writable);
    if (!state.logMode) {
      const pending = (state.messages || []).filter((row) => row && row.optimistic_pending === true);
      const serverRows = Array.isArray(snap?.messages) ? snap.messages.slice() : [];
      state.messages = pending.length
        ? SessionRealtime.mergeMessages(pending, serverRows)
        : serverRows;
    }
    return true;
  }

  async function loadLogMessages({ afterSeq = null, replace = false } = {}) {
    if (!state.roomId) return;
    const limit = SessionRoomApi.LOG_MESSAGE_LIMIT;
    const res = await SessionRoomApi.fetchMessages(state.roomId, {
      afterSeq,
      fromStart: afterSeq == null,
      latest: false,
      limit,
      includeSystem: !state.diceOnly && String(state.snapshot?.room?.status) === "closed",
      kinds: logFetchKinds()
    });
    const incoming = Array.isArray(res?.messages) ? res.messages : [];
    state.hasMore = incoming.length >= limit;
    if (replace) {
      state.messages = incoming.slice();
    } else {
      state.messages = SessionRoomChat.mergeMessages(state.messages, incoming);
    }
  }

  async function reloadLogFromStart() {
    state.messages = [];
    state.hasMore = false;
    await loadLogMessages({ replace: true });
    renderChatLog({ stickToTop: true, stickToBottom: false });
  }

  async function loadMoreLogMessages() {
    if (!state.hasMore || !state.messages.length) return;
    const lastSeq = state.messages.reduce((max, m) => Math.max(max, Number(m.seq) || 0), 0);
    if (!lastSeq) return;
    try {
      await loadLogMessages({ afterSeq: lastSeq, replace: false });
      renderChatLog({ stickToBottom: false });
    } catch (err) {
      console.error(err);
      Utils.showToast("続きのログ取得に失敗しました", "error");
    }
  }

  async function loadSupportingData() {
    const runs = await Utils.apiGet(`runs?id=${encodeURIComponent(state.runId)}`).catch(() => []);
    const run = Array.isArray(runs) ? runs[0] : null;
    // シートリンクは run_characters のみ。NPC 名や、statuses にだけ残るキャラは含めない。
    const fromRun = Array.isArray(run?.characters);
    state.runCharacterIds = fromRun
      ? SessionRoomChat.listRunCharacterSheetLinks(run.characters, new Map()).map((link) => link.id)
      : [];
    const characterIds = fromRun
      ? state.runCharacterIds.slice()
      : [...new Set((state.snapshot?.statuses || []).map((s) => String(s.character_id)).filter(Boolean))];

    // スナップショットに残る削除済みキャラも列に出すため statuses 側の ID も拾う
    for (const row of state.snapshot?.statuses || []) {
      if (row?.character_id) characterIds.push(String(row.character_id));
    }
    const uniqueIds = [...new Set(characterIds)];

    let characters = [];
    if (uniqueIds.length) {
      characters = await Utils.apiGet(
        `characters?ids=${encodeURIComponent(uniqueIds.join(","))}`
      ).catch(() => []);
    }
    state.charactersById = new Map(
      (Array.isArray(characters) ? characters : []).map((c) => [String(c.id), c])
    );
    const players = await Utils.apiGet("players?select=player_id,player_name").catch(() => []);
    state.playersById = new Map(
      (Array.isArray(players) ? players : []).map((p) => [String(p.player_id), p])
    );
    renderVisibilityTargets();
    state.myCharacterIds = (Array.isArray(characters) ? characters : [])
      .filter((c) => String(c.player_id) === String(state.playerId))
      .map((c) => String(c.id));

    if (run?.scenario_id) {
      const scenarios = await Utils.apiGet(
        `scenarios?id=${encodeURIComponent(run.scenario_id)}`
      ).catch(() => []);
      const scenario = Array.isArray(scenarios) ? scenarios[0] : null;
      state.scenarioSystem = scenario?.system || "";
    } else {
      state.scenarioSystem = "";
    }

    // ensure/get の run に title が薄い場合に備える
    if (run && state.snapshot?.run) {
      state.snapshot.run = {
        ...state.snapshot.run,
        title: run.title || state.snapshot.run.title,
        status: run.status || state.snapshot.run.status,
        gm_id: run.gm_id || state.snapshot.run.gm_id
      };
    }
  }

  function realtimeActive() {
    return Boolean(state.realtimeLive && !state.resyncing && state.snapshot);
  }

  function applyLocalScenePointer(sceneId, imageKey) {
    if (!state.snapshot?.room) return;
    state.snapshot.room.current_scene_id = sceneId;
    state.snapshot.room.current_scene_image_key = imageKey ?? null;
    state.snapshot.current_scene = SessionRealtime.currentSceneFromRoom(state.snapshot.room, {
      isGm: state.isGm,
      scenes: state.gmScenes,
      r2PublicUrl: r2PublicUrl()
    });
    applySceneBackground();
    if ($("sr-scenes-modal")?.open) paintScenesModal();
  }

  function applyRoomPayload(row) {
    if (!row || !state.snapshot) return;
    state.pendingBgmUi = null;
    state.snapshot = SessionRealtime.applyRoomSnapshot(state.snapshot, row, {
      isGm: state.isGm,
      r2PublicUrl: r2PublicUrl()
    });
    if (state.isGm && Array.isArray(state.gmScenes) && state.gmScenes.length) {
      state.snapshot.scenes = state.gmScenes.slice();
      state.snapshot.current_scene = SessionRealtime.currentSceneFromRoom(state.snapshot.room, {
        isGm: true,
        scenes: state.gmScenes,
        r2PublicUrl: r2PublicUrl()
      });
    }
    if (String(row.status || state.snapshot.room?.status) === "closed") {
      state.writable = false;
    }
    applyHeader();
    applySceneBackground();
    applyWritableUi();
    renderBoard();
    syncSpotlight();
    syncRoomAudio();
    if (state.isGm && $("sr-scenes-modal")?.open) paintScenesModal();
  }

  async function fillMessageGap(afterSeq) {
    const res = await SessionRoomApi.fetchMessages(state.roomId, {
      afterSeq,
      limit: SessionRoomApi.INITIAL_MESSAGE_LIMIT,
      includeSystem: !state.writable && String(state.snapshot?.room?.status) === "closed"
    });
    const incoming = Array.isArray(res?.messages) ? res.messages : [];
    if (!incoming.length) return;
    const beforeCount = state.messages.length;
    state.messages = SessionRealtime.mergeMessages(state.messages, incoming);
    noteNewMessages(beforeCount);
  }

  async function mergeSecretMessage(messageId) {
    const res = await SessionRoomApi.fetchMessage(state.roomId, messageId);
    const incoming = Array.isArray(res?.messages) ? res.messages : [];
    const match = incoming.find((row) => String(row?.id) === String(messageId));
    if (!match) return;
    state.messages = SessionRealtime.mergeMessages(state.messages, [match]);
    renderChatLog();
  }

  async function fillDocumentTitle(messageId) {
    const doc = await SessionRoomApi.fetchDocument(messageId);
    const title = doc?.title != null ? String(doc.title) : "";
    if (!title) return;
    state.messages = SessionRealtime.mergeMessages(state.messages, [{
      id: messageId,
      kind: "document",
      title,
      body: null
    }]);
    renderChatLog();
  }

  async function onRealtimeMessage(payload) {
    if (!realtimeActive()) return;
    const change = SessionRealtime.realtimeChange(payload);
    const plan = SessionRealtime.planMessageInsert(
      change.row,
      SessionRealtime.maxMessageSeq(state.messages)
    );
    if (plan.ignore) return;
    if (plan.gap) {
      try {
        await fillMessageGap(plan.gap.afterSeq);
      } catch (err) {
        console.warn("message gap fill failed", err);
      }
    }
    if (!realtimeActive()) return;
    const arrivedFromApi = Boolean(plan.gap)
      && state.messages.some((row) => String(row.id) === String(plan.message.id));
    if (!arrivedFromApi) {
      const beforeCount = state.messages.length;
      state.messages = SessionRealtime.mergeMessages(state.messages, [plan.message]);
      noteNewMessages(beforeCount);
      if (plan.fetchSecret) {
        try {
          await mergeSecretMessage(plan.message.id);
        } catch (err) {
          console.warn("secret message fetch failed", err);
        }
      }
    }
    if (plan.fetchDocumentTitle) {
      const row = state.messages.find((item) => String(item.id) === String(plan.message.id));
      if (!row?.title) {
        try {
          await fillDocumentTitle(plan.message.id);
        } catch (err) {
          console.warn("document title fetch failed", err);
        }
      }
    }
    if (String(plan.message.kind) === "document") {
      try {
        await loadDocuments();
      } catch (err) {
        console.warn("document list refresh failed", err);
      }
    }
  }

  function onRealtimeStatus(payload) {
    if (!realtimeActive()) return;
    const change = SessionRealtime.realtimeChange(payload);
    if (!change.row || change.event === "DELETE") return;
    state.snapshot.statuses = SessionRealtime.applyStatusRow(state.snapshot.statuses, change.row);
    renderCast();
  }

  function onRealtimePanel(payload) {
    if (!realtimeActive()) return;
    const change = SessionRealtime.realtimeChange(payload);
    state.snapshot.panels = SessionRealtime.applyPanelChange(state.snapshot.panels, change, {
      isGm: state.isGm,
      r2PublicUrl: r2PublicUrl()
    });
    if (state.panelInteracting) return;
    renderPanels();
  }

  function onRealtimeBoard(payload) {
    if (!realtimeActive()) return;
    const change = SessionRealtime.realtimeChange(payload);
    state.snapshot.board_images = SessionRealtime.applyBoardChange(
      state.snapshot.board_images,
      change,
      r2PublicUrl()
    );
    renderBoard();
  }

  function onRealtimeAudio(payload) {
    if (!realtimeActive()) return;
    const change = SessionRealtime.realtimeChange(payload);
    state.snapshot.audio = SessionRealtime.applyAudioTrackChange(
      state.snapshot.audio,
      change,
      r2PublicUrl()
    );
    syncRoomAudio();
  }

  function onRealtimeScene(payload) {
    if (!realtimeActive() || !state.isGm) return;
    const change = SessionRealtime.realtimeChange(payload);
    state.gmScenes = SessionRealtime.applySceneChange(state.gmScenes, change, {
      isGm: true,
      r2PublicUrl: r2PublicUrl()
    });
    state.snapshot.scenes = state.gmScenes.slice();
    state.snapshot.current_scene = SessionRealtime.currentSceneFromRoom(state.snapshot.room, {
      isGm: true,
      scenes: state.gmScenes,
      r2PublicUrl: r2PublicUrl()
    });
    if ($("sr-scenes-modal")?.open) paintScenesModal();
    applySceneBackground();
  }

  async function resyncFromApi() {
    if (state.resyncing || !state.roomId) return;
    state.resyncing = true;
    state.realtimeLive = false;
    try {
      const ok = await reloadSnapshot({ preferEnsure: false });
      if (!ok) return;
      await loadSupportingData();
      applyHeader();
      applySceneBackground();
      applyWritableUi();
      renderCast();
      renderChatLog();
      renderBoard();
      syncSpotlight();
      renderPanels();
      syncRoomAudio();
      if (state.isGm && $("sr-scenes-modal")?.open) paintScenesModal();
    } catch (err) {
      console.warn("realtime resync failed", err);
    } finally {
      state.resyncing = false;
      state.realtimeLive = true;
    }
  }

  function startRealtime() {
    if (state.subscription) {
      state.subscription.unsubscribe();
      state.subscription = null;
    }
    if (!state.roomId || !window.SessionRealtime) return;
    state.realtimeLive = true;
    state.subscription = SessionRoomApi.subscribeRoom(state.roomId, {
      onSubscribeStatus(status) {
        if (status === "SUBSCRIBED") {
          if (state.realtimeNeedsResync) {
            state.realtimeNeedsResync = false;
            resyncFromApi();
          }
          return;
        }
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          state.realtimeNeedsResync = true;
          state.realtimeLive = false;
        }
      },
      onRoom(payload) {
        if (!realtimeActive()) return;
        const change = SessionRealtime.realtimeChange(payload);
        if (!change.row || change.event === "DELETE") return;
        applyRoomPayload(change.row);
      },
      onAudio(payload) {
        onRealtimeAudio(payload);
      },
      onPanel(payload) {
        onRealtimePanel(payload);
      },
      onBoard(payload) {
        onRealtimeBoard(payload);
      },
      onScene(payload) {
        onRealtimeScene(payload);
      },
      onMessage(payload) {
        onRealtimeMessage(payload);
      },
      onStatus(payload) {
        onRealtimeStatus(payload);
      }
    });
  }

  function paintScenesModal() {
    if (!state.isGm) return;
    const list = $("sr-scenes-list");
    if (!list) return;
    const scenes = Array.isArray(state.gmScenes) ? state.gmScenes : [];
    const currentId = String(state.snapshot?.room?.current_scene_id || "");
      if (!scenes.length) {
        list.innerHTML = `<p class="u-muted">シーンがありません</p>`;
        return;
      }
      list.innerHTML = scenes
        .slice()
        .sort((a, b) => Number(a.sort_order) - Number(b.sort_order))
        .map((scene) => {
          const isCurrent = String(scene.id) === currentId;
          const disabled = !state.writable ? "disabled" : "";
          const tracks = roomAudio() || {};
          const pendingClass = scene.optimistic_pending ? " is-pending" : "";
          return `<div class="session-room-scene-row${isCurrent ? " is-current" : ""}${pendingClass}" data-scene-id="${Utils.escapeHtml(scene.id)}">
            <div class="session-room-scene-row-main">
              <strong>${Utils.escapeHtml(scene.name || "（無題）")}</strong>
              ${isCurrent ? '<span class="session-room-scene-current">現在</span>' : ""}
              ${scene.image_url ? '<span class="u-muted">画像あり</span>' : '<span class="u-muted">画像なし</span>'}
            </div>
            <div class="session-room-scene-audio">
              <label>BGM
                <select data-scene-bgm ${disabled}>${sceneBgmOptions(scene, tracks.bgm_tracks || [])}</select>
              </label>
              <label>SE
                <select data-scene-se ${disabled}>${sceneSeOptions(scene, tracks.se_tracks || [])}</select>
              </label>
            </div>
            <div class="session-room-scene-row-actions">
              <button type="button" data-action="switch" ${disabled || isCurrent ? "disabled" : ""}>切替</button>
              <button type="button" data-action="rename" ${disabled}>名称</button>
              <button type="button" data-action="upload" ${disabled}>画像</button>
              <button type="button" data-action="clear-image" ${disabled || !scene.image_key ? "disabled" : ""}>画像解除</button>
              <button type="button" data-action="up" ${disabled}>↑</button>
              <button type="button" data-action="down" ${disabled}>↓</button>
              <button type="button" data-action="delete" ${disabled}>削除</button>
            </div>
          </div>`;
        }).join("");
  }

  async function renderScenesModal() {
    if (!state.isGm) return;
    const list = $("sr-scenes-list");
    if (!list) return;
    list.innerHTML = `<p class="u-muted">読み込み中…</p>`;
    try {
      const res = await SessionRoomApi.listScenes(state.roomId);
      state.gmScenes = Array.isArray(res?.scenes) ? res.scenes : [];
      paintScenesModal();
    } catch (err) {
      console.error(err);
      list.innerHTML = `<p class="u-muted">シーン一覧の取得に失敗しました</p>`;
    }
  }

  async function submitBoardAdd() {
    if (!canEditBoard()) return;
    const file = $("sr-board-file")?.files?.[0];
    if (!file) {
      Utils.showToast("画像を選んでください", "error");
      return;
    }
    const title = $("sr-board-title")?.value || "";
    try {
      await SessionRoomApi.uploadBoardImage(file, { roomId: state.roomId, title });
      if ($("sr-board-file")) $("sr-board-file").value = "";
      if ($("sr-board-title")) $("sr-board-title").value = "";
      Utils.showToast("掲示に追加しました", "success");
    } catch (err) {
      console.error(err);
      Utils.showToast(boardErrorMessage(err, "掲示への追加に失敗しました"), "error");
    }
  }

  async function saveBoardTitle() {
    if (!canEditBoard() || !state.boardTitleTargetId) return;
    const title = $("sr-board-title-input")?.value ?? "";
    try {
      await SessionRoomApi.updateBoardImageTitle(state.roomId, state.boardTitleTargetId, title);
      $("sr-board-title-modal")?.close();
      state.boardTitleTargetId = null;
      Utils.showToast("タイトルを変更しました", "success");
    } catch (err) {
      console.error(err);
      Utils.showToast(boardErrorMessage(err, "タイトルの変更に失敗しました"), "error");
    }
  }

  async function deleteBoardImage(boardImageId) {
    if (!canEditBoard() || !boardImageId) return;
    if (!confirm("この画像を掲示から削除しますか？")) return;
    try {
      await SessionRoomApi.deleteBoardImage(state.roomId, boardImageId);
      Utils.showToast("掲示から削除しました", "success");
    } catch (err) {
      console.error(err);
      Utils.showToast(boardErrorMessage(err, "削除に失敗しました"), "error");
    }
  }

  async function spotBoardImage(boardImageId) {
    if (!canEditBoard() || !boardImageId) return;
    try {
      await SessionRoomApi.startSpotlight(state.roomId, boardImageId);
      Utils.showToast("スポット表示を開始しました", "success");
    } catch (err) {
      console.error(err);
      Utils.showToast(boardErrorMessage(err, "スポット表示を開始できませんでした"), "error");
    }
  }

  async function submitSpotlightUpload() {
    if (!canEditBoard()) return;
    const file = $("sr-spotlight-upload-file")?.files?.[0];
    if (!file) {
      Utils.showToast("画像を選んでください", "error");
      return;
    }
    const title = $("sr-spotlight-upload-title")?.value || "";
    const addToBoard = Boolean($("sr-spotlight-add-to-board")?.checked);
    try {
      await SessionRoomApi.uploadSpotlightImage(file, {
        roomId: state.roomId,
        title,
        addToBoard
      });
      $("sr-spotlight-upload-modal")?.close();
      Utils.showToast("スポット表示を開始しました", "success");
    } catch (err) {
      console.error(err);
      Utils.showToast(boardErrorMessage(err, "スポット表示を開始できませんでした"), "error");
    }
  }

  async function endSpotlight() {
    if (!canEditBoard()) return;
    try {
      await SessionRoomApi.clearSpotlight(state.roomId);
      Utils.showToast("スポット表示を終了しました", "success");
    } catch (err) {
      console.error(err);
      Utils.showToast(boardErrorMessage(err, "スポット表示を終了できませんでした"), "error");
    }
  }

  function panelStage() {
    return document.querySelector(".session-room-main");
  }

  function panelList() {
    if (state.logMode) return [];
    if (String(state.snapshot?.room?.status || "") !== "open") return [];
    return Array.isArray(state.snapshot?.panels) ? state.snapshot.panels : [];
  }

  function clearPanelBindings() {
    for (const unbind of state.panelUnbinds) {
      try { unbind(); } catch (_) { /* 破棄済みの要素 */ }
    }
    state.panelUnbinds = [];
  }

  function panelAspectOf(panelId) {
    const ratio = state.panelAspect.get(String(panelId));
    return Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
  }

  function placePanelElement(el, panel) {
    const stage = panelStage();
    if (!stage || !el || !panel) return null;
    const box = StageFloat.panelBoxFromPercents(
      { x_pct: panel.x_pct, y_pct: panel.y_pct, width_pct: panel.width_pct },
      { width: stage.clientWidth, height: stage.clientHeight },
      panelAspectOf(panel.id)
    );
    applyPanelBox(el, box);
    const z = Number(panel.z_order);
    el.style.zIndex = String(Number.isFinite(z) ? z : 0);
    return box;
  }

  function readPanelBox(el) {
    return {
      x: parseFloat(el.style.left) || 0,
      y: parseFloat(el.style.top) || 0,
      width: parseFloat(el.style.width) || el.offsetWidth,
      height: parseFloat(el.style.height) || el.offsetHeight
    };
  }

  function applyPanelBox(el, box) {
    el.style.left = `${box.x}px`;
    el.style.top = `${box.y}px`;
    el.style.width = `${box.width}px`;
    el.style.height = `${box.height}px`;
    const stage = panelStage();
    const stageWidth = stage ? stage.clientWidth : 0;
    el.classList.toggle("is-chrome-below", box.y < 48);
    el.classList.toggle("is-chrome-end", stageWidth > 0 && box.x + 300 > stageWidth - 4);
  }

  function panelErrorMessage(err, fallback) {
    const parsed = SessionRoomApi.parseApiError(err);
    const text = `${parsed.error || ""} ${parsed.detail || ""} ${err?.bodyText || ""}`;
    if (text.includes("Panel limit reached")) return "パネルは30枚までです";
    if (text.includes("Description too long")) return "説明文は500字までです";
    if (text.includes("Title too long")) return "タイトルは100字までです";
    if (text.includes("File too large")) return "画像は10MBまでです";
    if (text.includes("Unsupported")) return "PNG・JPEG・WebP のみ使えます";
    if (text.includes("Room is read-only") || parsed.status === 409) return "終了した部屋では変更できません";
    if (parsed.status === 403) return "GM だけが変更できます";
    return fallback;
  }

  async function refreshPanels() {
    const snap = await SessionRoomApi.getRoom(state.runId, { limit: 1 });
    if (!state.snapshot || !snap) return;
    state.snapshot.panels = Array.isArray(snap.panels) ? snap.panels : [];
    renderPanels();
  }

  async function savePanelPercents(panelId, box) {
    const stage = panelStage();
    if (!stage || !canEditPanels()) return;
    state.panelInteracting = true;
    const percents = StageFloat.panelPercentsFromBox(box, {
      width: stage.clientWidth,
      height: stage.clientHeight
    });
    const before = panelList().find((row) => String(row.id) === String(panelId));
    const patch = { ...percents };
    if (before && state.snapshot) {
      state.snapshot.panels = SessionOptimistic.patchPanelInList(panelList(), panelId, patch);
    }
    try {
      await SessionRoomApi.patchPanel(state.roomId, panelId, percents);
      state.panelInteracting = false;
      renderPanels();
    } catch (err) {
      if (before && state.snapshot) {
        state.snapshot.panels = SessionOptimistic.patchPanelInList(panelList(), panelId, before);
        renderPanels();
      }
      state.panelInteracting = false;
      throw err;
    }
  }

  function openPanelViewer(panelId) {
    const panel = panelList().find((row) => String(row.id) === String(panelId));
    if (!panel?.image_url) return;
    const title = $("sr-panel-viewer-title");
    const img = $("sr-panel-viewer-image");
    const desc = $("sr-panel-viewer-description");
    const titleText = String(panel.title || "").trim();
    const description = String(panel.description || "").trim();
    if (title) {
      title.textContent = titleText;
      title.hidden = !titleText;
    }
    if (img) {
      img.src = Utils.sanitizeUrlForAttr(panel.image_url);
      img.alt = titleText || "パネル";
    }
    if (desc) {
      desc.textContent = description;
      desc.hidden = !description;
    }
    $("sr-panel-viewer")?.showModal();
  }

  function layoutPanels() {
    if (state.panelInteracting) return;
    const root = $("sr-panels");
    if (!root) return;
    for (const panel of panelList()) {
      const el = root.querySelector(`[data-panel-id="${CSS.escape(String(panel.id))}"]`);
      if (el) placePanelElement(el, panel);
    }
  }

  function renderPanels() {
    const root = $("sr-panels");
    if (!root || state.panelInteracting) return;
    clearPanelBindings();
    const panels = panelList();
    if (state.selectedPanelId
      && !panels.some((row) => String(row.id) === String(state.selectedPanelId))) {
      state.selectedPanelId = null;
    }
    if (!panels.length) {
      root.replaceChildren();
      return;
    }
    const editable = canEditPanels();
    root.innerHTML = panels.map((panel) => {
      const id = Utils.escapeHtml(String(panel.id));
      const flags = StageFloat.panelChromeFlags(panel, {
        canEdit: editable,
        selected: String(state.selectedPanelId) === String(panel.id)
      });
      const placing = Boolean(panel.optimistic_placing);
      const src = placing ? "" : Utils.sanitizeUrlForAttr(panel.image_url || "");
      const alt = Utils.escapeHtml(String(panel.title || "").trim() || "パネル");
      const placingHtml = placing
        ? `<div class="session-room-panel-placing" aria-label="配置中">配置中…</div>`
        : "";
      const classes = [
        "session-room-panel",
        flags.dimmed ? "is-hidden" : "",
        flags.showToolbar ? "is-selected" : "",
        flags.canDrag ? "is-editable" : ""
      ].filter(Boolean).join(" ");
      const tip = flags.showTip
        ? `<div class="session-room-panel-tip" role="tooltip">${Utils.escapeHtml(flags.tipText)}</div>`
        : "";
      const mark = flags.showHiddenMark
        ? `<span class="session-room-panel-hidden-mark">非表示</span>`
        : "";
      const visLabel = panel.visible === false ? "表示" : "非表示";
      const toolbar = flags.showToolbar
        ? `<div class="session-room-panel-toolbar">
            <button type="button" data-panel-front="${id}">前面</button>
            <button type="button" data-panel-back="${id}">背面</button>
            <button type="button" data-panel-toggle="${id}">${visLabel}</button>
            <button type="button" data-panel-enlarge="${id}">拡大</button>
            <button type="button" data-panel-edit="${id}">編集</button>
            <button type="button" data-panel-delete="${id}">削除</button>
          </div>`
        : "";
      const resize = flags.showResize
        ? `<button type="button" class="session-room-panel-resize" data-panel-resize="${id}" aria-label="サイズを変える"></button>`
        : "";
      return `<div class="${classes}" data-panel-id="${id}">
        <div class="session-room-panel-hit" data-panel-hit="${id}">
          ${placing ? placingHtml : `<img class="session-room-panel-image" alt="${alt}"${src ? ` src="${src}"` : ""} draggable="false">`}
        </div>
        ${mark}
        ${tip}
        ${toolbar}
        ${resize}
      </div>`;
    }).join("");

    for (const panel of panels) {
      const el = root.querySelector(`[data-panel-id="${CSS.escape(String(panel.id))}"]`);
      if (!el) continue;
      placePanelElement(el, panel);
      const img = el.querySelector("img");
      const rememberAspect = () => {
        if (!img || img.naturalWidth <= 0) return;
        state.panelAspect.set(String(panel.id), img.naturalHeight / img.naturalWidth);
        if (!state.panelInteracting) placePanelElement(el, panel);
      };
      if (img) {
        img.addEventListener("load", rememberAspect);
        if (img.complete) rememberAspect();
      }
      const hit = el.querySelector("[data-panel-hit]");
      if (hit && !editable) {
        hit.addEventListener("click", () => openPanelViewer(panel.id));
      }
      if (hit && editable) {
        let moved = false;
        let origin = null;
        state.panelUnbinds.push(StageFloat.bindStageFloatDrag({
          panel: el,
          handle: hit,
          getStage: panelStage,
          isEnabled: () => canEditPanels(),
          onStart() {
            moved = false;
            origin = readPanelBox(el);
            state.panelInteracting = true;
          },
          onPosition(pos) {
            if (!origin || Math.abs(pos.x - origin.x) + Math.abs(pos.y - origin.y) >= 3) moved = true;
            applyPanelBox(el, {
              x: pos.x,
              y: pos.y,
              width: parseFloat(el.style.width) || el.offsetWidth,
              height: parseFloat(el.style.height) || el.offsetHeight
            });
          },
          onEnd() {
            const box = readPanelBox(el);
            if (!moved) {
              state.panelInteracting = false;
              state.selectedPanelId = panel.id;
              renderPanels();
              return;
            }
            savePanelPercents(panel.id, box).catch((err) => {
              console.error(err);
              Utils.showToast(panelErrorMessage(err, "パネルの位置を保存できませんでした"), "error");
              renderPanels();
            });
          }
        }));
      }
      const resizeHandle = el.querySelector("[data-panel-resize]");
      if (resizeHandle && editable) {
        state.panelUnbinds.push(StageFloat.bindStageFloatResize({
          panel: el,
          handle: resizeHandle,
          getStage: panelStage,
          getAspect: () => panelAspectOf(panel.id),
          isEnabled: () => canEditPanels(),
          minSize: 48,
          onBox(box) {
            state.panelInteracting = true;
            applyPanelBox(el, box);
          },
          onEnd() {
            savePanelPercents(panel.id, readPanelBox(el)).catch((err) => {
              console.error(err);
              state.panelInteracting = false;
              Utils.showToast(panelErrorMessage(err, "パネルのサイズを保存できませんでした"), "error");
              renderPanels();
            });
          }
        }));
      }
    }
  }

  async function changePanelZ(panelId, direction) {
    if (!canEditPanels() || !panelId) return;
    const panels = panelList();
    const panel = panels.find((row) => String(row.id) === String(panelId));
    if (!panel) return;
    const zOrder = direction === "back"
      ? StageFloat.panelZOrderToBack(panels)
      : StageFloat.nextPanelZOrder(panels, panelId);
    const before = { ...panel };
    state.snapshot.panels = SessionOptimistic.patchPanelInList(panels, panelId, { z_order: zOrder });
    renderPanels();
    try {
      await SessionRoomApi.patchPanel(state.roomId, panelId, { z_order: zOrder });
    } catch (err) {
      state.snapshot.panels = SessionOptimistic.patchPanelInList(panelList(), panelId, before);
      renderPanels();
      console.error(err);
      Utils.showToast(panelErrorMessage(err, "重なり順を変えられませんでした"), "error");
    }
  }

  async function togglePanelVisible(panelId) {
    if (!canEditPanels() || !panelId) return;
    const panel = panelList().find((row) => String(row.id) === String(panelId));
    if (!panel) return;
    const nextVisible = panel.visible === false;
    const before = { ...panel };
    state.snapshot.panels = SessionOptimistic.patchPanelInList(panelList(), panelId, { visible: nextVisible });
    renderPanels();
    try {
      await SessionRoomApi.patchPanel(state.roomId, panelId, { visible: nextVisible });
    } catch (err) {
      state.snapshot.panels = SessionOptimistic.patchPanelInList(panelList(), panelId, before);
      renderPanels();
      console.error(err);
      Utils.showToast(panelErrorMessage(err, "表示を切り替えられませんでした"), "error");
    }
  }

  async function removePanel(panelId) {
    if (!canEditPanels() || !panelId) return;
    if (!confirm("このパネルを削除しますか？")) return;
    const beforePanels = panelList().map((row) => ({ ...row }));
    state.snapshot.panels = SessionOptimistic.removePanelById(panelList(), panelId);
    if (String(state.selectedPanelId) === String(panelId)) state.selectedPanelId = null;
    renderPanels();
    try {
      await SessionRoomApi.deletePanel(state.roomId, panelId);
      Utils.showToast("パネルを削除しました", "success");
    } catch (err) {
      state.snapshot.panels = beforePanels;
      renderPanels();
      console.error(err);
      Utils.showToast(panelErrorMessage(err, "パネルを削除できませんでした"), "error");
    }
  }

  function panelTextTooLong(title, description) {
    const normalizedTitle = String(title).replace(/\r\n/g, "\n").trim();
    const normalizedDescription = String(description).replace(/\r\n/g, "\n").trim();
    if (normalizedTitle.length > 100) return "タイトルは100字までです";
    if (normalizedDescription.length > 500) return "説明文は500字までです";
    return "";
  }

  function openPanelCompose(panel) {
    if (!canEditPanels()) return;
    const editing = Boolean(panel);
    state.panelEditId = editing ? panel.id : null;
    const heading = $("sr-panel-compose-heading");
    if (heading) heading.textContent = editing ? "パネルを編集" : "パネルを追加";
    const title = $("sr-panel-title");
    const description = $("sr-panel-description");
    if (title) title.value = editing ? String(panel.title || "") : "";
    if (description) description.value = editing ? String(panel.description || "") : "";
    const fileWrap = $("sr-panel-file-wrap");
    if (fileWrap) fileWrap.hidden = editing;
    const file = $("sr-panel-file");
    if (file) file.value = "";
    const submit = $("sr-panel-add-submit");
    if (submit) submit.textContent = editing ? "保存" : "追加";
    $("sr-panel-add-modal")?.showModal();
  }

  async function submitPanelUpload() {
    if (!canEditPanels()) return;
    const title = $("sr-panel-title")?.value || "";
    const description = $("sr-panel-description")?.value || "";
    const tooLong = panelTextTooLong(title, description);
    if (tooLong) {
      Utils.showToast(tooLong, "error");
      return;
    }
    if (state.panelEditId) {
      const panelId = state.panelEditId;
      const before = panelList().find((row) => String(row.id) === String(panelId));
      state.snapshot.panels = SessionOptimistic.patchPanelInList(panelList(), panelId, { title, description });
      renderPanels();
      try {
        await SessionRoomApi.patchPanel(state.roomId, state.panelEditId, { title, description });
        $("sr-panel-add-modal")?.close();
        state.panelEditId = null;
        Utils.showToast("パネルを更新しました", "success");
      } catch (err) {
        if (before) {
          state.snapshot.panels = SessionOptimistic.patchPanelInList(panelList(), panelId, before);
          renderPanels();
        }
        console.error(err);
        Utils.showToast(panelErrorMessage(err, "パネルを更新できませんでした"), "error");
      }
      return;
    }
    const file = $("sr-panel-file")?.files?.[0];
    if (!file) {
      Utils.showToast("画像を選んでください", "error");
      return;
    }
    const localId = SessionOptimistic.newLocalId();
    state.snapshot.panels = [
      ...panelList(),
      SessionOptimistic.buildPlacingPanel({
        localId,
        title,
        description,
        panels: panelList()
      })
    ];
    renderPanels();
    $("sr-panel-add-modal")?.close();
    if ($("sr-panel-title")) $("sr-panel-title").value = "";
    if ($("sr-panel-description")) $("sr-panel-description").value = "";
    if ($("sr-panel-file")) $("sr-panel-file").value = "";
    state.panelEditId = null;
    try {
      await SessionRoomApi.uploadPanel(file, {
        roomId: state.roomId,
        title,
        description
      });
      state.snapshot.panels = SessionOptimistic.removeLocalPanel(panelList(), localId);
      renderPanels();
      Utils.showToast("パネルを追加しました", "success");
    } catch (err) {
      state.snapshot.panels = SessionOptimistic.removeLocalPanel(panelList(), localId);
      renderPanels();
      console.error(err);
      Utils.showToast(panelErrorMessage(err, "パネルを追加できませんでした"), "error");
    }
  }

  function bindUi() {
    const spotlightModal = $("sr-spotlight-modal");
    spotlightModal?.addEventListener("cancel", (event) => {
      event.preventDefault();
      dismissSpotlightLocally();
    });

    document.addEventListener("click", async (e) => {
      const t = e.target;

      if (t.closest("#sr-spotlight-modal")) {
        dismissSpotlightLocally();
        return;
      }

      if (t.id === "sr-panel-add") {
        openPanelCompose(null);
        return;
      }
      if (t.id === "sr-panel-add-submit") {
        await submitPanelUpload();
        return;
      }
      const panelFront = t.closest?.("[data-panel-front]");
      if (panelFront) {
        await changePanelZ(panelFront.getAttribute("data-panel-front"), "front");
        return;
      }
      const panelBack = t.closest?.("[data-panel-back]");
      if (panelBack) {
        await changePanelZ(panelBack.getAttribute("data-panel-back"), "back");
        return;
      }
      const panelToggle = t.closest?.("[data-panel-toggle]");
      if (panelToggle) {
        await togglePanelVisible(panelToggle.getAttribute("data-panel-toggle"));
        return;
      }
      const panelEnlarge = t.closest?.("[data-panel-enlarge]");
      if (panelEnlarge) {
        openPanelViewer(panelEnlarge.getAttribute("data-panel-enlarge"));
        return;
      }
      const panelEdit = t.closest?.("[data-panel-edit]");
      if (panelEdit) {
        const panelId = panelEdit.getAttribute("data-panel-edit");
        const panel = panelList().find((row) => String(row.id) === String(panelId));
        if (panel) openPanelCompose(panel);
        return;
      }
      const panelDelete = t.closest?.("[data-panel-delete]");
      if (panelDelete) {
        await removePanel(panelDelete.getAttribute("data-panel-delete"));
        return;
      }

      if (t.id === "sr-audio-btn") {
        setAudioOpen(!state.audioLayout.open);
        return;
      }
      if (t.id === "sr-audio-close") {
        setAudioOpen(false);
        return;
      }
      if (t.id === "sr-audio-enable") {
        writeAudioEnabled(true);
        syncRoomAudio();
        return;
      }
      if (t.id === "sr-audio-mute") {
        writeAudioPrefs({
          volume: state.audioPrefs.volume,
          muted: !state.audioPrefs.muted
        });
        applyAudioElementVolume();
        renderAudioChrome();
        return;
      }
      if (t.id === "sr-audio-bgm-add") {
        await submitAudioAdd("bgm");
        return;
      }
      if (t.id === "sr-audio-se-add") {
        await submitAudioAdd("se");
        return;
      }
      const audioPause = t.closest?.("[data-audio-pause]");
      if (audioPause) {
        await commitBgm("pause", audioPause.getAttribute("data-audio-pause"));
        return;
      }
      const audioPlay = t.closest?.("[data-audio-play]");
      if (audioPlay) {
        const id = audioPlay.getAttribute("data-audio-play");
        const playing = effectiveBgmUi()?.playing && String(effectiveBgmUi().track_id) === String(id);
        await commitBgm(playing ? "stop" : "play", playing ? null : id);
        return;
      }
      const audioSe = t.closest?.("[data-audio-se]");
      if (audioSe) {
        const trackId = audioSe.getAttribute("data-audio-se");
        const prevFlash = state.seUiFlash;
        state.seUiFlash = "鳴らした";
        renderAudioChrome();
        try {
          const fired = await SessionRoomApi.fireSe(state.roomId, trackId);
          state.seUiFlash = null;
          if (fired?.se_event && state.snapshot) {
            const audio = state.snapshot.audio && typeof state.snapshot.audio === "object"
              ? state.snapshot.audio
              : {};
            state.snapshot.audio = { ...audio, se_event: fired.se_event };
          }
          syncRoomAudio();
        } catch (err) {
          state.seUiFlash = prevFlash;
          renderAudioChrome();
          console.error(err);
          Utils.showToast("鳴らせなかった", "error");
        }
        return;
      }
      const audioRename = t.closest?.("[data-audio-rename]");
      if (audioRename) {
        const id = audioRename.getAttribute("data-audio-rename");
        const audio = roomAudio() || {};
        const track = [...(audio.bgm_tracks || []), ...(audio.se_tracks || [])]
          .find((row) => String(row.id) === String(id));
        const next = prompt("タイトル", track?.title || "");
        if (next == null) return;
        try {
          await SessionRoomApi.updateAudioTrackTitle(state.roomId, id, next);
        } catch (err) {
          console.error(err);
          Utils.showToast(audioErrorMessage(err, "タイトルを変更できませんでした"), "error");
        }
        return;
      }
      const audioDelete = t.closest?.("[data-audio-delete]");
      if (audioDelete) {
        if (!confirm("この音源を削除しますか？")) return;
        try {
          await SessionRoomApi.deleteAudioTrack(state.roomId, audioDelete.getAttribute("data-audio-delete"));
        } catch (err) {
          console.error(err);
          Utils.showToast(audioErrorMessage(err, "音源を削除できませんでした"), "error");
        }
        return;
      }

      if (t.id === "sr-board-btn") {
        setBoardOpen(!state.boardLayout.open);
        return;
      }
      if (t.id === "sr-board-close") {
        setBoardOpen(false);
        return;
      }
      if (t.id === "sr-board-add") {
        await submitBoardAdd();
        return;
      }
      if (t.id === "sr-spotlight-upload-open") {
        const box = $("sr-spotlight-add-to-board");
        if (box) box.checked = false;
        const title = $("sr-spotlight-upload-title");
        if (title) title.value = "";
        const file = $("sr-spotlight-upload-file");
        if (file) file.value = "";
        $("sr-spotlight-upload-modal")?.showModal();
        return;
      }
      if (t.id === "sr-spotlight-upload-submit") {
        await submitSpotlightUpload();
        return;
      }
      if (t.id === "sr-spotlight-end") {
        await endSpotlight();
        return;
      }
      if (t.id === "sr-board-title-save") {
        await saveBoardTitle();
        return;
      }
      const boardOpen = t.closest?.("[data-board-open]");
      if (boardOpen) {
        openBoardImage(boardOpen.getAttribute("data-board-open"));
        return;
      }
      const boardRename = t.closest?.("[data-board-rename]");
      if (boardRename) {
        const id = boardRename.getAttribute("data-board-rename");
        const image = boardImages().find((row) => String(row.id) === String(id));
        state.boardTitleTargetId = id;
        const input = $("sr-board-title-input");
        if (input) input.value = image?.title || "";
        $("sr-board-title-modal")?.showModal();
        return;
      }
      const boardDelete = t.closest?.("[data-board-delete]");
      if (boardDelete) {
        await deleteBoardImage(boardDelete.getAttribute("data-board-delete"));
        return;
      }
      const boardSpot = t.closest?.("[data-board-spot]");
      if (boardSpot) {
        await spotBoardImage(boardSpot.getAttribute("data-board-spot"));
        return;
      }

      if (t.id === "sr-tools-btn" || t.closest("#sr-tools-btn")) {
        const menu = $("sr-tools-menu");
        const open = menu?.hidden;
        closeMenus();
        if (menu) menu.hidden = !open;
        return;
      }
      if (t.id === "sr-settings-btn" || t.closest("#sr-settings-btn")) {
        const menu = $("sr-settings-menu");
        const open = menu?.hidden;
        closeMenus();
        if (menu) menu.hidden = !open;
        return;
      }
      if (!t.closest(".session-room-menu-wrap")) closeMenus();

      if (t.id === "sr-close-room-btn") {
        closeMenus();
        $("sr-close-modal")?.showModal();
        return;
      }
      if (t.id === "sr-close-confirm") {
        if (state.roomClosing) return;
        const confirmBtn = $("sr-close-confirm");
        const prevLabel = confirmBtn?.textContent || "";
        state.roomClosing = true;
        if (confirmBtn) {
          confirmBtn.disabled = true;
          confirmBtn.textContent = "クローズ中";
        }
        try {
          await SessionRoomApi.closeRoom(state.roomId);
          $("sr-close-modal")?.close();
          Utils.showToast("部屋を閉じました", "success");
          await reloadSnapshot();
          applyHeader();
          applyWritableUi();
          renderCast();
          renderChatLog();
          renderBoard();
          syncSpotlight();
          renderPanels();
          syncRoomAudio();
        } catch (err) {
          console.error(err);
          Utils.showToast("部屋を閉じられませんでした", "error");
        } finally {
          state.roomClosing = false;
          if (confirmBtn) {
            confirmBtn.disabled = false;
            confirmBtn.textContent = prevLabel || "閉じる";
          }
        }
        return;
      }

      if (t.id === "sr-scenes-btn") {
        $("sr-scenes-modal")?.showModal();
        await renderScenesModal();
        return;
      }

      if (t.id === "sr-scene-add") {
        const name = ($("sr-scene-new-name")?.value || "").trim();
        if (!name) {
          Utils.showToast("シーン名を入力してください", "error");
          return;
        }
        const localId = SessionOptimistic.newLocalId();
        const sortOrder = SessionOptimistic.sortedScenes(state.gmScenes)
          .reduce((max, row) => Math.max(max, Number(row.sort_order) || 0), -1) + 1;
        state.gmScenes = [
          ...state.gmScenes,
          SessionOptimistic.buildPendingScene({ localId, name, sortOrder })
        ];
        if ($("sr-scene-new-name")) $("sr-scene-new-name").value = "";
        paintScenesModal();
        try {
          const res = await SessionRoomApi.createScene(state.roomId, name);
          if (res?.scene) {
            state.gmScenes = SessionOptimistic.replaceLocalScene(state.gmScenes, localId, res.scene);
            state.snapshot.scenes = state.gmScenes.slice();
          } else {
            await renderScenesModal();
          }
          paintScenesModal();
        } catch (err) {
          state.gmScenes = SessionOptimistic.removeLocalScene(state.gmScenes, localId);
          state.snapshot.scenes = state.gmScenes.slice();
          paintScenesModal();
          console.error(err);
          Utils.showToast("シーンの追加に失敗しました", "error");
        }
        return;
      }

      const sceneRow = t.closest?.(".session-room-scene-row");
      if (sceneRow && t.matches("button[data-action]")) {
        const sceneId = sceneRow.dataset.sceneId;
        const action = t.getAttribute("data-action");
        try {
          if (action === "switch") {
            if (SessionOptimistic.isLocalRowId(sceneId)) return;
            const scene = state.gmScenes.find((row) => String(row.id) === String(sceneId));
            const prevPointer = SessionOptimistic.captureRoomScenePointer(state.snapshot?.room);
            if (scene) applyLocalScenePointer(scene.id, scene.image_key ?? null);
            try {
              await SessionRoomApi.switchScene(state.roomId, sceneId);
            } catch (err) {
              state.snapshot.room = {
                ...state.snapshot.room,
                ...prevPointer
              };
              state.snapshot.current_scene = SessionRealtime.currentSceneFromRoom(state.snapshot.room, {
                isGm: state.isGm,
                scenes: state.gmScenes,
                r2PublicUrl: r2PublicUrl()
              });
              applySceneBackground();
              paintScenesModal();
              throw err;
            }
          } else if (action === "rename") {
            if (SessionOptimistic.isLocalRowId(sceneId)) return;
            const next = prompt("新しいシーン名", sceneRow.querySelector("strong")?.textContent || "");
            if (next == null) return;
            const name = next.trim();
            if (!name) return;
            const prevName = state.gmScenes.find((row) => String(row.id) === String(sceneId))?.name || "";
            state.gmScenes = SessionOptimistic.patchSceneField(state.gmScenes, sceneId, { name });
            state.snapshot.scenes = state.gmScenes.slice();
            paintScenesModal();
            if (String(state.snapshot?.room?.current_scene_id) === String(sceneId)) {
              applySceneBackground();
            }
            try {
              await SessionRoomApi.patchScene(sceneId, { name });
            } catch (err) {
              state.gmScenes = SessionOptimistic.patchSceneField(state.gmScenes, sceneId, { name: prevName });
              state.snapshot.scenes = state.gmScenes.slice();
              paintScenesModal();
              if (String(state.snapshot?.room?.current_scene_id) === String(sceneId)) {
                applySceneBackground();
              }
              throw err;
            }
          } else if (action === "upload") {
            state.imageInputSceneId = sceneId;
            $("sr-scene-image-input")?.click();
          } else if (action === "clear-image") {
            if (SessionOptimistic.isLocalRowId(sceneId)) return;
            const scene = state.gmScenes.find((row) => String(row.id) === String(sceneId));
            const prevKey = scene?.image_key ?? null;
            const prevUrl = scene?.image_url ?? null;
            if (scene) {
              scene.image_key = null;
              scene.image_url = null;
            }
            const wasCurrent = String(state.snapshot?.room?.current_scene_id) === String(sceneId);
            const prevPointer = wasCurrent
              ? SessionOptimistic.captureRoomScenePointer(state.snapshot?.room)
              : null;
            if (wasCurrent) applyLocalScenePointer(sceneId, null);
            else paintScenesModal();
            try {
              await SessionRoomApi.clearSceneImage({ roomId: state.roomId, sceneId });
            } catch (err) {
              if (scene) {
                scene.image_key = prevKey;
                scene.image_url = prevUrl;
              }
              if (wasCurrent && prevPointer) {
                state.snapshot.room = { ...state.snapshot.room, ...prevPointer };
                state.snapshot.current_scene = SessionRealtime.currentSceneFromRoom(state.snapshot.room, {
                  isGm: state.isGm,
                  scenes: state.gmScenes,
                  r2PublicUrl: r2PublicUrl()
                });
                applySceneBackground();
              } else {
                paintScenesModal();
              }
              throw err;
            }
          } else if (action === "delete") {
            if (!confirm("このシーンを削除しますか？")) return;
            if (SessionOptimistic.isLocalRowId(sceneId)) return;
            const beforeScenes = state.gmScenes.map((row) => ({ ...row }));
            state.gmScenes = SessionOptimistic.removeSceneById(state.gmScenes, sceneId);
            state.snapshot.scenes = state.gmScenes.slice();
            paintScenesModal();
            try {
              const res = await SessionRoomApi.deleteScene(sceneId);
              const room = res?.room;
              const currentScene = res?.current_scene;
              if (room && String(room.current_scene_id || "") !== String(state.snapshot?.room?.current_scene_id || "")) {
                state.snapshot.room = {
                  ...state.snapshot.room,
                  current_scene_id: room.current_scene_id ?? null,
                  current_scene_image_key: currentScene?.image_key ?? room.current_scene_image_key ?? null
                };
                state.snapshot.current_scene = SessionRealtime.currentSceneFromRoom(state.snapshot.room, {
                  isGm: true,
                  scenes: state.gmScenes,
                  r2PublicUrl: r2PublicUrl()
                });
                applySceneBackground();
              }
              paintScenesModal();
            } catch (err) {
              state.gmScenes = beforeScenes;
              state.snapshot.scenes = state.gmScenes.slice();
              paintScenesModal();
              throw err;
            }
          } else if (action === "up" || action === "down") {
            const scenes = SessionOptimistic.sortedScenes(state.gmScenes);
            const idx = scenes.findIndex((s) => String(s.id) === String(sceneId));
            const swapIdx = action === "up" ? idx - 1 : idx + 1;
            if (idx < 0 || swapIdx < 0 || swapIdx >= scenes.length) return;
            const a = scenes[idx];
            const b = scenes[swapIdx];
            if (SessionOptimistic.isLocalRowId(a.id) || SessionOptimistic.isLocalRowId(b.id)) return;
            const before = state.gmScenes.map((row) => ({ ...row }));
            state.gmScenes = SessionOptimistic.swapSceneSortOrder(state.gmScenes, a.id, b.id);
            state.snapshot.scenes = state.gmScenes.slice();
            paintScenesModal();
            try {
              await SessionRoomApi.patchScene(a.id, { sort_order: Number(b.sort_order) });
              await SessionRoomApi.patchScene(b.id, { sort_order: Number(a.sort_order) });
            } catch (err) {
              state.gmScenes = before;
              state.snapshot.scenes = state.gmScenes.slice();
              paintScenesModal();
              throw err;
            }
          }
        } catch (err) {
          console.error(err);
          Utils.showToast("シーン操作に失敗しました", "error");
        }
        return;
      }

      const castMember = t.closest?.(".session-room-cast-member");
      if (castMember) {
        openStatusModal(castMember.dataset.characterId);
        return;
      }

      if (t.id === "sr-tab-chat" || t.closest?.("#sr-tab-chat")) {
        state.chatTab = "chat";
        applyChatTab();
        return;
      }
      if (t.id === "sr-tab-docs" || t.closest?.("#sr-tab-docs")) {
        state.chatTab = "docs";
        applyChatTab();
        return;
      }
      if (t.id === "sr-chat-minimize") {
        state.layout.minimized = !state.layout.minimized;
        if (!state.layout.minimized) state.unread = 0;
        saveLayout();
        applyChatLayout();
        updateUnreadBadge();
        return;
      }
      if (t.id === "sr-send") {
        await sendCurrentInput();
        return;
      }
      if (t.id === "sr-doc-compose-btn") {
        openDocumentComposeModal();
        return;
      }
      if (t.id === "sr-doc-compose-submit") {
        await submitDocumentCompose();
        return;
      }
      if (t.id === "sr-load-older") {
        await loadOlderMessages();
        return;
      }
      if (t.id === "sr-load-more") {
        await loadMoreLogMessages();
        return;
      }

      const paletteBtn = t.closest?.(".session-room-palette-btn");
      if (paletteBtn) {
        const cmd = paletteBtn.getAttribute("data-command") || "";
        if ($("sr-input")) $("sr-input").value = cmd;
        $("sr-input")?.focus();
        return;
      }

      const docCard = t.closest?.(".session-room-doc-card");
      if (docCard) {
        try {
          const doc = await SessionRoomApi.fetchDocument(docCard.dataset.messageId);
          $("sr-document-title").textContent = doc?.title || "資料";
          $("sr-document-meta").textContent = docCard.querySelector(".session-room-doc-by")?.textContent || "";
          $("sr-document-body").innerHTML = Utils.renderMultilineText(doc?.body || "");
          $("sr-document-modal")?.showModal();
        } catch (err) {
          console.error(err);
          Utils.showToast("資料の取得に失敗しました", "error");
        }
        return;
      }

      const statusBtn = t.closest?.(".session-room-status-btn");
      if (statusBtn) {
        const row = statusBtn.closest(".session-room-status-row");
        const input = row?.querySelector(".session-room-status-input");
        const delta = Number(statusBtn.getAttribute("data-delta") || 0);
        const current = Number(input?.value);
        if (!row || !input || !Number.isFinite(current)) return;
        const next = current + delta;
        input.value = String(next);
        const characterId = $("sr-status-modal")?.dataset.characterId;
        await sendStatusValue(characterId, row.dataset.label, next);
        return;
      }
    });

    $("sr-speaker")?.addEventListener("change", async () => {
      state.selectedSpeaker = $("sr-speaker").value;
      syncNpcUi();
      applyHeader();
      await refreshPalette();
    });

    $("sr-npc-name")?.addEventListener("change", () => {
      state.npcName = $("sr-npc-name").value.trim();
    });

    $("sr-visibility")?.addEventListener("change", () => {
      syncVisibilityTargets();
    });

    $("sr-input")?.addEventListener("keydown", async (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        await sendCurrentInput();
      }
    });

    $("sr-dice-only")?.addEventListener("change", async (e) => {
      if (!state.logMode) return;
      state.diceOnly = Boolean(e.target.checked);
      try {
        await reloadLogFromStart();
      } catch (err) {
        console.error(err);
        Utils.showToast("フィルターの再取得に失敗しました", "error");
      }
    });

    $("sr-status-rows")?.addEventListener("change", async (e) => {
      const input = e.target.closest?.(".session-room-status-input");
      if (!input) return;
      const row = input.closest(".session-room-status-row");
      const characterId = $("sr-status-modal")?.dataset.characterId;
      if (!row || !characterId) return;
      const raw = String(input.value ?? "").trim();
      // 空欄は送信しない。整数以外はエラー（Issue #31 R-6）
      if (raw === "") return;
      if (!/^-?\d+$/.test(raw)) {
        Utils.showToast("ステータスは整数で入力してください", "error");
        return;
      }
      const value = Number(raw);
      await sendStatusValue(characterId, row.dataset.label, value);
    });

    $("sr-scene-image-input")?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      const sceneId = state.imageInputSceneId;
      e.target.value = "";
      if (!file || !sceneId) return;
      const result = await SessionRoomApi.uploadSceneImage(file, {
        roomId: state.roomId,
        sceneId
      });
      if (!result) {
        Utils.showToast("画像のアップロードに失敗しました", "error");
        return;
      }
      Utils.showToast("シーン画像を更新しました", "success");
      const scene = state.gmScenes.find((row) => String(row.id) === String(sceneId));
      if (scene) {
        scene.image_key = result.image_key || null;
        scene.image_url = result.image_url || null;
      }
      if (String(state.snapshot?.room?.current_scene_id) === String(sceneId)) {
        applyLocalScenePointer(sceneId, result.image_key || null);
      } else {
        paintScenesModal();
      }
    });

    // リサイズ監視（CSS resize）とヘッダードラッグ
    const chat = $("sr-chat");
    const chatHead = chat?.querySelector(".session-room-chat-head");
    if (chat && chatHead) {
      StageFloat.bindStageFloatDrag({
        panel: chat,
        handle: chatHead,
        getStage: () => document.querySelector(".session-room-main"),
        isEnabled: () => !isMobile(),
        onStart() {
          state.chatDragging = true;
        },
        onPosition(pos) {
          rememberChatPosition(pos);
        },
        onEnd() {
          state.chatDragging = false;
          saveLayout();
        }
      });
    }
    if (chat && typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => {
        if (state.chatDragging || state.layoutSyncing) return;
        if (isMobile() || state.layout.minimized) return;
        const main = document.querySelector(".session-room-main");
        if (!main || main.clientWidth <= 0 || main.clientHeight <= 0) return;
        if (chat.offsetWidth <= 0 || chat.offsetHeight <= 0) return;
        state.layoutSyncing = true;
        try {
          const width = readInlinePx(chat, "width", chat.offsetWidth);
          const heightPx = readInlinePx(chat, "height", chat.offsetHeight);
          state.layout.width = Math.min(560, Math.max(320, Math.round(width)));
          state.layout.heightRatio = Math.min(1, Math.max(0.4, heightPx / main.clientHeight));
          if (Number.isFinite(state.layout.x) && Number.isFinite(state.layout.y)) {
            const pos = StageFloat.clampStageFloatPosition(
              {
                x: state.layout.x,
                y: state.layout.y,
                width: chat.offsetWidth,
                height: chat.offsetHeight
              },
              { width: main.clientWidth, height: main.clientHeight }
            );
            rememberChatPosition(pos);
          }
          saveLayout();
        } finally {
          state.layoutSyncing = false;
        }
      });
      ro.observe(chat);
    }

    window.addEventListener("resize", () => {
      applyChatLayout();
      applyBoardLayout();
      applyAudioLayout();
      layoutPanels();
    });

    const board = $("sr-board");
    const boardHead = board?.querySelector(".session-room-board-head");
    if (board && boardHead) {
      StageFloat.bindStageFloatDrag({
        panel: board,
        handle: boardHead,
        getStage: () => document.querySelector(".session-room-main"),
        isEnabled: () => !isMobile() && !board.hidden,
        onStart() {
          state.boardDragging = true;
        },
        onPosition(pos) {
          rememberBoardPosition(pos);
        },
        onEnd() {
          state.boardDragging = false;
          saveBoardLayout();
        }
      });
    }
    if (board && typeof ResizeObserver !== "undefined") {
      const boardObserver = new ResizeObserver(() => {
        if (state.boardDragging || state.boardLayoutSyncing) return;
        if (isMobile() || board.hidden) return;
        const main = document.querySelector(".session-room-main");
        if (!main || main.clientWidth <= 0 || main.clientHeight <= 0) return;
        if (board.offsetWidth <= 0 || board.offsetHeight <= 0) return;
        state.boardLayoutSyncing = true;
        try {
          const width = readInlinePx(board, "width", board.offsetWidth);
          const heightPx = readInlinePx(board, "height", board.offsetHeight);
          state.boardLayout.width = Math.min(720, Math.max(260, Math.round(width)));
          state.boardLayout.heightRatio = Math.min(0.95, Math.max(0.35, heightPx / main.clientHeight));
          if (Number.isFinite(state.boardLayout.x) && Number.isFinite(state.boardLayout.y)) {
            const pos = StageFloat.clampStageFloatPosition(
              {
                x: state.boardLayout.x,
                y: state.boardLayout.y,
                width: board.offsetWidth,
                height: board.offsetHeight
              },
              { width: main.clientWidth, height: main.clientHeight }
            );
            rememberBoardPosition(pos);
          }
          saveBoardLayout();
        } finally {
          state.boardLayoutSyncing = false;
        }
      });
      boardObserver.observe(board);
    }

    const audioPanel = $("sr-audio");
    const audioHead = audioPanel?.querySelector(".session-room-board-head");
    if (audioPanel && audioHead) {
      StageFloat.bindStageFloatDrag({
        panel: audioPanel,
        handle: audioHead,
        getStage: () => document.querySelector(".session-room-main"),
        isEnabled: () => !isMobile() && !audioPanel.hidden,
        onStart() {
          state.audioDragging = true;
        },
        onPosition(pos) {
          state.audioLayout.x = pos.x;
          state.audioLayout.y = pos.y;
          state.audioLayout.anchor = null;
          audioPanel.style.left = `${pos.x}px`;
          audioPanel.style.top = `${pos.y}px`;
        },
        onEnd() {
          state.audioDragging = false;
          saveAudioLayout();
        }
      });
    }
    $("sr-audio-volume")?.addEventListener("input", (event) => {
      writeAudioPrefs({
        volume: event.target.value,
        muted: state.audioPrefs.muted
      });
      applyAudioElementVolume();
    });
    document.addEventListener("change", async (event) => {
      const target = event.target;
      if (!target?.matches?.("[data-scene-bgm], [data-scene-se]")) return;
      const row = target.closest(".session-room-scene-row");
      const sceneId = row?.dataset?.sceneId;
      if (!sceneId || !canEditAudio()) return;
      const bgmValue = row.querySelector("[data-scene-bgm]")?.value || "keep";
      const seValue = row.querySelector("[data-scene-se]")?.value || "";
      const patch = { se_track_id: seValue || null };
      if (bgmValue === "stop") {
        patch.bgm_action = "stop";
        patch.bgm_track_id = null;
      } else if (bgmValue.startsWith("play:")) {
        patch.bgm_action = "play";
        patch.bgm_track_id = bgmValue.slice(5);
      } else {
        patch.bgm_action = "keep";
        patch.bgm_track_id = null;
      }
      try {
        await SessionRoomApi.patchScene(sceneId, patch);
      } catch (err) {
        console.error(err);
        Utils.showToast(audioErrorMessage(err, "シーンの音源設定を保存できませんでした"), "error");
        await renderScenesModal();
      }
    });
  }

  function closeMenus() {
    if ($("sr-tools-menu")) $("sr-tools-menu").hidden = true;
    if ($("sr-settings-menu")) $("sr-settings-menu").hidden = true;
  }

  async function boot() {
    await Utils.initAuthAndHeader("common-nav", "../");
    state.runId = Utils.getQueryParam("run_id");
    state.logMode = String(Utils.getQueryParam("mode") || "").toLowerCase() === "log";
    state.layout = loadLayout();
    state.boardLayout = loadBoardLayout();
    state.audioLayout = loadAudioLayout();
    state.audioEnabled = readAudioEnabled();
    state.audioPrefs = readAudioPrefs();
    if (state.logMode) {
      document.title = "セッションルームのログ | FCTZS TRPG部";
      state.audioLayout.open = false;
      const audioBar = $("sr-audio-bar");
      if (audioBar) audioBar.hidden = true;
      const audioPanel = $("sr-audio");
      if (audioPanel) audioPanel.hidden = true;
    }
    bindUi();

    if (!state.runId) {
      showGate("run_id が指定されていません。", `<a class="btn-primary" href="../sessions/index.html">卓一覧へ</a>`);
      return;
    }

    const ctx = await Utils.getCurrentUserPlayerContext({ loadProfile: false });
    if (!ctx.session) {
      showGate(
        state.logMode
          ? "ログを見るには Discord ログインが必要です。"
          : "部屋を開くには Discord ログインが必要です。",
        `<button type="button" class="btn-primary" id="sr-login">ログイン</button>`
      );
      $("sr-login")?.addEventListener("click", () => Utils.loginWithDiscord());
      return;
    }
    if (!ctx.player?.player_id) {
      showGate(
        "名簿連携が必要です。ホームで自分の名前を連携してください。",
        `<a class="btn-primary" href="../index.html">ホームで連携する</a>
         <a class="btn-secondary" href="${backHref()}">卓詳細へ戻る</a>`
      );
      return;
    }
    state.playerId = String(ctx.player.player_id);
    state.playerName = ctx.player.player_name || null;

    try {
      const ok = await reloadSnapshot({
        preferEnsure: !state.logMode,
        neverEnsure: state.logMode
      });
      if (!ok) return;

      if (state.logMode && isSessionInProgress()) {
        showGate(
          "セッション中です。部屋から見てください。",
          `<a class="btn-primary" href="${liveRoomHref()}">部屋を開く</a>
           <a class="btn-secondary" href="${backHref()}">卓詳細へ戻る</a>`
        );
        return;
      }

      await loadSupportingData();
      if (state.logMode) {
        state.writable = false;
        await loadLogMessages({ replace: true });
      }
      await loadDocuments();
      showApp();
      applyHeader();
      applySceneBackground();
      fillSpeakerSelect();
      applyWritableUi();
      applyChatTab();
      renderCast();
      renderChatLog({ stickToBottom: !state.logMode, stickToTop: state.logMode });
      renderDocumentsList();
      applyChatLayout();
      renderBoard();
      syncSpotlight();
      applyBoardLayout();
      applyAudioLayout();
      renderPanels();
      requestAnimationFrame(() => layoutPanels());
      if (!state.logMode) {
        await refreshPalette();
        startRealtime();
      }
    } catch (err) {
      console.error(err);
      showGate(
        state.logMode ? "ログの読み込みに失敗しました。" : "部屋の読み込みに失敗しました。",
        `<button type="button" class="btn-primary" id="sr-retry">再試行</button>
         <a class="btn-secondary" href="${backHref()}">卓詳細へ戻る</a>`
      );
      $("sr-retry")?.addEventListener("click", () => location.reload());
    }
  }

  Utils.domReady(boot);
})();
