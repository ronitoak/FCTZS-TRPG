/**
 * セッションルーム（Issue #7 / #19）の純粋ロジック。
 * Worker と静的テストの両方から使う。DB I/O は含めない。
 *
 * 命名は決定版定義（issue-7-spec.md）に統一する。
 */

"use strict";

const MESSAGE_KINDS = Object.freeze(["chat", "dice", "secret_dice", "system", "document"]);
const ROOM_STATUSES = Object.freeze(["open", "closed"]);
const DEFAULT_SCENE_NAME = "本編";
const CHAT_BODY_MAX = 2000;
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
  switch_scene: Object.freeze(["gm"]),
  post_chat: Object.freeze(["gm", "pl"]),
  post_document: Object.freeze(["gm", "pl"]),
  read_document: Object.freeze(["gm", "pl"]),
  post_dice: Object.freeze(["gm", "pl"]),
  post_secret_dice: Object.freeze(["gm"]),
  update_status: Object.freeze(["gm", "pl"]),
  read_secrets: Object.freeze(["gm"]),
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

/**
 * 公開メッセージ行をビューア向けに正規化する。
 * - secret_dice: dice_result は GM のみ secrets からマージ。PL にはキーごと載せない
 * - document: title のみ（body は専用取得）
 * - system: 呼び出し側で除外するのが正（進行中）。present 自体は整形のみ
 */
function presentMessageForViewer(message, secretResult, isGm, documentTitle = null) {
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

  if (kind === "secret_dice") {
    if (isGm && secretResult != null) {
      base.dice_result = secretResult;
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

function presentMessagesForViewer(messages, secretsByMessageId, isGm, titlesByMessageId) {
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
      isGm,
      titleMap.get(String(row?.id))
    ))
    .filter(Boolean);
}

/**
 * 秘匿ペイロードに結果が混入していないことを検査する（非 GM 向け）。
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
  if (kind === "secret_dice") {
    if (Object.prototype.hasOwnProperty.call(value, "dice_result") && value.dice_result != null) {
      leaks.push(path ? `${path}.dice_result` : "dice_result");
    }
  }

  for (const [key, child] of Object.entries(value)) {
    if (key === "dice_result" && kind === "secret_dice") continue;
    const childPath = path ? `${path}.${key}` : key;
    leaks.push(...findSecretLeaksInPayload(child, childPath));
  }
  return leaks;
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
  presentMessageForViewer,
  presentMessagesForViewer,
  findSecretLeaksInPayload,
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
