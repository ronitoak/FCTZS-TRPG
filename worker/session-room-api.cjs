/**
 * セッションルーム API の DB 操作（Issue #7）。
 * Worker の sbServiceFetch を注入して使う。
 */

"use strict";

const SR = require("./session-room.cjs");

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
    `/rest/v1/${tables.runs}?select=id,title,gm_id,status,user_id&id=eq.${encodeURIComponent(runId)}&limit=1`
  );
  if (!res.ok) return { error: { status: res.status, detail: text } };
  const run = parseOne(text);
  if (!run?.id) return { error: { status: 404, message: "Run not found" } };
  return { run };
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

async function fetchCharacterStates(sbServiceFetch, env, tables, roomId) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionRoomCharacterStates}?select=*&room_id=eq.${encodeURIComponent(roomId)}`
  );
  if (!res.ok) return { error: { status: res.status, detail: text }, states: [] };
  return { states: parseRows(text) };
}

async function fetchMessages(sbServiceFetch, env, tables, roomId, { afterSeq = 0, limit = 200 } = {}) {
  const capped = Math.min(Math.max(Number(limit) || 200, 1), 500);
  const after = Math.max(Number(afterSeq) || 0, 0);
  let path = `/rest/v1/${tables.sessionMessages}?select=*&room_id=eq.${encodeURIComponent(roomId)}&order=seq.asc&limit=${capped}`;
  if (after > 0) path += `&seq=gt.${after}`;
  const { res, text } = await sbServiceFetch(env, path);
  if (!res.ok) return { error: { status: res.status, detail: text }, messages: [] };
  return { messages: parseRows(text) };
}

async function fetchSecretsForMessages(sbServiceFetch, env, tables, messageIds) {
  const map = new Map();
  const ids = [...new Set((messageIds || []).map((id) => String(id)).filter(Boolean))];
  if (ids.length === 0) return map;
  const encoded = ids.map(encodeURIComponent).join(",");
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionMessageSecrets}?select=message_id,dice_result&message_id=in.(${encoded})`
  );
  if (!res.ok) return map;
  for (const row of parseRows(text)) {
    if (row?.message_id) map.set(String(row.message_id), row.dice_result);
  }
  return map;
}

async function nextMessageSeq(sbServiceFetch, env, tables, roomId) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/rpc/fctzs_next_session_message_seq`,
    { method: "POST", body: { p_room_id: roomId } }
  );
  if (res.ok) {
    const value = JSON.parse(text);
    const seq = typeof value === "number" ? value : Number(value);
    if (Number.isFinite(seq) && seq > 0) return { seq };
  }
  // RPC 未適用時のフォールバック（競合に弱いが Staging 前でも動く）
  const roomResult = await fetchRoomById(sbServiceFetch, env, tables, roomId);
  if (roomResult.error) return { error: roomResult.error };
  const next = Number(roomResult.room.next_message_seq || 0) + 1;
  const { res: upRes, text: upText } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionRooms}?id=eq.${encodeURIComponent(roomId)}`,
    {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: { next_message_seq: next, updated_at: new Date().toISOString() }
    }
  );
  if (!upRes.ok) return { error: { status: upRes.status, detail: upText } };
  return { seq: next };
}

async function insertMessage(sbServiceFetch, env, tables, row) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionMessages}`,
    { method: "POST", headers: { Prefer: "return=representation" }, body: [row] }
  );
  if (!res.ok) return { error: { status: res.status, detail: text } };
  return { message: parseOne(text) };
}

async function insertSecret(sbServiceFetch, env, tables, messageId, roomId, diceResult) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionMessageSecrets}`,
    {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: [{ message_id: messageId, room_id: roomId, dice_result: diceResult }]
    }
  );
  if (!res.ok) return { error: { status: res.status, detail: text } };
  return { secret: parseOne(text) };
}

async function seedMissingCharacterStates(sbServiceFetch, env, tables, roomId, characterIds) {
  if (!characterIds.length) return { states: [] };
  const existing = await fetchCharacterStates(sbServiceFetch, env, tables, roomId);
  if (existing.error) return existing;
  const have = new Set(existing.states.map((row) => String(row.character_id)));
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

  const now = new Date().toISOString();
  const inserts = missing.map((characterId) => ({
    room_id: roomId,
    character_id: characterId,
    status_list: SR.statusListFromCharacterRows(byCharacter.get(String(characterId)) || []),
    seeded_from_character_at: now,
    updated_at: now
  }));

  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionRoomCharacterStates}`,
    { method: "POST", headers: { Prefer: "return=representation" }, body: inserts }
  );
  if (!res.ok) return { error: { status: res.status, detail: text }, states: existing.states };
  return fetchCharacterStates(sbServiceFetch, env, tables, roomId);
}

async function createRoomWithDefaultScene(sbServiceFetch, env, tables, runId) {
  const now = new Date().toISOString();
  const { res: roomRes, text: roomText } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionRooms}`,
    {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: [{
        run_id: runId,
        state: "open",
        next_message_seq: 0,
        created_at: now,
        updated_at: now
      }]
    }
  );
  if (!roomRes.ok) {
    // 競合（同時オープン）なら既存を返す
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
        background_r2_key: null,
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

async function ensureRoomStateMatchesRun(sbServiceFetch, env, tables, room, run) {
  const desired = SR.desiredRoomStateForRun(run);
  if (!room || String(room.state) === desired) return { room };
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionRooms}?id=eq.${encodeURIComponent(room.id)}`,
    {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: { state: desired, updated_at: new Date().toISOString() }
    }
  );
  if (!res.ok) return { error: { status: res.status, detail: text }, room };
  return { room: parseOne(text) || { ...room, state: desired } };
}

async function closeRoomsForRuns(sbServiceFetch, env, tables, runIds) {
  const ids = [...new Set((runIds || []).map((id) => String(id)).filter(Boolean))];
  if (ids.length === 0) return;
  const encoded = ids.map(encodeURIComponent).join(",");
  await sbServiceFetch(
    env,
    `/rest/v1/${tables.sessionRooms}?run_id=in.(${encoded})&state=eq.open`,
    {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: { state: "closed", updated_at: new Date().toISOString() }
    }
  );
}

async function buildRoomSnapshot(sbServiceFetch, env, tables, {
  room,
  run,
  playerId,
  memberIds,
  includeMessages = true,
  afterSeq = 0,
  messageLimit = 200
}) {
  const isGm = SR.isGmOfRun(run, playerId);
  const scenesResult = await fetchScenes(sbServiceFetch, env, tables, room.id);
  if (scenesResult.error) return { error: scenesResult.error };
  const characterIds = await fetchCharacterIdsForRun(sbServiceFetch, env, tables, run.id);
  const statesResult = await seedMissingCharacterStates(
    sbServiceFetch,
    env,
    tables,
    room.id,
    characterIds
  );
  if (statesResult.error) return { error: statesResult.error };

  let messages = [];
  if (includeMessages) {
    const messagesResult = await fetchMessages(sbServiceFetch, env, tables, room.id, {
      afterSeq,
      limit: messageLimit
    });
    if (messagesResult.error) return { error: messagesResult.error };
    messages = messagesResult.messages;
  }

  let secrets = new Map();
  if (isGm && messages.length) {
    const secretIds = messages
      .filter((row) => row.is_secret || row.kind === "dice_secret")
      .map((row) => row.id);
    secrets = await fetchSecretsForMessages(sbServiceFetch, env, tables, secretIds);
  }

  const presented = SR.presentMessagesForViewer(messages, secrets, isGm);
  const leaks = isGm ? [] : SR.findSecretLeaksInPayload({ messages: presented });
  if (leaks.length) {
    return { error: { status: 500, message: "Secret leak prevented", detail: leaks.join(",") } };
  }

  const scenes = SR.filterScenesForViewer(scenesResult.scenes, room.current_scene_id, isGm);
  const currentScene = scenes.find((s) => String(s.id) === String(room.current_scene_id))
    || scenesResult.scenes.find((s) => String(s.id) === String(room.current_scene_id))
    || null;
  const currentForViewer = currentScene
    ? (isGm || String(currentScene.id) === String(room.current_scene_id) ? { ...currentScene } : null)
    : null;

  return {
    snapshot: {
      room: {
        id: room.id,
        run_id: room.run_id,
        current_scene_id: room.current_scene_id,
        state: room.state,
        created_at: room.created_at,
        updated_at: room.updated_at
      },
      run: {
        id: run.id,
        title: run.title,
        status: run.status,
        gm_id: run.gm_id
      },
      is_gm: isGm,
      writable: SR.isRoomWritable(room, run),
      current_scene: currentForViewer,
      scenes,
      character_states: statesResult.states.map((row) => ({
        room_id: row.room_id,
        character_id: row.character_id,
        status_list: SR.normalizeStatusList(row.status_list),
        seeded_from_character_at: row.seeded_from_character_at,
        updated_at: row.updated_at
      })),
      messages: presented,
      member_player_ids: memberIds
    }
  };
}

/**
 * 参加者ゲート。成功時 { room, run, memberIds, isGm, playerId }。
 */
async function requireRoomParticipant(sbServiceFetch, env, tables, {
  playerId,
  runId = null,
  roomId = null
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
  if (!SR.isParticipantOfRun(run, playerId, memberIds)) {
    return { error: { status: 403, message: "Forbidden", detail: "卓の GM / 参加プレイヤーのみ利用できます" } };
  }

  if (room) {
    const synced = await ensureRoomStateMatchesRun(sbServiceFetch, env, tables, room, run);
    if (synced.error) return { error: synced.error };
    room = synced.room;
  }

  return {
    room,
    run,
    memberIds,
    isGm: SR.isGmOfRun(run, playerId),
    playerId
  };
}

async function openOrGetRoom(sbServiceFetch, env, tables, { playerId, runId, messageLimit = 200 }) {
  const gate = await requireRoomParticipant(sbServiceFetch, env, tables, { playerId, runId });
  if (gate.error) return gate;

  let { room, run, memberIds } = gate;
  let created = false;
  if (!room) {
    const createdResult = await createRoomWithDefaultScene(sbServiceFetch, env, tables, run.id);
    if (createdResult.error) return createdResult;
    room = createdResult.room;
    created = Boolean(createdResult.created);
    const synced = await ensureRoomStateMatchesRun(sbServiceFetch, env, tables, room, run);
    if (synced.error) return { error: synced.error };
    room = synced.room;
  }

  const snap = await buildRoomSnapshot(sbServiceFetch, env, tables, {
    room,
    run,
    playerId,
    memberIds,
    includeMessages: true,
    messageLimit
  });
  if (snap.error) return snap;
  return { ...snap, created };
}

module.exports = {
  fetchRunForRoom,
  fetchMemberIds,
  fetchRoomByRunId,
  fetchRoomById,
  fetchScenes,
  fetchCharacterStates,
  fetchMessages,
  fetchSecretsForMessages,
  nextMessageSeq,
  insertMessage,
  insertSecret,
  seedMissingCharacterStates,
  createRoomWithDefaultScene,
  ensureRoomStateMatchesRun,
  closeRoomsForRuns,
  buildRoomSnapshot,
  requireRoomParticipant,
  openOrGetRoom
};
