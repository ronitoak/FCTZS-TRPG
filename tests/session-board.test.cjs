/**
 * Issue #54: 掲示ボードとスポット表示。
 * 外部 API / 実 R2 / 実 DB には接続しない。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const SR = require("../worker/session-room.cjs");
const SRA = require("../worker/session-room-api.cjs");
const StageFloat = require("../js/stage-float.js");

const root = join(__dirname, "..");
const workerSource = readFileSync(join(root, "worker", "index.js"), "utf8");
const sqlDoc = readFileSync(join(root, "docs", "sql", "session-board-spotlight-2026-12.sql.md"), "utf8");

const ROOM_ID = "11111111-1111-4111-8111-111111111111";
const RUN_ID = "run-board-1";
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
  sessionRoomBoardImages: "session_room_board_images"
});

function uuid(n) {
  return `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;
}

function pngFile(name = "map.png") {
  return { name, type: "image/png", size: 128, body: "bytes" };
}

function ok(rows) {
  return { res: { ok: true, status: 200 }, text: JSON.stringify(rows) };
}

function eqFilter(url, column) {
  const match = String(url).match(new RegExp(`(?:^|[?&])${column}=eq\\.([^&]+)`));
  return match ? decodeURIComponent(match[1]) : null;
}

function createHarness(options = {}) {
  const room = {
    id: ROOM_ID,
    run_id: RUN_ID,
    status: options.status || "open",
    current_scene_id: options.currentSceneId || null,
    created_at: "2026-12-08T00:00:00.000Z",
    updated_at: "2026-12-08T00:00:00.000Z"
  };
  if (!options.omitSpotlightColumns) {
    room.spotlight_id = null;
    room.spotlight_image_key = null;
    room.spotlight_title = null;
    room.spotlight_board_image_id = null;
  }
  const state = {
    room,
    run: {
      id: RUN_ID,
      title: "テスト卓",
      gm_id: GM,
      status: options.runStatus || "active",
      user_id: null,
      scenario_id: null
    },
    members: options.members || [PL],
    board: Array.isArray(options.board) ? options.board : [],
    scenes: Array.isArray(options.scenes) ? options.scenes : [],
    r2: new Set(),
    puts: [],
    deleted: [],
    roomPatches: [],
    messagePosts: 0,
    boardMissing: Boolean(options.boardMissing),
    omitSpotlightColumns: Boolean(options.omitSpotlightColumns)
  };

  const r2Bucket = {
    async put(key) {
      state.puts.push(key);
      state.r2.add(key);
    },
    async delete(key) {
      state.deleted.push(key);
      state.r2.delete(key);
    }
  };

  async function sb(_env, path, opts = {}) {
    const method = opts.method || "GET";
    const url = String(path);

    if (url.includes("/session_messages") && method === "POST") {
      state.messagePosts += 1;
      return ok([{ id: "should-not-exist" }]);
    }
    if (url.includes("/session_messages")) return ok([]);
    if (url.includes("/runs?")) {
      const id = eqFilter(url, "id");
      if (id && id !== state.run.id) return ok([]);
      return ok([state.run]);
    }
    if (url.includes("/run_players")) {
      return ok(state.members.map((player_id, index) => ({ player_id, sort_order: index })));
    }
    if (url.includes("/run_characters")) return ok([]);
    if (url.includes("/session_scenes")) return ok(state.scenes);
    if (url.includes("/session_room_statuses")) return ok([]);
    if (url.includes("/session_room_panels")) return ok([]);
    if (url.includes("/session_room_audio_tracks")) return ok([]);
    if (url.includes("/session_room_board_images")) {
      if (state.boardMissing) {
        return {
          res: { ok: false, status: 404 },
          text: JSON.stringify({
            code: "PGRST205",
            message: "Could not find the table 'public.session_room_board_images' in the schema cache"
          })
        };
      }
      return handleBoard(state, url, method, opts.body);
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
    putFn: (key, body, opts) => r2Bucket.put(key, body, opts),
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
    if (body && Object.prototype.hasOwnProperty.call(body, "spotlight_id")) {
      if (state.omitSpotlightColumns) {
        return {
          res: { ok: false, status: 400 },
          text: JSON.stringify({
            code: "PGRST204",
            message: "Could not find the 'spotlight_id' column of 'session_rooms' in the schema cache"
          })
        };
      }
      state.room.spotlight_id = body.spotlight_id;
      state.room.spotlight_image_key = body.spotlight_image_key;
      state.room.spotlight_title = body.spotlight_title;
      state.room.spotlight_board_image_id = body.spotlight_board_image_id;
      state.room.updated_at = body.updated_at || state.room.updated_at;
      return ok([state.room]);
    }
    if (body && body.status === "closed") {
      if (url.includes("status=eq.open") && state.room.status !== "open") return ok([]);
      state.room.status = "closed";
      state.room.updated_at = body.updated_at || state.room.updated_at;
      return ok([state.room]);
    }
    return ok([state.room]);
  }
  return { res: { ok: false, status: 500 }, text: "room method" };
}

function handleBoard(state, url, method, body) {
  const roomId = eqFilter(url, "room_id");
  const id = eqFilter(url, "id");
  if (roomId && roomId !== state.room.id) return ok([]);
  if (method === "GET") {
    let rows = state.board.slice();
    if (id) rows = rows.filter((row) => String(row.id) === id);
    rows.sort((a, b) => Number(a.sort_order) - Number(b.sort_order));
    return ok(rows);
  }
  if (method === "POST") {
    const row = Array.isArray(body) ? body[0] : body;
    const saved = { id: uuid(state.board.length + 1), ...row };
    state.board.push(saved);
    return { res: { ok: true, status: 201 }, text: JSON.stringify([saved]) };
  }
  if (method === "PATCH") {
    const row = state.board.find((item) => String(item.id) === id);
    if (!row) return ok([]);
    if (body && Object.prototype.hasOwnProperty.call(body, "title")) row.title = body.title;
    row.updated_at = body?.updated_at || row.updated_at;
    return ok([row]);
  }
  if (method === "DELETE") {
    const index = state.board.findIndex((item) => String(item.id) === id);
    if (index < 0) return ok([]);
    const [removed] = state.board.splice(index, 1);
    return ok([removed]);
  }
  return { res: { ok: false, status: 500 }, text: "board method" };
}

function imageArgs(h, extra = {}) {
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

test("権限: edit_board と spotlight は GM のみ", () => {
  assert.equal(SR.roleCan("gm", "edit_board"), true);
  assert.equal(SR.roleCan("pl", "edit_board"), false);
  assert.equal(SR.roleCan(null, "edit_board"), false);
  assert.equal(SR.roleCan("gm", "spotlight"), true);
  assert.equal(SR.roleCan("pl", "spotlight"), false);
  assert.equal(SR.BOARD_IMAGE_LIMIT, 30);
  assert.equal(SR.BOARD_TITLE_MAX, 100);
});

test("PL と非参加者は掲示の追加・タイトル変更・削除・スポット開始が 403", async () => {
  for (const playerId of [PL, OUTSIDER]) {
    const h = createHarness();
    const file = pngFile();
    const added = await SRA.createBoardImage(h.sb, {}, h.tables, imageArgs(h, {
      playerId,
      roomId: ROOM_ID,
      title: "地図",
      file,
      objectId: uuid(1)
    }));
    assert.equal(added.error.status, 403);

    const renamed = await SRA.updateBoardImageTitle(h.sb, {}, h.tables, {
      playerId,
      roomId: ROOM_ID,
      boardImageId: uuid(9),
      title: "変更",
      r2PublicUrl: R2
    });
    assert.equal(renamed.error.status, 403);

    const removed = await SRA.deleteBoardImage(h.sb, {}, h.tables, imageArgs(h, {
      playerId,
      roomId: ROOM_ID,
      boardImageId: uuid(9)
    }));
    assert.equal(removed.error.status, 403);

    const started = await SRA.setSpotlight(h.sb, {}, h.tables, imageArgs(h, {
      playerId,
      roomId: ROOM_ID,
      boardImageId: uuid(9),
      spotlightId: uuid(2)
    }));
    assert.equal(started.error.status, 403);
    assert.equal(h.state.puts.length, 0);
    assert.equal(h.state.board.length, 0);
    assert.equal(h.state.messagePosts, 0);
  }
});

test("GM の掲示追加は部屋スナップショットの board_images に URL 付きで載る", async () => {
  const h = createHarness();
  const added = await SRA.createBoardImage(h.sb, { R2_PUBLIC_URL: R2 }, h.tables, imageArgs(h, {
    playerId: GM,
    roomId: ROOM_ID,
    title: "  見取り図  ",
    file: pngFile(),
    objectId: uuid(1)
  }));
  assert.equal(added.error, undefined);
  assert.equal(added.board_image.title, "見取り図");
  assert.equal(added.board_image.sort_order, 0);
  assert.equal(Object.prototype.hasOwnProperty.call(added.board_image, "image_key"), false);
  assert.equal(
    added.board_image.image_url,
    `${R2}/board/${ROOM_ID}/${uuid(1)}.png`
  );
  assert.equal(h.state.board[0].created_by, GM);

  const asPl = await snapshot(h, PL);
  const asGm = await snapshot(h, GM);
  assert.equal(asPl.error, undefined);
  assert.equal(asGm.error, undefined);
  assert.equal(asPl.snapshot.board_images.length, 1);
  assert.equal(asGm.snapshot.board_images[0].image_url, asPl.snapshot.board_images[0].image_url);
  assert.equal(asPl.snapshot.spotlight, null);
  assert.equal(asPl.snapshot.messages.length, 0);
});

test("掲示削除は行と R2 を消し、表示中の掲示画像ならスポットも終わる", async () => {
  const h = createHarness();
  const added = await SRA.createBoardImage(h.sb, {}, h.tables, imageArgs(h, {
    playerId: GM,
    roomId: ROOM_ID,
    title: "鍵",
    file: pngFile(),
    objectId: uuid(3)
  }));
  const started = await SRA.setSpotlight(h.sb, {}, h.tables, imageArgs(h, {
    playerId: GM,
    roomId: ROOM_ID,
    boardImageId: added.board_image.id,
    spotlightId: uuid(4)
  }));
  assert.equal(started.spotlight.id, uuid(4));
  assert.equal(h.state.deleted.length, 0);

  const removed = await SRA.deleteBoardImage(h.sb, {}, h.tables, imageArgs(h, {
    playerId: GM,
    roomId: ROOM_ID,
    boardImageId: added.board_image.id
  }));
  assert.equal(removed.deleted, true);
  assert.equal(removed.spotlight_cleared, true);
  assert.equal(h.state.board.length, 0);
  assert.deepEqual(h.state.deleted, [`board/${ROOM_ID}/${uuid(3)}.png`]);
  assert.equal(h.state.room.spotlight_id, null);
  const snap = await snapshot(h, PL);
  assert.equal(snap.snapshot.board_images.length, 0);
  assert.equal(snap.snapshot.spotlight, null);
  assert.equal(h.state.messagePosts, 0);
});

test("掲示が30件のとき追加は 400", async () => {
  const board = [];
  for (let i = 0; i < 30; i += 1) {
    board.push({
      id: uuid(100 + i),
      room_id: ROOM_ID,
      image_key: `board/${ROOM_ID}/${uuid(100 + i)}.png`,
      title: `既存${i}`,
      sort_order: i,
      created_by: GM
    });
  }
  const h = createHarness({ board });
  const added = await SRA.createBoardImage(h.sb, {}, h.tables, imageArgs(h, {
    playerId: GM,
    roomId: ROOM_ID,
    title: "31枚目",
    file: pngFile(),
    objectId: uuid(999)
  }));
  assert.equal(added.error.status, 400);
  assert.equal(added.error.message, "Board image limit reached");
  assert.equal(h.state.board.length, 30);
  assert.equal(h.state.puts.length, 0);
});

test("スポット開始は全員の部屋取得に載り、終了で消え、メッセージは作らない", async () => {
  const h = createHarness();
  const added = await SRA.createBoardImage(h.sb, {}, h.tables, imageArgs(h, {
    playerId: GM,
    roomId: ROOM_ID,
    title: "手がかり",
    file: pngFile(),
    objectId: uuid(5)
  }));
  const started = await SRA.setSpotlight(h.sb, {}, h.tables, imageArgs(h, {
    playerId: GM,
    roomId: ROOM_ID,
    boardImageId: added.board_image.id,
    spotlightId: uuid(6)
  }));
  assert.equal(started.error, undefined);
  const live = await snapshot(h, PL);
  assert.deepEqual(live.snapshot.spotlight, {
    id: uuid(6),
    title: "手がかり",
    image_url: `${R2}/board/${ROOM_ID}/${uuid(5)}.png`
  });
  assert.equal(Object.prototype.hasOwnProperty.call(live.snapshot.spotlight, "image_key"), false);

  const ended = await SRA.setSpotlight(h.sb, {}, h.tables, imageArgs(h, {
    playerId: GM,
    roomId: ROOM_ID,
    clear: true
  }));
  assert.equal(ended.spotlight, null);
  const after = await snapshot(h, GM);
  assert.equal(after.snapshot.spotlight, null);
  assert.equal(h.state.deleted.length, 0);
  assert.equal(h.state.r2.has(`board/${ROOM_ID}/${uuid(5)}.png`), true);
  assert.equal(h.state.messagePosts, 0);
});

test("直接アップロードのスポットは終了と差し替えで R2 を消し、掲示由来は消さない", async () => {
  const h = createHarness();
  const first = await SRA.startSpotlightUpload(h.sb, {}, h.tables, imageArgs(h, {
    playerId: GM,
    roomId: ROOM_ID,
    title: "その場",
    file: pngFile("a.png"),
    objectId: uuid(7),
    spotlightId: uuid(8)
  }));
  assert.equal(first.board_image, null);
  assert.match(first.spotlight.image_url, new RegExp(`/spotlight/${ROOM_ID}/${uuid(7)}\\.png$`));

  const second = await SRA.startSpotlightUpload(h.sb, {}, h.tables, imageArgs(h, {
    playerId: GM,
    roomId: ROOM_ID,
    title: "差し替え",
    file: pngFile("b.png"),
    objectId: uuid(9),
    spotlightId: uuid(10)
  }));
  assert.equal(second.spotlight.id, uuid(10));
  assert.deepEqual(h.state.deleted, [`spotlight/${ROOM_ID}/${uuid(7)}.png`]);
  assert.equal(h.state.r2.has(`spotlight/${ROOM_ID}/${uuid(9)}.png`), true);

  const ended = await SRA.setSpotlight(h.sb, {}, h.tables, imageArgs(h, {
    playerId: GM,
    roomId: ROOM_ID,
    clear: true
  }));
  assert.equal(ended.spotlight, null);
  assert.deepEqual(h.state.deleted, [
    `spotlight/${ROOM_ID}/${uuid(7)}.png`,
    `spotlight/${ROOM_ID}/${uuid(9)}.png`
  ]);
  assert.equal(h.state.messagePosts, 0);

  const boardH = createHarness();
  const uploaded = await SRA.startSpotlightUpload(boardH.sb, {}, boardH.tables, imageArgs(boardH, {
    playerId: GM,
    roomId: ROOM_ID,
    title: "掲示にも",
    file: pngFile(),
    addToBoard: "1",
    objectId: uuid(11),
    spotlightId: uuid(12)
  }));
  assert.equal(uploaded.board_image.title, "掲示にも");
  assert.match(uploaded.spotlight.image_url, /^https:\/\/pub-example\.r2\.dev\/board\//);
  const cleared = await SRA.setSpotlight(boardH.sb, {}, boardH.tables, imageArgs(boardH, {
    playerId: GM,
    roomId: ROOM_ID,
    clear: true
  }));
  assert.equal(cleared.spotlight, null);
  assert.equal(boardH.state.deleted.length, 0);
  assert.equal(boardH.state.board.length, 1);
  assert.equal(boardH.state.r2.size, 1);
});

test("closed の部屋は掲示追加とスポット開始が 409。ログモード相当の取得では掲示を読める", async () => {
  const closed = createHarness({ status: "closed" });
  const added = await SRA.createBoardImage(closed.sb, {}, closed.tables, imageArgs(closed, {
    playerId: GM,
    roomId: ROOM_ID,
    title: "追加できない",
    file: pngFile(),
    objectId: uuid(13)
  }));
  assert.equal(added.error.status, 409);
  assert.equal(added.error.message, "Room is read-only");
  const started = await SRA.setSpotlight(closed.sb, {}, closed.tables, imageArgs(closed, {
    playerId: GM,
    roomId: ROOM_ID,
    boardImageId: uuid(1),
    spotlightId: uuid(14)
  }));
  assert.equal(started.error.status, 409);
  assert.equal(closed.state.puts.length, 0);

  const readable = createHarness({
    status: "closed",
    board: [{
      id: uuid(15),
      room_id: ROOM_ID,
      image_key: `board/${ROOM_ID}/${uuid(15)}.webp`,
      title: "終了後も見える",
      sort_order: 0,
      created_by: GM
    }]
  });
  const gate = await SRA.requireRoomAccess(readable.sb, {}, readable.tables, {
    playerId: PL,
    roomId: ROOM_ID,
    capability: "read_room"
  });
  assert.equal(gate.error, undefined);
  assert.equal(gate.room.status, "closed");
  const snap = await snapshot(readable, PL);
  assert.equal(snap.error, undefined);
  assert.equal(snap.snapshot.writable, false);
  assert.equal(snap.snapshot.board_images.length, 1);
  assert.equal(
    snap.snapshot.board_images[0].image_url,
    `${R2}/board/${ROOM_ID}/${uuid(15)}.webp`
  );
  assert.equal(snap.snapshot.spotlight, null);
  assert.ok(Array.isArray(snap.snapshot.messages));
});

test("掲示テーブルが無い環境でも部屋スナップショットは失敗しない", async () => {
  const h = createHarness({
    boardMissing: true,
    currentSceneId: "scene-1",
    scenes: [{ id: "scene-1", name: "本編", image_key: null, sort_order: 0, room_id: ROOM_ID }]
  });
  const snap = await snapshot(h, PL);
  assert.equal(snap.error, undefined);
  assert.equal(snap.snapshot.scenes.length, 1);
  assert.deepEqual(snap.snapshot.board_images, []);
  assert.equal(snap.snapshot.spotlight, null);
  assert.equal(snap.snapshot.room.status, "open");
});

test("close は直接アップロードの R2 を消し、掲示由来は残す。列が無い環境では status 更新だけ", async () => {
  const direct = createHarness();
  await SRA.startSpotlightUpload(direct.sb, { R2_BUCKET: direct.r2Bucket }, direct.tables, imageArgs(direct, {
    playerId: GM,
    roomId: ROOM_ID,
    title: "一時",
    file: pngFile(),
    objectId: uuid(16),
    spotlightId: uuid(17)
  }));
  const closedDirect = await SRA.closeRoom(direct.sb, { R2_BUCKET: direct.r2Bucket }, direct.tables, ROOM_ID);
  assert.equal(closedDirect.error, undefined);
  assert.equal(closedDirect.room.status, "closed");
  assert.equal(closedDirect.room.spotlight_id, null);
  assert.deepEqual(direct.state.deleted, [`spotlight/${ROOM_ID}/${uuid(16)}.png`]);

  const board = createHarness();
  const added = await SRA.createBoardImage(board.sb, {}, board.tables, imageArgs(board, {
    playerId: GM,
    roomId: ROOM_ID,
    title: "残す",
    file: pngFile(),
    objectId: uuid(18)
  }));
  await SRA.setSpotlight(board.sb, {}, board.tables, imageArgs(board, {
    playerId: GM,
    roomId: ROOM_ID,
    boardImageId: added.board_image.id,
    spotlightId: uuid(19)
  }));
  const closedBoard = await SRA.closeRoom(board.sb, { R2_BUCKET: board.r2Bucket }, board.tables, ROOM_ID);
  assert.equal(closedBoard.room.status, "closed");
  assert.equal(closedBoard.room.spotlight_image_key, null);
  assert.equal(board.state.deleted.length, 0);
  assert.equal(board.state.board.length, 1);
  assert.equal(board.state.r2.size, 1);

  const legacy = createHarness({ omitSpotlightColumns: true });
  const closedLegacy = await SRA.closeRoom(legacy.sb, { R2_BUCKET: legacy.r2Bucket }, legacy.tables, ROOM_ID);
  assert.equal(closedLegacy.room.status, "closed");
  assert.equal(legacy.state.roomPatches.length, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(legacy.state.roomPatches[0], "spotlight_id"), false);
  assert.equal(legacy.state.deleted.length, 0);
});

test("掲示の位置はチャットと同じ保存枠に足し、チャットのドラッグ保存は残る", () => {
  const storage = {
    data: new Map(),
    getItem(key) { return this.data.has(key) ? this.data.get(key) : null; },
    setItem(key, value) { this.data.set(key, String(value)); }
  };
  StageFloat.saveChatFloatLayout(storage, {
    x: 40,
    y: 18,
    width: 360,
    heightRatio: 0.78,
    minimized: false
  });
  StageFloat.saveBoardFloatLayout(storage, {
    x: 12,
    y: 12,
    width: 320,
    heightRatio: 0.62,
    open: true
  });
  const chat = StageFloat.loadChatFloatLayout(storage);
  assert.equal(chat.x, 40);
  assert.equal(chat.y, 18);
  const board = StageFloat.loadBoardFloatLayout(storage);
  assert.equal(board.open, true);
  assert.equal(board.anchor, null);
  assert.deepEqual(
    StageFloat.resolveChatFloatPosition(board, { width: 1000, height: 800 }, { width: 320, height: 200 }),
    { x: 12, y: 12 }
  );
  StageFloat.saveChatFloatLayout(storage, {
    x: 41,
    y: 19,
    width: 360,
    heightRatio: 0.78,
    minimized: true
  });
  assert.equal(StageFloat.loadBoardFloatLayout(storage).open, true);
  assert.equal(StageFloat.loadChatFloatLayout(storage).x, 41);
  assert.equal(StageFloat.loadChatFloatLayout(storage).minimized, true);

  const fresh = StageFloat.loadBoardFloatLayout({ getItem: () => null });
  assert.equal(fresh.open, false);
  assert.equal(fresh.anchor, "left");
  assert.deepEqual(
    StageFloat.resolveChatFloatPosition(fresh, { width: 1000, height: 800 }, { width: 320, height: 200 }),
    { x: 12, y: 12 }
  );
});

test("Worker 配線と SQL は専用エンドポイント・列追加・参加者 SELECT だけ", () => {
  assert.match(workerSource, /\/api\/session-board-images/);
  assert.match(workerSource, /\/api\/session-rooms\/spotlight-image/);
  assert.match(workerSource, /\/api\/session-rooms\/spotlight"/);
  assert.match(workerSource, /createBoardImage/);
  assert.match(workerSource, /startSpotlightUpload/);
  assert.match(workerSource, /sessionRoomBoardImages:\s*"session_room_board_images"/);
  assert.doesNotMatch(workerSource, /R2_ALLOWED_TYPES = Object\.freeze\(\[[^\]]*board/);

  assert.match(sqlDoc, /CREATE TABLE IF NOT EXISTS public\.session_room_board_images/);
  assert.match(sqlDoc, /ADD COLUMN IF NOT EXISTS spotlight_id text/);
  assert.match(sqlDoc, /ADD COLUMN IF NOT EXISTS spotlight_image_key text/);
  assert.match(sqlDoc, /ADD COLUMN IF NOT EXISTS spotlight_title text/);
  assert.match(sqlDoc, /ADD COLUMN IF NOT EXISTS spotlight_board_image_id uuid/);
  assert.match(sqlDoc, /ADD COLUMN IF NOT EXISTS image_key text/);
  assert.match(sqlDoc, /is_session_room_participant\(room_id\)/);
  assert.match(sqlDoc, /FOR SELECT TO authenticated/);
  assert.doesNotMatch(sqlDoc, /FOR INSERT/);
  assert.doesNotMatch(sqlDoc, /FOR UPDATE/);
  assert.doesNotMatch(sqlDoc, /FOR DELETE/);
  assert.match(sqlDoc, /session_room_board_images/);
});
