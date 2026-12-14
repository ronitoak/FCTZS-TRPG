/**
 * Issue #92: Realtime ペイロードの形と、RLS で PL に届かないものの前提。
 * 外部 API や実 DB には接続しない。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const SR = require("../worker/session-room.cjs");
const SessionRoomApi = require("../worker/session-room-api.cjs");
const RT = require("../js/session-realtime.js");

const root = join(__dirname, "..");
const sqlDoc = readFileSync(join(root, "docs", "sql", "session-realtime-delivery-2026-12.sql.md"), "utf8");
const workerSource = readFileSync(join(root, "worker", "index.js"), "utf8");
const apiSource = readFileSync(join(root, "worker", "session-room-api.cjs"), "utf8");
const clientRoom = readFileSync(join(root, "js", "session-room.js"), "utf8");
const clientApi = readFileSync(join(root, "js", "session-room-api.js"), "utf8");

const R2 = "https://pub-example.r2.dev";
const SCENE_KEY = "scenes/room-1/scene-1/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png";

function applySql(doc) {
  const start = doc.indexOf("## 適用\n");
  const end = doc.indexOf("## 適用後確認");
  assert.ok(start > 0 && end > start);
  return doc.slice(start, end);
}

function messageSb() {
  const calls = [];
  const sb = async (_env, path, opts = {}) => {
    calls.push({ path, method: opts.method || "GET", body: opts.body });
    if (String(opts.method) === "POST" && path.includes("session_messages")) {
      const row = Array.isArray(opts.body) ? opts.body[0] : opts.body;
      return { res: { ok: true, status: 201 }, text: JSON.stringify([{ id: "m-1", seq: 4, ...row }]) };
    }
    return { res: { ok: true, status: 200 }, text: "[]" };
  };
  return { sb, calls };
}

test("SQL: 適用前確認・適用・適用後確認・ロールバックがある", () => {
  assert.match(sqlDoc, /## 適用前確認/);
  assert.match(sqlDoc, /## 適用/);
  assert.match(sqlDoc, /## 適用後確認/);
  assert.match(sqlDoc, /## ロールバック/);
  assert.match(sqlDoc, /未適用/);
  assert.match(sqlDoc, /SQL Editor/);
});

test("SQL: 画像キーと client_nonce、シーン SELECT は GM のみ、secrets は publication に足さない", () => {
  const apply = applySql(sqlDoc);
  assert.match(apply, /ADD COLUMN IF NOT EXISTS current_scene_image_key text NULL/);
  assert.match(apply, /ADD COLUMN IF NOT EXISTS client_nonce text NULL/);
  assert.match(apply, /current_scene_image_key = v_scene\.image_key/);
  assert.match(apply, /current_scene_image_key = CASE WHEN v_has_next THEN v_next\.image_key ELSE NULL END/);
  assert.match(apply, /trg_sync_session_room_scene_image_key/);
  assert.match(apply, /CREATE POLICY fctzs_session_scenes_select_gm/);
  assert.match(apply, /USING \(public\.is_session_room_gm\(room_id\)\)/);
  assert.doesNotMatch(apply, /is_session_room_participant\(room_id\)/);
  assert.match(apply, /ADD TABLE public\.session_room_panels/);
  assert.doesNotMatch(apply, /ADD TABLE public\.session_message_secrets/);
  assert.doesNotMatch(apply, /ADD TABLE public\.session_message_documents/);
  assert.match(sqlDoc, /secrets \/ documents は 0 行/);
});

test("client_nonce は文字列と長さだけ。権限には使わない", () => {
  assert.equal(SR.CLIENT_NONCE_MAX, 128);
  assert.equal(RT.CLIENT_NONCE_MAX, 128);
  assert.deepEqual(SR.normalizeClientNonce(null), { ok: true, clientNonce: null });
  assert.deepEqual(SR.normalizeClientNonce(""), { ok: true, clientNonce: null });
  assert.equal(SR.normalizeClientNonce("nonce-1").clientNonce, "nonce-1");
  assert.equal(SR.normalizeClientNonce(12).ok, false);
  assert.equal(SR.normalizeClientNonce("x".repeat(129)).ok, false);
  assert.match(workerSource, /normalizeClientNonce\(body\?\.client_nonce\)/);
  assert.match(workerSource, /権限判定には使わない|client_nonce/);
});

test("POST chat は client_nonce をそのまま保存し、不正なら行を作らない", async () => {
  const { sb, calls } = messageSb();
  const posted = await SessionRoomApi.postChatMessage(sb, {}, {
    sessionMessages: "session_messages",
    sessionMessageSecrets: "session_message_secrets"
  }, {
    room: { id: "room-1", status: "open" },
    run: { id: "run-1", gm_id: "p-gm", status: "active" },
    role: "pl",
    playerId: "p-pl",
    body: "こんにちは",
    participantIds: ["p-gm", "p-pl"],
    clientNonce: "nonce-1"
  });
  assert.equal(posted.error, undefined);
  assert.equal(posted.message.client_nonce, "nonce-1");
  const row = calls.find((call) => call.method === "POST")?.body?.[0];
  assert.equal(row.client_nonce, "nonce-1");
  assert.equal(row.body, "こんにちは");

  const rejectedCalls = [];
  const rejectSb = async (_env, path, opts = {}) => {
    rejectedCalls.push(path);
    return { res: { ok: true, status: 201 }, text: "[]" };
  };
  const rejected = await SessionRoomApi.postChatMessage(rejectSb, {}, {
    sessionMessages: "session_messages"
  }, {
    room: { id: "room-1", status: "open" },
    run: { id: "run-1", gm_id: "p-gm", status: "active" },
    role: "pl",
    playerId: "p-pl",
    body: "こんにちは",
    participantIds: ["p-pl"],
    clientNonce: 99
  });
  assert.equal(rejected.error.status, 400);
  assert.equal(rejectedCalls.length, 0);
});

test("message_id は既存の取得 API でその1件だけを取る", async () => {
  const calls = [];
  const sb = async (_env, path) => {
    calls.push(path);
    return { res: { ok: true, status: 200 }, text: "[]" };
  };
  await SessionRoomApi.fetchMessages(sb, {}, { sessionMessages: "session_messages" }, "room-1", {
    messageId: "msg-9",
    latest: false,
    limit: 1,
    includeSystem: false
  });
  assert.match(calls[0], /id=eq\.msg-9/);
  assert.match(calls[0], /limit=1/);
  assert.match(workerSource, /message_id/);
  assert.match(clientApi, /function fetchMessage/);
});

test("公開ペイロードに秘匿本文・秘匿結果・system を載せない", () => {
  const secretChat = RT.projectRealtimeMessage({
    id: "m-secret",
    kind: "secret_chat",
    body: "漏れてはいけない",
    dice_result: { total: 1 },
    seq: 2,
    speaker_label: "探索者",
    client_nonce: "n1"
  });
  assert.equal(Object.prototype.hasOwnProperty.call(secretChat, "body"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(secretChat, "dice_result"), false);
  assert.equal(secretChat.client_nonce, "n1");
  assert.deepEqual(SR.findSecretLeaksInPayload({ messages: [secretChat] }), []);

  const secretDice = RT.projectRealtimeMessage({
    id: "m-dice",
    kind: "secret_dice",
    body: "x",
    dice_result: { total: 23 },
    dice_command: "1d100",
    seq: 3
  });
  assert.equal(Object.prototype.hasOwnProperty.call(secretDice, "body"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(secretDice, "dice_result"), false);
  assert.equal(secretDice.dice_command, "1d100");
  assert.deepEqual(SR.findSecretLeaksInPayload({ messages: [secretDice] }), []);

  assert.equal(RT.projectRealtimeMessage({ id: "sys", kind: "system", body: "場面を切り替えた", seq: 4 }), null);

  const chat = RT.projectRealtimeMessage({ id: "c", kind: "chat", body: "公開", seq: 5 });
  assert.equal(chat.body, "公開");
});

test("PL のシーンは 0 行。背景は rooms の image_key だけで、シーン名は付かない", () => {
  assert.deepEqual(RT.scenesDeliveredToPl([
    { id: "s1", name: "本編" },
    { id: "s2", name: "書斎" }
  ]), []);
  const scene = RT.currentSceneFromRoom({
    current_scene_id: "s2",
    current_scene_image_key: SCENE_KEY
  }, {
    isGm: false,
    scenes: [{ id: "s2", name: "書斎", image_key: SCENE_KEY }],
    r2PublicUrl: R2
  });
  assert.equal(scene.id, "s2");
  assert.equal(Object.prototype.hasOwnProperty.call(scene, "name"), false);
  assert.equal(scene.image_url, SR.sceneImageUrlFromKey(SCENE_KEY, R2));
  assert.equal(RT.currentSceneFromRoom({
    current_scene_id: null,
    current_scene_image_key: null
  }), null);

  const gm = RT.currentSceneFromRoom({
    current_scene_id: "s2",
    current_scene_image_key: SCENE_KEY
  }, {
    isGm: true,
    scenes: [{ id: "s2", name: "書斎" }],
    r2PublicUrl: R2
  });
  assert.equal(gm.name, "書斎");
});

test("PL のパネルは visible だけ。非表示は行ごと落とす。座標はクランプしない", () => {
  const hidden = {
    id: "p1",
    visible: false,
    title: "秘密",
    image_key: "panels/room/p.png",
    x_pct: 120,
    y_pct: -4,
    width_pct: 80
  };
  assert.deepEqual(RT.panelsDeliveredToPl([hidden, { id: "p2", visible: true }]).map((row) => row.id), ["p2"]);
  const pl = RT.applyPanelChange([{ id: "p1", visible: true, image_url: "old" }], {
    event: "UPDATE",
    row: hidden
  }, { isGm: false, r2PublicUrl: R2 });
  assert.equal(pl.length, 0);
  const gm = RT.applyPanelChange([], { event: "INSERT", row: hidden }, { isGm: true, r2PublicUrl: R2 });
  assert.equal(gm.length, 1);
  assert.equal(gm[0].x_pct, 120);
  assert.equal(gm[0].y_pct, -4);
  assert.equal(gm[0].visible, false);
});

test("参加者の messages から system を除く。ステータスは値をクランプしない", () => {
  const visible = RT.messagesDeliveredToParticipant([
    { id: "a", kind: "chat" },
    { id: "b", kind: "system" },
    { id: "c", kind: "secret_dice" }
  ]);
  assert.deepEqual(visible.map((row) => row.id), ["a", "c"]);
  const statuses = RT.applyStatusRow([], {
    id: "st",
    label: "HP",
    value: 999,
    max_value: 10
  });
  assert.equal(statuses[0].value, 999);
  assert.equal(statuses[0].max_value, 10);
});

test("サーバー行で確定したら optimistic_pending を残さない", () => {
  const pending = {
    id: "local:x",
    client_nonce: "n",
    kind: "chat",
    body: "a",
    optimistic_pending: true,
    seq: 1
  };
  const merged = RT.mergeMessages([pending], [{
    id: "real",
    client_nonce: "n",
    kind: "chat",
    body: "a",
    seq: 2
  }]);
  assert.equal(merged[0].id, "real");
  assert.equal(merged[0].optimistic_pending, undefined);
});

test("client_nonce が同じ楽観行はサーバー行に置き換わり、二重にならない", () => {
  const pending = [{
    id: "local-1",
    client_nonce: "nonce-1",
    kind: "chat",
    body: "こんにちは",
    seq: 0
  }];
  const server = RT.projectRealtimeMessage({
    id: "srv-1",
    client_nonce: "nonce-1",
    kind: "chat",
    body: "こんにちは",
    seq: 8,
    room_id: "room-1"
  });
  const merged = RT.mergeMessages(pending, [server]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, "srv-1");
  assert.equal(merged[0].seq, 8);
  assert.equal(merged[0].body, "こんにちは");

  const again = RT.mergeMessages(merged, [server]);
  assert.equal(again.length, 1);
});

test("秘匿の公開行は、後から届いた本文・結果を消さない", () => {
  const revealed = {
    id: "m",
    kind: "secret_chat",
    body: "見えてよい",
    seq: 3,
    client_nonce: "n"
  };
  const projected = RT.projectRealtimeMessage({
    id: "m",
    kind: "secret_chat",
    body: "見えてよい",
    seq: 3,
    client_nonce: "n"
  });
  const merged = RT.mergeMessages([revealed], [projected]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].body, "見えてよい");
});

test("seq の飛びは欠けた範囲の after_seq を返す。連続と初期は返さない", () => {
  assert.deepEqual(RT.gapBeforeInsert(5, 8), { afterSeq: 5 });
  assert.equal(RT.gapBeforeInsert(5, 6), null);
  assert.equal(RT.gapBeforeInsert(0, 4), null);
  const plan = RT.planMessageInsert({
    id: "m",
    kind: "secret_dice",
    seq: 9,
    dice_command: "1d6"
  }, 7);
  assert.equal(plan.fetchSecret, true);
  assert.deepEqual(plan.gap, { afterSeq: 7 });
  const chat = RT.planMessageInsert({ id: "c", kind: "chat", body: "a", seq: 8 }, 7);
  assert.equal(chat.fetchSecret, false);
  assert.equal(chat.gap, null);
});

test("BGM/SE とスポットと画像 URL は現行 API と同じ形", () => {
  const room = {
    bgm_track_id: "t1",
    bgm_playing: true,
    bgm_started_at: "2026-12-14T00:00:00.000Z",
    bgm_base_position_sec: 2,
    se_event_id: "evt-1",
    se_track_id: "t2",
    se_event_at: "2026-12-14T00:00:01.000Z",
    spotlight_id: "spot-1",
    spotlight_image_key: "spotlight/room-1/dddddddd-dddd-4ddd-8ddd-dddddddddddd.png",
    spotlight_title: "地図"
  };
  const tracks = [
    { id: "t1", kind: "bgm", title: "曲", audio_key: "audio/room-1/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee.mp3" },
    { id: "t2", kind: "se", title: "音", audio_key: "audio/room-1/ffffffff-ffff-4fff-8fff-ffffffffffff.ogg" }
  ];
  const presented = SR.presentRoomAudio(room, tracks, R2);
  const playback = RT.playbackFromRoom(room, [
    ...presented.bgm_tracks,
    ...presented.se_tracks
  ]);
  assert.deepEqual(playback.bgm, presented.bgm);
  assert.deepEqual(playback.se_event, presented.se_event);
  assert.deepEqual(RT.spotlightFromRoom(room, R2), SR.presentSpotlight(room, R2));
  assert.equal(RT.sceneImageUrlFromKey(SCENE_KEY, R2), SR.sceneImageUrlFromKey(SCENE_KEY, R2));
  const panelKey = "panels/room-1/11111111-1111-4111-8111-111111111111.png";
  assert.equal(RT.panelImageUrlFromKey(panelKey, R2), SR.panelImageUrlFromKey(panelKey, R2));
  const boardKey = "board/room-1/22222222-2222-4222-8222-222222222222.webp";
  assert.equal(RT.roomImageUrlFromKey(boardKey, R2), SR.roomImageUrlFromKey(boardKey, R2));
});

test("購読ハンドラは部屋の再取得をせず、再接続のときだけ全体を取り直す", () => {
  const start = clientRoom.slice(
    clientRoom.indexOf("function startRealtime"),
    clientRoom.indexOf("function paintScenesModal")
  );
  assert.doesNotMatch(start, /reloadSnapshot|pullNewMessages|refreshAudio|refreshPanels|refreshBoard|getRoom\(/);
  assert.match(start, /applyRoomPayload/);
  assert.match(start, /resyncFromApi/);
  assert.match(clientRoom, /realtimeNeedsResync/);
  assert.match(clientRoom, /fetchMessage/);
  assert.doesNotMatch(clientRoom, /switchScene\([\s\S]{0,240}reloadSnapshot/);
  assert.doesNotMatch(clientApi, /session_message_secrets/);
  assert.doesNotMatch(clientApi, /session_message_documents/);
  assert.match(apiSource, /current_scene_image_key/);
});
