"use strict";

/**
 * セッションルームの Realtime ペイロード適用（Issue #92）。
 * 公開行だけを画面用に落とす。秘匿本文・秘匿ダイス結果・system 行は載せない。
 * 楽観表示そのものは扱わない。client_nonce が同じ pending 行があれば置き換える。
 */
(function (global) {
  const CLIENT_NONCE_MAX = 128;
  const SECRET_KINDS = Object.freeze(["secret_chat", "secret_dice"]);

  function normalizeClientNonce(raw) {
    if (raw == null || raw === "") return { ok: true, clientNonce: null };
    if (typeof raw !== "string") {
      return { ok: false, error: "client_nonce must be a string" };
    }
    if (raw.length > CLIENT_NONCE_MAX) {
      return { ok: false, error: "client_nonce too long" };
    }
    return { ok: true, clientNonce: raw };
  }

  function newClientNonce() {
    if (global.crypto && typeof global.crypto.randomUUID === "function") {
      return global.crypto.randomUUID();
    }
    return `n-${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`;
  }

  function publicUrl(key, r2PublicUrl, allowed) {
    const text = key != null ? String(key).trim() : "";
    if (!text || text.includes("..") || text.includes("\\")) return null;
    if (typeof allowed === "function" && !allowed(text)) return null;
    const base = r2PublicUrl != null ? String(r2PublicUrl).replace(/\/+$/, "") : "";
    if (!base) return null;
    return `${base}/${text}`;
  }

  function isSceneKey(key) {
    return key.startsWith("scenes/");
  }

  function isPanelKey(key) {
    return key.startsWith("panels/");
  }

  function isBoardOrSpotlightKey(key) {
    return key.startsWith("board/") || key.startsWith("spotlight/");
  }

  function isAudioKey(key) {
    return key.startsWith("audio/");
  }

  function sceneImageUrlFromKey(imageKey, r2PublicUrl) {
    return publicUrl(imageKey, r2PublicUrl, isSceneKey);
  }

  function panelImageUrlFromKey(imageKey, r2PublicUrl) {
    return publicUrl(imageKey, r2PublicUrl, isPanelKey);
  }

  function roomImageUrlFromKey(imageKey, r2PublicUrl) {
    return publicUrl(imageKey, r2PublicUrl, isBoardOrSpotlightKey);
  }

  function audioUrlFromKey(audioKey, r2PublicUrl) {
    return publicUrl(audioKey, r2PublicUrl, isAudioKey);
  }

  /**
   * supabase-js の postgres_changes ペイロードを { event, row } にする。
   * DELETE は old、それ以外は new。
   */
  function realtimeChange(payload) {
    const event = String(payload?.eventType || payload?.event || "").toUpperCase();
    if (event === "DELETE") {
      return { event: "DELETE", row: payload?.old || null };
    }
    return { event: event || "UPDATE", row: payload?.new || null };
  }

  /**
   * 参加者の messages SELECT 前提。system は届かないものとして落とす。
   * 秘匿の本文と dice_result は、行に混ざっていても付けない。
   */
  function projectRealtimeMessage(row) {
    if (!row || row.id == null) return null;
    const kind = String(row.kind || "");
    if (kind === "system") return null;
    const projected = {
      id: row.id,
      room_id: row.room_id ?? null,
      seq: row.seq,
      kind,
      sender_player_id: row.sender_player_id ?? null,
      sender_character_id: row.sender_character_id ?? null,
      speaker_label: row.speaker_label ?? null,
      dice_command: row.dice_command ?? null,
      system_scene_id: row.system_scene_id ?? null,
      created_at: row.created_at ?? null
    };
    if (typeof row.client_nonce === "string" && row.client_nonce !== "") {
      projected.client_nonce = row.client_nonce;
    }
    if (kind === "secret_chat" || kind === "secret_dice") return projected;
    if (kind === "dice") {
      projected.dice_result = row.dice_result != null ? row.dice_result : null;
      return projected;
    }
    if (kind === "document") {
      projected.body = null;
      if (row.title != null && String(row.title) !== "") projected.title = String(row.title);
      return projected;
    }
    projected.body = row.body ?? null;
    return projected;
  }

  function maxMessageSeq(messages) {
    let max = 0;
    for (const row of Array.isArray(messages) ? messages : []) {
      // 楽観行の仮 seq は取りこぼし判定に使わない。
      if (row?.optimistic_pending === true) continue;
      const n = Number(row?.seq);
      if (Number.isFinite(n) && n > max) max = n;
    }
    return max;
  }

  /**
   * 受信 seq が既知の最大より 2 以上先なら、欠けた範囲を API で取り直す。
   * 既知が 0 のときは初期取得に任せ、ここでは穴にしない。
   */
  function gapBeforeInsert(knownMaxSeq, incomingSeq) {
    const max = Number(knownMaxSeq) || 0;
    const seq = Number(incomingSeq);
    if (!Number.isFinite(seq) || seq <= 0) return null;
    if (max <= 0) return null;
    if (seq > max + 1) return { afterSeq: max };
    return null;
  }

  function planMessageInsert(row, knownMaxSeq) {
    const message = projectRealtimeMessage(row);
    if (!message) return { ignore: true };
    const kind = String(message.kind || "");
    return {
      ignore: false,
      message,
      gap: gapBeforeInsert(knownMaxSeq, message.seq),
      fetchSecret: SECRET_KINDS.includes(kind),
      fetchDocumentTitle: kind === "document" && (message.title == null || message.title === "")
    };
  }

  function mergeMessageFields(prev, next) {
    if (!prev) return next;
    if (!next) return prev;
    const kind = String(next.kind || prev.kind || "");
    const merged = { ...prev, ...next };
    if (kind === "secret_chat") {
      const nextBody = next.body != null && String(next.body) !== "" ? next.body : null;
      if (nextBody != null) merged.body = nextBody;
      else if (prev.body != null && String(prev.body) !== "") merged.body = prev.body;
      else delete merged.body;
    }
    if (kind === "secret_dice") {
      if (next.dice_result != null) merged.dice_result = next.dice_result;
      else if (prev.dice_result != null) merged.dice_result = prev.dice_result;
      else delete merged.dice_result;
    }
    if (kind === "document") {
      const title = next.title != null && String(next.title) !== ""
        ? next.title
        : prev.title;
      if (title != null && String(title) !== "") merged.title = title;
      merged.body = null;
    }
    const nextId = next.id != null ? String(next.id) : "";
    if (nextId && !nextId.startsWith("local:")) {
      delete merged.optimistic_pending;
      delete merged.optimistic_placing;
    }
    if (merged.optimistic_pending === true && (kind === "dice" || kind === "secret_dice")) {
      delete merged.dice_result;
    }
    return merged;
  }

  function messageNonce(row) {
    return row && typeof row.client_nonce === "string" && row.client_nonce !== ""
      ? row.client_nonce
      : "";
  }

  function sameTrimmedText(left, right) {
    return String(left || "").trim() === String(right || "").trim();
  }

  /**
   * nonce がどちら側にも無いときだけ、送信者・kind・本文（ダイスはコマンド）と時刻で見る。
   * nonce がある行には使わない。ダイスは client_nonce を付けないため、この経路だけを使う。
   */
  function pendingWithoutNonceIndex(list, incoming) {
    if (messageNonce(incoming)) return -1;
    if (incoming?.optimistic_pending === true) return -1;
    const kind = String(incoming?.kind || "");
    const sender = incoming?.sender_player_id != null ? String(incoming.sender_player_id) : "";
    if (!sender || !kind) return -1;
    const now = Date.now();
    for (let index = 0; index < list.length; index += 1) {
      const row = list[index];
      if (!row || row.optimistic_pending !== true) continue;
      if (messageNonce(row)) continue;
      if (String(row.kind || "") !== kind) continue;
      if (String(row.sender_player_id || "") !== sender) continue;
      const leftRaw = Date.parse(row.created_at || "");
      const rightRaw = Date.parse(incoming.created_at || "");
      const left = Number.isFinite(leftRaw) ? leftRaw : now;
      const right = Number.isFinite(rightRaw) ? rightRaw : now;
      if (Math.abs(left - right) > 120000) continue;
      if (kind === "dice" || kind === "secret_dice") {
        if (!sameTrimmedText(row.dice_command, incoming.dice_command)) continue;
        return index;
      }
      if (kind === "document") {
        if (!sameTrimmedText(row.title, incoming.title)) continue;
        return index;
      }
      if (kind === "chat" || kind === "secret_chat") {
        if (incoming.body == null || String(incoming.body) === "") continue;
        if (!sameTrimmedText(row.body, incoming.body)) continue;
        return index;
      }
    }
    return -1;
  }

  /**
   * id が同じ行、または client_nonce が同じ行を 1 件にまとめる。
   * nonce が無い行だけ、送信者・kind・本文の近接一致を使う。
   */
  function mergeMessages(existing, incoming) {
    const list = (Array.isArray(existing) ? existing : []).map((row) => ({ ...row }));
    for (const raw of Array.isArray(incoming) ? incoming : []) {
      if (!raw || raw.id == null && (raw.client_nonce == null || raw.client_nonce === "")) continue;
      const id = raw.id != null ? String(raw.id) : "";
      const nonce = messageNonce(raw);
      let index = -1;
      if (id) index = list.findIndex((row) => row && String(row.id) === id);
      if (index < 0 && nonce) {
        index = list.findIndex((row) => row && messageNonce(row) === nonce);
      }
      if (index < 0) index = pendingWithoutNonceIndex(list, raw);
      if (index >= 0) list[index] = mergeMessageFields(list[index], raw);
      else list.push(raw);
    }
    return list.sort((a, b) => {
      const diff = (Number(a?.seq) || 0) - (Number(b?.seq) || 0);
      if (diff !== 0) return diff;
      return String(a?.id || "").localeCompare(String(b?.id || ""));
    });
  }

  function applyStatusRow(statuses, row) {
    const list = Array.isArray(statuses) ? statuses.slice() : [];
    if (!row || row.id == null) return list;
    const next = {
      id: row.id,
      room_id: row.room_id ?? null,
      character_id: row.character_id ?? null,
      label: row.label,
      value: row.value,
      max_value: row.max_value ?? null,
      sort_order: row.sort_order,
      updated_by: row.updated_by ?? null,
      updated_at: row.updated_at ?? null
    };
    const index = list.findIndex((item) => item && String(item.id) === String(row.id));
    if (index >= 0) list[index] = next;
    else list.push(next);
    return list;
  }

  function removeById(list, id) {
    const key = id != null ? String(id) : "";
    if (!key) return Array.isArray(list) ? list.slice() : [];
    return (Array.isArray(list) ? list : []).filter((item) => item && String(item.id) !== key);
  }

  function upsertById(list, item) {
    const rows = Array.isArray(list) ? list.slice() : [];
    if (!item || item.id == null) return rows;
    const index = rows.findIndex((row) => row && String(row.id) === String(item.id));
    if (index >= 0) rows[index] = item;
    else rows.push(item);
    return rows;
  }

  function panelIsVisible(row) {
    const value = row?.visible;
    if (value === false || value === "false" || value === 0 || value === "0") return false;
    return true;
  }

  function presentPanelRow(row, r2PublicUrl) {
    if (!row || row.id == null) return null;
    const key = row.image_key != null ? String(row.image_key) : "";
    const x = Number(row.x_pct);
    const y = Number(row.y_pct);
    const width = Number(row.width_pct);
    const z = Number(row.z_order);
    return {
      id: row.id,
      title: row.title != null ? String(row.title) : "",
      description: row.description != null ? String(row.description) : "",
      x_pct: Number.isFinite(x) ? x : row.x_pct,
      y_pct: Number.isFinite(y) ? y : row.y_pct,
      width_pct: Number.isFinite(width) ? width : row.width_pct,
      z_order: Number.isFinite(z) ? z : row.z_order,
      visible: panelIsVisible(row),
      image_url: key ? panelImageUrlFromKey(key, r2PublicUrl) : (row.image_url || null)
    };
  }

  /**
   * PL には visible だけ。非表示は行ごと入れない（RLS と同じ前提）。
   * 座標はクランプしない。
   */
  function applyPanelChange(panels, change, { isGm = false, r2PublicUrl = "" } = {}) {
    const event = change?.event || "UPDATE";
    const row = change?.row;
    const id = row?.id;
    if (event === "DELETE") return removeById(panels, id);
    if (!isGm && row && !panelIsVisible(row)) return removeById(panels, id);
    const presented = presentPanelRow(row, r2PublicUrl);
    if (!presented) return Array.isArray(panels) ? panels.slice() : [];
    return upsertById(panels, presented);
  }

  function presentBoardRow(row, r2PublicUrl) {
    if (!row || row.id == null) return null;
    const key = row.image_key != null ? String(row.image_key) : "";
    return {
      id: row.id,
      title: row.title != null ? String(row.title) : "",
      image_url: key ? roomImageUrlFromKey(key, r2PublicUrl) : (row.image_url || null),
      sort_order: Number.isFinite(Number(row.sort_order)) ? Number(row.sort_order) : 0
    };
  }

  function applyBoardChange(images, change, r2PublicUrl) {
    const event = change?.event || "UPDATE";
    const row = change?.row;
    if (event === "DELETE") return removeById(images, row?.id);
    const presented = presentBoardRow(row, r2PublicUrl);
    if (!presented) return Array.isArray(images) ? images.slice() : [];
    return upsertById(images, presented);
  }

  function presentAudioTrack(row, r2PublicUrl) {
    if (!row || row.id == null) return null;
    const key = row.audio_key != null ? String(row.audio_key) : "";
    return {
      id: row.id,
      kind: row.kind != null ? String(row.kind) : "",
      title: row.title != null ? String(row.title) : "",
      audio_url: key ? audioUrlFromKey(key, r2PublicUrl) : (row.audio_url || null),
      created_at: row.created_at || null
    };
  }

  function retitlePlayback(audio) {
    const tracks = [...(audio.bgm_tracks || []), ...(audio.se_tracks || [])];
    const byId = new Map(tracks.map((row) => [String(row.id), row]));
    const bgm = { ...(audio.bgm || {}) };
    if (bgm.track_id) {
      const track = byId.get(String(bgm.track_id));
      bgm.title = track ? track.title : (bgm.title || "");
      bgm.audio_url = track ? track.audio_url : bgm.audio_url || null;
    }
    let seEvent = audio.se_event || null;
    if (seEvent?.track_id) {
      const track = byId.get(String(seEvent.track_id));
      seEvent = {
        ...seEvent,
        title: track ? track.title : (seEvent.title || ""),
        audio_url: track ? track.audio_url : seEvent.audio_url || null
      };
    }
    return { ...audio, bgm, se_event: seEvent };
  }

  function applyAudioTrackChange(audio, change, r2PublicUrl) {
    const base = audio && typeof audio === "object" ? audio : {};
    const event = change?.event || "UPDATE";
    const row = change?.row;
    let bgmTracks = (base.bgm_tracks || []).slice();
    let seTracks = (base.se_tracks || []).slice();
    const drop = (list) => list.filter((item) => item && String(item.id) !== String(row?.id));
    if (event === "DELETE") {
      bgmTracks = drop(bgmTracks);
      seTracks = drop(seTracks);
    } else {
      const presented = presentAudioTrack(row, r2PublicUrl);
      if (!presented) return retitlePlayback({ ...base, bgm_tracks: bgmTracks, se_tracks: seTracks });
      bgmTracks = drop(bgmTracks);
      seTracks = drop(seTracks);
      if (presented.kind === "se") seTracks.push(presented);
      else bgmTracks.push(presented);
    }
    return retitlePlayback({ ...base, bgm_tracks: bgmTracks, se_tracks: seTracks });
  }

  function playbackFromRoom(room, tracks) {
    const list = Array.isArray(tracks) ? tracks : [];
    const byId = new Map(list.map((row) => [String(row.id), row]));
    const trackId = room?.bgm_track_id != null && String(room.bgm_track_id).trim() !== ""
      ? String(room.bgm_track_id)
      : null;
    const bgmTrack = trackId ? byId.get(trackId) : null;
    const baseRaw = Number(room?.bgm_base_position_sec);
    const bgm = {
      track_id: trackId,
      playing: Boolean(trackId) && Boolean(room?.bgm_playing),
      started_at: trackId ? (room?.bgm_started_at || null) : null,
      base_position_sec: Number.isFinite(baseRaw) && baseRaw > 0 ? baseRaw : 0,
      title: bgmTrack ? bgmTrack.title : "",
      audio_url: bgmTrack ? bgmTrack.audio_url : null
    };
    const seId = room?.se_event_id != null ? String(room.se_event_id).trim() : "";
    const seTrackId = room?.se_track_id != null && String(room.se_track_id).trim() !== ""
      ? String(room.se_track_id)
      : null;
    const seTrack = seTrackId ? byId.get(seTrackId) : null;
    const seEvent = seId
      ? {
        id: seId,
        track_id: seTrackId,
        at: room?.se_event_at || null,
        title: seTrack ? seTrack.title : "",
        audio_url: seTrack ? seTrack.audio_url : null
      }
      : null;
    return { bgm, se_event: seEvent };
  }

  function spotlightFromRoom(room, r2PublicUrl) {
    if (!room || typeof room !== "object") return null;
    const id = room.spotlight_id != null ? String(room.spotlight_id).trim() : "";
    const key = room.spotlight_image_key != null ? String(room.spotlight_image_key).trim() : "";
    if (!id || !key) return null;
    if (!isBoardOrSpotlightKey(key) || key.includes("..")) return null;
    return {
      id,
      title: room.spotlight_title != null ? String(room.spotlight_title) : "",
      image_url: roomImageUrlFromKey(key, r2PublicUrl)
    };
  }

  /**
   * PL の現在シーン。名前は付けない。画像は rooms の image_key から組み立てる。
   * GM は既知のシーン一覧にあれば名前を残す。
   */
  function currentSceneFromRoom(room, { isGm = false, scenes = [], r2PublicUrl = "" } = {}) {
    if (!room || typeof room !== "object") return null;
    const id = room.current_scene_id != null && String(room.current_scene_id) !== ""
      ? room.current_scene_id
      : null;
    const keyRaw = room.current_scene_image_key != null ? String(room.current_scene_image_key).trim() : "";
    const key = keyRaw || null;
    if (!id && !key) return null;
    const scene = {
      id,
      image_key: key,
      image_url: key ? sceneImageUrlFromKey(key, r2PublicUrl) : null
    };
    if (isGm && id) {
      const known = (Array.isArray(scenes) ? scenes : []).find((item) => item && String(item.id) === String(id));
      if (known?.name) scene.name = known.name;
    }
    return scene;
  }

  function copyRoomFields(room, row) {
    const next = { ...(room || {}) };
    const fields = [
      "id",
      "run_id",
      "status",
      "current_scene_id",
      "current_scene_image_key",
      "last_seq",
      "updated_at",
      "bgm_track_id",
      "bgm_playing",
      "bgm_started_at",
      "bgm_base_position_sec",
      "se_event_id",
      "se_track_id",
      "se_event_at",
      "spotlight_id",
      "spotlight_image_key",
      "spotlight_title",
      "spotlight_board_image_id"
    ];
    for (const key of fields) {
      if (Object.prototype.hasOwnProperty.call(row, key)) next[key] = row[key];
    }
    return next;
  }

  function applyRoomSnapshot(snapshot, row, { isGm = false, r2PublicUrl = "" } = {}) {
    const base = snapshot && typeof snapshot === "object" ? snapshot : {};
    const room = copyRoomFields(base.room, row || {});
    const scenes = Array.isArray(base.scenes) ? base.scenes : [];
    const audio = base.audio && typeof base.audio === "object" ? base.audio : {};
    const tracks = [...(audio.bgm_tracks || []), ...(audio.se_tracks || [])];
    const playback = playbackFromRoom(room, tracks);
    return {
      ...base,
      room,
      current_scene: currentSceneFromRoom(room, { isGm, scenes, r2PublicUrl }),
      spotlight: spotlightFromRoom(room, r2PublicUrl),
      audio: {
        ...audio,
        bgm: playback.bgm,
        se_event: playback.se_event
      }
    };
  }

  function presentSceneRow(row, r2PublicUrl) {
    if (!row || row.id == null) return null;
    const key = row.image_key != null ? String(row.image_key).trim() : "";
    return {
      ...row,
      name: row.name != null ? String(row.name) : "",
      image_key: key || null,
      image_url: key ? sceneImageUrlFromKey(key, r2PublicUrl) : null
    };
  }

  /** GM のシーン一覧。PL にはシーン行を渡さない。 */
  function applySceneChange(scenes, change, { isGm = false, r2PublicUrl = "" } = {}) {
    if (!isGm) return [];
    const event = change?.event || "UPDATE";
    const row = change?.row;
    if (event === "DELETE") return removeById(scenes, row?.id);
    const presented = presentSceneRow(row, r2PublicUrl);
    if (!presented) return Array.isArray(scenes) ? scenes.slice() : [];
    return upsertById(scenes, presented);
  }

  /** ポリシー前提。PL の session_scenes SELECT は 0 行。 */
  function scenesDeliveredToPl() {
    return [];
  }

  /** ポリシー前提。参加者の messages から system を除く。 */
  function messagesDeliveredToParticipant(rows) {
    return (Array.isArray(rows) ? rows : []).filter((row) => row && String(row.kind) !== "system");
  }

  /** ポリシー前提。PL のパネルは visible だけ。 */
  function panelsDeliveredToPl(rows) {
    return (Array.isArray(rows) ? rows : []).filter((row) => panelIsVisible(row));
  }

  const api = Object.freeze({
    CLIENT_NONCE_MAX,
    SECRET_KINDS,
    normalizeClientNonce,
    newClientNonce,
    sceneImageUrlFromKey,
    panelImageUrlFromKey,
    roomImageUrlFromKey,
    audioUrlFromKey,
    realtimeChange,
    projectRealtimeMessage,
    maxMessageSeq,
    gapBeforeInsert,
    planMessageInsert,
    mergeMessages,
    applyStatusRow,
    applyPanelChange,
    applyBoardChange,
    applyAudioTrackChange,
    playbackFromRoom,
    spotlightFromRoom,
    currentSceneFromRoom,
    applyRoomSnapshot,
    applySceneChange,
    scenesDeliveredToPl,
    messagesDeliveredToParticipant,
    panelsDeliveredToPl,
    upsertById,
    removeById
  });

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.SessionRealtime = api;
})(typeof window !== "undefined" ? window : globalThis);
