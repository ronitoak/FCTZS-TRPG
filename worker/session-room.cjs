/**
 * セッションルーム（Issue #7 / #19）の純粋ロジック。
 * Worker と静的テストの両方から使う。DB I/O は含めない。
 *
 * 命名は決定版定義（issue-7-spec.md）に統一する。
 */

"use strict";

const MESSAGE_KINDS = Object.freeze(["chat", "secret_chat", "dice", "secret_dice", "system", "document"]);
const ROOM_STATUSES = Object.freeze(["open", "closed"]);
const DEFAULT_SCENE_NAME = "本編";
const CHAT_BODY_MAX = 2000;
/** client_nonce の上限。定義書は「文字列・長さ上限」のみで、具体値は 128 字（UUID が収まる）。 */
const CLIENT_NONCE_MAX = 128;
const DOCUMENT_TITLE_MAX = 100;
const DOCUMENT_BODY_MAX = 20000;
const SCENE_NAME_MAX = 80;

/** Issue #10: シーン画像（汎用 /api/upload とは別定数） */
const SCENE_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const SCENE_IMAGE_MAX_SIDE = 2560;
const SCENE_IMAGE_ALLOWED_EXTENSIONS = Object.freeze([".png", ".jpg", ".jpeg", ".webp"]);
const SCENE_IMAGE_ALLOWED_MIME_TYPES = Object.freeze([
  "image/png",
  "image/jpeg",
  "image/webp"
]);
const SCENE_IMAGE_EXT_TO_MIME = Object.freeze({
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp"
});

/** @typedef {'gm'|'pl'|null} RoomRole */

/**
 * ロール解決を1か所に集中する。将来 'spectator' を足せる形。
 * @returns {RoomRole}
 */
function getRoomRole(run, playerId, memberIds) {
  if (!run || playerId == null || playerId === "") return null;
  const pid = String(playerId);
  if (String(run.gm_id || "") === pid) return "gm";
  if ((Array.isArray(memberIds) ? memberIds : []).some((id) => String(id) === pid)) {
    return "pl";
  }
  return null;
}

/**
 * capability → 許可ロール。観戦者ロールは v1 では持たない。
 */
const ROOM_CAPABILITIES = Object.freeze({
  ensure_room: Object.freeze(["gm", "pl"]),
  read_room: Object.freeze(["gm", "pl"]),
  close_room: Object.freeze(["gm"]),
  edit_scenes: Object.freeze(["gm"]),
  edit_board: Object.freeze(["gm"]),
  edit_panels: Object.freeze(["gm"]),
  edit_audio: Object.freeze(["gm"]),
  spotlight: Object.freeze(["gm"]),
  switch_scene: Object.freeze(["gm"]),
  post_chat: Object.freeze(["gm", "pl"]),
  post_document: Object.freeze(["gm", "pl"]),
  read_document: Object.freeze(["gm", "pl"]),
  post_dice: Object.freeze(["gm", "pl"]),
  // 秘匿（gm / selected）も GM・PL の両方が振れる。範囲は visibility で決める。
  post_secret_dice: Object.freeze(["gm", "pl"]),
  update_status: Object.freeze(["gm", "pl"]),
  // 取得時は secret 行を読み、canViewSecretDice で応答から落とす。
  read_secrets: Object.freeze(["gm", "pl"]),
  include_system_messages: Object.freeze(["gm", "pl"])
});

function roleCan(role, capability) {
  if (!role) return false;
  const allowed = ROOM_CAPABILITIES[capability];
  return Array.isArray(allowed) && allowed.includes(role);
}

function isGmOfRun(run, playerId) {
  return getRoomRole(run, playerId, []) === "gm";
}

function isParticipantOfRun(run, playerId, memberIds) {
  return getRoomRole(run, playerId, memberIds) != null;
}

/** 書込可否。closed は終端。runs.done でも書込不可。 */
function isRoomWritable(room, run) {
  if (!room || String(room.status) !== "open") return false;
  if (run && String(run.status) === "done") return false;
  return true;
}

/**
 * PL には現在シーン以外を渡さない（image_key 漏洩防止）。
 * GM には全シーンを返す。
 */
function filterScenesForViewer(scenes, currentSceneId, isGm) {
  const list = Array.isArray(scenes) ? scenes : [];
  if (isGm) {
    return list.map((scene) => ({ ...scene }));
  }
  const currentId = currentSceneId != null ? String(currentSceneId) : "";
  return list
    .filter((scene) => scene && String(scene.id) === currentId)
    .map((scene) => {
      // PL にはシーン名を出さない（Issue #9 §4 / #7 取得仕様）
      const copy = { ...scene };
      delete copy.name;
      return copy;
    });
}

/** JPEG は .jpg に正規化する。 */
function normalizeSceneImageExtension(ext) {
  const raw = ext != null ? String(ext).toLowerCase() : "";
  if (raw === ".jpeg") return ".jpg";
  return raw;
}

/**
 * シーン画像キーが削除対象として安全か。
 * `scenes/` 始まり・`..` 無しを必須とする。
 */
function isSafeSceneImageKey(key) {
  const text = key != null ? String(key).trim() : "";
  if (!text) return false;
  if (!text.startsWith("scenes/")) return false;
  if (text.includes("..")) return false;
  return true;
}

/**
 * `scenes/<room_id>/<scene_id>/<uuid>.<ext>` を組み立てる。
 * objectId は呼び出し側で crypto.randomUUID() を渡す。
 */
function buildSceneImageKey(roomId, sceneId, ext, objectId) {
  const rid = roomId != null ? String(roomId).trim() : "";
  const sid = sceneId != null ? String(sceneId).trim() : "";
  const oid = objectId != null ? String(objectId).trim() : "";
  const normalizedExt = normalizeSceneImageExtension(ext);
  if (!rid || !sid || !oid) return null;
  if (![".png", ".jpg", ".webp"].includes(normalizedExt)) return null;
  return `scenes/${rid}/${sid}/${oid}${normalizedExt}`;
}

/**
 * アップロード本体の形式・サイズ検証（寸法は見ない）。
 * @returns {{ ok: true, ext: string, contentType: string } | { ok: false, status: number, error: string }}
 */
function validateSceneImageFile({ name, type, size } = {}) {
  const originalName = name != null ? String(name) : "";
  const extMatch = originalName.match(/\.[^.]+$/);
  const extRaw = extMatch ? extMatch[0].toLowerCase() : "";
  if (!SCENE_IMAGE_ALLOWED_EXTENSIONS.includes(extRaw)) {
    return { ok: false, status: 400, error: "Unsupported file extension" };
  }

  const mimeType = type != null ? String(type).toLowerCase().trim() : "";
  const expectedMime = SCENE_IMAGE_EXT_TO_MIME[extRaw];
  if (mimeType) {
    if (!SCENE_IMAGE_ALLOWED_MIME_TYPES.includes(mimeType)) {
      return { ok: false, status: 400, error: "Unsupported content type" };
    }
    if (mimeType !== expectedMime) {
      return { ok: false, status: 400, error: "Content type does not match extension" };
    }
  }

  const fileSize = Number(size);
  if (Number.isFinite(fileSize) && fileSize > SCENE_IMAGE_MAX_BYTES) {
    return { ok: false, status: 413, error: "File too large" };
  }

  const ext = normalizeSceneImageExtension(extRaw);
  return {
    ok: true,
    ext,
    contentType: mimeType || expectedMime
  };
}

/**
 * 公開ベース URL とキーから image_url を組み立てる。
 */
function sceneImageUrlFromKey(imageKey, r2PublicUrl) {
  if (!isSafeSceneImageKey(imageKey)) return null;
  const base = r2PublicUrl != null ? String(r2PublicUrl).replace(/\/+$/, "") : "";
  if (!base) return null;
  return `${base}/${String(imageKey).trim()}`;
}

/** シーン行に image_url を付与（キーが無ければ null）。 */
function presentSceneWithImageUrl(scene, r2PublicUrl) {
  if (!scene || typeof scene !== "object") return null;
  const key = scene.image_key != null ? String(scene.image_key) : "";
  return {
    ...scene,
    image_url: key ? sceneImageUrlFromKey(key, r2PublicUrl) : null
  };
}

function presentScenesWithImageUrl(scenes, r2PublicUrl) {
  return (Array.isArray(scenes) ? scenes : [])
    .map((scene) => presentSceneWithImageUrl(scene, r2PublicUrl))
    .filter(Boolean);
}

/** Issue #54: 掲示は1部屋あたりこの件数まで。超過は 400。 */
const BOARD_IMAGE_LIMIT = 30;
const BOARD_TITLE_MAX = 100;

function isSafePrefixedImageKey(key, prefix) {
  const text = key != null ? String(key).trim() : "";
  if (!prefix || !text.startsWith(prefix)) return false;
  if (text.includes("..") || text.includes("\\")) return false;
  return true;
}

function isSafeBoardImageKey(key) {
  return isSafePrefixedImageKey(key, "board/");
}

function isSafeSpotlightImageKey(key) {
  return isSafePrefixedImageKey(key, "spotlight/");
}

/**
 * 削除してよいキーか。`prefix<room_id>/<uuid>.<ext>` だけを許す。
 */
function imageKeyBelongsToRoom(key, roomId, prefix) {
  const text = key != null ? String(key).trim() : "";
  const rid = roomId != null ? String(roomId).trim() : "";
  if (!isSafePrefixedImageKey(text, prefix) || !rid) return false;
  const expected = `${prefix}${rid}/`;
  if (!text.startsWith(expected)) return false;
  const rest = text.slice(expected.length);
  if (!rest || rest.includes("/")) return false;
  return /^[0-9a-f-]{36}\.(png|jpg|webp)$/i.test(rest);
}

function boardImageKeyBelongsToRoom(key, roomId) {
  return imageKeyBelongsToRoom(key, roomId, "board/");
}

function spotlightImageKeyBelongsToRoom(key, roomId) {
  return imageKeyBelongsToRoom(key, roomId, "spotlight/");
}

function buildPrefixedImageKey(prefix, roomId, ext, objectId) {
  const rid = roomId != null ? String(roomId).trim() : "";
  const oid = objectId != null ? String(objectId).trim() : "";
  const normalizedExt = normalizeSceneImageExtension(ext);
  if (!rid || !oid) return null;
  if (oid.includes("/") || oid.includes("..")) return null;
  if (![".png", ".jpg", ".webp"].includes(normalizedExt)) return null;
  return `${prefix}/${rid}/${oid}${normalizedExt}`;
}

function buildBoardImageKey(roomId, ext, objectId) {
  return buildPrefixedImageKey("board", roomId, ext, objectId);
}

function buildSpotlightImageKey(roomId, ext, objectId) {
  return buildPrefixedImageKey("spotlight", roomId, ext, objectId);
}

/** 掲示・スポットの公開 URL。シーンキーや不正キーは null。 */
function roomImageUrlFromKey(imageKey, r2PublicUrl) {
  const key = imageKey != null ? String(imageKey).trim() : "";
  if (!isSafeBoardImageKey(key) && !isSafeSpotlightImageKey(key)) return null;
  const base = r2PublicUrl != null ? String(r2PublicUrl).replace(/\/+$/, "") : "";
  if (!base) return null;
  return `${base}/${key}`;
}

/** タイトルは任意。空は許す。100字を超えたら切り捨てず 400。 */
function normalizeBoardTitle(raw) {
  if (raw == null) return { ok: true, title: "" };
  const title = String(raw).trim();
  if (title.length > BOARD_TITLE_MAX) {
    return { ok: false, status: 400, error: "Title too long" };
  }
  return { ok: true, title };
}

function presentBoardImage(row, r2PublicUrl) {
  if (!row || row.id == null) return null;
  const key = row.image_key != null ? String(row.image_key) : "";
  return {
    id: row.id,
    title: row.title != null ? String(row.title) : "",
    image_url: key ? roomImageUrlFromKey(key, r2PublicUrl) : null,
    sort_order: Number.isFinite(Number(row.sort_order)) ? Number(row.sort_order) : 0
  };
}

function presentBoardImages(rows, r2PublicUrl) {
  return (Array.isArray(rows) ? rows : [])
    .map((row) => presentBoardImage(row, r2PublicUrl))
    .filter(Boolean);
}

/**
 * 表示中だけ { id, title, image_url }。非表示・不正キーは null。
 * キー自体はクライアントへ出さない。
 */
function presentSpotlight(room, r2PublicUrl) {
  if (!room || typeof room !== "object") return null;
  const id = room.spotlight_id != null ? String(room.spotlight_id).trim() : "";
  const key = room.spotlight_image_key != null ? String(room.spotlight_image_key).trim() : "";
  if (!id || !key) return null;
  if (!isSafeBoardImageKey(key) && !isSafeSpotlightImageKey(key)) return null;
  return {
    id,
    title: room.spotlight_title != null ? String(room.spotlight_title) : "",
    image_url: roomImageUrlFromKey(key, r2PublicUrl)
  };
}

/** multipart の add_to_board は "1" のときだけ真。 */
function isAddToBoardFlag(value) {
  return String(value == null ? "" : value).trim() === "1";
}

/** Issue #70: BGM と SE は kind ごとにこの件数まで。超過は 400。 */
const AUDIO_KINDS = Object.freeze(["bgm", "se"]);
const AUDIO_TRACK_LIMIT = 20;
const AUDIO_TITLE_MAX = 100;
const AUDIO_MAX_BYTES = 20 * 1024 * 1024;
const AUDIO_VOLUME_DEFAULT = 50;
const AUDIO_VOLUME_MIN = 0;
const AUDIO_VOLUME_MAX = 100;
const BGM_ACTIONS = Object.freeze(["keep", "play", "stop"]);
const BGM_PLAYBACK_ACTIONS = Object.freeze(["play", "stop", "pause"]);
const AUDIO_ALLOWED_EXTENSIONS = Object.freeze([".mp3", ".ogg", ".m4a", ".wav"]);
const AUDIO_EXT_TO_MIME = Object.freeze({
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav"
});
const AUDIO_MIME_ALIASES = Object.freeze({
  ".mp3": Object.freeze(["audio/mpeg", "audio/mp3"]),
  ".ogg": Object.freeze(["audio/ogg", "application/ogg"]),
  ".m4a": Object.freeze(["audio/mp4", "audio/x-m4a", "audio/m4a"]),
  ".wav": Object.freeze(["audio/wav", "audio/wave", "audio/x-wav"])
});

function isSafeAudioKey(key) {
  return isSafePrefixedImageKey(key, "audio/");
}

/** `audio/<room_id>/<uuid>.<ext>` だけを削除対象にする。 */
function audioKeyBelongsToRoom(key, roomId) {
  const text = key != null ? String(key).trim() : "";
  const rid = roomId != null ? String(roomId).trim() : "";
  if (!isSafeAudioKey(text) || !rid) return false;
  const expected = `audio/${rid}/`;
  if (!text.startsWith(expected)) return false;
  const rest = text.slice(expected.length);
  if (!rest || rest.includes("/")) return false;
  return /^[0-9a-f-]{36}\.(mp3|ogg|m4a|wav)$/i.test(rest);
}

function buildAudioKey(roomId, ext, objectId) {
  const rid = roomId != null ? String(roomId).trim() : "";
  const oid = objectId != null ? String(objectId).trim() : "";
  const normalizedExt = ext != null ? String(ext).toLowerCase() : "";
  if (!rid || !oid) return null;
  if (oid.includes("/") || oid.includes("..")) return null;
  if (!AUDIO_ALLOWED_EXTENSIONS.includes(normalizedExt)) return null;
  return `audio/${rid}/${oid}${normalizedExt}`;
}

function audioUrlFromKey(audioKey, r2PublicUrl) {
  const key = audioKey != null ? String(audioKey).trim() : "";
  if (!isSafeAudioKey(key)) return null;
  const base = r2PublicUrl != null ? String(r2PublicUrl).replace(/\/+$/, "") : "";
  if (!base) return null;
  return `${base}/${key}`;
}

/**
 * 拡張子が mp3 / ogg / m4a / wav であること。
 * Content-Type が付いているときは拡張子と一致する音声型だけを受ける。
 * 20MB を超えたら 413（画像アップロードと同じ）。
 */
function validateAudioFile({ name, type, size } = {}) {
  const originalName = name != null ? String(name) : "";
  const extMatch = originalName.match(/\.[^.]+$/);
  const ext = extMatch ? extMatch[0].toLowerCase() : "";
  if (!AUDIO_ALLOWED_EXTENSIONS.includes(ext)) {
    return { ok: false, status: 400, error: "Unsupported file extension" };
  }
  const mimeType = type != null ? String(type).toLowerCase().trim() : "";
  const allowed = AUDIO_MIME_ALIASES[ext] || [];
  if (mimeType && !allowed.includes(mimeType)) {
    return { ok: false, status: 400, error: "Unsupported content type" };
  }
  const fileSize = Number(size);
  if (Number.isFinite(fileSize) && fileSize > AUDIO_MAX_BYTES) {
    return { ok: false, status: 413, error: "File too large" };
  }
  return {
    ok: true,
    ext,
    contentType: mimeType || AUDIO_EXT_TO_MIME[ext]
  };
}

/** 表示名。空は許す。100字を超えたら切り捨てず 400。 */
function normalizeAudioTitle(raw) {
  if (raw == null) return { ok: true, title: "" };
  const title = String(raw).trim();
  if (title.length > AUDIO_TITLE_MAX) {
    return { ok: false, status: 400, error: "Title too long" };
  }
  return { ok: true, title };
}

function normalizeAudioKind(raw) {
  const kind = raw != null ? String(raw).trim() : "";
  if (!AUDIO_KINDS.includes(kind)) {
    return { ok: false, status: 400, error: "kind invalid" };
  }
  return { ok: true, kind };
}

/** 個人音量。0〜100 の整数。不正値は既定 50。 */
function normalizeLocalVolume(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return AUDIO_VOLUME_DEFAULT;
  return Math.min(AUDIO_VOLUME_MAX, Math.max(AUDIO_VOLUME_MIN, Math.round(n)));
}

function presentAudioTrack(row, r2PublicUrl) {
  if (!row || row.id == null) return null;
  const key = row.audio_key != null ? String(row.audio_key) : "";
  return {
    id: row.id,
    kind: row.kind != null ? String(row.kind) : "",
    title: row.title != null ? String(row.title) : "",
    audio_url: key ? audioUrlFromKey(key, r2PublicUrl) : null,
    created_at: row.created_at || null
  };
}

function emptyRoomAudio() {
  return {
    bgm_tracks: [],
    se_tracks: [],
    bgm: {
      track_id: null,
      playing: false,
      started_at: null,
      base_position_sec: 0,
      title: "",
      audio_url: null
    },
    se_event: null
  };
}

/**
 * スナップショットの audio。キー自体は出さない。
 * 停止（track_id なし）でも bgm オブジェクトは返す。
 */
function presentRoomAudio(room, tracks, r2PublicUrl) {
  const presented = (Array.isArray(tracks) ? tracks : [])
    .map((row) => presentAudioTrack(row, r2PublicUrl))
    .filter(Boolean);
  const byId = new Map(presented.map((row) => [String(row.id), row]));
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
  return {
    bgm_tracks: presented.filter((row) => row.kind === "bgm"),
    se_tracks: presented.filter((row) => row.kind === "se"),
    bgm,
    se_event: seEvent
  };
}

/**
 * 再生位置（秒）。playing のとき base + (now - started_at)。
 * ループの剰余はクライアントがファイル長で取る。ここでは補正しない。
 */
function bgmPositionSec(bgm, nowMs) {
  const source = bgm && typeof bgm === "object" ? bgm : {};
  const baseRaw = Number(source.base_position_sec ?? source.bgm_base_position_sec);
  const base = Number.isFinite(baseRaw) && baseRaw > 0 ? baseRaw : 0;
  const playing = source.playing != null ? Boolean(source.playing) : Boolean(source.bgm_playing);
  const startedRaw = source.started_at != null ? source.started_at : source.bgm_started_at;
  if (!playing || startedRaw == null || startedRaw === "") return base;
  const started = Date.parse(startedRaw);
  const now = Number(nowMs);
  if (!Number.isFinite(started) || !Number.isFinite(now)) return base;
  return base + Math.max(0, (now - started) / 1000);
}

/** duration があるときだけループ位置へ折る。細かいドリフト補正はしない。 */
function playbackPositionSec(bgm, nowMs, durationSec) {
  const raw = bgmPositionSec(bgm, nowMs);
  const duration = Number(durationSec);
  if (Number.isFinite(duration) && duration > 0) return raw % duration;
  return raw;
}

function stoppedBgmPatch() {
  return {
    bgm_track_id: null,
    bgm_playing: false,
    bgm_started_at: null,
    bgm_base_position_sec: 0
  };
}

/**
 * 手動の play / stop / pause。
 * 再生中の同じ曲への play は状態を変えない。
 * 一時停止中の同じ曲への play は base から再開する。別曲は 0 から。
 */
function manualBgmPatch({ room, action, track, nowIso, nowMs }) {
  const name = action != null ? String(action).trim() : "";
  if (!BGM_PLAYBACK_ACTIONS.includes(name)) {
    return { ok: false, status: 400, error: "action invalid" };
  }
  if (name === "stop") return { ok: true, noop: false, patch: stoppedBgmPatch() };
  if (name === "pause") {
    const currentId = room?.bgm_track_id != null ? String(room.bgm_track_id) : "";
    if (!currentId || !room?.bgm_playing) {
      return { ok: false, status: 400, error: "Not playing" };
    }
    return {
      ok: true,
      noop: false,
      patch: {
        bgm_playing: false,
        bgm_started_at: null,
        bgm_base_position_sec: bgmPositionSec({
          base_position_sec: room.bgm_base_position_sec,
          playing: true,
          started_at: room.bgm_started_at
        }, nowMs)
      }
    };
  }
  if (!track || String(track.kind) !== "bgm") {
    return { ok: false, status: 400, error: "track_id required" };
  }
  const same = String(room?.bgm_track_id || "") === String(track.id);
  if (same && room?.bgm_playing) return { ok: true, noop: true, patch: null };
  const resume = same && !room?.bgm_playing;
  const base = resume
    ? bgmPositionSec({
      base_position_sec: room.bgm_base_position_sec,
      playing: false
    }, nowMs)
    : 0;
  return {
    ok: true,
    noop: false,
    patch: {
      bgm_track_id: track.id,
      bgm_playing: true,
      bgm_started_at: nowIso,
      bgm_base_position_sec: base
    }
  };
}

function sceneAudioFieldsPresent(body) {
  if (!body || typeof body !== "object") return false;
  return ["bgm_action", "bgm_track_id", "se_track_id"].some((key) =>
    Object.prototype.hasOwnProperty.call(body, key)
  );
}

/**
 * シーンの BGM／SE 設定。play は部屋の BGM 曲が必要。
 * keep / stop の bgm_track_id は null にする。
 */
function normalizeSceneAudioInput(body, tracks) {
  const source = body && typeof body === "object" ? body : {};
  const list = Array.isArray(tracks) ? tracks : [];
  const patch = {};
  const hasAction = Object.prototype.hasOwnProperty.call(source, "bgm_action");
  const hasBgmTrack = Object.prototype.hasOwnProperty.call(source, "bgm_track_id");
  if (hasAction || hasBgmTrack) {
    const action = hasAction ? String(source.bgm_action || "").trim() : "";
    if (!BGM_ACTIONS.includes(action)) {
      return { ok: false, status: 400, error: "bgm_action invalid" };
    }
    patch.bgm_action = action;
    if (action === "play") {
      const id = source.bgm_track_id != null ? String(source.bgm_track_id).trim() : "";
      if (!id) return { ok: false, status: 400, error: "bgm_track_id required" };
      const found = list.find((row) => String(row.id) === id && String(row.kind) === "bgm");
      if (!found) return { ok: false, status: 400, error: "BGM track not found" };
      patch.bgm_track_id = found.id;
    } else {
      patch.bgm_track_id = null;
    }
  }
  if (Object.prototype.hasOwnProperty.call(source, "se_track_id")) {
    const raw = source.se_track_id;
    if (raw == null || String(raw).trim() === "") {
      patch.se_track_id = null;
    } else {
      const id = String(raw).trim();
      const found = list.find((row) => String(row.id) === id && String(row.kind) === "se");
      if (!found) return { ok: false, status: 400, error: "SE track not found" };
      patch.se_track_id = found.id;
    }
  }
  return { ok: true, patch };
}

/**
 * シーン切替で部屋の再生列へ書く差分。
 * keep は BGM を触らない。曲が無い play や kind 違いの SE はその項目だけ適用しない。
 * 何も無ければ null。
 */
function sceneSwitchAudioPatch({ scene, tracks, nowIso, eventId }) {
  if (!scene) return null;
  const list = Array.isArray(tracks) ? tracks : [];
  const action = BGM_ACTIONS.includes(scene.bgm_action) ? scene.bgm_action : "keep";
  const patch = {};
  let touched = false;
  if (action === "stop") {
    Object.assign(patch, stoppedBgmPatch());
    touched = true;
  } else if (action === "play") {
    const id = scene.bgm_track_id != null ? String(scene.bgm_track_id) : "";
    const found = list.find((row) => String(row.id) === id && String(row.kind) === "bgm");
    if (found) {
      patch.bgm_track_id = found.id;
      patch.bgm_playing = true;
      patch.bgm_started_at = nowIso;
      patch.bgm_base_position_sec = 0;
      touched = true;
    }
  }
  const seId = scene.se_track_id != null ? String(scene.se_track_id).trim() : "";
  if (seId) {
    const found = list.find((row) => String(row.id) === seId && String(row.kind) === "se");
    const event = eventId != null ? String(eventId).trim() : "";
    if (found && event) {
      patch.se_event_id = event;
      patch.se_track_id = found.id;
      patch.se_event_at = nowIso;
      touched = true;
    }
  }
  return touched ? patch : null;
}

function roomHasAudioPlayback(room) {
  if (!room || typeof room !== "object") return false;
  if (room.bgm_track_id != null && String(room.bgm_track_id).trim() !== "") return true;
  if (room.bgm_playing) return true;
  if (room.se_event_id != null && String(room.se_event_id).trim() !== "") return true;
  if (room.se_track_id != null && String(room.se_track_id).trim() !== "") return true;
  return false;
}

function clearedRoomAudioPatch() {
  return {
    bgm_track_id: null,
    bgm_playing: false,
    bgm_started_at: null,
    bgm_base_position_sec: 0,
    se_event_id: null,
    se_track_id: null,
    se_event_at: null
  };
}

/** Issue #69: パネルは1部屋あたりこの枚数まで。超過は 400。 */
const PANEL_LIMIT = 30;
const PANEL_TITLE_MAX = 100;
const PANEL_DESCRIPTION_MAX = 500;
const PANEL_INITIAL_WIDTH_PCT = 30;
/** 幅 30% を横中央に置く。縦は「中央付近」として同じ 35%。 */
const PANEL_INITIAL_X_PCT = 35;
const PANEL_INITIAL_Y_PCT = 35;

function isSafePanelImageKey(key) {
  return isSafePrefixedImageKey(key, "panels/");
}

function panelImageKeyBelongsToRoom(key, roomId) {
  return imageKeyBelongsToRoom(key, roomId, "panels/");
}

function buildPanelImageKey(roomId, ext, objectId) {
  return buildPrefixedImageKey("panels", roomId, ext, objectId);
}

/** パネル専用キーだけ URL にする。掲示・シーンのキーはパネルに使わない。 */
function panelImageUrlFromKey(imageKey, r2PublicUrl) {
  const key = imageKey != null ? String(imageKey).trim() : "";
  if (!isSafePanelImageKey(key)) return null;
  const base = r2PublicUrl != null ? String(r2PublicUrl).replace(/\/+$/, "") : "";
  if (!base) return null;
  return `${base}/${key}`;
}

function panelIsVisible(row) {
  const value = row?.visible;
  if (value === false || value === "false" || value === 0 || value === "0") return false;
  return true;
}

function roundPanelPct(value) {
  return Math.round(Number(value) * 1000) / 1000;
}

/**
 * ステージ相対の位置と幅を、ステージ外に出ない範囲へ収める。
 * 高さは列に持たない（画像比はクライアントが描画時に使う）。
 */
function clampPanelGeometry(input) {
  const x = Number(input?.x_pct);
  const y = Number(input?.y_pct);
  const width = Number(input?.width_pct);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width)) {
    return { ok: false, status: 400, error: "Invalid panel geometry" };
  }
  if (width <= 0) {
    return { ok: false, status: 400, error: "Invalid panel width" };
  }
  let widthPct = Math.min(width, 100);
  let xPct = Math.min(100, Math.max(0, x));
  let yPct = Math.min(100, Math.max(0, y));
  if (xPct + widthPct > 100) xPct = 100 - widthPct;
  if (xPct < 0) {
    xPct = 0;
    widthPct = Math.min(widthPct, 100);
  }
  return {
    ok: true,
    x_pct: roundPanelPct(xPct),
    y_pct: roundPanelPct(yPct),
    width_pct: roundPanelPct(widthPct)
  };
}

function normalizePanelTitle(raw) {
  if (raw == null) return { ok: true, title: "" };
  const title = String(raw).replace(/\r\n/g, "\n").trim();
  if (title.length > PANEL_TITLE_MAX) {
    return { ok: false, status: 400, error: "Title too long" };
  }
  return { ok: true, title };
}

function normalizePanelDescription(raw) {
  if (raw == null) return { ok: true, description: "" };
  const description = String(raw).replace(/\r\n/g, "\n").trim();
  if (description.length > PANEL_DESCRIPTION_MAX) {
    return { ok: false, status: 400, error: "Description too long" };
  }
  return { ok: true, description };
}

function normalizePanelZOrder(raw) {
  if (typeof raw === "boolean" || raw == null || raw === "") {
    return { ok: false, status: 400, error: "Invalid z_order" };
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    return { ok: false, status: 400, error: "Invalid z_order" };
  }
  return { ok: true, z_order: n };
}

/** 既存が無ければ 1。あるときは最大 + 1。 */
function nextPanelZOrder(rows) {
  let max = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    const z = Number(row?.z_order);
    if (Number.isFinite(z) && z > max) max = z;
  }
  return max + 1;
}

function initialPanelPlacement(rows) {
  return {
    x_pct: PANEL_INITIAL_X_PCT,
    y_pct: PANEL_INITIAL_Y_PCT,
    width_pct: PANEL_INITIAL_WIDTH_PCT,
    z_order: nextPanelZOrder(rows),
    visible: true
  };
}

function presentPanel(row, r2PublicUrl) {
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
    x_pct: Number.isFinite(x) ? x : 0,
    y_pct: Number.isFinite(y) ? y : 0,
    width_pct: Number.isFinite(width) ? width : PANEL_INITIAL_WIDTH_PCT,
    z_order: Number.isFinite(z) ? z : 0,
    visible: panelIsVisible(row),
    image_url: key ? panelImageUrlFromKey(key, r2PublicUrl) : null
  };
}

/**
 * PL には visible のパネルだけ。非表示は行ごと省き、URL・タイトル・説明文を含めない。
 * 画像キーは GM にも返さない。
 * closed の部屋はログモードにパネルが無いので空。
 */
function presentPanelsForViewer(rows, r2PublicUrl, isGm, room) {
  if (!room || String(room.status) !== "open") return [];
  const sorted = (Array.isArray(rows) ? rows : []).slice().sort((a, b) => {
    const dz = Number(a?.z_order) - Number(b?.z_order);
    if (dz) return dz;
    return String(a?.created_at || "").localeCompare(String(b?.created_at || ""));
  });
  const out = [];
  for (const row of sorted) {
    if (!isGm && !panelIsVisible(row)) continue;
    const presented = presentPanel(row, r2PublicUrl);
    if (presented) out.push(presented);
  }
  return out;
}

/** ダイス公開範囲。'all' は secrets に置かず kind='dice' で返す。 */
const DICE_VISIBILITIES = Object.freeze(["all", "gm", "selected"]);
/** 範囲外の secret_dice 応答からキーごと落とすフィールド。 */
const SECRET_RESPONSE_KEYS = Object.freeze(["dice_result", "visibility", "visible_to_player_ids"]);
/** 範囲外の secret_chat 応答からキーごと落とすフィールド。本文もここに含む。 */
const SECRET_CHAT_RESPONSE_KEYS = Object.freeze(["body", "visibility", "visible_to_player_ids"]);

/**
 * 卓の参加者 ID（GM + run_players）。開示先の検証に使う。
 */
function participantIdsForRun(run, memberIds) {
  const ids = [];
  if (run?.gm_id != null && String(run.gm_id) !== "") ids.push(String(run.gm_id));
  for (const id of Array.isArray(memberIds) ? memberIds : []) {
    if (id != null && String(id) !== "") ids.push(String(id));
  }
  return [...new Set(ids)];
}

/**
 * POST /api/session-dice-rolls の visibility を検証する。
 * 不正なら行を作らず 400 invalid_visibility。
 * 'all' / 'gm' では visible_to_player_ids は空にする（保存もしない）。
 */
function normalizeDiceVisibility(input, { participantIds = [] } = {}) {
  const source = input && typeof input === "object" ? input : {};
  const raw = source.visibility;
  let visibility = "all";
  if (raw != null && raw !== "") {
    if (typeof raw !== "string") {
      return { ok: false, reason: "invalid_visibility" };
    }
    visibility = raw.trim() || "all";
  }
  if (!DICE_VISIBILITIES.includes(visibility)) {
    return { ok: false, reason: "invalid_visibility" };
  }
  if (visibility !== "selected") {
    return { ok: true, visibility, visibleToPlayerIds: [] };
  }

  const ids = source.visible_to_player_ids;
  if (!Array.isArray(ids) || ids.length === 0) {
    return { ok: false, reason: "invalid_visibility" };
  }
  const participants = new Set((participantIds || []).map((id) => String(id)));
  const cleaned = [];
  const seen = new Set();
  for (const id of ids) {
    if (typeof id !== "string" && typeof id !== "number") {
      return { ok: false, reason: "invalid_visibility" };
    }
    const text = String(id).trim();
    if (!text || !participants.has(text)) {
      return { ok: false, reason: "invalid_visibility" };
    }
    if (seen.has(text)) continue;
    seen.add(text);
    cleaned.push(text);
  }
  if (!cleaned.length) {
    return { ok: false, reason: "invalid_visibility" };
  }
  return { ok: true, visibility: "selected", visibleToPlayerIds: cleaned };
}

/** boolean（旧 isGm）または { isGm, playerId } をビューアに揃える。 */
function normalizeViewer(viewer) {
  if (typeof viewer === "boolean") {
    return { isGm: viewer, playerId: null };
  }
  if (viewer && typeof viewer === "object") {
    const playerId = viewer.playerId != null && viewer.playerId !== ""
      ? String(viewer.playerId)
      : null;
    return { isGm: Boolean(viewer.isGm), playerId };
  }
  return { isGm: false, playerId: null };
}

function normalizeIdList(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const id of value) {
    if (id == null || id === "") continue;
    const text = String(id);
    if (seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

/**
 * secrets 行、または旧テストが渡す結果オブジェクトを秘匿レコードに揃える。
 * visibility が無い結果オブジェクトは旧仕様の GM のみ（visibility='gm'）として扱う。
 */
function normalizeSecretRecord(secret) {
  if (secret == null || typeof secret !== "object" || Array.isArray(secret)) return null;
  const hasMeta = Object.prototype.hasOwnProperty.call(secret, "visibility")
    || Object.prototype.hasOwnProperty.call(secret, "visible_to_player_ids");
  if (!hasMeta) {
    return {
      dice_result: secret,
      visibility: "gm",
      visible_to_player_ids: []
    };
  }
  const visibility = secret.visibility === "selected" ? "selected" : "gm";
  const body = typeof secret.body === "string" ? secret.body : null;
  return {
    dice_result: Object.prototype.hasOwnProperty.call(secret, "dice_result") ? secret.dice_result : null,
    visibility,
    visible_to_player_ids: normalizeIdList(secret.visible_to_player_ids),
    body
  };
}

/**
 * secret_dice / secret_chat を見られるか。RLS の can_view_session_message_secret と同じ条件。
 * GM は卓の全ロール、振った本人は常時、selected の開示先だけ。
 * 'gm' は振った人が GM なら GM のみ、PL なら GM＋本人。
 * 部屋が closed でも同じ（終了後に公開範囲を広げない）。
 */
function canViewSecretDice(message, secret, viewer) {
  const record = normalizeSecretRecord(secret);
  if (!record) return false;
  const view = normalizeViewer(viewer);
  if (view.isGm) return true;
  const sender = message?.sender_player_id != null ? String(message.sender_player_id) : "";
  if (view.playerId && sender && view.playerId === sender) return true;
  if (record.visibility === "selected" && view.playerId) {
    return record.visible_to_player_ids.includes(view.playerId);
  }
  return false;
}

/**
 * 公開メッセージ行をビューア向けに正規化する。
 * - secret_dice: 見られる人にだけ dice_result / visibility / visible_to_player_ids を載せる。
 *   範囲外はそれらのキー自体を付けない。
 * - secret_chat: 見られる人にだけ body / visibility / visible_to_player_ids を載せる。
 *   範囲外は body キー自体を付けない。公開行の body は使わない。
 *   部屋が closed でも同じ（この関数は部屋状態を見ない）。
 * - dice（全員）: メッセージ本体の dice_result。
 * - chat（全員）: メッセージ本体の body。
 * - document: title のみ（body は専用取得）
 * - system: 呼び出し側で除外するのが正（進行中）。present 自体は整形のみ
 * viewer は boolean（旧 isGm）または { isGm, playerId }。
 */
function presentMessageForViewer(message, secretResult, viewer, documentTitle = null) {
  if (!message || typeof message !== "object") return null;
  const kind = String(message.kind || "");
  const base = {
    id: message.id,
    room_id: message.room_id,
    seq: message.seq,
    kind,
    sender_player_id: message.sender_player_id ?? null,
    sender_character_id: message.sender_character_id ?? null,
    speaker_label: message.speaker_label ?? null,
    body: kind === "document" ? null : (message.body ?? null),
    dice_command: message.dice_command ?? null,
    system_scene_id: message.system_scene_id ?? null,
    created_at: message.created_at ?? null
  };
  if (typeof message.client_nonce === "string" && message.client_nonce !== "") {
    base.client_nonce = message.client_nonce;
  }

  if (kind === "secret_dice") {
    const record = normalizeSecretRecord(secretResult);
    if (record && canViewSecretDice(message, record, viewer)) {
      base.dice_result = record.dice_result;
      base.visibility = record.visibility;
      base.visible_to_player_ids = record.visible_to_player_ids.slice();
    }
    return base;
  }

  if (kind === "secret_chat") {
    // 公開行に本文が残っていても応答へ載せない。本文は secrets 側だけ。
    delete base.body;
    const record = normalizeSecretRecord(secretResult);
    if (record && canViewSecretDice(message, record, viewer)) {
      const text = record.body != null ? String(record.body) : "";
      if (text) {
        base.body = text;
        base.visibility = record.visibility;
        base.visible_to_player_ids = record.visible_to_player_ids.slice();
      }
    }
    return base;
  }

  if (kind === "dice") {
    base.dice_result = message.dice_result != null ? message.dice_result : null;
    return base;
  }

  if (kind === "document") {
    base.title = documentTitle != null
      ? String(documentTitle)
      : (message.title != null ? String(message.title) : null);
    return base;
  }

  return base;
}

function presentMessagesForViewer(messages, secretsByMessageId, viewer, titlesByMessageId) {
  const secretMap = secretsByMessageId instanceof Map
    ? secretsByMessageId
    : new Map(Object.entries(secretsByMessageId || {}));
  const titleMap = titlesByMessageId instanceof Map
    ? titlesByMessageId
    : new Map(Object.entries(titlesByMessageId || {}));
  return (Array.isArray(messages) ? messages : [])
    .map((row) => presentMessageForViewer(
      row,
      secretMap.get(String(row?.id)),
      viewer,
      titleMap.get(String(row?.id))
    ))
    .filter(Boolean);
}

/**
 * 秘匿ペイロードに結果・公開範囲・開示先が残っていないことを検査する。
 * 範囲外向けの応答専用。見られる人の応答にはこれらのキーがあるので、そちらは
 * findSecretLeaksForViewer を使う。
 * 見つかった不正キーパスを返す（空なら OK）。
 */
function findSecretLeaksInPayload(value, path = "") {
  const leaks = [];
  if (value == null) return leaks;
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      leaks.push(...findSecretLeaksInPayload(item, `${path}[${index}]`));
    });
    return leaks;
  }
  if (typeof value !== "object") return leaks;

  const kind = value.kind != null ? String(value.kind) : "";
  const leakKeys = secretLeakKeysForKind(kind);
  if (leakKeys) {
    for (const key of leakKeys) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        leaks.push(path ? `${path}.${key}` : key);
      }
    }
  }

  for (const [key, child] of Object.entries(value)) {
    if (leakKeys && leakKeys.includes(key)) continue;
    const childPath = path ? `${path}.${key}` : key;
    leaks.push(...findSecretLeaksInPayload(child, childPath));
  }
  return leaks;
}

/**
 * 提示済みメッセージが、元の secret 行とビューアに対して範囲外キーを漏らしていないか。
 * 見られる人に付いたキーはリークにしない。
 */
function findSecretLeaksForViewer(messages, secretsByMessageId, viewer) {
  const secretMap = secretsByMessageId instanceof Map
    ? secretsByMessageId
    : new Map(Object.entries(secretsByMessageId || {}));
  const leaks = [];
  for (const message of Array.isArray(messages) ? messages : []) {
    const leakKeys = secretLeakKeysForKind(message ? String(message.kind) : "");
    if (!leakKeys) continue;
    const secret = secretMap.get(String(message.id));
    if (canViewSecretDice(message, secret, viewer)) continue;
    for (const key of leakKeys) {
      if (Object.prototype.hasOwnProperty.call(message, key)) {
        leaks.push(`${message.id}.${key}`);
      }
    }
  }
  return leaks;
}

/** secret_dice / secret_chat の範囲外応答で残してはいけないキー。それ以外は null。 */
function secretLeakKeysForKind(kind) {
  if (kind === "secret_dice") return SECRET_RESPONSE_KEYS;
  if (kind === "secret_chat") return SECRET_CHAT_RESPONSE_KEYS;
  return null;
}

function normalizeStatusRows(rows) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const item of rows) {
    if (!item || typeof item !== "object") continue;
    const label = item.label != null ? String(item.label).trim() : "";
    if (!label) continue;
    const value = Number(item.value);
    const maxRaw = item.max_value != null ? item.max_value : item.max;
    const maxValue = maxRaw == null || maxRaw === "" ? null : Number(maxRaw);
    out.push({
      id: item.id ?? null,
      room_id: item.room_id ?? null,
      character_id: item.character_id ?? null,
      label,
      value: Number.isFinite(value) ? value : 0,
      max_value: Number.isFinite(maxValue) ? maxValue : null,
      sort_order: Number.isFinite(Number(item.sort_order)) ? Number(item.sort_order) : 0,
      updated_by: item.updated_by ?? null,
      updated_at: item.updated_at ?? null
    });
  }
  return out.sort((a, b) => a.sort_order - b.sort_order || a.label.localeCompare(b.label, "ja"));
}

/** character_status_params 行 → スナップショット用ステータス配列 */
function statusRowsFromCharacterParams(rows) {
  const statuses = (Array.isArray(rows) ? rows : [])
    .filter((row) => row && String(row.kind) === "status")
    .sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0));
  return statuses.map((row, index) => {
    const label = row.label != null ? String(row.label).trim() : "";
    const value = Number(row.value);
    const maxRaw = row.max_value;
    const maxValue = maxRaw == null || maxRaw === "" ? null : Number(maxRaw);
    return {
      label,
      value: Number.isFinite(value) ? value : 0,
      max_value: Number.isFinite(maxValue) ? maxValue : null,
      sort_order: Number.isFinite(Number(row.sort_order)) ? Number(row.sort_order) : index
    };
  }).filter((row) => row.label);
}

/** deriveLegacyLists の statuses 結果 → スナップショット行 */
function statusRowsFromLegacyLists(lists) {
  const statuses = Array.isArray(lists?.statuses) ? lists.statuses : [];
  return statuses.map((row, index) => {
    const label = row?.label != null ? String(row.label).trim() : "";
    const value = Number(row?.value);
    const maxRaw = row?.max != null ? row.max : row?.max_value;
    const maxValue = maxRaw == null || maxRaw === "" ? null : Number(maxRaw);
    return {
      label,
      value: Number.isFinite(value) ? value : 0,
      max_value: Number.isFinite(maxValue) ? maxValue : null,
      sort_order: index
    };
  }).filter((row) => row.label);
}

function buildSystemSceneSwitchBody(sceneName) {
  const name = sceneName != null && String(sceneName).trim() !== ""
    ? String(sceneName).trim()
    : "（無題）";
  return `場面を${name}に切り替えました`;
}

/**
 * POST /api/session-messages の任意 client_nonce。
 * 文字列と長さだけを見る。空は保存しない。権限判定には使わない。
 */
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

function assertChatPayload(body) {
  const text = body != null ? String(body).trim() : "";
  if (!text) return { ok: false, error: "body required" };
  if (text.length > CHAT_BODY_MAX) {
    return { ok: false, error: `body too long (max ${CHAT_BODY_MAX})` };
  }
  return { ok: true, body: text };
}

/** @deprecated 旧名。assertChatPayload を使う */
function assertSpeechPayload(body) {
  return assertChatPayload(body);
}

function assertDocumentPayload(title, body) {
  const titleText = title != null ? String(title).trim() : "";
  const bodyText = body != null ? String(body) : "";
  if (!titleText) return { ok: false, error: "title required" };
  if (titleText.length > DOCUMENT_TITLE_MAX) {
    return { ok: false, error: `title too long (max ${DOCUMENT_TITLE_MAX})` };
  }
  if (!bodyText || bodyText.length < 1) return { ok: false, error: "body required" };
  if (bodyText.length > DOCUMENT_BODY_MAX) {
    return { ok: false, error: `body too long (max ${DOCUMENT_BODY_MAX})` };
  }
  return { ok: true, title: titleText, body: bodyText };
}

function assertSceneName(name) {
  const text = name != null ? String(name).trim() : "";
  if (!text) return { ok: false, error: "name required" };
  if (text.length > SCENE_NAME_MAX) return { ok: false, error: "name too long" };
  return { ok: true, name: text };
}

/**
 * include_system は closed のときだけ受理。open では system を返さない。
 */
function shouldIncludeSystemMessages(room, includeSystemFlag) {
  if (!includeSystemFlag) return false;
  return room && String(room.status) === "closed";
}

function filterMessagesForFetch(messages, includeSystem) {
  const list = Array.isArray(messages) ? messages : [];
  if (includeSystem) return list.slice();
  return list.filter((row) => String(row?.kind) !== "system");
}

/**
 * Issue #11: kinds クエリ（カンマ区切り）を検証する。
 * 空は null。不正 kind は { error }。
 */
function parseMessageKindsFilter(raw) {
  if (raw == null) return { kinds: null };
  const text = String(raw).trim();
  if (!text) return { kinds: null };
  const parts = text.split(/[,\s]+/).map((part) => part.trim()).filter(Boolean);
  if (!parts.length) return { kinds: null };
  const allowed = new Set(MESSAGE_KINDS);
  const kinds = [];
  const seen = new Set();
  for (const part of parts) {
    if (!allowed.has(part)) {
      return { error: `invalid kind: ${part}`, kinds: null };
    }
    if (seen.has(part)) continue;
    seen.add(part);
    kinds.push(part);
  }
  return { kinds: kinds.length ? kinds : null };
}

/**
 * latest クエリの解釈。明示 false は先頭から昇順取得（Issue #11）。
 * 未指定は null（呼び出し側が既定を決める）。
 */
function parseLatestQueryParam(raw) {
  if (raw == null || String(raw).trim() === "") return null;
  const value = String(raw).trim().toLowerCase();
  if (["1", "true", "yes"].includes(value)) return true;
  if (["0", "false", "no"].includes(value)) return false;
  return null;
}

/** 判定のみフィルター用の kind 集合（技能判定とダメージは v1 で分けない） */
const DICE_FILTER_KINDS = Object.freeze(["dice", "secret_dice"]);

module.exports = {
  MESSAGE_KINDS,
  ROOM_STATUSES,
  DEFAULT_SCENE_NAME,
  CHAT_BODY_MAX,
  CLIENT_NONCE_MAX,
  normalizeClientNonce,
  DOCUMENT_TITLE_MAX,
  DOCUMENT_BODY_MAX,
  SCENE_IMAGE_MAX_BYTES,
  SCENE_IMAGE_MAX_SIDE,
  SCENE_IMAGE_ALLOWED_EXTENSIONS,
  SCENE_IMAGE_ALLOWED_MIME_TYPES,
  SCENE_IMAGE_EXT_TO_MIME,
  ROOM_CAPABILITIES,
  getRoomRole,
  roleCan,
  isGmOfRun,
  isParticipantOfRun,
  isRoomWritable,
  filterScenesForViewer,
  normalizeSceneImageExtension,
  isSafeSceneImageKey,
  buildSceneImageKey,
  validateSceneImageFile,
  sceneImageUrlFromKey,
  presentSceneWithImageUrl,
  presentScenesWithImageUrl,
  BOARD_IMAGE_LIMIT,
  BOARD_TITLE_MAX,
  isSafeBoardImageKey,
  isSafeSpotlightImageKey,
  boardImageKeyBelongsToRoom,
  spotlightImageKeyBelongsToRoom,
  buildBoardImageKey,
  buildSpotlightImageKey,
  roomImageUrlFromKey,
  normalizeBoardTitle,
  presentBoardImage,
  presentBoardImages,
  presentSpotlight,
  isAddToBoardFlag,
  AUDIO_KINDS,
  AUDIO_TRACK_LIMIT,
  AUDIO_TITLE_MAX,
  AUDIO_MAX_BYTES,
  AUDIO_VOLUME_DEFAULT,
  BGM_ACTIONS,
  BGM_PLAYBACK_ACTIONS,
  AUDIO_ALLOWED_EXTENSIONS,
  isSafeAudioKey,
  audioKeyBelongsToRoom,
  buildAudioKey,
  audioUrlFromKey,
  validateAudioFile,
  normalizeAudioTitle,
  normalizeAudioKind,
  normalizeLocalVolume,
  presentAudioTrack,
  emptyRoomAudio,
  presentRoomAudio,
  bgmPositionSec,
  playbackPositionSec,
  stoppedBgmPatch,
  manualBgmPatch,
  sceneAudioFieldsPresent,
  normalizeSceneAudioInput,
  sceneSwitchAudioPatch,
  roomHasAudioPlayback,
  clearedRoomAudioPatch,
  PANEL_LIMIT,
  PANEL_TITLE_MAX,
  PANEL_DESCRIPTION_MAX,
  PANEL_INITIAL_WIDTH_PCT,
  PANEL_INITIAL_X_PCT,
  PANEL_INITIAL_Y_PCT,
  isSafePanelImageKey,
  panelImageKeyBelongsToRoom,
  buildPanelImageKey,
  panelImageUrlFromKey,
  panelIsVisible,
  clampPanelGeometry,
  normalizePanelTitle,
  normalizePanelDescription,
  normalizePanelZOrder,
  nextPanelZOrder,
  initialPanelPlacement,
  presentPanel,
  presentPanelsForViewer,
  DICE_VISIBILITIES,
  SECRET_RESPONSE_KEYS,
  SECRET_CHAT_RESPONSE_KEYS,
  participantIdsForRun,
  normalizeDiceVisibility,
  normalizeViewer,
  normalizeSecretRecord,
  canViewSecretDice,
  presentMessageForViewer,
  presentMessagesForViewer,
  findSecretLeaksInPayload,
  findSecretLeaksForViewer,
  normalizeStatusRows,
  statusRowsFromCharacterParams,
  statusRowsFromLegacyLists,
  buildSystemSceneSwitchBody,
  assertChatPayload,
  assertSpeechPayload,
  assertDocumentPayload,
  assertSceneName,
  shouldIncludeSystemMessages,
  filterMessagesForFetch,
  parseMessageKindsFilter,
  parseLatestQueryParam,
  DICE_FILTER_KINDS
};
