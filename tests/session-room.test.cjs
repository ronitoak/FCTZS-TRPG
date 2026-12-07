/**
 * Issue #7: Room / Scene / Message の権限・秘匿分離ロジックを固定する。
 * 外部 API や実 DB には接続しない。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const SR = require("../worker/session-room.cjs");

const root = join(__dirname, "..");
const workerSource = readFileSync(join(root, "worker", "index.js"), "utf8");
const sqlDoc = readFileSync(join(root, "docs", "sql", "session-room-2026-12.sql.md"), "utf8");

test("参加者判定: GM と run_players のみ。観戦者は不可", () => {
  const run = { id: "r1", gm_id: "p-gm" };
  assert.equal(SR.isParticipantOfRun(run, "p-gm", ["p-pl"]), true);
  assert.equal(SR.isParticipantOfRun(run, "p-pl", ["p-pl"]), true);
  assert.equal(SR.isParticipantOfRun(run, "p-viewer", ["p-pl"]), false);
  assert.equal(SR.isGmOfRun(run, "p-gm"), true);
  assert.equal(SR.isGmOfRun(run, "p-pl"), false);
});

test("閉室・卓 done では書込不可", () => {
  assert.equal(SR.isRoomWritable({ state: "open" }, { status: "active" }), true);
  assert.equal(SR.isRoomWritable({ state: "closed" }, { status: "active" }), false);
  assert.equal(SR.isRoomWritable({ state: "open" }, { status: "done" }), false);
  assert.equal(SR.desiredRoomStateForRun({ status: "done" }), "closed");
  assert.equal(SR.desiredRoomStateForRun({ status: "planning" }), "open");
});

test("PL のシーン一覧に他背景キーを含めない", () => {
  const scenes = [
    { id: "s1", name: "本編", background_r2_key: "scenes/r/s1/a.webp" },
    { id: "s2", name: "書斎", background_r2_key: "scenes/r/s2/b.webp" }
  ];
  const forGm = SR.filterScenesForViewer(scenes, "s1", true);
  assert.equal(forGm.length, 2);
  assert.ok(forGm.some((s) => s.background_r2_key && s.background_r2_key.includes("s2")));

  const forPl = SR.filterScenesForViewer(scenes, "s1", false);
  assert.equal(forPl.length, 1);
  assert.equal(forPl[0].id, "s1");
  assert.equal(forPl[0].background_r2_key, "scenes/r/s1/a.webp");
});

test("秘匿結果は非 GM のメッセージ表現に数字が出ない", () => {
  const secretMsg = {
    id: "m1",
    room_id: "room",
    seq: 3,
    kind: "dice_secret",
    is_secret: true,
    dice_command: "CC<=60 【目星】",
    dice_result: null,
    speaker_name: "探索者",
    body: null
  };
  const gmView = SR.presentMessageForViewer(secretMsg, "1d100<=60 ＞ 23 ＞ 成功", true);
  assert.equal(gmView.dice_result, "1d100<=60 ＞ 23 ＞ 成功");
  assert.equal(gmView.is_secret, true);

  const plView = SR.presentMessageForViewer(secretMsg, "1d100<=60 ＞ 23 ＞ 成功", false);
  assert.equal(plView.dice_result, null);
  assert.equal(plView.dice_command, "CC<=60 【目星】");
  assert.equal(plView.is_secret, true);

  const leaks = SR.findSecretLeaksInPayload({ messages: [plView] });
  assert.deepEqual(leaks, []);
});

test("公開ダイスは参加者全員に結果が見える", () => {
  const publicMsg = {
    id: "m2",
    kind: "dice_public",
    is_secret: false,
    dice_command: "1d6",
    dice_result: "1d6 ＞ 4"
  };
  const view = SR.presentMessageForViewer(publicMsg, null, false);
  assert.equal(view.dice_result, "1d6 ＞ 4");
});

test("presentMessagesForViewer は secrets Map を GM にだけ結合する", () => {
  const messages = [
    { id: "a", kind: "speech", is_secret: false, body: "こんにちは", seq: 1 },
    { id: "b", kind: "dice_secret", is_secret: true, dice_command: "CC<=50", seq: 2 }
  ];
  const secrets = new Map([["b", "成功 12"]]);
  const forPl = SR.presentMessagesForViewer(messages, secrets, false);
  assert.equal(forPl[1].dice_result, null);
  assert.deepEqual(SR.findSecretLeaksInPayload(forPl), []);

  const forGm = SR.presentMessagesForViewer(messages, secrets, true);
  assert.equal(forGm[1].dice_result, "成功 12");
});

test("部屋内ステータスはラベル可変リストに正規化できる", () => {
  const list = SR.statusListFromCharacterRows([
    { kind: "param", label: "STR", value: 50, sort_order: 0 },
    { kind: "status", label: "HP", value: 10, max_value: 12, sort_order: 1 },
    { kind: "status", label: "  ", value: 1, max_value: 1, sort_order: 0 }
  ]);
  assert.deepEqual(list, [{ label: "HP", value: 10, max: 12 }]);
  assert.deepEqual(
    SR.normalizeStatusList([{ label: "気力", value: "3", max: "5" }, { label: "", value: 1 }]),
    [{ label: "気力", value: 3, max: 5 }]
  );
});

test("シーン切替システム文と初期シーン名", () => {
  assert.equal(SR.DEFAULT_SCENE_NAME, "本編");
  assert.equal(SR.buildSystemSceneSwitchBody("書斎"), "場面を書斎に切り替えました");
  assert.equal(SR.assertSceneName("").ok, false);
  assert.equal(SR.assertSpeechPayload(" hi ").ok, true);
});

test("Worker はセッションルーム API ルートを公開する", () => {
  [
    "/api/session_rooms/open",
    "/api/session_rooms/switch_scene",
    "/api/session_rooms",
    "/api/session_scenes",
    "/api/session_messages",
    "/api/session_room_character_states",
    "sessionRooms:",
    "sessionMessageSecrets:"
  ].forEach((token) => {
    assert.ok(workerSource.includes(token), `欠けています: ${token}`);
  });
  assert.match(workerSource, /SessionRoomApi\.requireRoomParticipant/);
  assert.match(workerSource, /SessionRoom\.isRoomWritable/);
  assert.match(workerSource, /session_message_secrets/);
});

test("SQL 文書に RLS・秘匿分離・Realtime 方針がある", () => {
  assert.match(sqlDoc, /session_rooms/);
  assert.match(sqlDoc, /session_scenes/);
  assert.match(sqlDoc, /session_messages/);
  assert.match(sqlDoc, /session_message_secrets/);
  assert.match(sqlDoc, /session_room_character_states/);
  assert.match(sqlDoc, /fctzs_is_run_participant/);
  assert.match(sqlDoc, /fctzs_is_run_gm/);
  assert.match(sqlDoc, /fctzs_session_message_secrets_gm_select/);
  assert.match(sqlDoc, /supabase_realtime/);
  assert.match(sqlDoc, /追加しない[\s\S]*session_message_secrets/);
  assert.match(sqlDoc, /dice_secret.*dice_result IS NULL/s);
});
