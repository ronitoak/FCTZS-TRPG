/**
 * セッションルーム API の DB 操作（Issue #7 / #19）。
 * Worker の sbServiceFetch を注入して使う。
 * 命名・権限は決定版定義（issue-7-spec.md）に合わせる。
 */

"use strict";

const SR = require("./session-room.cjs");
const SD = require("./session-dice.cjs");
const CharacterStatusParams = require("../js/character_status_params.js");

function parseRows(text) {
  try {
    const data = JSON.parse(text);
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function parseOne(text) {
  const rows = parseRows(text);
  return rows[0] || null;
}

async function fetchRunForRoom(sbServiceFetch, env, tables, runId) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.runs}?select=id,title,gm_id,status,user_id,scenario_id&id=eq.${encodeURIComponent(runId)}&limit=1`
  );
  if (!res.ok) return { error: { status: res.status, detail: text } };
  const run = parseOne(text);
  if (!run?.id) return { error: { status: 404, message: "Run not found" } };
  return { run };
}

async function fetchScenarioSystem(sbServiceFetch, env, tables, scenarioId) {
  if (!scenarioId) return { system: null };
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.scenarios}?select=id,system&id=eq.${encodeURIComponent(scenarioId)}&limit=1`
  );
  if (!res.ok) return { system: null, error: { status: res.status, detail: text } };
  const row = parseOne(text);
  return { system: row?.system != null ? String(row.system) : null };
}

/**
 * プレースホルダ解決用のキャラ／部屋コンテキストを集める。
 */
async function loadPlaceholderContext(sbServiceFetch, env, tables, {
  roomId,
  characterId
}) {
  if (!characterId) {
    return {
      hasCharacter: false,
      characterSystem: null,
      placeholderMap: Object.create(null)
    };
  }

  const cid = encodeURIComponent(characterId);
  const [
    charResult,
    skillResult,
    statusParamsResult,
    roomStatusResult,
    attrResult
  ] = await Promise.all([
    sbServiceFetch(env, `/rest/v1/${tables.characters}?select=id,system,name&id=eq.${cid}&limit=1`),
    sbServiceFetch(
      env,
      `/rest/v1/${tables.characterSkillList}?select=character_id,name,display_value,override_value,base_value&character_id=eq.${cid}`
    ),
    sbServiceFetch(
      env,
      `/rest/v1/${tables.characterStatusParams}?select=character_id,kind,label,value,max_value,sort_order&character_id=eq.${cid}&order=kind.asc,sort_order.asc`
    ),
    sbServiceFetch(
      env,
      `/rest/v1/${tables.sessionRoomStatuses}?select=*&room_id=eq.${encodeURIComponent(roomId)}&character_id=eq.${cid}`
    ),
    sbServiceFetch(
      env,
      `/rest/v1/${tables.characterAttributes}?select=character_id,key,value_int&character_id=eq.${cid}`
    )
  ]);

  const character = charResult.res.ok ? parseOne(charResult.text) : null;
  if (!character?.id) {
    return {
      hasCharacter: false,
      characterSystem: null,
      placeholderMap: Object.create(null)
    };
  }

  let skills = skillResult.res.ok ? parseRows(skillResult.text) : [];
  if (!skills.length) {
    const fallback = await sbServiceFetch(
      env,
      `/rest/v1/${tables.characterSkills}?select=character_id,name,value&character_id=eq.${cid}`
    );
    skills = fallback.res.ok ? parseRows(fallback.text) : [];
  }

  const statusParams = statusParamsResult.res.ok ? parseRows(statusParamsResult.text) : [];
  const params = statusParams.filter((row) => String(row.kind) === "param");
  const sheetStatuses = statusParams.filter((row) => String(row.kind) === "status");
  const roomStatuses = roomStatusResult.res.ok ? parseRows(roomStatusResult.text) : [];
  const attributes = attrResult.res.ok ? parseRows(attrResult.text) : [];

  const placeholderMap = SD.buildPlaceholderMap({
    skills,
    params,
    roomStatuses,
    sheetStatuses,
    attributes
  });

  return {
    hasCharacter: true,
    characterSystem: character.system != null ? String(character.system) : null,
    placeholderMap
  };
}

/**
 * 卓シナリオ system → キャラ system の順で CoC 版を決める。
 */
async function resolveEditionForRun(sbServiceFetch, env, tables, {
  run,
  characterSystem = null
}) {
  let scenarioSystem = null;
  if (run?.scenario_id) {
    const scenario = await fetchScenarioSystem(sbServiceFetch, env, tables, run.scenario_id);
    if (scenario.system != null) scenarioSystem = scenario.system;
  }
  return {
    ...SD.resolveEdition({ scenarioSystem, characterSystem }),
    scenarioSystem
  };
}

/**
 * ダイスロール投稿。エラー時はメッセージ行を作らない。
 * visibility が gm / selected のときは messages(dice_result=NULL) + secrets を対で作り、
 * secrets 失敗時は messages を削除する。all は kind=dice で結果をメッセージに載せる。
 * PL が gm / selected を指定しても 403 にはしない。
 */
async function postDiceRoll(sbServiceFetch, env, tables, {
  room,
  run,
  role,
  playerId,
  command,
  visibility = "all",
  visibleToPlayerIds = undefined,
  visible_to_player_ids = undefined,
  participantIds = null,
  senderCharacterId = null,
  speakerLabel = null,
  rng = globalThis.crypto
}) {
  if (!SR.roleCan(role, "post_dice")) {
    return { error: { status: 403, message: "Forbidden" } };
  }
  if (!SR.isRoomWritable(room, run)) {
    return { error: { status: 409, message: "Room is read-only" } };
  }

  const participants = Array.isArray(participantIds)
    ? participantIds
    : SR.participantIdsForRun(run, []);
  const normalized = SR.normalizeDiceVisibility({
    visibility,
    visible_to_player_ids: visibleToPlayerIds !== undefined
      ? visibleToPlayerIds
      : visible_to_player_ids
  }, { participantIds: participants });
  if (!normalized.ok) {
    return {
      error: {
        status: 400,
        message: "Invalid visibility",
        detail: "公開範囲の指定が不正です",
        reason: "invalid_visibility"
      }
    };
  }
  const isSecret = normalized.visibility !== "all";

  const rawCommand = command != null ? String(command) : "";
  const parsed = SD.parseDiceCommand(rawCommand);
  if (!parsed.ok) {
    return {
      error: {
        status: 400,
        message: parsed.message || "Dice command error",
        detail: parsed.reason,
        reason: parsed.reason
      }
    };
  }

  const ctx = await loadPlaceholderContext(sbServiceFetch, env, tables, {
    roomId: room.id,
    characterId: senderCharacterId
  });

  let edition = null;
  if (parsed.type === "coc_check") {
    const editionResult = await resolveEditionForRun(sbServiceFetch, env, tables, {
      run,
      characterSystem: ctx.characterSystem
    });
    if (!editionResult.ok) {
      return {
        error: {
          status: 400,
          message: editionResult.message || "edition unresolved",
          detail: editionResult.reason,
          reason: editionResult.reason
        }
      };
    }
    edition = editionResult.edition;
  }

  const rolled = SD.rollParsedCommand(parsed, {
    edition,
    placeholderMap: ctx.placeholderMap,
    hasCharacter: ctx.hasCharacter,
    rng
  });
  if (!rolled.ok) {
    return {
      error: {
        status: 400,
        message: rolled.message || "Dice roll error",
        detail: rolled.reason,
        reason: rolled.reason
      }
    };
  }

  const kind = isSecret ? "secret_dice" : "dice";
  const messageInsert = await insertMessage(sbServiceFetch, env, tables, {
    room_id: room.id,
    kind,
    body: null,
    sender_player_id: playerId,
    sender_character_id: senderCharacterId,
    speaker_label: speakerLabel,
    dice_command: parsed.rawCommand,
    dice_result: isSecret ? null : rolled.dice_result,
    system_scene_id: null
  });
  if (messageInsert.error) return messageInsert;

  const secretRecord = isSecret
    ? {
      dice_result: rolled.dice_result,
      visibility: normalized.visibility,
      visible_to_player_ids: normalized.visibleToPlayerIds
    }
    : null;

  if (isSecret) {
    const secretInsert = await insertSecret(
      sbServiceFetch,
      env,
      tables,
      messageInsert.message.id,
      room.id,
      secretRecord
    );
    if (secretInsert.error) {
      await deleteMessage(sbServiceFetch, env, tables, messageInsert.message.id);
      return { error: secretInsert.error };
    }
  }

  const presented = SR.presentMessageForViewer(
    messageInsert.message,
    secretRecord,
    { isGm: role === "gm", playerId }
  );
  return {
    message: presented,
    dice_result: rolled.dice_result,
    kind
  };
}

async function fetchMemberIds(sbServiceFetch, env, tables, runId) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.runPlayers}?select=player_id,sort_order&run_id=eq.${encodeURIComponent(runId)}&order=sort_order.asc`
  );
  if (!res.ok) return [];
  return parseRows(text).map((row) => String(row.player_id)).filter(Boolean);
}

async function fetchCharacterIdsForRun(sbServiceFetch, env, tables, runId) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.runCharacters}?select=character_id,sort_order&run_id=eq.${encodeURIComponent(runId)}&order=sort_order.asc`
  );
  if (!res.ok) return [];
  return parseRows(text).map((row) => String(row.character_id)).filter(Boolean);
}

async function fetchRoomByRunId(sbServiceFetch, env, tables, runId) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionRooms}?select=*&run_id=eq.${encodeURIComponent(runId)}&limit=1`
  );
  if (!res.ok) return { error: { status: res.status, detail: text } };
  return { room: parseOne(text) };
}

async function fetchRoomById(sbServiceFetch, env, tables, roomId) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionRooms}?select=*&id=eq.${encodeURIComponent(roomId)}&limit=1`
  );
  if (!res.ok) return { error: { status: res.status, detail: text } };
  const room = parseOne(text);
  if (!room?.id) return { error: { status: 404, message: "Room not found" } };
  return { room };
}

async function fetchScenes(sbServiceFetch, env, tables, roomId) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionScenes}?select=*&room_id=eq.${encodeURIComponent(roomId)}&order=sort_order.asc,created_at.asc`
  );
  if (!res.ok) return { error: { status: res.status, detail: text }, scenes: [] };
  return { scenes: parseRows(text) };
}

/** room_id 所属を条件に1件取得（他部屋書き込み防止）。 */
async function fetchSceneInRoom(sbServiceFetch, env, tables, roomId, sceneId) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionScenes}?select=*&id=eq.${encodeURIComponent(sceneId)}&room_id=eq.${encodeURIComponent(roomId)}&limit=1`
  );
  if (!res.ok) return { error: { status: res.status, detail: text } };
  const scene = parseOne(text);
  if (!scene?.id) return { error: { status: 404, message: "Scene not found" } };
  return { scene };
}

/**
 * R2 オブジェクト削除。失敗は呼び出し側で成功扱いにするため deleted=false を返す。
 */
async function deleteSceneImageObject(r2Bucket, imageKey, { deleteFn = null } = {}) {
  if (!SR.isSafeSceneImageKey(imageKey) || !r2Bucket) {
    return { deleted: false, key: null };
  }
  const key = String(imageKey).trim();
  const del = typeof deleteFn === "function"
    ? deleteFn
    : async (targetKey) => r2Bucket.delete(targetKey);
  try {
    await del(key);
    return { deleted: true, key };
  } catch (err) {
    console.error("Scene image R2 delete failed:", key, err);
    return { deleted: false, key };
  }
}

/**
 * Issue #10: シーン画像のアップロード／差し替え。
 * 順序: R2 put → DB 更新 → 旧オブジェクト削除。DB 失敗時は新オブジェクトを巻き戻す。
 */
async function replaceSceneImage(sbServiceFetch, env, tables, {
  scene,
  newKey,
  body,
  contentType,
  r2Bucket,
  putFn = null,
  deleteFn = null
}) {
  if (!scene?.id) return { error: { status: 404, message: "Scene not found" } };
  if (!SR.isSafeSceneImageKey(newKey)) {
    return { error: { status: 500, message: "Invalid scene image key" } };
  }
  if (!r2Bucket) {
    return { error: { status: 500, message: "R2_BUCKET is not bound" } };
  }

  const put = typeof putFn === "function"
    ? putFn
    : async (key, data, opts) => r2Bucket.put(key, data, opts);

  try {
    await put(newKey, body, {
      httpMetadata: { contentType: contentType || "image/png" }
    });
  } catch (err) {
    console.error("Scene image R2 put failed:", newKey, err);
    return { error: { status: 500, message: "R2 put failed", detail: String(err?.message || err) } };
  }

  const oldKey = scene.image_key != null ? String(scene.image_key) : "";
  const now = new Date().toISOString();
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionScenes}?id=eq.${encodeURIComponent(scene.id)}`,
    {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: { image_key: newKey, updated_at: now }
    }
  );
  if (!res.ok) {
    await deleteSceneImageObject(r2Bucket, newKey, { deleteFn });
    return { error: { status: res.status, message: "Scene image update failed", detail: text } };
  }

  const updated = parseOne(text) || { ...scene, image_key: newKey, updated_at: now };
  if (oldKey && oldKey !== newKey) {
    await deleteSceneImageObject(r2Bucket, oldKey, { deleteFn });
  }
  return { scene: updated, image_key: newKey, previous_image_key: oldKey || null };
}

/**
 * Issue #10: 画像取り外し。DB を NULL にしてから旧オブジェクトを削除。
 */
async function clearSceneImage(sbServiceFetch, env, tables, {
  scene,
  r2Bucket,
  deleteFn = null
}) {
  if (!scene?.id) return { error: { status: 404, message: "Scene not found" } };
  const oldKey = scene.image_key != null ? String(scene.image_key) : "";
  if (!oldKey) {
    return { scene: { ...scene, image_key: null }, image_key: null, previous_image_key: null };
  }

  const now = new Date().toISOString();
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionScenes}?id=eq.${encodeURIComponent(scene.id)}`,
    {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: { image_key: null, updated_at: now }
    }
  );
  if (!res.ok) {
    return { error: { status: res.status, message: "Scene image clear failed", detail: text } };
  }

  const updated = parseOne(text) || { ...scene, image_key: null, updated_at: now };
  await deleteSceneImageObject(r2Bucket, oldKey, { deleteFn });
  return { scene: updated, image_key: null, previous_image_key: oldKey };
}

async function fetchStatuses(sbServiceFetch, env, tables, roomId) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionRoomStatuses}?select=*&room_id=eq.${encodeURIComponent(roomId)}&order=character_id.asc,sort_order.asc`
  );
  if (!res.ok) return { error: { status: res.status, detail: text }, statuses: [] };
  return { statuses: parseRows(text) };
}

/**
 * メッセージ取得。
 * - afterSeq > 0: 前方（seq 昇順、after より後）
 * - beforeSeq > 0: 過去方向（seq 降順で取得し昇順に並べ替え）
 * - latest=true（または after/before 未指定）: 最新 N 件（降順取得→昇順）
 * Issue #9 §6.5。
 */
async function fetchMessages(sbServiceFetch, env, tables, roomId, {
  afterSeq = 0,
  beforeSeq = null,
  latest = false,
  limit = 200,
  includeSystem = false,
  kinds = null
} = {}) {
  const capped = Math.min(Math.max(Number(limit) || 200, 1), 500);
  const after = Math.max(Number(afterSeq) || 0, 0);
  const beforeRaw = beforeSeq != null ? Number(beforeSeq) : NaN;
  const before = Number.isFinite(beforeRaw) && beforeRaw > 0 ? beforeRaw : null;
  // 優先順: before_seq（過去）> after_seq（前方）> latest（最新N）> 先頭から昇順
  const useBefore = before != null;
  const useAfter = !useBefore && after > 0;
  const useLatest = !useBefore && !useAfter && Boolean(latest);
  const kindList = Array.isArray(kinds)
    ? [...new Set(kinds.map((k) => String(k)).filter((k) => SR.MESSAGE_KINDS.includes(k)))]
    : [];

  let path = `/rest/v1/${tables.sessionMessages}?select=*&room_id=eq.${encodeURIComponent(roomId)}&limit=${capped}`;
  if (kindList.length) {
    // kinds 指定時はサーバー側で kind 条件を効かせる（Issue #11 判定のみ）
    path += `&kind=in.(${kindList.map(encodeURIComponent).join(",")})`;
  } else if (!includeSystem) {
    path += `&kind=neq.system`;
  }

  if (useBefore) {
    path += `&order=seq.desc&seq=lt.${before}`;
  } else if (useLatest) {
    path += `&order=seq.desc`;
  } else {
    path += `&order=seq.asc`;
    if (useAfter) path += `&seq=gt.${after}`;
  }

  const { res, text } = await sbServiceFetch(env, path);
  if (!res.ok) return { error: { status: res.status, detail: text }, messages: [] };
  const rows = parseRows(text);
  if (useBefore || useLatest) {
    rows.sort((a, b) => Number(a.seq) - Number(b.seq));
  }
  return { messages: rows };
}

async function fetchSecretsForMessages(sbServiceFetch, env, tables, messageIds) {
  const map = new Map();
  const ids = [...new Set((messageIds || []).map((id) => String(id)).filter(Boolean))];
  if (ids.length === 0) return map;
  const encoded = ids.map(encodeURIComponent).join(",");
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionMessageSecrets}?select=message_id,dice_result,visibility,visible_to_player_ids&message_id=in.(${encoded})`
  );
  if (!res.ok) return map;
  for (const row of parseRows(text)) {
    if (!row?.message_id) continue;
    map.set(String(row.message_id), {
      dice_result: row.dice_result,
      visibility: row.visibility === "selected" ? "selected" : "gm",
      visible_to_player_ids: Array.isArray(row.visible_to_player_ids)
        ? row.visible_to_player_ids.map((id) => String(id))
        : []
    });
  }
  return map;
}

async function fetchDocumentTitles(sbServiceFetch, env, tables, messageIds) {
  const map = new Map();
  const ids = [...new Set((messageIds || []).map((id) => String(id)).filter(Boolean))];
  if (ids.length === 0) return map;
  const encoded = ids.map(encodeURIComponent).join(",");
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionMessageDocuments}?select=message_id,title&message_id=in.(${encoded})`
  );
  if (!res.ok) return map;
  for (const row of parseRows(text)) {
    if (row?.message_id) map.set(String(row.message_id), row.title);
  }
  return map;
}

async function fetchDocumentByMessageId(sbServiceFetch, env, tables, messageId) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionMessageDocuments}?select=*&message_id=eq.${encodeURIComponent(messageId)}&limit=1`
  );
  if (!res.ok) return { error: { status: res.status, detail: text } };
  const doc = parseOne(text);
  if (!doc?.message_id) return { error: { status: 404, message: "Document not found" } };
  return { document: doc };
}

/** 資料一覧の1ページ。チャット初期表示（80件）とは別で、本文列は取らない。 */
const DOCUMENT_LIST_PAGE_SIZE = 1000;

/**
 * kind=document のメタデータだけを seq 降順で集める。
 * チャットの latest ページに乗らない古い資料も、ページを跨いで全件返す。
 */
async function fetchDocumentMessagesForList(sbServiceFetch, env, tables, roomId) {
  const messages = [];
  let beforeSeq = null;
  for (;;) {
    let path = `/rest/v1/${tables.sessionMessages}?select=id,speaker_label,seq,created_at&room_id=eq.${encodeURIComponent(roomId)}&kind=eq.document&order=seq.desc&limit=${DOCUMENT_LIST_PAGE_SIZE}`;
    if (beforeSeq != null) path += `&seq=lt.${beforeSeq}`;
    const { res, text } = await sbServiceFetch(env, path);
    if (!res.ok) return { error: { status: res.status, detail: text }, messages: [] };
    const page = parseRows(text);
    messages.push(...page);
    if (page.length < DOCUMENT_LIST_PAGE_SIZE) break;
    const oldest = Number(page[page.length - 1]?.seq);
    if (!Number.isFinite(oldest) || (beforeSeq != null && oldest >= beforeSeq)) break;
    beforeSeq = oldest;
  }
  return { messages };
}

/**
 * タイトルだけを message_id 単位で取る。body 列は select しない。
 */
async function fetchDocumentTitlesStrict(sbServiceFetch, env, tables, messageIds) {
  const map = new Map();
  const ids = [...new Set((messageIds || []).map((id) => String(id)).filter(Boolean))];
  const chunkSize = 100;
  for (let index = 0; index < ids.length; index += chunkSize) {
    const encoded = ids.slice(index, index + chunkSize).map(encodeURIComponent).join(",");
    const { res, text } = await sbServiceFetch(
      env,
      `/rest/v1/${tables.sessionMessageDocuments}?select=message_id,title&message_id=in.(${encoded})`
    );
    if (!res.ok) return { error: { status: res.status, detail: text } };
    for (const row of parseRows(text)) {
      if (row?.message_id) map.set(String(row.message_id), row.title);
    }
  }
  return { titles: map };
}

/**
 * 資料タブの行。本文は載せず、新しい順。
 * titles に無い行もメッセージとしては残す（タイトルは空文字）。
 */
function presentRoomDocumentList(messages, titlesByMessageId) {
  const titleMap = titlesByMessageId instanceof Map
    ? titlesByMessageId
    : new Map(Object.entries(titlesByMessageId || {}));
  return (Array.isArray(messages) ? messages : [])
    .filter((row) => row?.id)
    .map((row) => {
      const stored = titleMap.get(String(row.id));
      return {
        message_id: row.id,
        title: stored != null ? String(stored) : "",
        speaker_label: row.speaker_label ?? null,
        seq: row.seq,
        created_at: row.created_at ?? null
      };
    })
    .sort((a, b) => {
      const seqDiff = Number(b.seq) - Number(a.seq);
      if (seqDiff !== 0 && Number.isFinite(seqDiff)) return seqDiff;
      const left = String(a.created_at || "");
      const right = String(b.created_at || "");
      if (left === right) return 0;
      return left < right ? 1 : -1;
    });
}

/**
 * 部屋の資料一覧。権限はメッセージ閲覧と同じ read_room。
 * 参加者（GM / PL）は全件。秘匿資料という区分は無い。
 */
async function listRoomDocuments(sbServiceFetch, env, tables, {
  playerId,
  roomId
}) {
  if (!roomId) return { error: { status: 400, message: "room_id required" } };
  const gate = await requireRoomAccess(sbServiceFetch, env, tables, {
    playerId,
    roomId,
    capability: "read_room"
  });
  if (gate.error) return { error: gate.error };

  const messagesResult = await fetchDocumentMessagesForList(
    sbServiceFetch,
    env,
    tables,
    gate.room.id
  );
  if (messagesResult.error) return { error: messagesResult.error };
  if (!messagesResult.messages.length) return { documents: [] };

  const titlesResult = await fetchDocumentTitlesStrict(
    sbServiceFetch,
    env,
    tables,
    messagesResult.messages.map((row) => row.id)
  );
  if (titlesResult.error) return { error: titlesResult.error };

  return {
    documents: presentRoomDocumentList(messagesResult.messages, titlesResult.titles)
  };
}

/**
 * seq は BEFORE INSERT トリガーが採番する。Worker は seq を送らない。
 * unique violation 時は最大3回再試行（定義 §3）。
 */
async function insertMessage(sbServiceFetch, env, tables, row, { maxAttempts = 3 } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const { res, text } = await sbServiceFetch(
      env,
      `/rest/v1/${tables.sessionMessages}`,
      { method: "POST", headers: { Prefer: "return=representation" }, body: [row] }
    );
    if (res.ok) return { message: parseOne(text) };
    lastError = { status: res.status, detail: text };
    if (!/unique|duplicate|23505/i.test(text) || attempt === maxAttempts) break;
  }
  return { error: lastError || { status: 500, message: "Message insert failed" } };
}

async function insertSecret(sbServiceFetch, env, tables, messageId, roomId, secret) {
  const record = secret && typeof secret === "object" && !Array.isArray(secret)
    && (Object.prototype.hasOwnProperty.call(secret, "visibility")
      || Object.prototype.hasOwnProperty.call(secret, "dice_result"))
    ? secret
    : { dice_result: secret, visibility: "gm", visible_to_player_ids: [] };
  const visibility = record.visibility === "selected" ? "selected" : "gm";
  const visibleTo = visibility === "selected" && Array.isArray(record.visible_to_player_ids)
    ? record.visible_to_player_ids.map((id) => String(id))
    : [];
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionMessageSecrets}`,
    {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: [{
        message_id: messageId,
        room_id: roomId,
        dice_result: record.dice_result,
        visibility,
        visible_to_player_ids: visibleTo
      }]
    }
  );
  if (!res.ok) return { error: { status: res.status, detail: text } };
  return { secret: parseOne(text) };
}

async function insertDocument(sbServiceFetch, env, tables, { messageId, roomId, title, body }) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionMessageDocuments}`,
    {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: [{ message_id: messageId, room_id: roomId, title, body }]
    }
  );
  if (!res.ok) return { error: { status: res.status, detail: text } };
  return { document: parseOne(text) };
}

async function deleteMessage(sbServiceFetch, env, tables, messageId) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionMessages}?id=eq.${encodeURIComponent(messageId)}`,
    { method: "DELETE", headers: { Prefer: "return=minimal" } }
  );
  if (!res.ok) return { error: { status: res.status, detail: text } };
  return { ok: true };
}

/**
 * 資料投稿: messages 行と documents 行を対で作る。documents 失敗時は messages を削除。
 */
async function postDocumentMessage(sbServiceFetch, env, tables, {
  roomId,
  senderPlayerId,
  senderCharacterId = null,
  speakerLabel = null,
  title,
  body
}) {
  const messageInsert = await insertMessage(sbServiceFetch, env, tables, {
    room_id: roomId,
    kind: "document",
    body: null,
    sender_player_id: senderPlayerId,
    sender_character_id: senderCharacterId,
    speaker_label: speakerLabel,
    dice_command: null,
    dice_result: null,
    system_scene_id: null
  });
  if (messageInsert.error) return messageInsert;
  const message = messageInsert.message;
  const docInsert = await insertDocument(sbServiceFetch, env, tables, {
    messageId: message.id,
    roomId,
    title,
    body
  });
  if (docInsert.error) {
    await deleteMessage(sbServiceFetch, env, tables, message.id);
    return { error: docInsert.error };
  }
  return { message, document: docInsert.document };
}

async function loadLegacyStatusRowsForCharacters(sbServiceFetch, env, tables, characterIds) {
  const result = new Map();
  const ids = [...new Set((characterIds || []).map((id) => String(id)).filter(Boolean))];
  if (!ids.length) return result;

  const encoded = ids.map(encodeURIComponent).join(",");
  const { res: charRes, text: charText } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.characters}?select=id,system,name&id=in.(${encoded})`
  );
  const characters = charRes.ok ? parseRows(charText) : [];
  const { res: attrRes, text: attrText } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.characterAttributes}?select=character_id,key,value_int&character_id=in.(${encoded})`
  );
  const attrs = attrRes.ok ? parseRows(attrText) : [];
  const attrsByCharacter = new Map();
  for (const row of attrs) {
    const cid = String(row.character_id);
    if (!attrsByCharacter.has(cid)) attrsByCharacter.set(cid, []);
    attrsByCharacter.get(cid).push(row);
  }

  // SAN max = 99 − 《クトゥルフ神話》のため skills を渡す（シートへは保存しない）
  const { res: skillRes, text: skillText } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.characterSkills}?select=character_id,skill_key,name,value&character_id=in.(${encoded})`
  );
  const skills = skillRes.ok ? parseRows(skillText) : [];
  const skillsByCharacter = new Map();
  for (const row of skills) {
    const cid = String(row.character_id);
    if (!skillsByCharacter.has(cid)) skillsByCharacter.set(cid, []);
    skillsByCharacter.get(cid).push(row);
  }

  let systemAttrDefs = [];
  const { res: defRes, text: defText } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.systemAttributes}?select=system,key,label,kind,sort_order`
  );
  if (defRes.ok) systemAttrDefs = parseRows(defText);

  for (const character of characters) {
    const cid = String(character.id);
    const defs = systemAttrDefs.filter((d) => String(d.system || "") === String(character.system || ""));
    const lists = CharacterStatusParams.listsFromCharacter({
      character,
      attrRows: attrsByCharacter.get(cid) || [],
      systemAttrDefs: defs,
      skills: skillsByCharacter.get(cid) || []
    });
    result.set(cid, SR.statusRowsFromLegacyLists(lists));
  }
  return result;
}

/**
 * run_characters に居てスナップショットが無いキャラを補完。
 * CSP が無ければ deriveLegacyLists フォールバック（シートには保存しない）。
 */
async function seedMissingStatuses(sbServiceFetch, env, tables, roomId, characterIds, updatedBy = null) {
  if (!characterIds.length) return { statuses: [] };
  const existing = await fetchStatuses(sbServiceFetch, env, tables, roomId);
  if (existing.error) return existing;
  const have = new Set(existing.statuses.map((row) => String(row.character_id)));
  const missing = characterIds.filter((id) => !have.has(String(id)));
  if (missing.length === 0) return existing;

  const encoded = missing.map(encodeURIComponent).join(",");
  const { res: spRes, text: spText } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.characterStatusParams}?select=character_id,kind,label,value,max_value,sort_order&character_id=in.(${encoded})&kind=eq.status&order=sort_order.asc`
  );
  const statusRows = spRes.ok ? parseRows(spText) : [];
  const byCharacter = new Map();
  for (const row of statusRows) {
    const cid = String(row.character_id);
    if (!byCharacter.has(cid)) byCharacter.set(cid, []);
    byCharacter.get(cid).push(row);
  }

  const needLegacy = missing.filter((id) => !(byCharacter.get(String(id)) || []).length);
  const legacyByCharacter = await loadLegacyStatusRowsForCharacters(
    sbServiceFetch,
    env,
    tables,
    needLegacy
  );

  const now = new Date().toISOString();
  const inserts = [];
  for (const characterId of missing) {
    const fromSheet = SR.statusRowsFromCharacterParams(byCharacter.get(String(characterId)) || []);
    const rows = fromSheet.length
      ? fromSheet
      : (legacyByCharacter.get(String(characterId)) || []);
    for (const row of rows) {
      inserts.push({
        room_id: roomId,
        character_id: characterId,
        label: row.label,
        value: row.value,
        max_value: row.max_value,
        sort_order: row.sort_order,
        updated_by: updatedBy,
        created_at: now,
        updated_at: now
      });
    }
  }

  if (inserts.length) {
    const { res, text } = await sbServiceFetch(
      env,
      `/rest/v1/${tables.sessionRoomStatuses}`,
      { method: "POST", headers: { Prefer: "return=representation" }, body: inserts }
    );
    if (!res.ok) return { error: { status: res.status, detail: text }, statuses: existing.statuses };
  }
  return fetchStatuses(sbServiceFetch, env, tables, roomId);
}

async function createRoomWithDefaultScene(sbServiceFetch, env, tables, {
  runId,
  createdBy = null,
  userId = null
}) {
  const now = new Date().toISOString();
  const { res: roomRes, text: roomText } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionRooms}`,
    {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: [{
        run_id: runId,
        status: "open",
        last_seq: 0,
        created_by: createdBy,
        user_id: userId,
        created_at: now,
        updated_at: now
      }]
    }
  );
  if (!roomRes.ok) {
    if (roomRes.status === 409 || /duplicate|unique/i.test(roomText)) {
      return fetchRoomByRunId(sbServiceFetch, env, tables, runId);
    }
    return { error: { status: roomRes.status, detail: roomText } };
  }
  let room = parseOne(roomText);
  if (!room?.id) return { error: { status: 500, message: "Room create returned empty" } };

  const { res: sceneRes, text: sceneText } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionScenes}`,
    {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: [{
        room_id: room.id,
        name: SR.DEFAULT_SCENE_NAME,
        sort_order: 0,
        image_key: null,
        created_by: createdBy,
        created_at: now,
        updated_at: now
      }]
    }
  );
  if (!sceneRes.ok) return { error: { status: sceneRes.status, detail: sceneText } };
  const scene = parseOne(sceneText);
  if (!scene?.id) return { error: { status: 500, message: "Default scene create failed" } };

  const { res: upRes, text: upText } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionRooms}?id=eq.${encodeURIComponent(room.id)}`,
    {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: { current_scene_id: scene.id, updated_at: now }
    }
  );
  if (!upRes.ok) return { error: { status: upRes.status, detail: upText } };
  room = parseOne(upText) || { ...room, current_scene_id: scene.id };
  return { room, created: true };
}

/**
 * closed は終端。runs.done のとき open → closed のみ（再オープンしない）。
 */
async function syncRoomClosedIfRunDone(sbServiceFetch, env, tables, room, run) {
  if (!room || !run) return { room };
  if (String(run.status) !== "done") return { room };
  if (String(room.status) === "closed") return { room };
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionRooms}?id=eq.${encodeURIComponent(room.id)}`,
    {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: { status: "closed", updated_at: new Date().toISOString() }
    }
  );
  if (!res.ok) return { error: { status: res.status, detail: text }, room };
  return { room: parseOne(text) || { ...room, status: "closed" } };
}

async function closeRoom(sbServiceFetch, env, tables, roomId) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionRooms}?id=eq.${encodeURIComponent(roomId)}&status=eq.open`,
    {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: { status: "closed", updated_at: new Date().toISOString() }
    }
  );
  if (!res.ok) return { error: { status: res.status, detail: text } };
  const room = parseOne(text);
  if (!room?.id) {
    const current = await fetchRoomById(sbServiceFetch, env, tables, roomId);
    if (current.error) return current;
    if (String(current.room.status) === "closed") return { room: current.room, alreadyClosed: true };
    return { error: { status: 409, message: "Room close failed" } };
  }
  return { room };
}

async function closeRoomsForRuns(sbServiceFetch, env, tables, runIds) {
  const ids = [...new Set((runIds || []).map((id) => String(id)).filter(Boolean))];
  if (ids.length === 0) return;
  const encoded = ids.map(encodeURIComponent).join(",");
  await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionRooms}?run_id=in.(${encoded})&status=eq.open`,
    {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: { status: "closed", updated_at: new Date().toISOString() }
    }
  );
}

async function switchSceneRpc(sbServiceFetch, env, tables, { roomId, sceneId, actorPlayerId = null }) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/rpc/switch_session_scene`,
    {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: {
        p_room_id: roomId,
        p_scene_id: sceneId,
        p_actor_player_id: actorPlayerId
      }
    }
  );
  if (!res.ok) return { error: { status: res.status, detail: text } };
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = null;
  }
  return { result: payload };
}

/**
 * 現在シーン削除時の自動移動＋隠し system。RPC があれば使い、無ければフォールバック。
 */
async function deleteSceneWithCurrentMove(sbServiceFetch, env, tables, {
  room,
  sceneId,
  actorPlayerId = null
}) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/rpc/delete_session_scene`,
    {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: {
        p_room_id: room.id,
        p_scene_id: sceneId,
        p_actor_player_id: actorPlayerId
      }
    }
  );
  if (res.ok) {
    let payload = null;
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
    return { result: payload };
  }

  // RPC 未適用時フォールバック（Staging 前）
  const scenesResult = await fetchScenes(sbServiceFetch, env, tables, room.id);
  if (scenesResult.error) return scenesResult;
  const target = scenesResult.scenes.find((row) => String(row.id) === String(sceneId));
  if (!target) return { error: { status: 404, message: "Scene not found" } };

  const isCurrent = String(room.current_scene_id || "") === String(sceneId);
  const remaining = scenesResult.scenes
    .filter((row) => String(row.id) !== String(sceneId))
    .sort((a, b) => Number(a.sort_order) - Number(b.sort_order)
      || String(a.created_at || "").localeCompare(String(b.created_at || "")));

  const { res: delRes, text: delText } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionScenes}?id=eq.${encodeURIComponent(sceneId)}`,
    { method: "DELETE", headers: { Prefer: "return=representation" } }
  );
  if (!delRes.ok) return { error: { status: delRes.status, detail: delText } };

  let nextScene = null;
  let updatedRoom = room;
  if (isCurrent) {
    nextScene = remaining[0] || null;
    const nextId = nextScene ? nextScene.id : null;
    const { res: upRes, text: upText } = await sbServiceFetch(
      env,
      `/rest/v1/${tables.sessionRooms}?id=eq.${encodeURIComponent(room.id)}`,
      {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: { current_scene_id: nextId, updated_at: new Date().toISOString() }
      }
    );
    if (!upRes.ok) return { error: { status: upRes.status, detail: upText } };
    updatedRoom = parseOne(upText) || { ...room, current_scene_id: nextId };

    const sceneName = nextScene ? nextScene.name : null;
    const messageInsert = await insertMessage(sbServiceFetch, env, tables, {
      room_id: room.id,
      kind: "system",
      body: nextScene
        ? SR.buildSystemSceneSwitchBody(sceneName)
        : "場面を（背景なし）に切り替えました",
      sender_player_id: null,
      sender_character_id: null,
      speaker_label: null,
      dice_command: null,
      dice_result: null,
      system_scene_id: nextId
    });
    if (messageInsert.error) return { error: messageInsert.error };
    return {
      result: {
        room: updatedRoom,
        deleted_scene_id: sceneId,
        current_scene: nextScene,
        message: messageInsert.message
      }
    };
  }

  return {
    result: {
      room: updatedRoom,
      deleted_scene_id: sceneId,
      current_scene: scenesResult.scenes.find((s) => String(s.id) === String(room.current_scene_id)) || null,
      message: null
    }
  };
}

async function buildRoomSnapshot(sbServiceFetch, env, tables, {
  room,
  run,
  playerId,
  memberIds,
  includeMessages = true,
  afterSeq = 0,
  beforeSeq = null,
  latest = true,
  messageLimit = 200,
  includeSystem = false,
  r2PublicUrl = null
}) {
  const role = SR.getRoomRole(run, playerId, memberIds);
  const isGm = role === "gm";
  const scenesResult = await fetchScenes(sbServiceFetch, env, tables, room.id);
  if (scenesResult.error) return { error: scenesResult.error };
  const characterIds = await fetchCharacterIdsForRun(sbServiceFetch, env, tables, run.id);
  const statusesResult = await seedMissingStatuses(
    sbServiceFetch,
    env,
    tables,
    room.id,
    characterIds,
    playerId
  );
  if (statusesResult.error) return { error: statusesResult.error };

  const allowSystem = SR.shouldIncludeSystemMessages(room, includeSystem);
  let messages = [];
  if (includeMessages) {
    const messagesResult = await fetchMessages(sbServiceFetch, env, tables, room.id, {
      afterSeq,
      beforeSeq,
      latest,
      limit: messageLimit,
      includeSystem: allowSystem
    });
    if (messagesResult.error) return { error: messagesResult.error };
    messages = messagesResult.messages;
  }

  let secrets = new Map();
  if (messages.length) {
    const secretIds = messages
      .filter((row) => String(row.kind) === "secret_dice")
      .map((row) => row.id);
    secrets = await fetchSecretsForMessages(sbServiceFetch, env, tables, secretIds);
  }

  const documentIds = messages
    .filter((row) => String(row.kind) === "document")
    .map((row) => row.id);
  const titles = await fetchDocumentTitles(sbServiceFetch, env, tables, documentIds);

  const viewer = { isGm, playerId: playerId != null ? String(playerId) : null };
  const presented = SR.presentMessagesForViewer(messages, secrets, viewer, titles);
  const leaks = SR.findSecretLeaksForViewer(presented, secrets, viewer);
  if (leaks.length) {
    return { error: { status: 500, message: "Secret leak prevented", detail: leaks.join(",") } };
  }

  const publicBase = r2PublicUrl != null
    ? String(r2PublicUrl)
    : (env?.R2_PUBLIC_URL != null ? String(env.R2_PUBLIC_URL) : "");
  const scenes = SR.presentScenesWithImageUrl(
    SR.filterScenesForViewer(scenesResult.scenes, room.current_scene_id, isGm),
    publicBase
  );
  const currentScene = scenes.find((s) => String(s.id) === String(room.current_scene_id))
    || SR.presentSceneWithImageUrl(
      scenesResult.scenes.find((s) => String(s.id) === String(room.current_scene_id)) || null,
      publicBase
    )
    || null;
  const currentForViewer = currentScene
    ? (isGm || String(currentScene.id) === String(room.current_scene_id) ? currentScene : null)
    : null;

  return {
    snapshot: {
      room: {
        id: room.id,
        run_id: room.run_id,
        current_scene_id: room.current_scene_id,
        status: room.status,
        created_at: room.created_at,
        updated_at: room.updated_at
      },
      run: {
        id: run.id,
        title: run.title,
        status: run.status,
        gm_id: run.gm_id
      },
      role,
      is_gm: isGm,
      writable: SR.isRoomWritable(room, run),
      current_scene: currentForViewer,
      scenes,
      statuses: SR.normalizeStatusRows(statusesResult.statuses),
      messages: presented,
      member_player_ids: memberIds
    }
  };
}

/**
 * 参加者ゲート。成功時 { room, run, memberIds, role, isGm, playerId }。
 * closed を open に戻さない。
 */
async function requireRoomAccess(sbServiceFetch, env, tables, {
  playerId,
  runId = null,
  roomId = null,
  capability = "read_room"
}) {
  if (!playerId) {
    return { error: { status: 403, message: "Player mapping required" } };
  }

  let room = null;
  let run = null;

  if (roomId) {
    const roomResult = await fetchRoomById(sbServiceFetch, env, tables, roomId);
    if (roomResult.error) return { error: roomResult.error };
    room = roomResult.room;
    const runResult = await fetchRunForRoom(sbServiceFetch, env, tables, room.run_id);
    if (runResult.error) return { error: runResult.error };
    run = runResult.run;
  } else if (runId) {
    const runResult = await fetchRunForRoom(sbServiceFetch, env, tables, runId);
    if (runResult.error) return { error: runResult.error };
    run = runResult.run;
    const roomResult = await fetchRoomByRunId(sbServiceFetch, env, tables, run.id);
    if (roomResult.error) return { error: roomResult.error };
    room = roomResult.room;
  } else {
    return { error: { status: 400, message: "run_id or room_id required" } };
  }

  const memberIds = await fetchMemberIds(sbServiceFetch, env, tables, run.id);
  const role = SR.getRoomRole(run, playerId, memberIds);
  if (!SR.roleCan(role, capability)) {
    return {
      error: {
        status: 403,
        message: "Forbidden",
        detail: "卓の GM / 参加プレイヤーのみ利用できます"
      }
    };
  }

  if (room) {
    const synced = await syncRoomClosedIfRunDone(sbServiceFetch, env, tables, room, run);
    if (synced.error) return { error: synced.error };
    room = synced.room;
  }

  return {
    room,
    run,
    memberIds,
    role,
    isGm: role === "gm",
    playerId
  };
}

/** 旧名互換 */
async function requireRoomParticipant(sbServiceFetch, env, tables, opts) {
  return requireRoomAccess(sbServiceFetch, env, tables, {
    ...opts,
    capability: opts.capability || "read_room"
  });
}

/**
 * ensure: 無ければ作成。done の卓では新規作成しない（409）。
 */
async function openOrGetRoom(sbServiceFetch, env, tables, {
  playerId,
  runId,
  messageLimit = 200,
  userId = null,
  r2PublicUrl = null
}) {
  const gate = await requireRoomAccess(sbServiceFetch, env, tables, {
    playerId,
    runId,
    capability: "ensure_room"
  });
  if (gate.error) return gate;

  let { room, run, memberIds } = gate;
  let created = false;
  if (!room) {
    if (String(run.status) === "done") {
      return {
        error: {
          status: 409,
          message: "Room not created for done run",
          detail: "終了済みの卓に部屋は新規作成しません（ログなし）"
        }
      };
    }
    const createdResult = await createRoomWithDefaultScene(sbServiceFetch, env, tables, {
      runId: run.id,
      createdBy: playerId,
      userId
    });
    if (createdResult.error) return createdResult;
    room = createdResult.room;
    created = Boolean(createdResult.created);
  } else {
    const synced = await syncRoomClosedIfRunDone(sbServiceFetch, env, tables, room, run);
    if (synced.error) return { error: synced.error };
    room = synced.room;
  }

  const snap = await buildRoomSnapshot(sbServiceFetch, env, tables, {
    room,
    run,
    playerId,
    memberIds,
    includeMessages: true,
    messageLimit,
    r2PublicUrl
  });
  if (snap.error) return snap;
  return { ...snap, created };
}

/**
 * ステータス更新。membership（run_characters 現存）必須。
 * PL は自キャラのみ。value はクランプしない。
 */
async function updateRoomStatus(sbServiceFetch, env, tables, {
  room,
  run,
  role,
  playerId,
  characterId,
  label,
  value
}) {
  const characterIds = await fetchCharacterIdsForRun(sbServiceFetch, env, tables, run.id);
  if (!characterIds.some((id) => String(id) === String(characterId))) {
    return {
      error: {
        status: 403,
        message: "Forbidden",
        detail: "run_characters に居ないキャラのステータスは更新できません"
      }
    };
  }

  const { res: charRes, text: charText } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.characters}?select=id,player_id&id=eq.${encodeURIComponent(characterId)}&limit=1`
  );
  if (!charRes.ok) return { error: { status: charRes.status, detail: charText } };
  const character = parseOne(charText);
  if (!character?.id) return { error: { status: 404, message: "Character not found" } };

  if (role === "pl" && String(character.player_id || "") !== String(playerId)) {
    return {
      error: {
        status: 403,
        message: "Forbidden",
        detail: "PL は自分のキャラのステータスのみ変更できます"
      }
    };
  }
  if (role !== "gm" && role !== "pl") {
    return { error: { status: 403, message: "Forbidden" } };
  }

  const labelText = String(label || "").trim();
  if (!labelText) return { error: { status: 400, message: "label required" } };
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue) || !Number.isInteger(numericValue)) {
    return { error: { status: 400, message: "value must be an integer" } };
  }

  const now = new Date().toISOString();
  const encodedRoom = encodeURIComponent(room.id);
  const encodedChar = encodeURIComponent(characterId);
  const encodedLabel = encodeURIComponent(labelText);
  const { res: findRes, text: findText } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionRoomStatuses}?select=*&room_id=eq.${encodedRoom}&character_id=eq.${encodedChar}&label=eq.${encodedLabel}&limit=1`
  );
  if (!findRes.ok) return { error: { status: findRes.status, detail: findText } };
  const existing = parseOne(findText);

  if (existing?.id) {
    const { res, text } = await sbServiceFetch(
      env,
      `/rest/v1/${tables.sessionRoomStatuses}?id=eq.${encodeURIComponent(existing.id)}`,
      {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: { value: numericValue, updated_by: playerId, updated_at: now }
      }
    );
    if (!res.ok) return { error: { status: res.status, detail: text } };
    return { status: parseOne(text) };
  }

  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionRoomStatuses}`,
    {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: [{
        room_id: room.id,
        character_id: characterId,
        label: labelText,
        value: numericValue,
        max_value: null,
        sort_order: 0,
        updated_by: playerId,
        created_at: now,
        updated_at: now
      }]
    }
  );
  if (!res.ok) return { error: { status: res.status, detail: text } };
  return { status: parseOne(text) };
}

module.exports = {
  fetchRunForRoom,
  fetchScenarioSystem,
  fetchMemberIds,
  fetchCharacterIdsForRun,
  fetchRoomByRunId,
  fetchRoomById,
  fetchScenes,
  fetchSceneInRoom,
  fetchStatuses,
  fetchMessages,
  fetchSecretsForMessages,
  fetchDocumentTitles,
  fetchDocumentByMessageId,
  fetchDocumentMessagesForList,
  fetchDocumentTitlesStrict,
  presentRoomDocumentList,
  listRoomDocuments,
  insertMessage,
  insertSecret,
  insertDocument,
  deleteMessage,
  postDocumentMessage,
  loadPlaceholderContext,
  resolveEditionForRun,
  postDiceRoll,
  loadLegacyStatusRowsForCharacters,
  seedMissingStatuses,
  createRoomWithDefaultScene,
  syncRoomClosedIfRunDone,
  closeRoom,
  closeRoomsForRuns,
  switchSceneRpc,
  deleteSceneWithCurrentMove,
  deleteSceneImageObject,
  replaceSceneImage,
  clearSceneImage,
  buildRoomSnapshot,
  requireRoomAccess,
  requireRoomParticipant,
  openOrGetRoom,
  updateRoomStatus
};
