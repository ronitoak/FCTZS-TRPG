/**
 * Issue #93: 楽観表示の純関数（client_nonce / local id の突き合わせ）。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const RT = require("../js/session-realtime.js");
const SO = require("../js/session-optimistic.js");
const SessionRoomChat = require("../js/session-room-chat.js");

const clientRoom = readFileSync(join(__dirname, "..", "js", "session-room.js"), "utf8");
const clientChat = readFileSync(join(__dirname, "..", "js", "session-room-chat.js"), "utf8");

test("chat / secret の kind は公開範囲だけで決まる", () => {
  assert.equal(SO.chatKindForVisibility("all"), "chat");
  assert.equal(SO.chatKindForVisibility("gm"), "secret_chat");
  assert.equal(SO.chatKindForVisibility("selected"), "secret_chat");
  assert.equal(SO.diceKindForVisibility("all"), "dice");
  assert.equal(SO.diceKindForVisibility("selected"), "secret_dice");
});

test("pending 発言は client_nonce でサーバー行に置き換わる（応答先行）", () => {
  const pending = SO.buildPendingChat({
    clientNonce: "n-1",
    body: "こんにちは",
    visibility: "all",
    messages: []
  });
  assert.equal(pending.optimistic_pending, true);
  const server = {
    id: "srv",
    client_nonce: "n-1",
    kind: "chat",
    body: "こんにちは",
    seq: 3
  };
  const merged = SO.adoptServerMessage([pending], server, "n-1");
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, "srv");
  assert.equal(merged[0].optimistic_pending, undefined);
});

test("Realtime 先行でも client_nonce で二重にならない", () => {
  const pending = SO.buildPendingChat({
    clientNonce: "n-2",
    body: "テスト",
    visibility: "gm",
    messages: []
  });
  const projected = RT.projectRealtimeMessage({
    id: "srv-2",
    client_nonce: "n-2",
    kind: "secret_chat",
    seq: 5
  });
  const merged = RT.mergeMessages([pending], [projected]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, "srv-2");
  assert.equal(merged[0].optimistic_pending, undefined);
  assert.equal(merged[0].body, "テスト");
});

test("ダイス pending は local id を除いてサーバー行に差し替える", () => {
  const localId = "dice-1";
  const pending = SO.buildPendingDice({
    localId,
    command: "1d6",
    visibility: "all",
    messages: []
  });
  const server = { id: "m-d", kind: "dice", dice_command: "1d6", dice_result: { version: 2, text: "3" }, seq: 2 };
  const merged = SO.adoptDiceMessage([pending], localId, server);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, "m-d");
  assert.equal(merged[0].dice_result.text, "3");
});

test("ステータス楽観 patch は値をクランプしない", () => {
  const list = [{ id: "st", character_id: "c1", label: "HP", value: 5, max_value: 10 }];
  const next = SO.patchStatusValue(list, "c1", "HP", -3);
  assert.equal(next[0].value, -3);
  const over = SO.patchStatusValue(list, "c1", "HP", 999);
  assert.equal(over[0].value, 999);
});

test("シーン削除の楽観は一覧だけ。current は pointer キャプチャ用", () => {
  const scenes = [
    { id: "a", sort_order: 0 },
    { id: "b", sort_order: 1 }
  ];
  const removed = SO.removeSceneById(scenes, "b");
  assert.equal(removed.length, 1);
  const ptr = SO.captureRoomScenePointer({ current_scene_id: "b", current_scene_image_key: "scenes/x.png" });
  assert.equal(ptr.current_scene_id, "b");
  assert.equal(ptr.current_scene_image_key, "scenes/x.png");
});

test("画面側に楽観モジュールと送信中表示がある", () => {
  assert.match(clientRoom, /SessionOptimistic/);
  assert.match(clientRoom, /optimistic_pending/);
  assert.match(clientRoom, /pendingBgmUi/);
  assert.match(clientRoom, /roomClosing/);
  assert.match(clientChat, /session-room-line-pending/);
  assert.match(clientRoom, /textContent = "クローズ中"/);
  assert.match(clientRoom, /送信に失敗した/);
  assert.match(clientRoom, /鳴らせなかった/);
  assert.match(clientRoom, /data-audio-pause/);
  assert.match(clientChat, /送信した/);
  const playback = clientRoom.match(/function syncAudioPlayback\(\) \{[\s\S]*?\n  \}/);
  assert.ok(playback);
  assert.match(playback[0], /roomAudio\(\)/);
  assert.doesNotMatch(playback[0], /pendingBgmUi/);
});

test("ダイスの pending は送信しただけで、結果は描かない", () => {
  global.Utils = {
    escapeHtml(value) {
      return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    },
    renderMultilineText(value) {
      return String(value ?? "");
    }
  };
  const pending = SO.buildPendingDice({
    localId: "dice-view",
    command: "1d100<=50",
    visibility: "all",
    senderPlayerId: "p1",
    messages: []
  });
  pending.dice_result = { version: 2, text: "77", total: 77 };
  const html = SessionRoomChat.renderMessageHtml(pending, { myPlayerId: "p1" });
  assert.match(html, /送信した/);
  assert.doesNotMatch(html, /送信中/);
  assert.doesNotMatch(html, /77/);
  assert.doesNotMatch(html, /session-room-line-dice/);
});

test("nonce がある行は本文が同じでも結び付けない", () => {
  const pending = SO.buildPendingChat({
    clientNonce: "n-a",
    body: "同じ",
    visibility: "all",
    senderPlayerId: "p1",
    messages: []
  });
  const otherNonce = {
    id: "srv-b",
    client_nonce: "n-b",
    kind: "chat",
    body: "同じ",
    sender_player_id: "p1",
    created_at: pending.created_at,
    seq: 4
  };
  const noNonce = {
    id: "srv-c",
    kind: "chat",
    body: "同じ",
    sender_player_id: "p1",
    created_at: pending.created_at,
    seq: 5
  };
  assert.equal(RT.mergeMessages([pending], [otherNonce]).length, 2);
  assert.equal(RT.mergeMessages([pending], [noNonce]).length, 2);
});

test("nonce の無いダイスは近接する同じコマンドだけ1件にし、古いコマンドは残す", () => {
  const pending = SO.buildPendingDice({
    localId: "dice-near",
    command: "1d6",
    visibility: "all",
    senderPlayerId: "p1",
    messages: [{ id: "old", kind: "chat", seq: 2 }]
  });
  const server = {
    id: "m-d",
    kind: "dice",
    dice_command: "1d6",
    sender_player_id: "p1",
    created_at: pending.created_at,
    seq: 3,
    dice_result: { version: 2, text: "4" }
  };
  const merged = RT.mergeMessages([pending], [server]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, "m-d");
  assert.equal(merged[0].optimistic_pending, undefined);
  assert.equal(merged[0].dice_result.text, "4");

  const stale = { ...pending, created_at: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString() };
  const fresh = { ...server, id: "m-e", created_at: new Date().toISOString() };
  assert.equal(RT.mergeMessages([stale], [fresh]).length, 2);

  const withNonce = { ...pending, client_nonce: "should-not-match" };
  assert.equal(RT.mergeMessages([withNonce], [server]).length, 2);
  assert.equal(RT.maxMessageSeq([{ id: "a", seq: 4 }, pending]), 4);
});

test("BGM の一時停止は再生中表示だけを止め、音の URL は確定前の再生に使わない", () => {
  const ui = SO.bgmUiFromIntent({
    bgm: {
      track_id: "t",
      playing: true,
      title: "曲",
      audio_url: "https://example.invalid/a.mp3",
      started_at: "2020-01-01T00:00:00.000Z"
    },
    bgm_tracks: [{ id: "t", title: "曲", audio_url: "https://example.invalid/a.mp3" }]
  }, { action: "pause", trackId: "t" });
  assert.equal(ui.playing, false);
  assert.equal(ui.track_id, "t");
  assert.equal(ui.started_at, null);
  assert.equal(ui.audio_url, "https://example.invalid/a.mp3");
});