/**
 * Issue #7 / #19: Room / Scene / Message の権限・命名・秘匿分離を決定版定義に固定する。
 * 外部 API や実 DB には接続しない。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const SR = require("../worker/session-room.cjs");
const CSP = require("../js/character_status_params.js");

const root = join(__dirname, "..");
const workerSource = readFileSync(join(root, "worker", "index.js"), "utf8");
const sqlDoc = readFileSync(join(root, "docs", "sql", "session-room-2026-12.sql.md"), "utf8");

test("getRoomRole / capability: GM・PL のみ。観戦者なし", () => {
  const run = { id: "r1", gm_id: "p-gm" };
  assert.equal(SR.getRoomRole(run, "p-gm", ["p-pl"]), "gm");
  assert.equal(SR.getRoomRole(run, "p-pl", ["p-pl"]), "pl");
  assert.equal(SR.getRoomRole(run, "p-viewer", ["p-pl"]), null);
  assert.equal(SR.roleCan("gm", "switch_scene"), true);
  assert.equal(SR.roleCan("pl", "switch_scene"), false);
  assert.equal(SR.roleCan("pl", "post_chat"), true);
  assert.equal(SR.roleCan("pl", "post_secret_dice"), false);
  assert.equal(SR.roleCan("gm", "close_room"), true);
  assert.equal(SR.roleCan(null, "read_room"), false);
  assert.equal(SR.isParticipantOfRun(run, "p-pl", ["p-pl"]), true);
  assert.equal(SR.isGmOfRun(run, "p-gm"), true);
});

test("閉室・卓 done では書込不可。closed は終端（再オープン用 desired は持たない）", () => {
  assert.equal(SR.isRoomWritable({ status: "open" }, { status: "active" }), true);
  assert.equal(SR.isRoomWritable({ status: "closed" }, { status: "active" }), false);
  assert.equal(SR.isRoomWritable({ status: "open" }, { status: "done" }), false);
  assert.equal(Object.prototype.hasOwnProperty.call(SR, "desiredRoomStateForRun"), false);
});

test("PL のシーン一覧に他シーンの image_key を含めない", () => {
  const scenes = [
    { id: "s1", name: "本編", image_key: "scenes/r/s1/a.webp" },
    { id: "s2", name: "書斎", image_key: "scenes/r/s2/b.webp" }
  ];
  const forGm = SR.filterScenesForViewer(scenes, "s1", true);
  assert.equal(forGm.length, 2);
  assert.ok(forGm.some((s) => s.image_key && s.image_key.includes("s2")));

  const forPl = SR.filterScenesForViewer(scenes, "s1", false);
  assert.equal(forPl.length, 1);
  assert.equal(forPl[0].id, "s1");
  assert.equal(forPl[0].image_key, "scenes/r/s1/a.webp");
  assert.equal(Object.prototype.hasOwnProperty.call(forPl[0], "name"), false);
});

test("fetchMessages 契約: latest / before_seq / after_seq を Worker が公開する", () => {
  assert.match(workerSource, /before_seq/);
  assert.match(workerSource, /latestFlag|latest =/);
  assert.match(workerSource, /after_seq and before_seq are mutually exclusive/);
});

test("秘匿結果は非 GM のメッセージ表現にキーごと出ない", () => {
  const secretMsg = {
    id: "m1",
    room_id: "room",
    seq: 3,
    kind: "secret_dice",
    dice_command: "CC<=60 【目星】",
    dice_result: null,
    speaker_label: "探索者",
    body: null
  };
  const gmView = SR.presentMessageForViewer(secretMsg, { total: 23, label: "成功" }, true);
  assert.deepEqual(gmView.dice_result, { total: 23, label: "成功" });

  const plView = SR.presentMessageForViewer(secretMsg, { total: 23, label: "成功" }, false);
  assert.equal(Object.prototype.hasOwnProperty.call(plView, "dice_result"), false);
  assert.equal(plView.dice_command, "CC<=60 【目星】");

  const leaks = SR.findSecretLeaksInPayload({ messages: [plView] });
  assert.deepEqual(leaks, []);
});

test("公開ダイスは参加者全員に結果が見える", () => {
  const publicMsg = {
    id: "m2",
    kind: "dice",
    dice_command: "1d6",
    dice_result: { total: 4 }
  };
  const view = SR.presentMessageForViewer(publicMsg, null, false);
  assert.deepEqual(view.dice_result, { total: 4 });
});

test("document は title のみマージし body は載せない", () => {
  const docMsg = {
    id: "d1",
    kind: "document",
    body: null,
    sender_player_id: "p1"
  };
  const view = SR.presentMessageForViewer(docMsg, null, false, "調査メモ");
  assert.equal(view.title, "調査メモ");
  assert.equal(view.body, null);
});

test("presentMessagesForViewer は secrets Map を GM にだけ結合する", () => {
  const messages = [
    { id: "a", kind: "chat", body: "こんにちは", seq: 1 },
    { id: "b", kind: "secret_dice", dice_command: "CC<=50", seq: 2 }
  ];
  const secrets = new Map([["b", { label: "成功", total: 12 }]]);
  const forPl = SR.presentMessagesForViewer(messages, secrets, false);
  assert.equal(Object.prototype.hasOwnProperty.call(forPl[1], "dice_result"), false);
  assert.deepEqual(SR.findSecretLeaksInPayload(forPl), []);

  const forGm = SR.presentMessagesForViewer(messages, secrets, true);
  assert.deepEqual(forGm[1].dice_result, { label: "成功", total: 12 });
});

test("発言上限は 2000 字。資料は title100 / body20000", () => {
  assert.equal(SR.assertChatPayload(" hi ").ok, true);
  assert.equal(SR.assertChatPayload("あ".repeat(2000)).ok, true);
  assert.equal(SR.assertChatPayload("あ".repeat(2001)).ok, false);
  assert.equal(SR.assertDocumentPayload("題", "本文").ok, true);
  assert.equal(SR.assertDocumentPayload("あ".repeat(101), "本文").ok, false);
  assert.equal(SR.assertDocumentPayload("題", "あ".repeat(20001)).ok, false);
});

test("include_system は closed のときだけ true", () => {
  assert.equal(SR.shouldIncludeSystemMessages({ status: "open" }, true), false);
  assert.equal(SR.shouldIncludeSystemMessages({ status: "closed" }, true), true);
  assert.equal(SR.shouldIncludeSystemMessages({ status: "closed" }, false), false);
  const mixed = [
    { kind: "chat", seq: 1 },
    { kind: "system", seq: 2 },
    { kind: "document", seq: 3 }
  ];
  assert.deepEqual(
    SR.filterMessagesForFetch(mixed, false).map((m) => m.kind),
    ["chat", "document"]
  );
});

test("ステータス行正規化と CSP フォールバック共用", () => {
  const fromParams = SR.statusRowsFromCharacterParams([
    { kind: "param", label: "STR", value: 50, sort_order: 0 },
    { kind: "status", label: "HP", value: 10, max_value: 12, sort_order: 1 },
    { kind: "status", label: "  ", value: 1, max_value: 1, sort_order: 0 }
  ]);
  assert.deepEqual(fromParams, [{ label: "HP", value: 10, max_value: 12, sort_order: 1 }]);

  const lists = CSP.deriveLegacyLists({
    system: "CoC6",
    abilities: { STR: 50, CON: 50, POW: 50, DEX: 50, APP: 50, SIZ: 50, INT: 50, EDU: 50 }
  });
  const legacyRows = SR.statusRowsFromLegacyLists(lists);
  assert.ok(legacyRows.some((row) => row.label === "HP"));
  assert.ok(legacyRows.every((row) => Number.isFinite(row.value)));
});

test("シーン切替システム文と初期シーン名・kind 命名", () => {
  assert.equal(SR.DEFAULT_SCENE_NAME, "本編");
  assert.equal(SR.buildSystemSceneSwitchBody("書斎"), "場面を書斎に切り替えました");
  assert.deepEqual(SR.MESSAGE_KINDS, ["chat", "dice", "secret_dice", "system", "document"]);
  assert.deepEqual(SR.ROOM_STATUSES, ["open", "closed"]);
  assert.equal(SR.assertSceneName("").ok, false);
});

test("Worker は決定版のセッションルーム API ルートを公開する", () => {
  [
    "/api/session-rooms/ensure",
    "/api/session-rooms/close",
    "/api/session-rooms/switch-scene",
    "/api/session-rooms",
    "/api/session-scenes",
    "/api/session-scenes/image",
    "/api/session-messages",
    "/api/session-dice-rolls",
    "/api/session-message-documents",
    "/api/session-room-statuses",
    "sessionRooms:",
    "sessionMessageSecrets:",
    "sessionMessageDocuments:",
    "sessionRoomStatuses:"
  ].forEach((token) => {
    assert.ok(workerSource.includes(token), `欠けています: ${token}`);
  });
  assert.match(workerSource, /replaceSceneImage|clearSceneImage/);
  assert.match(workerSource, /SessionRoomApi\.requireRoomAccess/);
  assert.match(workerSource, /SessionRoom\.roleCan/);
  assert.match(workerSource, /SessionRoom\.getRoomRole|SessionRoomApi\.requireRoomAccess/);
  assert.match(workerSource, /session_message_secrets/);
  assert.match(workerSource, /session_message_documents/);
  assert.match(workerSource, /session_room_statuses/);
  assert.doesNotMatch(workerSource, /\/api\/session_rooms\/open/);
  assert.doesNotMatch(workerSource, /session_room_character_states/);
});

test("SQL 文書に RLS・隠し system・documents・RPC・Realtime 方針がある", () => {
  assert.match(sqlDoc, /session_rooms/);
  assert.match(sqlDoc, /session_scenes/);
  assert.match(sqlDoc, /session_messages/);
  assert.match(sqlDoc, /session_message_secrets/);
  assert.match(sqlDoc, /session_message_documents/);
  assert.match(sqlDoc, /session_room_statuses/);
  assert.match(sqlDoc, /is_session_room_participant/);
  assert.match(sqlDoc, /is_session_room_gm/);
  assert.match(sqlDoc, /kind <> 'system'/);
  assert.match(sqlDoc, /switch_session_scene/);
  assert.match(sqlDoc, /delete_session_scene/);
  assert.match(sqlDoc, /assign_session_message_seq/);
  assert.match(sqlDoc, /supabase_realtime/);
  assert.match(sqlDoc, /追加しない[\s\S]*session_message_secrets/);
  assert.match(sqlDoc, /追加しない[\s\S]*session_message_documents/);
  assert.match(sqlDoc, /secret_dice' OR dice_result IS NULL/);
  assert.match(sqlDoc, /image_key/);
  assert.match(sqlDoc, /last_seq/);
  assert.match(sqlDoc, /\bstatus\b.*open.*closed|CHECK \(status IN/);
});
