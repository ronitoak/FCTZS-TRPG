"use strict";

/**
 * セッションルームの楽観表示（Issue #93）。純関数と行の組み立て。
 */
(function (global) {
  const LOCAL_ID_PREFIX = "local:";

  function newLocalId() {
    if (global.crypto && typeof global.crypto.randomUUID === "function") {
      return global.crypto.randomUUID();
    }
    return `l-${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`;
  }

  function localRowId(localId) {
    return `${LOCAL_ID_PREFIX}${localId}`;
  }

  function isLocalRowId(id) {
    return id != null && String(id).startsWith(LOCAL_ID_PREFIX);
  }

  function chatKindForVisibility(visibility) {
    return visibility === "gm" || visibility === "selected" ? "secret_chat" : "chat";
  }

  function diceKindForVisibility(visibility) {
    return visibility === "gm" || visibility === "selected" ? "secret_dice" : "dice";
  }

  function nextPendingSeq(messages, bump = 1) {
    const RT = global.SessionRealtime;
    const base = RT ? RT.maxMessageSeq(messages) : 0;
    return Math.max(0, base) + bump;
  }

  function buildPendingChat({
    clientNonce,
    body,
    visibility = "all",
    speakerLabel = null,
    senderPlayerId = null,
    senderCharacterId = null,
    messages = []
  }) {
    const kind = chatKindForVisibility(visibility);
    return {
      id: localRowId(clientNonce),
      client_nonce: clientNonce,
      kind,
      body,
      speaker_label: speakerLabel,
      sender_player_id: senderPlayerId,
      sender_character_id: senderCharacterId,
      seq: nextPendingSeq(messages),
      created_at: new Date().toISOString(),
      optimistic_pending: true
    };
  }

  function buildPendingDocument({
    clientNonce,
    title,
    speakerLabel = null,
    senderPlayerId = null,
    senderCharacterId = null,
    messages = []
  }) {
    return {
      id: localRowId(clientNonce),
      client_nonce: clientNonce,
      kind: "document",
      title,
      body: null,
      speaker_label: speakerLabel,
      sender_player_id: senderPlayerId,
      sender_character_id: senderCharacterId,
      seq: nextPendingSeq(messages),
      created_at: new Date().toISOString(),
      optimistic_pending: true
    };
  }

  function buildPendingDice({
    localId,
    command,
    visibility = "all",
    speakerLabel = null,
    senderPlayerId = null,
    senderCharacterId = null,
    messages = []
  }) {
    const id = localRowId(localId);
    const kind = diceKindForVisibility(visibility);
    return {
      id,
      kind,
      dice_command: command,
      speaker_label: speakerLabel,
      sender_player_id: senderPlayerId,
      sender_character_id: senderCharacterId,
      seq: nextPendingSeq(messages),
      created_at: new Date().toISOString(),
      optimistic_pending: true
    };
  }

  function adoptServerMessage(existing, message, clientNonce) {
    const RT = global.SessionRealtime;
    if (!RT || !message) return Array.isArray(existing) ? existing.slice() : [];
    const row = clientNonce && !message.client_nonce
      ? { ...message, client_nonce: clientNonce }
      : { ...message };
    delete row.optimistic_pending;
    return RT.mergeMessages(existing, [row]);
  }

  function adoptDiceMessage(existing, localId, message) {
    const RT = global.SessionRealtime;
    if (!RT) return Array.isArray(existing) ? existing.slice() : [];
    let list = removeMessageById(existing, localRowId(localId));
    if (message) {
      const row = { ...message };
      delete row.optimistic_pending;
      list = RT.mergeMessages(list, [row]);
    }
    return list;
  }

  function removeMessageById(messages, id) {
    const key = id != null ? String(id) : "";
    if (!key) return Array.isArray(messages) ? messages.slice() : [];
    return (Array.isArray(messages) ? messages : []).filter(
      (row) => row && String(row.id) !== key
    );
  }

  function removeMessageByClientNonce(messages, clientNonce) {
    const nonce = clientNonce != null ? String(clientNonce) : "";
    if (!nonce) return Array.isArray(messages) ? messages.slice() : [];
    return (Array.isArray(messages) ? messages : []).filter(
      (row) => row && String(row.client_nonce || "") !== nonce
    );
  }

  function findStatus(statuses, characterId, label) {
    return (Array.isArray(statuses) ? statuses : []).find(
      (row) => String(row?.character_id) === String(characterId)
        && String(row?.label) === String(label)
    ) || null;
  }

  /** max_value は基準値。値はクランプしない。 */
  function patchStatusValue(statuses, characterId, label, value) {
    const list = (Array.isArray(statuses) ? statuses : []).slice();
    const idx = list.findIndex(
      (row) => String(row?.character_id) === String(characterId)
        && String(row?.label) === String(label)
    );
    if (idx >= 0) {
      list[idx] = { ...list[idx], value };
    }
    return list;
  }

  function sortedScenes(scenes) {
    return (Array.isArray(scenes) ? scenes : []).slice()
      .sort((a, b) => Number(a.sort_order) - Number(b.sort_order));
  }

  function buildPendingScene({ localId, name, sortOrder }) {
    return {
      id: localRowId(localId),
      name: name != null ? String(name) : "",
      sort_order: sortOrder,
      image_key: null,
      image_url: null,
      optimistic_pending: true
    };
  }

  function replaceLocalScene(scenes, localId, scene) {
    const key = localRowId(localId);
    const list = (Array.isArray(scenes) ? scenes : []).filter(
      (row) => String(row?.id) !== key
    );
    if (scene) list.push(scene);
    return sortedScenes(list);
  }

  function removeLocalScene(scenes, localId) {
    return replaceLocalScene(scenes, localId, null);
  }

  function swapSceneSortOrder(scenes, sceneIdA, sceneIdB) {
    const list = (Array.isArray(scenes) ? scenes : []).map((row) => ({ ...row }));
    const a = list.find((row) => String(row.id) === String(sceneIdA));
    const b = list.find((row) => String(row.id) === String(sceneIdB));
    if (!a || !b) return list;
    const orderA = Number(a.sort_order);
    const orderB = Number(b.sort_order);
    a.sort_order = orderB;
    b.sort_order = orderA;
    return sortedScenes(list);
  }

  function patchSceneField(scenes, sceneId, patch) {
    const list = (Array.isArray(scenes) ? scenes : []).map((row) => (
      String(row.id) === String(sceneId) ? { ...row, ...patch } : row
    ));
    return sortedScenes(list);
  }

  function removeSceneById(scenes, sceneId) {
    return (Array.isArray(scenes) ? scenes : []).filter(
      (row) => String(row?.id) !== String(sceneId)
    );
  }

  function captureRoomScenePointer(room) {
    if (!room || typeof room !== "object") {
      return { current_scene_id: null, current_scene_image_key: null };
    }
    return {
      current_scene_id: room.current_scene_id ?? null,
      current_scene_image_key: room.current_scene_image_key ?? null
    };
  }

  function buildPlacingPanel({ localId, title = "", description = "", panels = [] }) {
    const z = panels.reduce((max, row) => Math.max(max, Number(row?.z_order) || 0), 0) + 1;
    return {
      id: localRowId(localId),
      title: title != null ? String(title) : "",
      description: description != null ? String(description) : "",
      x_pct: 10,
      y_pct: 10,
      width_pct: 25,
      z_order: z,
      visible: true,
      image_url: null,
      optimistic_placing: true
    };
  }

  function removeLocalPanel(panels, localId) {
    const key = localRowId(localId);
    return (Array.isArray(panels) ? panels : []).filter(
      (row) => String(row?.id) !== key
    );
  }

  function patchPanelInList(panels, panelId, patch) {
    return (Array.isArray(panels) ? panels : []).map((row) => (
      String(row.id) === String(panelId) ? { ...row, ...patch } : row
    ));
  }

  function removePanelById(panels, panelId) {
    return (Array.isArray(panels) ? panels : []).filter(
      (row) => String(row?.id) !== String(panelId)
    );
  }

  /** BGM ボタンの UI だけ先に切り替える（再生はサーバー確定後）。 */
  function bgmUiFromIntent(audio, { action, trackId }) {
    const base = audio && typeof audio === "object" ? audio : {};
    const tracks = [...(base.bgm_tracks || []), ...(base.se_tracks || [])];
    const prev = base.bgm || {};
    if (action === "stop") {
      return {
        track_id: null,
        playing: false,
        started_at: null,
        base_position_sec: 0,
        title: "",
        audio_url: null
      };
    }
    if (action === "pause") {
      return {
        track_id: prev.track_id ?? trackId ?? null,
        playing: false,
        started_at: null,
        base_position_sec: Number(prev.base_position_sec) || 0,
        title: prev.title != null ? String(prev.title) : "",
        audio_url: prev.audio_url || null
      };
    }
    const track = tracks.find((row) => String(row.id) === String(trackId));
    return {
      track_id: trackId,
      playing: true,
      started_at: new Date().toISOString(),
      base_position_sec: 0,
      title: track ? track.title : "",
      audio_url: track ? track.audio_url : null
    };
  }

  const api = Object.freeze({
    LOCAL_ID_PREFIX,
    newLocalId,
    localRowId,
    isLocalRowId,
    chatKindForVisibility,
    diceKindForVisibility,
    nextPendingSeq,
    buildPendingChat,
    buildPendingDocument,
    buildPendingDice,
    adoptServerMessage,
    adoptDiceMessage,
    removeMessageById,
    removeMessageByClientNonce,
    findStatus,
    patchStatusValue,
    buildPendingScene,
    replaceLocalScene,
    removeLocalScene,
    swapSceneSortOrder,
    patchSceneField,
    removeSceneById,
    captureRoomScenePointer,
    buildPlacingPanel,
    removeLocalPanel,
    patchPanelInList,
    removePanelById,
    bgmUiFromIntent,
    sortedScenes
  });

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.SessionOptimistic = api;
})(typeof window !== "undefined" ? window : globalThis);