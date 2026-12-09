/**
 * Issue #73: 通常文の公開範囲は secret_chat。secret_dice と資料は対象外。
 * 外部 API や実 DB には接続しない。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const SR = require("../worker/session-room.cjs");
const SessionRoomApi = require("../worker/session-room-api.cjs");
const SessionRoomChat = require("../js/session-room-chat.js");

const root = join(__dirname, "..");
const workerSource = readFileSync(join(root, "worker", "index.js"), "utf8");
const clientApi = readFileSync(join(root, "js", "session-room-api.js"), "utf8");
const clientRoom = readFileSync(join(root, "js", "session-room.js"), "utf8");

const TABLES = Object.freeze({
  sessionMessages: "session_messages",
  sessionMessageSecrets: "session_message_secrets",
  sessionMessageDocuments: "session_message_documents"
});

function chatBase(extra = {}) {
  return {
    room: { id: "room-1", status: "open" },
    run: { id: "run-1", gm_id: "p-gm", status: "active" },
    role: "pl",
    playerId: "p-pl",
    body: "扉の向こうで音がした",
    participantIds: ["p-gm", "p-pl", "p-a", "p-b"],
    speakerLabel: "探索者",
    senderCharacterId: "c1",
    ...extra
  };
}

function messageSb() {
  const calls = [];
  let seq = 10;
  const sb = async (_env, path, options = {}) => {
    const method = options.method || "GET";
    const target = String(path);
    calls.push({ path: target, method, body: options.body });
    if (method === "POST" && target.includes("session_messages") && !target.includes("session_message_")) {
      const row = options.body[0];
      seq += 1;
      return {
        res: { ok: true, status: 201 },
        text: JSON.stringify([{
          id: `m-${seq}`,
          room_id: row.room_id,
          seq,
          kind: row.kind,
          body: row.body,
          sender_player_id: row.sender_player_id,
          sender_character_id: row.sender_character_id,
          speaker_label: row.speaker_label,
          created_at: "2026-12-09T00:00:00.000Z"
        }])
      };
    }
    if (method === "POST" && target.includes("session_message_secrets")) {
      return {
        res: { ok: true, status: 201 },
        text: JSON.stringify([{ message_id: options.body[0].message_id }])
      };
    }
    if (method === "POST" && target.includes("session_message_documents")) {
      return {
        res: { ok: true, status: 201 },
        text: JSON.stringify([{ message_id: options.body[0].message_id, title: options.body[0].title }])
      };
    }
    if (method === "DELETE") {
      return { res: { ok: true, status: 200 }, text: "" };
    }
    return { res: { ok: true, status: 200 }, text: "[]" };
  };
  return { sb, calls };
}

function secretRow(calls) {
  return calls.find((call) => call.method === "POST" && call.path.includes("session_message_secrets"))?.body?.[0];
}

function messageRow(calls) {
  return calls.find((call) => (
    call.method === "POST"
    && call.path.includes("session_messages")
    && !call.path.includes("session_message_")
  ))?.body?.[0];
}

test("全員の通常文は kind=chat のまま本文を公開行に置き、secrets を作らない", async () => {
  const { sb, calls } = messageSb();
  const posted = await SessionRoomApi.postChatMessage(sb, {}, TABLES, chatBase({ visibility: "all" }));
  assert.equal(posted.kind, "chat");
  assert.equal(posted.message.kind, "chat");
  assert.equal(posted.message.body, "扉の向こうで音がした");
  assert.equal(posted.message.speaker_label, "探索者");
  assert.equal(messageRow(calls).kind, "chat");
  assert.equal(messageRow(calls).body, "扉の向こうで音がした");
  assert.equal(secretRow(calls), undefined);
});

test("visibility 省略の通常文も全員公開の chat", async () => {
  const { sb, calls } = messageSb();
  const posted = await SessionRoomApi.postChatMessage(sb, {}, TABLES, chatBase());
  assert.equal(posted.kind, "chat");
  assert.equal(secretRow(calls), undefined);
});

test("GMのみの通常文は secret_chat。公開行に本文は無く、secrets に本文だけ置く", async () => {
  const { sb, calls } = messageSb();
  const posted = await SessionRoomApi.postChatMessage(sb, {}, TABLES, chatBase({
    visibility: "gm"
  }));
  assert.equal(posted.error, undefined);
  assert.equal(posted.kind, "secret_chat");
  assert.equal(posted.message.kind, "secret_chat");
  assert.equal(posted.message.body, "扉の向こうで音がした");
  assert.equal(posted.message.speaker_label, "探索者");
  assert.equal(posted.message.sender_player_id, "p-pl");
  assert.equal(posted.message.visibility, "gm");

  const row = messageRow(calls);
  assert.equal(row.kind, "secret_chat");
  assert.equal(row.body, null);
  assert.equal(row.speaker_label, "探索者");
  assert.equal(row.sender_player_id, "p-pl");

  const secret = secretRow(calls);
  assert.equal(secret.body, "扉の向こうで音がした");
  assert.equal(secret.visibility, "gm");
  assert.deepEqual(secret.visible_to_player_ids, []);
  assert.equal(Object.prototype.hasOwnProperty.call(secret, "dice_result"), false);
});

test("参加者を選ぶ通常文は選ばれた人だけ本文を持ち、それ以外の応答に本文キーは無い", async () => {
  const { sb, calls } = messageSb();
  const posted = await SessionRoomApi.postChatMessage(sb, {}, TABLES, chatBase({
    visibility: "selected",
    visibleToPlayerIds: ["p-a"]
  }));
  assert.equal(posted.kind, "secret_chat");
  assert.equal(posted.message.body, "扉の向こうで音がした");
  assert.deepEqual(posted.message.visible_to_player_ids, ["p-a"]);
  const secret = secretRow(calls);
  assert.equal(secret.visibility, "selected");
  assert.deepEqual(secret.visible_to_player_ids, ["p-a"]);

  const stored = {
    id: posted.message.id,
    kind: "secret_chat",
    body: null,
    sender_player_id: "p-pl",
    speaker_label: "探索者",
    created_at: "2026-12-09T00:00:00.000Z"
  };
  const record = {
    body: "扉の向こうで音がした",
    visibility: "selected",
    visible_to_player_ids: ["p-a"]
  };
  const author = SR.presentMessageForViewer(stored, record, { isGm: false, playerId: "p-pl" });
  const gm = SR.presentMessageForViewer(stored, record, { isGm: true, playerId: "p-gm" });
  const chosen = SR.presentMessageForViewer(stored, record, { isGm: false, playerId: "p-a" });
  const outsider = SR.presentMessageForViewer(stored, record, { isGm: false, playerId: "p-b" });

  assert.equal(author.body, "扉の向こうで音がした");
  assert.equal(gm.body, "扉の向こうで音がした");
  assert.equal(chosen.body, "扉の向こうで音がした");
  assert.equal(outsider.speaker_label, "探索者");
  assert.equal(outsider.created_at, stored.created_at);
  assert.equal(outsider.kind, "secret_chat");
  assert.equal(Object.prototype.hasOwnProperty.call(outsider, "body"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(outsider, "visibility"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(outsider, "visible_to_player_ids"), false);
  assert.equal(JSON.stringify(outsider).includes("扉の向こうで音がした"), false);
  assert.deepEqual(SR.findSecretLeaksForViewer(
    [outsider],
    new Map([[String(stored.id), record]]),
    { isGm: false, playerId: "p-b" }
  ), []);
  assert.deepEqual(SR.findSecretLeaksInPayload([outsider]), []);
});

test("終了後も secret_chat の公開範囲は同じ（部屋状態を見ない）", () => {
  const stored = {
    id: "closed-1",
    kind: "secret_chat",
    body: "終わったあとの秘密",
    sender_player_id: "p-pl",
    speaker_label: "探索者",
    created_at: "2026-12-09T00:00:00.000Z"
  };
  const record = { body: "終わったあとの秘密", visibility: "gm", visible_to_player_ids: [] };
  const outsider = SR.presentMessageForViewer(stored, record, { isGm: false, playerId: "p-b" });
  assert.equal(Object.prototype.hasOwnProperty.call(outsider, "body"), false);
  assert.equal(JSON.stringify(outsider).includes("終わったあとの秘密"), false);
  const author = SR.presentMessageForViewer(stored, record, { isGm: false, playerId: "p-pl" });
  assert.equal(author.body, "終わったあとの秘密");
});

test("公開行に本文が残っていても secret_chat の応答は secrets の本文だけを使う", () => {
  const stored = {
    id: "leak-row",
    kind: "secret_chat",
    body: "公開行に漏れた本文",
    sender_player_id: "p-gm",
    speaker_label: "GM"
  };
  const outsider = SR.presentMessageForViewer(stored, {
    body: "本当の本文",
    visibility: "gm",
    visible_to_player_ids: []
  }, { isGm: false, playerId: "p-pl" });
  assert.equal(Object.prototype.hasOwnProperty.call(outsider, "body"), false);
  assert.equal(JSON.stringify(outsider).includes("公開行に漏れた本文"), false);
  assert.equal(JSON.stringify(outsider).includes("本当の本文"), false);
});

test("不正な公開範囲と空の選択は 400 で行を作らない", async () => {
  const cases = [
    { visibility: "friends" },
    { visibility: "selected", visibleToPlayerIds: [] },
    { visibility: "selected", visibleToPlayerIds: ["p-stranger"] },
    { visibility: 1 }
  ];
  for (const extra of cases) {
    const { sb, calls } = messageSb();
    const posted = await SessionRoomApi.postChatMessage(sb, {}, TABLES, chatBase(extra));
    assert.equal(posted.error.status, 400, JSON.stringify(extra));
    assert.equal(posted.error.reason, "invalid_visibility");
    assert.equal(calls.length, 0);
  }
});

test("通常文の上限は 2000 字。超過は行を作らない", async () => {
  const { sb, calls } = messageSb();
  const posted = await SessionRoomApi.postChatMessage(sb, {}, TABLES, chatBase({
    visibility: "gm",
    body: "あ".repeat(2001)
  }));
  assert.equal(posted.error.status, 400);
  assert.match(posted.error.message, /2000/);
  assert.equal(calls.length, 0);

  const okRoom = messageSb();
  const ok = await SessionRoomApi.postChatMessage(okRoom.sb, {}, TABLES, chatBase({
    visibility: "gm",
    body: "あ".repeat(2000)
  }));
  assert.equal(ok.kind, "secret_chat");
  assert.equal(ok.message.body.length, 2000);
});

test("資料投稿は visibility を見ず secrets を作らない", async () => {
  const { sb, calls } = messageSb();
  const posted = await SessionRoomApi.postDocumentMessage(sb, {}, TABLES, {
    roomId: "room-1",
    senderPlayerId: "p-pl",
    speakerLabel: "探索者",
    title: "手記",
    body: "全員に見える資料"
  });
  assert.equal(posted.error, undefined);
  assert.equal(posted.message.kind, "document");
  assert.equal(secretRow(calls), undefined);
  assert.equal(messageRow(calls).kind, "document");
  assert.equal(messageRow(calls).body, null);
});

test("判定のみの kind 集合に secret_chat は入らない", () => {
  assert.deepEqual(SR.DICE_FILTER_KINDS, ["dice", "secret_dice"]);
  assert.match(clientApi, /DICE_FILTER_KINDS = Object\.freeze\(\["dice", "secret_dice"\]\)/);
  assert.doesNotMatch(clientRoom, /DICE_FILTER_KINDS\.push|secret_chat"\s*,\s*"secret_dice"/);
});

test("secret_chat の取得は本文列を別 select にし、secret_dice だけの部屋では body 列を読まない", async () => {
  const calls = [];
  const sb = async (_env, path) => {
    calls.push(String(path));
    if (String(path).includes(",body&")) {
      return { res: { ok: false, status: 400 }, text: "column body does not exist" };
    }
    return {
      res: { ok: true, status: 200 },
      text: JSON.stringify([{
        message_id: "d1",
        dice_result: { total: 4 },
        visibility: "gm",
        visible_to_player_ids: []
      }])
    };
  };
  const diceOnly = await SessionRoomApi.loadSecretsForMessages(sb, {}, TABLES, [
    { id: "d1", kind: "secret_dice" },
    { id: "c1", kind: "chat" }
  ]);
  assert.equal(diceOnly.error, undefined);
  assert.equal(diceOnly.secrets.get("d1").dice_result.total, 4);
  assert.equal(calls.some((path) => path.includes(",body&")), false);

  calls.length = 0;
  const withChat = await SessionRoomApi.loadSecretsForMessages(sb, {}, TABLES, [
    { id: "d1", kind: "secret_dice" },
    { id: "s1", kind: "secret_chat" }
  ]);
  assert.equal(withChat.error.status, 400);
  assert.match(calls.find((path) => path.includes("s1")) || "", /,body&/);
  assert.match(calls.find((path) => path.includes("d1")) || "", /dice_result,visibility,visible_to_player_ids&/);
  assert.doesNotMatch(calls.find((path) => path.includes("d1")) || "", /,body/);
});

test("画面は本文が無い secret_chat を秘匿と出し、話者は残す。本文があるときは本文を出す", () => {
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
  const hidden = SessionRoomChat.renderMessageHtml({
    kind: "secret_chat",
    seq: 4,
    speaker_label: "探索者",
    sender_player_id: "p-pl",
    created_at: "2026-12-09T01:02:00.000Z"
  }, { showTime: true });
  assert.match(hidden, /session-room-line-secret">秘匿/);
  assert.match(hidden, /探索者/);
  assert.match(hidden, /<time /);
  assert.doesNotMatch(hidden, /session-room-line-body/);
  assert.doesNotMatch(hidden, /扉の向こう/);

  const shown = SessionRoomChat.renderMessageHtml({
    kind: "secret_chat",
    seq: 5,
    speaker_label: "探索者",
    body: "扉の向こうで音がした"
  });
  assert.match(shown, /session-room-line-body">扉の向こうで音がした/);
  assert.doesNotMatch(shown, /class="session-room-line-secret"/);

  const publicChat = SessionRoomChat.renderMessageHtml({
    kind: "chat",
    seq: 6,
    speaker_label: "探索者",
    body: "おはよう"
  });
  assert.match(publicChat, /おはよう/);
  assert.doesNotMatch(publicChat, /秘匿/);
});

test("Worker は chat 投稿を postChatMessage に渡し、資料分岐は secret_chat にしない", () => {
  assert.match(workerSource, /SessionRoomApi\.postChatMessage/);
  assert.match(workerSource, /visibleToPlayerIds: body\?\.visible_to_player_ids/);
  const docStart = workerSource.indexOf('if (kind === "document")');
  const docEnd = workerSource.indexOf("}, 201);", docStart);
  const documentBranch = workerSource.slice(docStart, docEnd);
  assert.match(documentBranch, /postDocumentMessage/);
  assert.doesNotMatch(documentBranch, /secret_chat|visibility/);
});

test("secrets 失敗時は secret_chat の公開行を残さない", async () => {
  const calls = [];
  const sb = async (_env, path, options = {}) => {
    const method = options.method || "GET";
    const target = String(path);
    calls.push({ path: target, method });
    if (method === "POST" && target.includes("session_messages") && !target.includes("session_message_")) {
      return {
        res: { ok: true, status: 201 },
        text: JSON.stringify([{
          id: "m-fail",
          room_id: "room-1",
          seq: 1,
          kind: "secret_chat",
          body: null,
          sender_player_id: "p-pl",
          speaker_label: "探索者"
        }])
      };
    }
    if (method === "POST" && target.includes("session_message_secrets")) {
      return { res: { ok: false, status: 400 }, text: "column body does not exist" };
    }
    if (method === "DELETE") {
      return { res: { ok: true, status: 200 }, text: "" };
    }
    return { res: { ok: true, status: 200 }, text: "[]" };
  };
  const posted = await SessionRoomApi.postChatMessage(sb, {}, TABLES, chatBase({ visibility: "gm" }));
  assert.equal(posted.error.status, 400);
  assert.equal(calls.some((call) => call.method === "DELETE" && call.path.includes("m-fail")), true);
});
