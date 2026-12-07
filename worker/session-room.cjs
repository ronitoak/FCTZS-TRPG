/**
 * セッションルーム（Issue #7 / Ticket 2）の純粋ロジック。
 * Worker と静的テストの両方から使う。DB I/O は含めない。
 */

"use strict";

const MESSAGE_KINDS = Object.freeze(["speech", "dice_public", "dice_secret", "system"]);
const ROOM_STATES = Object.freeze(["open", "closed"]);
const DEFAULT_SCENE_NAME = "本編";

function isGmOfRun(run, playerId) {
  if (!run || playerId == null || playerId === "") return false;
  return String(run.gm_id || "") === String(playerId);
}

function isParticipantOfRun(run, playerId, memberIds) {
  if (!run || playerId == null || playerId === "") return false;
  if (isGmOfRun(run, playerId)) return true;
  const pid = String(playerId);
  return (Array.isArray(memberIds) ? memberIds : []).some((id) => String(id) === pid);
}

function isRoomWritable(room, run) {
  if (!room || String(room.state) !== "open") return false;
  if (run && String(run.status) === "done") return false;
  return true;
}

function desiredRoomStateForRun(run) {
  return run && String(run.status) === "done" ? "closed" : "open";
}

/**
 * PL には現在シーン以外の background_r2_key を渡さない。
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
    .map((scene) => ({ ...scene }));
}

/**
 * 公開メッセージ行をビューア向けに正規化する。
 * 秘匿行は dice_result を絶対に載せない（secrets 側のみ）。
 */
function presentMessageForViewer(message, secretResult, isGm) {
  if (!message || typeof message !== "object") return null;
  const isSecret = Boolean(message.is_secret) || String(message.kind) === "dice_secret";
  const base = {
    id: message.id,
    room_id: message.room_id,
    seq: message.seq,
    kind: message.kind,
    speaker_character_id: message.speaker_character_id ?? null,
    speaker_name: message.speaker_name ?? null,
    speaker_color: message.speaker_color ?? null,
    speaker_icon_url: message.speaker_icon_url ?? null,
    body: message.body ?? null,
    dice_command: message.dice_command ?? null,
    is_secret: isSecret,
    created_by_player_id: message.created_by_player_id ?? null,
    created_at: message.created_at ?? null
  };

  if (isSecret) {
    base.dice_result = isGm && secretResult != null && String(secretResult).trim() !== ""
      ? String(secretResult)
      : null;
    return base;
  }

  base.dice_result = message.dice_result != null ? String(message.dice_result) : null;
  return base;
}

function presentMessagesForViewer(messages, secretsByMessageId, isGm) {
  const secretMap = secretsByMessageId instanceof Map
    ? secretsByMessageId
    : new Map(Object.entries(secretsByMessageId || {}));
  return (Array.isArray(messages) ? messages : [])
    .map((row) => presentMessageForViewer(row, secretMap.get(String(row?.id)), isGm))
    .filter(Boolean);
}

/**
 * 秘匿ペイロードに数値・成否が混入していないことを検査する（非 GM 向け）。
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
  const isSecret = Boolean(value.is_secret) || kind === "dice_secret";
  if (isSecret) {
    if (value.dice_result != null && String(value.dice_result).trim() !== "") {
      leaks.push(path ? `${path}.dice_result` : "dice_result");
    }
  }

  for (const [key, child] of Object.entries(value)) {
    if (key === "dice_result" && isSecret) continue;
    const childPath = path ? `${path}.${key}` : key;
    leaks.push(...findSecretLeaksInPayload(child, childPath));
  }
  return leaks;
}

function normalizeStatusList(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const label = item.label != null ? String(item.label).trim() : "";
    if (!label) continue;
    const value = Number(item.value);
    const maxRaw = item.max != null ? item.max : item.max_value;
    const max = maxRaw == null || maxRaw === "" ? null : Number(maxRaw);
    out.push({
      label,
      value: Number.isFinite(value) ? value : 0,
      max: Number.isFinite(max) ? max : null
    });
  }
  return out;
}

function statusListFromCharacterRows(rows) {
  const statuses = (Array.isArray(rows) ? rows : [])
    .filter((row) => row && String(row.kind) === "status")
    .sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0));
  return normalizeStatusList(
    statuses.map((row) => ({
      label: row.label,
      value: row.value,
      max: row.max_value
    }))
  );
}

function buildSystemSceneSwitchBody(sceneName) {
  const name = sceneName != null && String(sceneName).trim() !== ""
    ? String(sceneName).trim()
    : "（無題）";
  return `場面を${name}に切り替えました`;
}

function assertSpeechPayload(body) {
  const text = body != null ? String(body).trim() : "";
  if (!text) return { ok: false, error: "body required" };
  if (text.length > 4000) return { ok: false, error: "body too long" };
  return { ok: true, body: text };
}

function assertSceneName(name) {
  const text = name != null ? String(name).trim() : "";
  if (!text) return { ok: false, error: "name required" };
  if (text.length > 80) return { ok: false, error: "name too long" };
  return { ok: true, name: text };
}

module.exports = {
  MESSAGE_KINDS,
  ROOM_STATES,
  DEFAULT_SCENE_NAME,
  isGmOfRun,
  isParticipantOfRun,
  isRoomWritable,
  desiredRoomStateForRun,
  filterScenesForViewer,
  presentMessageForViewer,
  presentMessagesForViewer,
  findSecretLeaksInPayload,
  normalizeStatusList,
  statusListFromCharacterRows,
  buildSystemSceneSwitchBody,
  assertSpeechPayload,
  assertSceneName
};
