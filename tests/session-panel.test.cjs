/**
 * Issue #69: セッションルームのパネル。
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
const roomSource = readFileSync(join(root, "js", "session-room.js"), "utf8");
const html = readFileSync(join(root, "tools", "session-room.html"), "utf8");
const css = readFileSync(join(root, "css", "style.css"), "utf8");
const sqlDoc = readFileSync(join(root, "docs", "sql", "session-room-panels-2026-12.sql.md"), "utf8");
const utilsSource = readFileSync(join(root, "js", "utils.js"), "utf8");
const apiClient = readFileSync(join(root, "js", "session-room-api.js"), "utf8");

const ROOM_ID = "11111111-1111-4111-8111-111111111111";
const RUN_ID = "run-panel-1";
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
  characterStatusParams: "character_status_params"
});

function uuid(n) {
  return `bbbbbbbb-bbbb-4bbb-8bbb-${String(n).padStart(12, "0")}`;
}

function pngFile(name = "handout.png", size = 128) {
  return { name, type: "image/png", size, body: "bytes" };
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
    current_scene_id: null,
    spotlight_id: null,
    spotlight_image_key: null,
    spotlight_title: null,
    spotlight_board_image_id: null,
    created_at: "2026-12-09T00:00:00.000Z",
    updated_at: "2026-12-09T00:00:00.000Z"
  };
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
    panels: Array.isArray(options.panels) ? options.panels.map((row) => ({ ...row })) : [],
    messages: Array.isArray(options.messages) ? options.messages : [{
      id: "msg-1",
      room_id: ROOM_ID,
      seq: 1,
      kind: "chat",
      body: "既存の発言",
      sender_player_id: PL
    }],
    scenes: [{ id: "scene-1", room_id: ROOM_ID, name: "本編", sort_order: 0, image_key: null }],
    r2: new Set(options.r2Keys || []),
    puts: [],
    deleted: [],
    roomPatches: [],
    panelsMissing: Boolean(options.panelsMissing),
    r2Fail: Boolean(options.r2Fail),
    seq: 1
  };

  const r2Bucket = {
    async put(key) {
      state.puts.push(key);
      state.r2.add(key);
    },
    async delete(key) {
      state.deleted.push(key);
      if (state.r2Fail) throw new Error("r2 down");
      state.r2.delete(key);
    }
  };

  async function sb(_env, path, opts = {}) {
    const method = opts.method || "GET";
    const url = String(path);
    if (url.includes("/session_room_panels")) {
      if (state.panelsMissing) {
        return {
          res: { ok: false, status: 404 },
          text: JSON.stringify({
            code: "PGRST205",
            message: "Could not find the table 'public.session_room_panels' in the schema cache"
          })
        };
      }
      return handlePanels(state, url, method, opts.body);
    }
    if (url.includes("/session_messages")) return ok(state.messages);
    if (url.includes("/session_message_secrets")) return ok([]);
    if (url.includes("/session_message_documents")) return ok([]);
    if (url.includes("/runs?")) return ok([state.run]);
    if (url.includes("/run_players")) {
      return ok(state.members.map((player_id, index) => ({ player_id, sort_order: index })));
    }
    if (url.includes("/run_characters")) return ok([]);
    if (url.includes("/session_scenes")) return ok(state.scenes);
    if (url.includes("/session_room_statuses")) return ok([]);
    if (url.includes("/session_room_board_images")) return ok([]);
    if (url.includes("/session_room_audio_tracks")) return ok([]);
    if (url.includes("/session_rooms")) return handleRoom(state, url, method, opts.body);
    return {
      res: { ok: false, status: 500 },
      text: JSON.stringify({ error: `unexpected ${method} ${url}` })
    };
  }

  return { state, sb, r2Bucket, tables: TABLES };
}

function handleRoom(state, url, method, body) {
  if (method === "PATCH" && url.includes("status=eq.open") && state.room.status !== "open") {
    return ok([]);
  }
  if (method === "PATCH") {
    state.roomPatches.push(body || {});
    if (body && Object.prototype.hasOwnProperty.call(body, "status")) {
      state.room.status = body.status;
    }
    if (body?.updated_at) state.room.updated_at = body.updated_at;
    return ok([state.room]);
  }
  const id = eqFilter(url, "id");
  if (id && id !== state.room.id) return ok([]);
  return ok([state.room]);
}

function handlePanels(state, url, method, body) {
  const id = eqFilter(url, "id");
  const roomId = eqFilter(url, "room_id");
  if (method === "GET") {
    return ok(state.panels.filter((row) => {
      if (id && String(row.id) !== id) return false;
      if (roomId && String(row.room_id) !== roomId) return false;
      return true;
    }));
  }
  if (method === "POST") {
    const row = Array.isArray(body) ? { ...body[0] } : { ...body };
    row.id = row.id || uuid(state.seq);
    state.seq += 1;
    state.panels.push(row);
    return ok([row]);
  }
  if (method === "PATCH") {
    const row = state.panels.find((item) => String(item.id) === id);
    if (!row) return ok([]);
    Object.assign(row, body || {});
    return ok([row]);
  }
  if (method === "DELETE") {
    state.panels = state.panels.filter((row) => {
      if (id && String(row.id) !== id) return true;
      if (roomId && String(row.room_id) !== roomId) return true;
      return false;
    });
    return { res: { ok: true, status: 200 }, text: "" };
  }
  return { res: { ok: false, status: 500 }, text: "panels" };
}

function createArgs(h, extra = {}) {
  return {
    sb: h.sb,
    env: { R2_PUBLIC_URL: R2, R2_BUCKET: h.r2Bucket },
    tables: h.tables,
    r2Bucket: h.r2Bucket,
    putFn: (key, body, opts) => h.r2Bucket.put(key, body, opts),
    deleteFn: (key) => h.r2Bucket.delete(key),
    ...extra
  };
}

async function addPanel(h, { playerId = GM, objectId = uuid(1), title = "", description = "", file = pngFile() } = {}) {
  const args = createArgs(h);
  return SRA.createPanel(args.sb, args.env, args.tables, {
    playerId,
    roomId: ROOM_ID,
    title,
    description,
    file,
    r2Bucket: h.r2Bucket,
    putFn: args.putFn,
    deleteFn: args.deleteFn,
    objectId,
    r2PublicUrl: R2
  });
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

test("edit_panels は GM のみ。掲示の edit_board は変えない", () => {
  assert.equal(SR.roleCan("gm", "edit_panels"), true);
  assert.equal(SR.roleCan("pl", "edit_panels"), false);
  assert.equal(SR.roleCan(null, "edit_panels"), false);
  assert.deepEqual(SR.ROOM_CAPABILITIES.edit_board, ["gm"]);
  assert.equal(SR.roleCan("pl", "edit_board"), false);
});

test("追加は中央付近・幅30%・最大z+1。キーは panels/ だけ", async () => {
  const h = createHarness();
  const first = await addPanel(h, { objectId: uuid(1), title: " 地図 ", description: " 入口 " });
  assert.equal(first.error, undefined);
  assert.equal(first.panel.x_pct, 35);
  assert.equal(first.panel.y_pct, 35);
  assert.equal(first.panel.width_pct, 30);
  assert.equal(first.panel.z_order, 1);
  assert.equal(first.panel.visible, true);
  assert.equal(first.panel.title, "地図");
  assert.equal(first.panel.description, "入口");
  assert.equal(Object.prototype.hasOwnProperty.call(first.panel, "image_key"), false);
  assert.equal(first.image_key, `panels/${ROOM_ID}/${uuid(1)}.png`);
  assert.equal(first.panel.image_url, `${R2}/panels/${ROOM_ID}/${uuid(1)}.png`);

  const second = await addPanel(h, {
    objectId: uuid(2),
    file: { name: "face.jpeg", type: "image/jpeg", size: 10, body: "bytes" }
  });
  assert.equal(second.panel.z_order, 2);
  assert.match(second.image_key, /\.jpg$/);
  assert.equal(SR.nextPanelZOrder(h.state.panels), StageFloat.nextPanelZOrder(h.state.panels));
});

test("PL・部外者は追加できず、不正ファイルより先に権限を見る。closed と done は 409", async () => {
  const pl = createHarness();
  const denied = await addPanel(pl, { playerId: PL, file: pngFile("x.gif", 10) });
  assert.equal(denied.error.status, 403);
  assert.equal(pl.state.puts.length, 0);

  const outsider = await addPanel(pl, { playerId: OUTSIDER, file: pngFile() });
  assert.equal(outsider.error.status, 403);

  const closed = createHarness({ status: "closed" });
  const closedAdd = await addPanel(closed, { file: pngFile("late.png") });
  assert.equal(closedAdd.error.status, 409);

  const done = createHarness({ runStatus: "done" });
  const doneAdd = await addPanel(done);
  assert.equal(doneAdd.error.status, 409);
  assert.equal(done.state.puts.length, 0);
});

test("31枚目は 400。説明文500字は通り、501字とタイトル101字は 400", async () => {
  const h = createHarness();
  for (let n = 1; n <= 30; n += 1) {
    const created = await addPanel(h, { objectId: uuid(n), description: n === 1 ? "あ".repeat(500) : "" });
    assert.equal(created.error, undefined, `panel ${n}`);
  }
  assert.equal(h.state.panels[0].description.length, 500);
  const over = await addPanel(h, { objectId: uuid(31) });
  assert.equal(over.error.status, 400);
  assert.equal(over.error.message, "Panel limit reached");
  assert.equal(h.state.puts.length, 30);
  assert.equal(h.state.panels.length, 30);

  const text = createHarness();
  const longDesc = await addPanel(text, { description: "あ".repeat(501) });
  assert.equal(longDesc.error.status, 400);
  assert.equal(longDesc.error.message, "Description too long");
  const longTitle = await addPanel(text, { title: "あ".repeat(101) });
  assert.equal(longTitle.error.status, 400);
  assert.equal(text.state.puts.length, 0);

  const blank = await addPanel(text, { description: "  \n  " });
  assert.equal(blank.panel.description, "");
});

test("移動は離した値をクランプする。掲示キーはパネル URL にしない", async () => {
  const h = createHarness();
  const created = await addPanel(h, { objectId: uuid(3) });
  const moved = await SRA.updatePanel(h.sb, { R2_PUBLIC_URL: R2 }, h.tables, {
    playerId: GM,
    roomId: ROOM_ID,
    panelId: created.panel.id,
    patch: { x_pct: 90, width_pct: 30 },
    r2PublicUrl: R2
  });
  assert.equal(moved.error, undefined);
  assert.equal(moved.panel.x_pct, 70);
  assert.equal(moved.panel.y_pct, 35);
  assert.equal(moved.panel.width_pct, 30);
  assert.equal(h.state.roomPatches.length >= 1, true);

  const badWidth = await SRA.updatePanel(h.sb, { R2_PUBLIC_URL: R2 }, h.tables, {
    playerId: GM,
    roomId: ROOM_ID,
    panelId: created.panel.id,
    patch: { width_pct: 0 }
  });
  assert.equal(badWidth.error.status, 400);

  const plMove = await SRA.updatePanel(h.sb, { R2_PUBLIC_URL: R2 }, h.tables, {
    playerId: PL,
    roomId: ROOM_ID,
    panelId: created.panel.id,
    patch: { x_pct: 10 }
  });
  assert.equal(plMove.error.status, 403);

  const keyOnly = await SRA.updatePanel(h.sb, { R2_PUBLIC_URL: R2 }, h.tables, {
    playerId: GM,
    roomId: ROOM_ID,
    panelId: created.panel.id,
    patch: { image_key: `board/${ROOM_ID}/${uuid(9)}.png` }
  });
  assert.equal(keyOnly.error.status, 400);
  assert.equal(h.state.panels[0].image_key, `panels/${ROOM_ID}/${uuid(3)}.png`);

  const presented = SR.presentPanel({
    id: uuid(9),
    image_key: `board/${ROOM_ID}/${uuid(9)}.png`,
    title: "掲示",
    description: "",
    x_pct: 35,
    y_pct: 35,
    width_pct: 30,
    z_order: 1,
    visible: true
  }, R2);
  assert.equal(presented.image_url, null);
});

test("非表示は PL のスナップショットから消え、GM には半透明対象の中身が残る", async () => {
  const h = createHarness();
  const hidden = await addPanel(h, {
    objectId: uuid(4),
    title: "秘密の手札",
    description: "GMだけが見る説明"
  });
  const shown = await addPanel(h, {
    objectId: uuid(5),
    title: "公開地図",
    description: "全員向け"
  });
  const toggled = await SRA.updatePanel(h.sb, { R2_PUBLIC_URL: R2 }, h.tables, {
    playerId: GM,
    roomId: ROOM_ID,
    panelId: hidden.panel.id,
    patch: { visible: false },
    r2PublicUrl: R2
  });
  assert.equal(toggled.panel.visible, false);

  const asPl = await snapshot(h, PL);
  const asGm = await snapshot(h, GM);
  assert.equal(asPl.error, undefined);
  assert.equal(asPl.snapshot.panels.length, 1);
  assert.equal(asPl.snapshot.panels[0].title, "公開地図");
  assert.equal(asGm.snapshot.panels.length, 2);
  const gmHidden = asGm.snapshot.panels.find((row) => row.title === "秘密の手札");
  assert.equal(gmHidden.visible, false);
  assert.match(gmHidden.image_url, /秘密|panels\//);
  assert.match(gmHidden.description, /GMだけが見る説明/);
  const plJson = JSON.stringify(asPl.snapshot.panels);
  assert.equal(plJson.includes("秘密の手札"), false);
  assert.equal(plJson.includes("GMだけが見る説明"), false);
  assert.equal(plJson.includes(uuid(4)), false);
  assert.equal(plJson.includes("image_key"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(asPl.snapshot.panels[0], "image_key"), false);
  assert.equal(shown.panel.id, asPl.snapshot.panels[0].id);
});

test("前面と背面は z_order の端へ動く", async () => {
  const h = createHarness();
  const back = await addPanel(h, { objectId: uuid(6) });
  const front = await addPanel(h, { objectId: uuid(7) });
  assert.equal(back.panel.z_order, 1);
  assert.equal(front.panel.z_order, 2);
  const toFront = await SRA.updatePanel(h.sb, { R2_PUBLIC_URL: R2 }, h.tables, {
    playerId: GM,
    roomId: ROOM_ID,
    panelId: back.panel.id,
    patch: { z_order: StageFloat.nextPanelZOrder(h.state.panels, back.panel.id) }
  });
  assert.equal(toFront.panel.z_order, 3);
  const toBack = await SRA.updatePanel(h.sb, { R2_PUBLIC_URL: R2 }, h.tables, {
    playerId: GM,
    roomId: ROOM_ID,
    panelId: toFront.panel.id,
    patch: { z_order: StageFloat.panelZOrderToBack(h.state.panels) }
  });
  assert.ok(toBack.panel.z_order < front.panel.z_order);
});

test("削除は R2 も消す。R2 失敗でも削除は成功。PL は削除できない", async () => {
  const h = createHarness();
  const created = await addPanel(h, { objectId: uuid(8) });
  const key = created.image_key;
  assert.equal(h.state.r2.has(key), true);
  const removed = await SRA.deletePanel(h.sb, { R2_BUCKET: h.r2Bucket }, h.tables, {
    playerId: GM,
    roomId: ROOM_ID,
    panelId: created.panel.id,
    r2Bucket: h.r2Bucket,
    deleteFn: (target) => h.r2Bucket.delete(target)
  });
  assert.equal(removed.deleted, true);
  assert.equal(h.state.panels.length, 0);
  assert.deepEqual(h.state.deleted, [key]);
  assert.equal(h.state.r2.has(key), false);

  const again = createHarness();
  const kept = await addPanel(again, { objectId: uuid(10) });
  again.state.r2Fail = true;
  const failedR2 = await SRA.deletePanel(again.sb, { R2_BUCKET: again.r2Bucket }, again.tables, {
    playerId: GM,
    roomId: ROOM_ID,
    panelId: kept.panel.id,
    deleteFn: (target) => again.r2Bucket.delete(target)
  });
  assert.equal(failedR2.deleted, true);
  assert.equal(again.state.panels.length, 0);
  assert.equal(again.state.r2.has(kept.image_key), true);

  const blocked = createHarness();
  const row = await addPanel(blocked, { objectId: uuid(11) });
  const plDelete = await SRA.deletePanel(blocked.sb, {}, blocked.tables, {
    playerId: PL,
    roomId: ROOM_ID,
    panelId: row.panel.id
  });
  assert.equal(plDelete.error.status, 403);
  assert.equal(blocked.state.panels.length, 1);
});

test("クローズでパネル行と R2 を消し、R2 失敗でもクローズは成功する。closed のスナップショットにパネルは無い", async () => {
  const h = createHarness();
  const created = await addPanel(h, { objectId: uuid(12) });
  const closed = await SRA.closeRoom(h.sb, { R2_PUBLIC_URL: R2, R2_BUCKET: h.r2Bucket }, h.tables, ROOM_ID);
  assert.equal(closed.error, undefined);
  assert.equal(closed.room.status, "closed");
  assert.equal(h.state.panels.length, 0);
  assert.deepEqual(h.state.deleted, [created.image_key]);

  const flaky = createHarness({ r2Fail: true });
  const kept = await addPanel(flaky, { objectId: uuid(13) });
  const still = await SRA.closeRoom(flaky.sb, { R2_BUCKET: flaky.r2Bucket }, flaky.tables, ROOM_ID);
  assert.equal(still.error, undefined);
  assert.equal(still.room.status, "closed");
  assert.equal(flaky.state.panels.length, 0);
  assert.deepEqual(flaky.state.deleted, [kept.image_key]);
  assert.equal(flaky.state.r2.has(kept.image_key), true);

  const leftover = createHarness({ status: "closed", panels: [{
    id: uuid(14),
    room_id: ROOM_ID,
    image_key: `panels/${ROOM_ID}/${uuid(14)}.png`,
    title: "残渣",
    description: "見えない",
    x_pct: 35,
    y_pct: 35,
    width_pct: 30,
    z_order: 1,
    visible: true
  }] });
  const snap = await snapshot(leftover, GM);
  assert.deepEqual(snap.snapshot.panels, []);
  assert.equal(snap.snapshot.messages.length, 1);
  assert.equal(snap.snapshot.messages[0].body, "既存の発言");
});

test("卓完了のクローズでもパネルを消す。表が無くてもクローズと既存スナップショットは成功する", async () => {
  const h = createHarness();
  await addPanel(h, { objectId: uuid(15) });
  await SRA.closeRoomsForRuns(h.sb, { R2_BUCKET: h.r2Bucket }, h.tables, [RUN_ID]);
  assert.equal(h.state.room.status, "closed");
  assert.equal(h.state.panels.length, 0);
  assert.equal(h.state.deleted.length, 1);

  const missing = createHarness({ panelsMissing: true });
  const addMissing = await addPanel(missing);
  assert.equal(addMissing.error.status, 500);
  assert.equal(addMissing.error.message, "Panels are not available");
  assert.equal(missing.state.puts.length, 0);
  const closed = await SRA.closeRoom(missing.sb, {}, missing.tables, ROOM_ID);
  assert.equal(closed.error, undefined);
  assert.equal(closed.room.status, "closed");
  const snap = await snapshot(missing, PL);
  assert.equal(snap.error, undefined);
  assert.deepEqual(snap.snapshot.panels, []);
  assert.equal(snap.snapshot.messages[0].body, "既存の発言");
  assert.ok(Array.isArray(snap.snapshot.board_images));
});

test("ステージ相対の矩形は外に出ず、説明文が空ならツールチップを出さない", () => {
  const stage = { width: 1000, height: 800 };
  const placed = StageFloat.panelBoxFromPercents(
    { x_pct: SR.PANEL_INITIAL_X_PCT, y_pct: SR.PANEL_INITIAL_Y_PCT, width_pct: SR.PANEL_INITIAL_WIDTH_PCT },
    stage,
    0.5
  );
  assert.equal(placed.width, 300);
  assert.equal(placed.height, 150);
  assert.equal(placed.x, 350);
  assert.equal(placed.y, 280);
  assert.deepEqual(StageFloat.panelPercentsFromBox(placed, stage), {
    x_pct: 35,
    y_pct: 35,
    width_pct: 30
  });

  const tall = StageFloat.fitPanelBox(
    { x: 150, y: 50, width: 80, height: 200 },
    { width: 200, height: 100 }
  );
  assert.equal(tall.width, 40);
  assert.equal(tall.height, 100);
  assert.equal(tall.x, 150);
  assert.equal(tall.y, 0);
  assert.ok(tall.x + tall.width <= 200);
  assert.ok(tall.y + tall.height <= 100);

  const overflow = StageFloat.fitPanelBox(
    { x: 900, y: 700, width: 300, height: 150 },
    stage
  );
  assert.equal(overflow.x, 700);
  assert.equal(overflow.y, 650);
  assert.ok(overflow.x >= 0 && overflow.y >= 0);
  assert.ok(overflow.x + overflow.width <= stage.width);
  assert.ok(overflow.y + overflow.height <= stage.height);

  const empty = StageFloat.panelChromeFlags({ description: "  ", visible: true }, { canEdit: false });
  assert.equal(empty.showTip, false);
  assert.equal(empty.showToolbar, false);
  assert.equal(empty.showResize, false);
  assert.equal(empty.canDrag, false);
  const filled = StageFloat.panelChromeFlags(
    { description: "メモ", visible: false },
    { canEdit: true, selected: true }
  );
  assert.equal(filled.showTip, true);
  assert.equal(filled.tipText, "メモ");
  assert.equal(filled.showToolbar, true);
  assert.equal(filled.showHiddenMark, true);
  assert.equal(filled.dimmed, true);
  assert.equal(StageFloat.panelZOrderToBack([{ z_order: 1 }, { z_order: 4 }]), 0);
});

test("編集はタイトルと説明文だけを PATCH する。101字と501字は切り詰めずに 400", async () => {
  const h = createHarness();
  const created = await addPanel(h, {
    objectId: uuid(20),
    title: "古い題",
    description: "古い説明"
  });
  const imageKey = h.state.panels[0].image_key;
  const saved = await SRA.updatePanel(h.sb, { R2_PUBLIC_URL: R2 }, h.tables, {
    playerId: GM,
    roomId: ROOM_ID,
    panelId: created.panel.id,
    patch: { title: "新しい題", description: "あ".repeat(500) },
    r2PublicUrl: R2
  });
  assert.equal(saved.error, undefined);
  assert.equal(saved.panel.title, "新しい題");
  assert.equal(saved.panel.description.length, 500);
  assert.equal(h.state.panels[0].image_key, imageKey);
  assert.equal(h.state.panels[0].x_pct, 35);
  assert.equal(h.state.panels[0].y_pct, 35);
  assert.equal(h.state.panels[0].width_pct, 30);

  const longTitle = await SRA.updatePanel(h.sb, { R2_PUBLIC_URL: R2 }, h.tables, {
    playerId: GM,
    roomId: ROOM_ID,
    panelId: created.panel.id,
    patch: { title: "あ".repeat(101) }
  });
  assert.equal(longTitle.error.status, 400);
  assert.equal(longTitle.error.message, "Title too long");
  assert.equal(h.state.panels[0].title, "新しい題");

  const longDesc = await SRA.updatePanel(h.sb, { R2_PUBLIC_URL: R2 }, h.tables, {
    playerId: GM,
    roomId: ROOM_ID,
    panelId: created.panel.id,
    patch: { description: "あ".repeat(501) }
  });
  assert.equal(longDesc.error.status, 400);
  assert.equal(longDesc.error.message, "Description too long");
  assert.equal(h.state.panels[0].description.length, 500);

  const plEdit = await SRA.updatePanel(h.sb, { R2_PUBLIC_URL: R2 }, h.tables, {
    playerId: PL,
    roomId: ROOM_ID,
    panelId: created.panel.id,
    patch: { title: "PLの題" }
  });
  assert.equal(plEdit.error.status, 403);
  assert.equal(h.state.panels[0].title, "新しい題");
});

test("配線: 専用アップロード、チャットドラッグは維持、モバイルでもパネルは移動できる", () => {
  assert.match(workerSource, /\/api\/session-panels/);
  assert.match(workerSource, /sessionRoomPanels:\s*"session_room_panels"/);
  assert.match(workerSource, /createPanel/);
  const handlerStart = workerSource.indexOf('url.pathname === "/api/session-panels"');
  const handlerSlice = workerSource.slice(handlerStart, handlerStart + 1800);
  const authIdx = handlerSlice.indexOf("createPanel");
  const fileIdx = handlerSlice.indexOf("formData.get(\"file\")");
  assert.ok(handlerStart > 0 && fileIdx > 0 && authIdx > fileIdx);

  assert.match(utilsSource, /uploadSessionPanelImage/);
  assert.match(utilsSource, /session-panels/);
  assert.doesNotMatch(utilsSource, /uploadSessionPanelImage[\s\S]{0,400}uploadImageAsWebp/);

  assert.match(apiClient, /onPanel/);
  assert.match(apiClient, /session_room_panels/);
  assert.match(roomSource, /isEnabled:\s*\(\)\s*=>\s*!isMobile\(\)/);
  assert.match(roomSource, /isEnabled:\s*\(\)\s*=>\s*canEditPanels\(\)/);
  assert.match(roomSource, /bindStageFloatDrag/);
  assert.match(roomSource, /bindStageFloatResize/);
  assert.match(roomSource, /data-panel-front/);
  assert.match(roomSource, /data-panel-back/);
  assert.match(roomSource, /data-panel-toggle/);
  assert.match(roomSource, /data-panel-enlarge/);
  assert.match(roomSource, /data-panel-edit/);
  assert.match(roomSource, /data-panel-delete/);
  assert.match(roomSource, /patchPanel\(state\.roomId, state\.panelEditId, \{ title, description \}\)/);
  const textCheck = roomSource.slice(
    roomSource.indexOf("function panelTextTooLong"),
    roomSource.indexOf("function openPanelCompose")
  );
  assert.match(textCheck, /length > 100/);
  assert.match(textCheck, /length > 500/);
  assert.equal(textCheck.includes(".slice("), false);
  assert.match(html, /id="sr-panel-compose-heading"/);
  assert.match(html, /id="sr-panel-file-wrap"/);
  assert.match(roomSource, /showTip/);
  assert.match(roomSource, /session-room-panel-tip/);
  assert.match(html, /id="sr-panels"/);
  assert.match(html, /id="sr-panel-add"/);
  assert.match(html, /id="sr-panel-viewer-description"/);
  assert.match(html, /id="sr-panel-description"/);
  assert.match(css, /#3182ce/);
  assert.match(css, /@media \(max-width: 767px\) \{[\s\S]*\.session-room-panels \{[\s\S]*z-index:\s*26/);
  assert.match(css, /@media \(max-width: 767px\) \{[\s\S]*\.session-room-panel-resize \{[\s\S]*width:\s*44px/);
  assert.match(css, /flex-wrap:\s*nowrap/);
  assert.match(roomSource, /is-chrome-below/);
  assert.match(css, /@media \(hover: hover\) and \(pointer: fine\)/);

  const createStart = readFileSync(join(root, "worker", "session-room-api.cjs"), "utf8");
  const createSlice = createStart.slice(
    createStart.indexOf("async function createPanel"),
    createStart.indexOf("async function updatePanel")
  );
  assert.equal(createSlice.includes("board_image_id"), false);
  assert.match(createSlice, /edit_panels/);
  assert.match(createSlice, /buildPanelImageKey/);

  assert.match(sqlDoc, /CREATE TABLE IF NOT EXISTS public\.session_room_panels/);
  assert.match(sqlDoc, /ADD COLUMN IF NOT EXISTS description text/);
  assert.match(sqlDoc, /ADD COLUMN IF NOT EXISTS visible boolean/);
  assert.match(sqlDoc, /DROP POLICY IF EXISTS fctzs_session_room_panels_select/);
  assert.match(sqlDoc, /visible IS TRUE/);
  assert.match(sqlDoc, /is_session_room_gm/);
  assert.match(sqlDoc, /未適用/);
  assert.match(sqlDoc, /panels\/<room_id>\/<uuid>/);
});
