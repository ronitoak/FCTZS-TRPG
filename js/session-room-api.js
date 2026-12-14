"use strict";

/**
 * セッションルーム API / Realtime 集約（Issue #9）。
 * エンドポイント文字列はここに閉じ、画面本体へ散らさない。
 */
(() => {
  const INITIAL_MESSAGE_LIMIT = 80;
  /** Issue #11: ログ閲覧の1回取得件数（Worker 上限キャップに合わせる） */
  const LOG_MESSAGE_LIMIT = 500;
  const DICE_FILTER_KINDS = Object.freeze(["dice", "secret_dice"]);
  const REALTIME_TABLES = Object.freeze([
    "session_rooms",
    "session_messages",
    "session_room_statuses",
    "session_room_board_images",
    "session_room_panels",
    "session_room_audio_tracks",
    "session_scenes"
  ]);

  function parseApiError(err) {
    const text = err && err.message != null ? String(err.message) : String(err || "");
    const jsonMatch = text.match(/\{[\s\S]*\}$/);
    if (jsonMatch) {
      try {
        const body = JSON.parse(jsonMatch[0]);
        return {
          status: Number(text.slice(0, 3)) || 0,
          error: body.error || body.message || text,
          detail: body.detail || body.reason || null,
          reason: body.reason || null,
          raw: body
        };
      } catch (_) { /* fallthrough */ }
    }
    return { status: Number(text.slice(0, 3)) || 0, error: text, detail: null, reason: null, raw: null };
  }

  async function ensureRoom(runId, { limit = INITIAL_MESSAGE_LIMIT } = {}) {
    return Utils.apiPost("session-rooms/ensure", { run_id: runId, limit });
  }

  async function getRoom(runId, { limit = INITIAL_MESSAGE_LIMIT } = {}) {
    return Utils.apiGet(
      `session-rooms?run_id=${encodeURIComponent(runId)}&limit=${encodeURIComponent(limit)}`
    );
  }

  async function closeRoom(roomId) {
    return Utils.apiPost("session-rooms/close", { room_id: roomId });
  }

  async function listScenes(roomId) {
    return Utils.apiGet(`session-scenes?room_id=${encodeURIComponent(roomId)}`);
  }

  async function createScene(roomId, name, sortOrder = null) {
    const payload = { room_id: roomId, name };
    if (sortOrder != null) payload.sort_order = sortOrder;
    return Utils.apiPost("session-scenes", payload);
  }

  async function patchScene(sceneId, patch) {
    return Utils.apiPatch("session-scenes", patch, `id=${encodeURIComponent(sceneId)}`);
  }

  async function deleteScene(sceneId) {
    return Utils.apiDelete(`session-scenes?id=${encodeURIComponent(sceneId)}`);
  }

  async function switchScene(roomId, sceneId) {
    return Utils.apiPost("session-rooms/switch-scene", { room_id: roomId, scene_id: sceneId });
  }

  async function uploadSceneImage(file, { roomId, sceneId }) {
    return Utils.uploadSessionSceneImage(file, { roomId, sceneId });
  }

  async function clearSceneImage({ roomId, sceneId }) {
    return Utils.deleteSessionSceneImage({ roomId, sceneId });
  }

  async function fetchMessages(roomId, {
    afterSeq = null,
    beforeSeq = null,
    latest = false,
    fromStart = false,
    limit = INITIAL_MESSAGE_LIMIT,
    includeSystem = false,
    kinds = null
  } = {}) {
    const params = new URLSearchParams();
    params.set("room_id", roomId);
    params.set("limit", String(limit));
    if (afterSeq != null && Number(afterSeq) > 0) params.set("after_seq", String(afterSeq));
    if (beforeSeq != null && Number(beforeSeq) > 0) params.set("before_seq", String(beforeSeq));
    if (fromStart) params.set("latest", "0");
    else if (latest) params.set("latest", "1");
    if (includeSystem) params.set("include_system", "1");
    if (Array.isArray(kinds) && kinds.length) {
      params.set("kinds", kinds.join(","));
    }
    return Utils.apiGet(`session-messages?${params.toString()}`);
  }

  /** 秘匿行の到着後、その1件だけを取る。 */
  async function fetchMessage(roomId, messageId) {
    const params = new URLSearchParams();
    params.set("room_id", roomId);
    params.set("message_id", messageId);
    params.set("limit", "1");
    params.set("latest", "0");
    return Utils.apiGet(`session-messages?${params.toString()}`);
  }

  async function postChat(roomId, {
    body,
    senderCharacterId = null,
    speakerLabel = null,
    visibility = "all",
    visibleToPlayerIds = [],
    clientNonce = null
  }) {
    const payload = {
      room_id: roomId,
      kind: "chat",
      body,
      sender_character_id: senderCharacterId,
      speaker_label: speakerLabel,
      visibility: visibility === "gm" || visibility === "selected" ? visibility : "all"
    };
    if (payload.visibility === "selected") {
      payload.visible_to_player_ids = Array.isArray(visibleToPlayerIds)
        ? visibleToPlayerIds.map((id) => String(id)).filter(Boolean)
        : [];
    }
    if (typeof clientNonce === "string" && clientNonce !== "") payload.client_nonce = clientNonce;
    return Utils.apiPost("session-messages", payload);
  }

  async function postDocument(roomId, {
    title,
    body,
    senderCharacterId = null,
    speakerLabel = null,
    clientNonce = null
  }) {
    const payload = {
      room_id: roomId,
      kind: "document",
      title,
      body,
      sender_character_id: senderCharacterId,
      speaker_label: speakerLabel
    };
    if (typeof clientNonce === "string" && clientNonce !== "") payload.client_nonce = clientNonce;
    return Utils.apiPost("session-messages", payload);
  }

  async function postDice(roomId, {
    command,
    visibility = "all",
    visibleToPlayerIds = [],
    senderCharacterId = null,
    speakerLabel = null
  }) {
    const payload = {
      room_id: roomId,
      command,
      visibility: visibility === "gm" || visibility === "selected" ? visibility : "all",
      sender_character_id: senderCharacterId,
      speaker_label: speakerLabel
    };
    if (payload.visibility === "selected") {
      payload.visible_to_player_ids = Array.isArray(visibleToPlayerIds)
        ? visibleToPlayerIds.map((id) => String(id)).filter(Boolean)
        : [];
    }
    return Utils.apiPost("session-dice-rolls", payload);
  }

  async function fetchDocument(messageId) {
    return Utils.apiGet(
      `session-message-documents?message_id=${encodeURIComponent(messageId)}`
    );
  }

  /** 資料タブの一覧。本文は含まない。並びは新しい順。 */
  async function listDocuments(roomId) {
    return Utils.apiGet(
      `session-rooms/documents?room_id=${encodeURIComponent(roomId)}`
    );
  }

  async function uploadBoardImage(file, { roomId, title = "" } = {}) {
    return Utils.uploadSessionBoardImage(file, { roomId, title });
  }

  async function updateBoardImageTitle(roomId, boardImageId, title) {
    return Utils.apiPatch("session-board-images", {
      room_id: roomId,
      board_image_id: boardImageId,
      title
    });
  }

  async function deleteBoardImage(roomId, boardImageId) {
    return Utils.apiDeleteJson("session-board-images", {
      room_id: roomId,
      board_image_id: boardImageId
    });
  }

  async function startSpotlight(roomId, boardImageId) {
    return Utils.apiPost("session-rooms/spotlight", {
      room_id: roomId,
      board_image_id: boardImageId
    });
  }

  async function clearSpotlight(roomId) {
    return Utils.apiPost("session-rooms/spotlight", {
      room_id: roomId,
      clear: true
    });
  }

  async function uploadPanel(file, { roomId, title = "", description = "" } = {}) {
    return Utils.uploadSessionPanelImage(file, { roomId, title, description });
  }

  async function patchPanel(roomId, panelId, patch) {
    return Utils.apiPatch("session-panels", {
      room_id: roomId,
      panel_id: panelId,
      ...(patch && typeof patch === "object" ? patch : {})
    });
  }

  async function deletePanel(roomId, panelId) {
    return Utils.apiDeleteJson("session-panels", {
      room_id: roomId,
      panel_id: panelId
    });
  }

  async function uploadSpotlightImage(file, { roomId, title = "", addToBoard = false } = {}) {
    return Utils.uploadSessionSpotlightImage(file, { roomId, title, addToBoard });
  }

  async function uploadAudioTrack(file, { roomId, kind, title = "" } = {}) {
    return Utils.uploadSessionAudioTrack(file, { roomId, kind, title });
  }

  async function updateAudioTrackTitle(roomId, trackId, title) {
    return Utils.apiPatch("session-audio-tracks", {
      room_id: roomId,
      track_id: trackId,
      title
    });
  }

  async function deleteAudioTrack(roomId, trackId) {
    return Utils.apiDeleteJson("session-audio-tracks", {
      room_id: roomId,
      track_id: trackId
    });
  }

  async function setBgm(roomId, { action, trackId = null } = {}) {
    const payload = { room_id: roomId, action };
    if (trackId) payload.track_id = trackId;
    return Utils.apiPost("session-rooms/bgm", payload);
  }

  async function fireSe(roomId, trackId) {
    return Utils.apiPost("session-rooms/se", { room_id: roomId, track_id: trackId });
  }

  async function patchStatus(roomId, characterId, label, value) {
    return Utils.apiPatch("session-room-statuses", {
      room_id: roomId,
      character_id: characterId,
      label,
      value
    });
  }

  /**
   * Realtime 購読。公開行のペイロードを呼び出し側がそのまま適用する。
   * secrets / documents は購読しない。
   * @returns {{ unsubscribe: () => void }}
   */
  function subscribeRoom(roomId, handlers = {}) {
    if (!window.supabase?.channel) {
      return { unsubscribe() {} };
    }
    const filter = `room_id=eq.${roomId}`;
    const channel = window.supabase.channel(`session-room:${roomId}`);

    channel.on(
      "postgres_changes",
      { event: "*", schema: "public", table: "session_rooms", filter: `id=eq.${roomId}` },
      (payload) => handlers.onRoom?.(payload)
    );
    channel.on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "session_messages", filter },
      (payload) => handlers.onMessage?.(payload)
    );
    channel.on(
      "postgres_changes",
      { event: "*", schema: "public", table: "session_room_statuses", filter },
      (payload) => handlers.onStatus?.(payload)
    );

    channel.subscribe((status) => {
      if (handlers.onSubscribeStatus) handlers.onSubscribeStatus(status);
    });

    // 掲示テーブルは別チャンネル。未作成でも部屋チャンネルの購読を落とさない。
    let boardChannel = null;
    if (typeof handlers.onBoard === "function") {
      boardChannel = window.supabase.channel(`session-room-board:${roomId}`);
      boardChannel.on(
        "postgres_changes",
        { event: "*", schema: "public", table: "session_room_board_images", filter },
        (payload) => handlers.onBoard?.(payload)
      );
      boardChannel.subscribe();
    }

    // パネル表は別チャンネル。未作成でも部屋チャンネルの購読を落とさない。
    // 非表示行は PL の RLS に乗らないので、サーバーは session_rooms の更新も合図にする。
    let panelChannel = null;
    if (typeof handlers.onPanel === "function") {
      panelChannel = window.supabase.channel(`session-room-panels:${roomId}`);
      panelChannel.on(
        "postgres_changes",
        { event: "*", schema: "public", table: "session_room_panels", filter },
        (payload) => handlers.onPanel?.(payload)
      );
      panelChannel.subscribe();
    }

    // シーン行は GM の RLS にだけ乗る。PL には届かない。
    let sceneChannel = null;
    if (typeof handlers.onScene === "function") {
      sceneChannel = window.supabase.channel(`session-room-scenes:${roomId}`);
      sceneChannel.on(
        "postgres_changes",
        { event: "*", schema: "public", table: "session_scenes", filter },
        (payload) => handlers.onScene?.(payload)
      );
      sceneChannel.subscribe();
    }

    // 音源表は別チャンネル。未作成でも部屋チャンネルの購読を落とさない。
    // 再生状態そのものは session_rooms の列変更として届く。
    let audioChannel = null;
    if (typeof handlers.onAudio === "function") {
      audioChannel = window.supabase.channel(`session-room-audio:${roomId}`);
      audioChannel.on(
        "postgres_changes",
        { event: "*", schema: "public", table: "session_room_audio_tracks", filter },
        (payload) => handlers.onAudio?.(payload)
      );
      audioChannel.subscribe();
    }

    return {
      unsubscribe() {
        try {
          window.supabase.removeChannel(channel);
        } catch (err) {
          console.warn("Realtime unsubscribe failed", err);
        }
        if (boardChannel) {
          try {
            window.supabase.removeChannel(boardChannel);
          } catch (err) {
            console.warn("Board realtime unsubscribe failed", err);
          }
        }
        if (panelChannel) {
          try {
            window.supabase.removeChannel(panelChannel);
          } catch (err) {
            console.warn("Panel realtime unsubscribe failed", err);
          }
        }
        if (audioChannel) {
          try {
            window.supabase.removeChannel(audioChannel);
          } catch (err) {
            console.warn("Audio realtime unsubscribe failed", err);
          }
        }
        if (sceneChannel) {
          try {
            window.supabase.removeChannel(sceneChannel);
          } catch (err) {
            console.warn("Scene realtime unsubscribe failed", err);
          }
        }
      }
    };
  }

  window.SessionRoomApi = Object.freeze({
    INITIAL_MESSAGE_LIMIT,
    LOG_MESSAGE_LIMIT,
    DICE_FILTER_KINDS,
    REALTIME_TABLES,
    parseApiError,
    ensureRoom,
    getRoom,
    closeRoom,
    listScenes,
    createScene,
    patchScene,
    deleteScene,
    switchScene,
    uploadSceneImage,
    clearSceneImage,
    fetchMessages,
    fetchMessage,
    postChat,
    postDocument,
    postDice,
    fetchDocument,
    listDocuments,
    uploadBoardImage,
    uploadPanel,
    patchPanel,
    deletePanel,
    updateBoardImageTitle,
    deleteBoardImage,
    startSpotlight,
    clearSpotlight,
    uploadSpotlightImage,
    uploadAudioTrack,
    updateAudioTrackTitle,
    deleteAudioTrack,
    setBgm,
    fireSe,
    patchStatus,
    subscribeRoom
  });
})();
