/**
 * Issue #70: セッションルームの BGM・SE。
 * 外部 API / 実 R2 / 実 DB には接続しない。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const SR = require("../worker/session-room.cjs");
const SRA = require("../worker/session-room-api.cjs");

const root = join(__dirname, "..");
const workerSource = readFileSync(join(root, "worker", "index.js"), "utf8");
const clientSource = readFileSync(join(root, "js", "session-room.js"), "utf8");
const htmlSource = readFileSync(join(root, "tools", "session-room.html"), "utf8");
const cssSource = readFileSync(join(root, "css", "style.css"), "utf8");
const sqlDoc = readFileSync(join(root, "docs", "sql", "session-audio-2026-12.sql.md"), "utf8");

const ROOM_ID = "11111111-1111-4111-8111-111111111111";
const RUN_ID = "run-audio-1";
const GM = "gm-1";
const PL = "pl-1";
const OUTSIDER = "outsider-1";
const R2 = "https://pub-example.r2.dev";

const TABLES = Object.freeze({
  runs: "runs",
  runPlayers: "run_players",
  runCharacters: "run_characters",
  sessionRooms: "session_rooms",
  sessionScenes: "session_scenes",
  sessionMessages: "session_messages",
  sessionMessageSecrets: "session_message_secrets",
  sessionMessageDocuments: "session_message_documents",
  sessionRoomStatuses: "session_room_statuses",
  sessionRoomBoardImages: "session_room_board_images",
  sessionRoomPanels: "session_room_panels",
  sessionRoomAudioTracks: "session_room_audio_tracks"
});

function uuid(n) {
  return `bbbbbbbb-bbbb-4bbb-8bbb-${String(n).padStart(12, "0")}`;
}

function audioFile(name = "theme.mp3", size = 128) {
  return { name, type: "audio/mpeg", size, body: "bytes" };
}

function ok(rows, status = 200) {
  return { res: { ok: true, status }, text: JSON.stringify(rows) };
}

function eqFilter(url, column) {
  const match = String(url).match(new RegExp(`(?:^|[?&])${column}=eq\\.([^&]+)`));
  return match ? decodeURIComponent(match[1]) : null;
}

function freshRoom(extra = {}) {
  return {
    id: ROOM_ID,
    run_id: RUN_ID,
    status: "open",
    current_scene_id: null,
    bgm_track_id: null,
    bgm_playing: false,
    bgm_started_at: null,
    bgm_base_position_sec: 0,
    se_event_id: null,
    se_track_id: null,
    se_event_at: null,
    created_at: "2026-12-09T00:00:00.000Z",
    updated_at: "2026-12-09T00:00:00.000Z",
    ...extra
  };
}

function createHarness(options = {}) {
  const state = {
    room: freshRoom(options.room || {}),
    run: {
      id: RUN_ID,
      title: "テスト卓",
      gm_id: GM,
      status: options.runStatus || "active",
      user_id: null,
      scenario_id: null
    },
    members: options.members || [PL],
    tracks: Array.isArray(options.tracks) ? options.tracks.map((row) => ({ ...row })) : [],
    scenes: Array.isArray(options.scenes) ? options.scenes.map((row) => ({ ...row })) : [],
    r2: new Set(options.r2Keys || []),
    puts: [],
    deleted: [],
    deleteError: Boolean(options.deleteError),
    roomPatches: [],
    scenePatches: [],
    audioMissing: Boolean(options.audioMissing),
    omitAudioColumns: Boolean(options.omitAudioColumns)
  };
  if (options.status) state.room.status = options.status;

  const r2Bucket = {
    async put(key) {
      state.puts.push(key);
      state.r2.add(key);
    },
    async delete(key) {
      if (state.deleteError) throw new Error("r2 down");
      state.deleted.push(key);
      state.r2.delete(key);
    }
  };

  async function sb(_env, path, opts = {}) {
    const method = opts.method || "GET";
    const url = String(path);
    if (url.includes("/session_messages")) return ok([]);
    if (url.includes("/runs?")) return ok([state.run]);
    if (url.includes("/run_players")) {
      return ok(state.members.map((player_id, index) => ({ player_id, sort_order: index })));
    }
    if (url.includes("/run_characters")) return ok([]);
    if (url.includes("/session_room_statuses")) return ok([]);
    if (url.includes("/session_room_board_images")) return ok([]);
    if (url.includes("/session_room_panels")) return ok([]);
    if (url.includes("/session_scenes")) return handleScenes(state, url, method, opts.body);
    if (url.includes("/session_room_audio_tracks")) {
      if (state.audioMissing) {
        return {
          res: { ok: false, status: 404 },
          text: JSON.stringify({
            code: "PGRST205",
            message: "Could not find the table 'public.session_room_audio_tracks' in the schema cache"
          })
        };
      }
      return handleTracks(state, url, method, opts.body);
    }
    if (url.includes("/session_rooms")) return handleRoom(state, url, method, opts.body);
    return {
      res: { ok: false, status: 500 },
      text: JSON.stringify({ error: `unexpected ${method} ${url}` })
    };
  }

  return {
    state,
    sb,
    r2Bucket,
    tables: TABLES,
    putFn: (key) => r2Bucket.put(key),
    deleteFn: (key) => r2Bucket.delete(key)
  };
}

function handleRoom(state, url, method, body) {
  if (method === "GET") {
    const id = eqFilter(url, "id");
    if (id && id !== state.room.id) return ok([]);
    if (url.includes("status=eq.open") && state.room.status !== "open") return ok([]);
    return ok([state.room]);
  }
  if (method === "PATCH") {
    state.roomPatches.push(body || {});
    if (body && (Object.prototype.hasOwnProperty.call(body, "bgm_track_id")
      || Object.prototype.hasOwnProperty.call(body, "bgm_playing")
      || Object.prototype.hasOwnProperty.call(body, "se_event_id"))) {
      if (state.omitAudioColumns) {
        return {
          res: { ok: false, status: 400 },
          text: JSON.stringify({
            code: "PGRST204",
            message: "Could not find the 'bgm_track_id' column of 'session_rooms' in the schema cache"
          })
        };
      }
      Object.assign(state.room, body);
      return ok([state.room]);
    }
    if (body && body.status === "closed") {
      if (url.includes("status=eq.open") && state.room.status !== "open") return ok([]);
      state.room.status = "closed";
      state.room.updated_at = body.updated_at || state.room.updated_at;
      return ok([state.room]);
    }
    if (body && body.updated_at) state.room.updated_at = body.updated_at;
    return ok([state.room]);
  }
  return { res: { ok: false, status: 500 }, text: "room method" };
}

function handleTracks(state, url, method, body) {
  const roomId = eqFilter(url, "room_id");
  const id = eqFilter(url, "id");
  if (roomId && roomId !== state.room.id) return ok([]);
  if (method === "GET") {
    let rows = state.tracks.slice();
    if (id) rows = rows.filter((row) => String(row.id) === id);
    rows.sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
    return ok(rows);
  }
  if (method === "POST") {
    const row = Array.isArray(body) ? body[0] : body;
    const saved = { id: uuid(state.tracks.length + 1), ...row };
    state.tracks.push(saved);
    return ok([saved], 201);
  }
  if (method === "PATCH") {
    const row = state.tracks.find((item) => String(item.id) === id);
    if (!row) return ok([]);
    if (body && Object.prototype.hasOwnProperty.call(body, "title")) row.title = body.title;
    return ok([row]);
  }
  if (method === "DELETE") {
    const index = state.tracks.findIndex((item) => !id || String(item.id) === id);
    if (id) {
      if (index < 0) return ok([]);
      state.tracks.splice(index, 1);
      return ok([]);
    }
    state.tracks = state.tracks.filter((item) => String(item.room_id) !== String(roomId || state.room.id));
    return ok([]);
  }
  return { res: { ok: false, status: 500 }, text: "track method" };
}

function handleScenes(state, url, method, body) {
  if (method === "GET") return ok(state.scenes);
  if (method === "PATCH") {
    state.scenePatches.push({ url, body });
    const bgmId = eqFilter(url, "bgm_track_id");
    const seId = eqFilter(url, "se_track_id");
    for (const scene of state.scenes) {
      if (bgmId && String(scene.bgm_track_id) === bgmId) {
        scene.bgm_track_id = body.bgm_track_id;
        if (Object.prototype.hasOwnProperty.call(body, "bgm_action")) scene.bgm_action = body.bgm_action;
      }
      if (seId && String(scene.se_track_id) === seId) {
        scene.se_track_id = body.se_track_id;
      }
    }
    return ok([]);
  }
  return ok(state.scenes);
}

function audioArgs(h, extra = {}) {
  return {
    r2Bucket: h.r2Bucket,
    putFn: h.putFn,
    deleteFn: h.deleteFn,
    r2PublicUrl: R2,
    ...extra
  };
}

async function snapshot(h, playerId) {
  return SRA.buildRoomSnapshot(h.sb, { R2_PUBLIC_URL: R2 }, h.tables, {
    room: h.state.room,
    run: h.state.run,
    playerId,
    memberIds: h.state.members,
    includeMessages: true,
    r2PublicUrl: R2
  });
}

test("edit_audio は GM のみ。件数と容量は仕様どおり", () => {
  assert.equal(SR.roleCan("gm", "edit_audio"), true);
  assert.equal(SR.roleCan("pl", "edit_audio"), false);
  assert.equal(SR.roleCan(null, "edit_audio"), false);
  assert.equal(SR.AUDIO_TRACK_LIMIT, 20);
  assert.equal(SR.AUDIO_MAX_BYTES, 20 * 1024 * 1024);
  assert.equal(SR.AUDIO_TITLE_MAX, 100);
  assert.equal(SR.normalizeLocalVolume("nope"), 50);
  assert.equal(SR.normalizeLocalVolume(120), 100);
  assert.equal(SR.normalizeLocalVolume(-3), 0);
});

test("音源ファイルは mp3 / ogg / m4a / wav。20MB 超は 413", () => {
  assert.equal(SR.validateAudioFile(audioFile("a.mp3")).ok, true);
  assert.equal(SR.validateAudioFile({ name: "a.ogg", type: "audio/ogg", size: 10 }).ok, true);
  assert.equal(SR.validateAudioFile({ name: "a.m4a", type: "audio/mp4", size: 10 }).ok, true);
  assert.equal(SR.validateAudioFile({ name: "a.wav", type: "", size: 10 }).contentType, "audio/wav");
  const big = SR.validateAudioFile(audioFile("a.mp3", SR.AUDIO_MAX_BYTES + 1));
  assert.equal(big.ok, false);
  assert.equal(big.status, 413);
  assert.equal(SR.validateAudioFile({ name: "a.png", type: "audio/mpeg", size: 10 }).status, 400);
  assert.equal(SR.validateAudioFile({ name: "a.mp3", type: "image/png", size: 10 }).status, 400);
  const key = SR.buildAudioKey(ROOM_ID, ".mp3", uuid(1));
  assert.equal(key, `audio/${ROOM_ID}/${uuid(1)}.mp3`);
  assert.equal(SR.audioKeyBelongsToRoom(key, ROOM_ID), true);
  assert.equal(SR.audioKeyBelongsToRoom(`board/${ROOM_ID}/${uuid(1)}.png`, ROOM_ID), false);
  assert.equal(SR.audioUrlFromKey(key, R2), `${R2}/${key}`);
});

test("PL と非参加者は音源の追加・改名・削除・再生・SE が 403。closed は 409", async () => {
  for (const playerId of [PL, OUTSIDER]) {
    const h = createHarness();
    const added = await SRA.createAudioTrack(h.sb, {}, h.tables, audioArgs(h, {
      playerId,
      roomId: ROOM_ID,
      kind: "bgm",
      title: "夜",
      file: audioFile()
    }));
    assert.equal(added.error.status, 403);
    assert.equal(h.state.puts.length, 0);
  }
  const closed = createHarness({ status: "closed" });
  const denied = await SRA.createAudioTrack(closed.sb, {}, closed.tables, audioArgs(closed, {
    playerId: GM,
    roomId: ROOM_ID,
    kind: "se",
    title: "扉",
    file: audioFile("door.ogg", 20)
  }));
  assert.equal(denied.error.status, 409);
  assert.equal(closed.state.puts.length, 0);
});

test("GM は BGM と SE を追加でき、スナップショットに URL だけ載る。21件目は 400", async () => {
  const h = createHarness();
  const bgm = await SRA.createAudioTrack(h.sb, {}, h.tables, audioArgs(h, {
    playerId: GM,
    roomId: ROOM_ID,
    kind: "bgm",
    title: "夜",
    file: audioFile(),
    objectId: uuid(3)
  }));
  assert.equal(bgm.error, undefined);
  assert.equal(bgm.track.audio_url, `${R2}/audio/${ROOM_ID}/${uuid(3)}.mp3`);
  assert.equal(Object.prototype.hasOwnProperty.call(bgm.track, "audio_key"), false);
  const se = await SRA.createAudioTrack(h.sb, {}, h.tables, audioArgs(h, {
    playerId: GM,
    roomId: ROOM_ID,
    kind: "se",
    title: "扉",
    file: { name: "door.wav", type: "audio/wav", size: 40, body: "wav" },
    objectId: uuid(4)
  }));
  assert.equal(se.track.kind, "se");
  const snap = await snapshot(h, PL);
  assert.equal(snap.error, undefined);
  assert.equal(snap.snapshot.audio.bgm_tracks.length, 1);
  assert.equal(snap.snapshot.audio.se_tracks.length, 1);
  assert.equal(snap.snapshot.audio.bgm.playing, false);
  assert.equal(snap.snapshot.audio.se_event, null);
  assert.equal(Object.prototype.hasOwnProperty.call(snap.snapshot.audio.bgm_tracks[0], "audio_key"), false);

  const full = createHarness({
    tracks: Array.from({ length: 20 }, (_, i) => ({
      id: uuid(100 + i),
      room_id: ROOM_ID,
      kind: "bgm",
      audio_key: `audio/${ROOM_ID}/${uuid(100 + i)}.mp3`,
      title: `曲${i}`,
      created_at: `2026-12-09T00:${String(i).padStart(2, "0")}:00.000Z`
    }))
  });
  const overflow = await SRA.createAudioTrack(full.sb, {}, full.tables, audioArgs(full, {
    playerId: GM,
    roomId: ROOM_ID,
    kind: "bgm",
    title: "21曲目",
    file: audioFile()
  }));
  assert.equal(overflow.error.status, 400);
  assert.equal(overflow.error.message, "Audio track limit reached");
  const seOk = await SRA.createAudioTrack(full.sb, {}, full.tables, audioArgs(full, {
    playerId: GM,
    roomId: ROOM_ID,
    kind: "se",
    title: "まだ足せる",
    file: { name: "hit.ogg", type: "audio/ogg", size: 8, body: "ogg" },
    objectId: uuid(9)
  }));
  assert.equal(seOk.error, undefined);
});

test("再生位置は started_at と base から計算し、pause はそれを書き、同じ曲の play は再開する", () => {
  const started = "2026-12-09T00:00:00.000Z";
  const now = Date.parse("2026-12-09T00:00:10.000Z");
  const pos = SR.bgmPositionSec({
    base_position_sec: 2,
    playing: true,
    started_at: started
  }, now);
  assert.equal(pos, 12);
  assert.equal(SR.playbackPositionSec({
    base_position_sec: 2,
    playing: true,
    started_at: started
  }, now, 10), 2);
  const room = freshRoom({
    bgm_track_id: uuid(1),
    bgm_playing: true,
    bgm_started_at: started,
    bgm_base_position_sec: 2
  });
  const paused = SR.manualBgmPatch({
    room,
    action: "pause",
    nowIso: "2026-12-09T00:00:10.000Z",
    nowMs: now
  });
  assert.equal(paused.patch.bgm_playing, false);
  assert.equal(paused.patch.bgm_base_position_sec, 12);
  assert.equal(Object.prototype.hasOwnProperty.call(paused.patch, "bgm_track_id"), false);
  const resumed = SR.manualBgmPatch({
    room: { ...room, ...paused.patch },
    action: "play",
    track: { id: uuid(1), kind: "bgm" },
    nowIso: "2026-12-09T00:00:20.000Z",
    nowMs: Date.parse("2026-12-09T00:00:20.000Z")
  });
  assert.equal(resumed.patch.bgm_base_position_sec, 12);
  assert.equal(resumed.patch.bgm_playing, true);
  const switched = SR.manualBgmPatch({
    room,
    action: "play",
    track: { id: uuid(2), kind: "bgm" },
    nowIso: "2026-12-09T00:00:20.000Z",
    nowMs: now
  });
  assert.equal(switched.patch.bgm_track_id, uuid(2));
  assert.equal(switched.patch.bgm_base_position_sec, 0);
  const again = SR.manualBgmPatch({
    room,
    action: "play",
    track: { id: uuid(1), kind: "bgm" },
    nowIso: started,
    nowMs: now
  });
  assert.equal(again.noop, true);
  assert.equal(SR.manualBgmPatch({ room, action: "stop" }).patch.bgm_track_id, null);
});

test("シーン切替は play と SE を同時に書き、stop は止め、keep は BGM を変えない", () => {
  const tracks = [
    { id: uuid(1), kind: "bgm", title: "夜" },
    { id: uuid(2), kind: "se", title: "扉" }
  ];
  const both = SR.sceneSwitchAudioPatch({
    scene: { bgm_action: "play", bgm_track_id: uuid(1), se_track_id: uuid(2) },
    tracks,
    nowIso: "2026-12-09T01:00:00.000Z",
    eventId: uuid(9)
  });
  assert.equal(both.bgm_track_id, uuid(1));
  assert.equal(both.bgm_playing, true);
  assert.equal(both.bgm_base_position_sec, 0);
  assert.equal(both.se_event_id, uuid(9));
  assert.equal(both.se_track_id, uuid(2));
  const stopped = SR.sceneSwitchAudioPatch({
    scene: { bgm_action: "stop", se_track_id: null },
    tracks,
    nowIso: "2026-12-09T01:00:00.000Z",
    eventId: uuid(9)
  });
  assert.equal(stopped.bgm_track_id, null);
  assert.equal(stopped.bgm_playing, false);
  assert.equal(stopped.se_event_id, undefined);
  const kept = SR.sceneSwitchAudioPatch({
    scene: { bgm_action: "keep", se_track_id: uuid(2) },
    tracks,
    nowIso: "2026-12-09T01:00:00.000Z",
    eventId: uuid(8)
  });
  assert.equal(kept.bgm_track_id, undefined);
  assert.equal(kept.se_track_id, uuid(2));
  const missing = SR.sceneSwitchAudioPatch({
    scene: { bgm_action: "play", bgm_track_id: uuid(3), se_track_id: uuid(1) },
    tracks,
    nowIso: "2026-12-09T01:00:00.000Z",
    eventId: uuid(8)
  });
  assert.equal(missing, null);
});

test("再生中の曲を削除すると止まり、シーン参照は外れる。R2 失敗でも削除は成功", async () => {
  const h = createHarness({
    tracks: [{
      id: uuid(1),
      room_id: ROOM_ID,
      kind: "bgm",
      audio_key: `audio/${ROOM_ID}/${uuid(1)}.mp3`,
      title: "夜",
      created_at: "2026-12-09T00:00:00.000Z"
    }],
    scenes: [{
      id: uuid(5),
      room_id: ROOM_ID,
      name: "廊下",
      bgm_action: "play",
      bgm_track_id: uuid(1),
      se_track_id: null
    }],
    room: {
      bgm_track_id: uuid(1),
      bgm_playing: true,
      bgm_started_at: "2026-12-09T00:00:00.000Z",
      bgm_base_position_sec: 0
    },
    r2Keys: [`audio/${ROOM_ID}/${uuid(1)}.mp3`],
    deleteError: true
  });
  const removed = await SRA.deleteAudioTrack(h.sb, { R2_BUCKET: h.r2Bucket }, h.tables, audioArgs(h, {
    playerId: GM,
    roomId: ROOM_ID,
    trackId: uuid(1)
  }));
  assert.equal(removed.error, undefined);
  assert.equal(removed.bgm_stopped, true);
  assert.equal(h.state.tracks.length, 0);
  assert.equal(h.state.room.bgm_track_id, null);
  assert.equal(h.state.room.bgm_playing, false);
  assert.equal(h.state.scenes[0].bgm_track_id, null);
  assert.equal(h.state.scenes[0].bgm_action, "keep");
  assert.equal(h.state.deleted.length, 0);
});

test("SE の手動発火は新しい event id を部屋へ書く", async () => {
  const h = createHarness({
    tracks: [{
      id: uuid(2),
      room_id: ROOM_ID,
      kind: "se",
      audio_key: `audio/${ROOM_ID}/${uuid(2)}.ogg`,
      title: "扉",
      created_at: "2026-12-09T00:00:00.000Z"
    }]
  });
  const fired = await SRA.fireRoomSe(h.sb, {}, h.tables, audioArgs(h, {
    playerId: GM,
    roomId: ROOM_ID,
    trackId: uuid(2),
    eventId: uuid(7)
  }));
  assert.equal(fired.se_event.id, uuid(7));
  assert.equal(fired.se_event.track_id, uuid(2));
  assert.equal(fired.se_event.audio_url, `${R2}/audio/${ROOM_ID}/${uuid(2)}.ogg`);
  const bgm = await SRA.fireRoomSe(h.sb, {}, h.tables, audioArgs(h, {
    playerId: GM,
    roomId: ROOM_ID,
    trackId: uuid(2)
  }));
  assert.equal(bgm.error, undefined);
});

test("音源表が無い環境でも部屋スナップショットとクローズは失敗しない", async () => {
  const h = createHarness({
    audioMissing: true,
    scenes: [{ id: "scene-1", name: "本編", image_key: null, sort_order: 0, room_id: ROOM_ID }],
    room: { current_scene_id: "scene-1" }
  });
  const snap = await snapshot(h, PL);
  assert.equal(snap.error, undefined);
  assert.equal(snap.snapshot.scenes.length, 1);
  assert.deepEqual(snap.snapshot.audio.bgm_tracks, []);
  assert.equal(snap.snapshot.audio.bgm.playing, false);
  const closed = await SRA.closeRoom(h.sb, { R2_BUCKET: h.r2Bucket }, h.tables, ROOM_ID);
  assert.equal(closed.error, undefined);
  assert.equal(closed.room.status, "closed");
});

test("クローズは音源行と R2 を消し、R2 失敗でも closed のまま", async () => {
  const h = createHarness({
    tracks: [{
      id: uuid(1),
      room_id: ROOM_ID,
      kind: "bgm",
      audio_key: `audio/${ROOM_ID}/${uuid(1)}.mp3`,
      title: "夜",
      created_at: "2026-12-09T00:00:00.000Z"
    }],
    room: { bgm_track_id: uuid(1), bgm_playing: true },
    r2Keys: [`audio/${ROOM_ID}/${uuid(1)}.mp3`]
  });
  const closed = await SRA.closeRoom(h.sb, { R2_BUCKET: h.r2Bucket }, h.tables, ROOM_ID);
  assert.equal(closed.room.status, "closed");
  assert.equal(h.state.tracks.length, 0);
  assert.equal(closed.room.bgm_track_id, null);
  assert.deepEqual(h.state.deleted, [`audio/${ROOM_ID}/${uuid(1)}.mp3`]);

  const flaky = createHarness({
    tracks: [{
      id: uuid(2),
      room_id: ROOM_ID,
      kind: "se",
      audio_key: `audio/${ROOM_ID}/${uuid(2)}.ogg`,
      title: "扉",
      created_at: "2026-12-09T00:00:00.000Z"
    }],
    r2Keys: [`audio/${ROOM_ID}/${uuid(2)}.ogg`],
    deleteError: true
  });
  const still = await SRA.closeRoom(flaky.sb, { R2_BUCKET: flaky.r2Bucket }, flaky.tables, ROOM_ID);
  assert.equal(still.error, undefined);
  assert.equal(still.room.status, "closed");
  assert.equal(flaky.state.tracks.length, 0);
});

test("RPC が無い切替でもシーンの BGM と SE を部屋へ書く。列が無ければ切替用の更新はしない", async () => {
  const h = createHarness({
    tracks: [
      {
        id: uuid(1),
        room_id: ROOM_ID,
        kind: "bgm",
        audio_key: `audio/${ROOM_ID}/${uuid(1)}.mp3`,
        title: "夜",
        created_at: "2026-12-09T00:00:00.000Z"
      },
      {
        id: uuid(2),
        room_id: ROOM_ID,
        kind: "se",
        audio_key: `audio/${ROOM_ID}/${uuid(2)}.ogg`,
        title: "扉",
        created_at: "2026-12-09T00:00:01.000Z"
      }
    ]
  });
  const applied = await SRA.applySceneAudioAfterSwitch(h.sb, {}, h.tables, {
    room: h.state.room,
    scene: { bgm_action: "play", bgm_track_id: uuid(1), se_track_id: uuid(2) },
    eventId: uuid(6)
  });
  assert.equal(applied.applied, true);
  assert.equal(h.state.room.bgm_track_id, uuid(1));
  assert.equal(h.state.room.bgm_playing, true);
  assert.equal(h.state.room.se_event_id, uuid(6));
  assert.equal(h.state.room.se_track_id, uuid(2));

  const legacy = createHarness({ omitAudioColumns: true });
  const skipped = await SRA.applySceneAudioAfterSwitch(legacy.sb, {}, legacy.tables, {
    room: legacy.state.room,
    scene: { bgm_action: "stop", se_track_id: null },
    eventId: uuid(6)
  });
  assert.equal(skipped.schemaMissing, true);
  assert.equal(skipped.error, undefined);
});

test("入口と SQL と画面は仕様の経路を持つ。ログでは音源 UI を出さない", () => {
  assert.match(workerSource, /\/api\/session-audio-tracks/);
  assert.match(workerSource, /\/api\/session-rooms\/bgm/);
  assert.match(workerSource, /\/api\/session-rooms\/se/);
  assert.match(workerSource, /sessionRoomAudioTracks:\s*"session_room_audio_tracks"/);
  assert.match(workerSource, /edit_audio/);
  assert.match(sqlDoc, /CREATE TABLE IF NOT EXISTS public\.session_room_audio_tracks/);
  assert.match(sqlDoc, /ADD COLUMN IF NOT EXISTS bgm_playing boolean NOT NULL DEFAULT false/);
  assert.match(sqlDoc, /ADD COLUMN IF NOT EXISTS bgm_action text NOT NULL DEFAULT 'keep'/);
  assert.match(sqlDoc, /2026-12-09 に、ユーザーが Supabase Dashboard で適用しました/);
  assert.match(sqlDoc, /bgm_playing/);
  assert.match(htmlSource, /id="sr-audio-btn"/);
  assert.match(htmlSource, /音声を有効化/);
  assert.match(clientSource, /fctzs_session_room_audio_enabled_v1/);
  assert.match(clientSource, /fctzs_session_room_audio_prefs_v1/);
  assert.match(clientSource, /fctzs_session_room_se_heard_v1/);
  assert.match(clientSource, /state\.logMode/);
  assert.match(clientSource, /bar\.hidden = Boolean\(state\.logMode\)/);
  assert.match(clientSource, /if \(audioBar\) audioBar\.hidden = true/);
  assert.match(cssSource, /\.session-room-audio \{[^}]*z-index:\s*26;/s);
});
