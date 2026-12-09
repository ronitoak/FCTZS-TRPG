/**
 * Issue #7 / #19: Room / Scene / Message の権限・命名・秘匿分離を決定版定義に固定する。
 * 外部 API や実 DB には接続しない。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const SR = require("../worker/session-room.cjs");
const SessionRoomApi = require("../worker/session-room-api.cjs");
const CSP = require("../js/character_status_params.js");
const CcfoliaPalette = require("../js/ccfolia-palette.js");
const SessionRoomChat = require("../js/session-room-chat.js");
const StageFloat = require("../js/stage-float.js");

const root = join(__dirname, "..");
const workerSource = readFileSync(join(root, "worker", "index.js"), "utf8");
const apiSource = readFileSync(join(root, "worker", "session-room-api.cjs"), "utf8");
const sqlDoc = readFileSync(join(root, "docs", "sql", "session-room-2026-12.sql.md"), "utf8");

const TABLES = Object.freeze({
  characters: "characters",
  characterAttributes: "character_attributes",
  characterSkills: "character_skills",
  characterStatusParams: "character_status_params",
  systemAttributes: "system_attributes",
  sessionRoomStatuses: "session_room_statuses"
});

function okJson(rows) {
  return { res: { ok: true, status: 200 }, text: JSON.stringify(rows) };
}

function sanFromLegacyRows(rows) {
  const row = (rows || []).find((r) => r.label === "SAN");
  return row ? { value: row.value, max: row.max_value } : null;
}

test("getRoomRole / capability: GM・PL のみ。観戦者なし", () => {
  const run = { id: "r1", gm_id: "p-gm" };
  assert.equal(SR.getRoomRole(run, "p-gm", ["p-pl"]), "gm");
  assert.equal(SR.getRoomRole(run, "p-pl", ["p-pl"]), "pl");
  assert.equal(SR.getRoomRole(run, "p-viewer", ["p-pl"]), null);
  assert.equal(SR.roleCan("gm", "switch_scene"), true);
  assert.equal(SR.roleCan("pl", "switch_scene"), false);
  assert.equal(SR.roleCan("pl", "post_chat"), true);
  assert.equal(SR.roleCan("pl", "post_secret_dice"), true);
  assert.equal(SR.roleCan("gm", "post_secret_dice"), true);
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

test("fetchMessages 契約: latest / before_seq / after_seq / kinds を Worker が公開する", () => {
  assert.match(workerSource, /before_seq/);
  assert.match(workerSource, /parseLatestQueryParam|latestParsed/);
  assert.match(workerSource, /after_seq and before_seq are mutually exclusive/);
  assert.match(workerSource, /parseMessageKindsFilter/);
  assert.match(apiSource, /kind=in\./);
});

test("Issue #11: kinds / latest クエリの解釈", () => {
  assert.deepEqual(SR.parseMessageKindsFilter("dice,secret_dice").kinds, ["dice", "secret_dice"]);
  assert.deepEqual(SR.parseMessageKindsFilter("secret_chat").kinds, ["secret_chat"]);
  assert.equal(SR.parseMessageKindsFilter("dice,bogus").error, "invalid kind: bogus");
  assert.equal(SR.parseMessageKindsFilter("").kinds, null);
  assert.deepEqual(SR.DICE_FILTER_KINDS, ["dice", "secret_dice"]);
  assert.equal(SR.DICE_FILTER_KINDS.includes("secret_chat"), false);
  assert.equal(SR.parseLatestQueryParam("0"), false);
  assert.equal(SR.parseLatestQueryParam("1"), true);
  assert.equal(SR.parseLatestQueryParam(null), null);
});

test("Issue #11: fetchMessages は kinds を PostgREST in フィルタに載せる", async () => {
  const calls = [];
  const sb = async (_env, path) => {
    calls.push(path);
    return okJson([]);
  };
  await SessionRoomApi.fetchMessages(sb, {}, {
    sessionMessages: "session_messages"
  }, "room-1", {
    latest: false,
    limit: 500,
    includeSystem: true,
    kinds: ["dice", "secret_dice"]
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /kind=in\.\(dice%2Csecret_dice\)|kind=in\.\(dice,secret_dice\)/);
  assert.doesNotMatch(calls[0], /kind=neq\.system/);
  assert.match(calls[0], /order=seq\.asc/);
  assert.match(calls[0], /limit=500/);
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

test("presentMessagesForViewer は GM のみの秘匿を無関係な PL に結合しない", () => {
  const messages = [
    { id: "a", kind: "chat", body: "こんにちは", seq: 1 },
    {
      id: "b",
      kind: "secret_dice",
      dice_command: "CC<=50",
      seq: 2,
      sender_player_id: "p-gm"
    }
  ];
  const secrets = new Map([["b", { label: "成功", total: 12 }]]);
  const forPl = SR.presentMessagesForViewer(messages, secrets, { isGm: false, playerId: "p-pl" });
  assert.equal(Object.prototype.hasOwnProperty.call(forPl[1], "dice_result"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(forPl[1], "visibility"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(forPl[1], "visible_to_player_ids"), false);
  assert.deepEqual(SR.findSecretLeaksInPayload(forPl), []);
  assert.deepEqual(SR.findSecretLeaksForViewer(forPl, secrets, { isGm: false, playerId: "p-pl" }), []);

  const forGm = SR.presentMessagesForViewer(messages, secrets, { isGm: true, playerId: "p-gm" });
  assert.deepEqual(forGm[1].dice_result, { label: "成功", total: 12 });
  assert.equal(forGm[1].visibility, "gm");
  assert.deepEqual(forGm[1].visible_to_player_ids, []);
});

test("公開範囲: 全員 / GMのみ / 選んだ参加者 / 本人。終了後も同じ", () => {
  const result = { total: 4, type: "generic" };
  const participants = ["p-gm", "p-pl", "p-a", "p-b"];

  assert.deepEqual(
    SR.normalizeDiceVisibility({ visibility: undefined }, { participantIds: participants }),
    { ok: true, visibility: "all", visibleToPlayerIds: [] }
  );
  assert.equal(SR.normalizeDiceVisibility({ visibility: "nope" }).reason, "invalid_visibility");
  assert.equal(
    SR.normalizeDiceVisibility({ visibility: "selected", visible_to_player_ids: [] }).reason,
    "invalid_visibility"
  );
  assert.equal(
    SR.normalizeDiceVisibility({
      visibility: "selected",
      visible_to_player_ids: ["p-a", "stranger"]
    }, { participantIds: participants }).reason,
    "invalid_visibility"
  );
  assert.deepEqual(
    SR.normalizeDiceVisibility({
      visibility: "selected",
      visible_to_player_ids: ["p-a", "p-a", "p-b"]
    }, { participantIds: participants }),
    { ok: true, visibility: "selected", visibleToPlayerIds: ["p-a", "p-b"] }
  );

  const gmRoll = {
    id: "gm-roll",
    kind: "secret_dice",
    sender_player_id: "p-gm",
    dice_command: "1d6"
  };
  const gmSecret = {
    dice_result: result,
    visibility: "gm",
    visible_to_player_ids: []
  };
  const gmView = SR.presentMessageForViewer(gmRoll, gmSecret, { isGm: true, playerId: "p-gm" });
  assert.deepEqual(gmView.dice_result, result);
  const plMiss = SR.presentMessageForViewer(gmRoll, gmSecret, { isGm: false, playerId: "p-pl" });
  for (const key of ["dice_result", "visibility", "visible_to_player_ids"]) {
    assert.equal(Object.prototype.hasOwnProperty.call(plMiss, key), false, key);
  }

  const plRoll = {
    id: "pl-roll",
    kind: "secret_dice",
    sender_player_id: "p-pl",
    dice_command: "1d6"
  };
  const plGmSecret = {
    dice_result: result,
    visibility: "gm",
    visible_to_player_ids: []
  };
  const roller = SR.presentMessageForViewer(plRoll, plGmSecret, { isGm: false, playerId: "p-pl" });
  assert.deepEqual(roller.dice_result, result);
  assert.equal(roller.visibility, "gm");
  const other = SR.presentMessageForViewer(plRoll, plGmSecret, { isGm: false, playerId: "p-a" });
  assert.equal(Object.prototype.hasOwnProperty.call(other, "dice_result"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(other, "visible_to_player_ids"), false);
  const gmSeesPl = SR.presentMessageForViewer(plRoll, plGmSecret, { isGm: true, playerId: "p-gm" });
  assert.deepEqual(gmSeesPl.dice_result, result);

  const selectedSecret = {
    dice_result: result,
    visibility: "selected",
    visible_to_player_ids: ["p-a", "p-b"]
  };
  const selectedA = SR.presentMessageForViewer(plRoll, selectedSecret, { isGm: false, playerId: "p-a" });
  const selectedB = SR.presentMessageForViewer(plRoll, selectedSecret, { isGm: false, playerId: "p-b" });
  const outsider = SR.presentMessageForViewer(plRoll, selectedSecret, { isGm: false, playerId: "p-c" });
  assert.deepEqual(selectedA.dice_result, result);
  assert.deepEqual(selectedA.visible_to_player_ids, ["p-a", "p-b"]);
  assert.equal(selectedA.visibility, "selected");
  assert.deepEqual(selectedB.visible_to_player_ids, ["p-a", "p-b"]);
  assert.equal(Object.prototype.hasOwnProperty.call(outsider, "dice_result"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(outsider, "visibility"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(outsider, "visible_to_player_ids"), false);
  assert.deepEqual(SR.findSecretLeaksInPayload({ messages: [outsider] }), []);

  // 終了後ログも同じ関数。部屋 status では公開範囲を広げない。
  const again = SR.presentMessageForViewer(plRoll, selectedSecret, { isGm: false, playerId: "p-c" });
  assert.deepEqual(again, outsider);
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

test("M-9 フォールバック: クトゥルフ神話 25 → SAN {value:74,max:74}（POW70 CoC6）", async () => {
  const paths = [];
  const sbServiceFetch = async (_env, path) => {
    paths.push(path);
    if (path.includes(`/${TABLES.characters}?`)) {
      return okJson([{ id: "c-mythos", system: "CoC6", name: "探索者" }]);
    }
    if (path.includes(`/${TABLES.characterAttributes}?`)) {
      return okJson([
        { character_id: "c-mythos", key: "POW", value_int: 70 },
        { character_id: "c-mythos", key: "CON", value_int: 50 },
        { character_id: "c-mythos", key: "SIZ", value_int: 50 }
      ]);
    }
    if (path.includes(`/${TABLES.characterSkills}?`)) {
      return okJson([{ character_id: "c-mythos", skill_key: "クトゥルフ神話", name: "クトゥルフ神話", value: 25 }]);
    }
    if (path.includes(`/${TABLES.systemAttributes}?`)) return okJson([]);
    return okJson([]);
  };

  const byId = await SessionRoomApi.loadLegacyStatusRowsForCharacters(
    sbServiceFetch,
    {},
    TABLES,
    ["c-mythos"]
  );
  assert.ok(paths.some((p) => p.includes(`/${TABLES.characterSkills}?`)), "character_skills を読むこと");
  assert.deepEqual(sanFromLegacyRows(byId.get("c-mythos")), { value: 74, max: 74 });

  // 回帰: listsFromCharacter に skills を渡すと同一結果
  const lists = CSP.listsFromCharacter({
    character: { system: "CoC6" },
    attrRows: [{ key: "POW", value_int: 70 }],
    skills: [{ skill_key: "クトゥルフ神話", value: 25 }]
  });
  assert.deepEqual(lists.statuses.find((s) => s.label === "SAN"), { label: "SAN", value: 74, max: 74 });
});

test("M-9 フォールバック: 神話技能 0／未習得 → SAN max 99（POW70 CoC6）", async () => {
  const sbZero = async (_env, path) => {
    if (path.includes(`/${TABLES.characters}?`)) {
      return okJson([{ id: "c-zero", system: "CoC6", name: "探索者" }]);
    }
    if (path.includes(`/${TABLES.characterAttributes}?`)) {
      return okJson([{ character_id: "c-zero", key: "POW", value_int: 70 }]);
    }
    if (path.includes(`/${TABLES.characterSkills}?`)) {
      return okJson([{ character_id: "c-zero", skill_key: "クトゥルフ神話", name: "クトゥルフ神話", value: 0 }]);
    }
    if (path.includes(`/${TABLES.systemAttributes}?`)) return okJson([]);
    return okJson([]);
  };
  const zeroRows = await SessionRoomApi.loadLegacyStatusRowsForCharacters(sbZero, {}, TABLES, ["c-zero"]);
  assert.deepEqual(sanFromLegacyRows(zeroRows.get("c-zero")), { value: 99, max: 99 });

  const sbMissing = async (_env, path) => {
    if (path.includes(`/${TABLES.characters}?`)) {
      return okJson([{ id: "c-none", system: "CoC6", name: "探索者" }]);
    }
    if (path.includes(`/${TABLES.characterAttributes}?`)) {
      return okJson([{ character_id: "c-none", key: "POW", value_int: 70 }]);
    }
    if (path.includes(`/${TABLES.characterSkills}?`)) return okJson([]);
    if (path.includes(`/${TABLES.systemAttributes}?`)) return okJson([]);
    return okJson([]);
  };
  const noneRows = await SessionRoomApi.loadLegacyStatusRowsForCharacters(sbMissing, {}, TABLES, ["c-none"]);
  assert.deepEqual(sanFromLegacyRows(noneRows.get("c-none")), { value: 99, max: 99 });
});

test("M-9 フォールバックは session_room_statuses のみ書き、character_status_params は作らない", async () => {
  const posted = [];
  let storedStatuses = [];
  const sbServiceFetch = async (_env, path, options = {}) => {
    if (options.method === "POST") {
      posted.push({ path, body: options.body });
      if (path.includes(`/${TABLES.sessionRoomStatuses}`)) {
        storedStatuses = (options.body || []).map((row, i) => ({ id: `s${i}`, ...row }));
        return okJson(storedStatuses);
      }
      return { res: { ok: false, status: 500 }, text: "unexpected POST" };
    }
    if (path.includes(`/${TABLES.sessionRoomStatuses}?`) && path.includes("select=")) {
      return okJson(storedStatuses);
    }
    if (path.includes(`/${TABLES.characterStatusParams}?`)) return okJson([]);
    if (path.includes(`/${TABLES.characters}?`)) {
      return okJson([{ id: "c1", system: "CoC6", name: "探索者" }]);
    }
    if (path.includes(`/${TABLES.characterAttributes}?`)) {
      return okJson([{ character_id: "c1", key: "POW", value_int: 70 }]);
    }
    if (path.includes(`/${TABLES.characterSkills}?`)) {
      return okJson([{ character_id: "c1", skill_key: "クトゥルフ神話", name: "クトゥルフ神話", value: 25 }]);
    }
    if (path.includes(`/${TABLES.systemAttributes}?`)) return okJson([]);
    return okJson([]);
  };

  const result = await SessionRoomApi.seedMissingStatuses(
    sbServiceFetch,
    {},
    TABLES,
    "room-1",
    ["c1"],
    "p-gm"
  );
  assert.equal(result.error, undefined);
  assert.equal(posted.length, 1);
  assert.match(posted[0].path, new RegExp(`/${TABLES.sessionRoomStatuses}$`));
  assert.ok(!posted.some((p) => p.path.includes(TABLES.characterStatusParams)));
  assert.ok(apiSource.includes("characterSkills"), "legacy loader が character_skills を参照すること");
  const san = (result.statuses || []).find((row) => row.label === "SAN");
  assert.deepEqual(
    { value: san?.value, max: san?.max_value },
    { value: 74, max: 74 }
  );
});

test("シーン切替システム文と初期シーン名・kind 命名", () => {
  assert.equal(SR.DEFAULT_SCENE_NAME, "本編");
  assert.equal(SR.buildSystemSceneSwitchBody("書斎"), "場面を書斎に切り替えました");
  assert.deepEqual(SR.MESSAGE_KINDS, ["chat", "secret_chat", "dice", "secret_dice", "system", "document"]);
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
  assert.match(workerSource, /SessionRoom\.findSecretLeaksForViewer/);
  assert.match(workerSource, /SessionRoom\.participantIdsForRun/);
  assert.match(workerSource, /SessionRoom\.getRoomRole|SessionRoomApi\.requireRoomAccess/);
  assert.match(workerSource, /session_message_secrets/);
  assert.match(workerSource, /session_message_documents/);
  assert.match(workerSource, /session_room_statuses/);
  assert.doesNotMatch(workerSource, /\/api\/session_rooms\/open/);
  assert.doesNotMatch(workerSource, /session_room_character_states/);
});

test("Issue #11: ログ入口と mode=log・ensure しない配線", () => {
  const detailSource = readFileSync(join(root, "js", "session_detail.js"), "utf8");
  const roomSource = readFileSync(join(root, "js", "session-room.js"), "utf8");
  const chatSource = readFileSync(join(root, "js", "session-room-chat.js"), "utf8");
  const apiClient = readFileSync(join(root, "js", "session-room-api.js"), "utf8");
  assert.match(detailSource, /セッションルームのログを見る/);
  assert.match(detailSource, /mode=log/);
  assert.match(roomSource, /mode.*log|logMode/);
  assert.match(roomSource, /セッション中です/);
  assert.match(roomSource, /neverEnsure|使われませんでした/);
  assert.match(roomSource, /続きを読み込む|loadMoreLogMessages/);
  assert.match(roomSource, /判定のみ|diceOnly/);
  assert.match(chatSource, /kind === "system"/);
  assert.match(chatSource, /formatMessageTime/);
  assert.match(apiClient, /LOG_MESSAGE_LIMIT\s*=\s*500/);
  assert.match(apiClient, /fromStart|latest", "0"/);
  assert.match(apiClient, /kinds/);
});

test("Issue #30: ログ取得の includeSystem は部屋 closed のときだけ（done・open でも本体は読める）", () => {
  const roomSource = readFileSync(join(root, "js", "session-room.js"), "utf8");
  const detailSource = readFileSync(join(root, "js", "session_detail.js"), "utf8");

  // 進行中判定: 部屋 open かつ卓未終了のみ。done・open はログ取得へ進む
  assert.match(roomSource, /roomStatus === "open" && runStatus !== "done"/);

  // loadLogMessages は closed のときだけ includeSystem を付ける（open では 400 にならない）
  const loadLogFn = roomSource.match(/async function loadLogMessages[\s\S]*?\n  \}/);
  assert.ok(loadLogFn, "loadLogMessages が定義されていること");
  assert.match(
    loadLogFn[0],
    /includeSystem:\s*!state\.diceOnly\s*&&\s*String\(state\.snapshot\?\.room\?\.status\)\s*===\s*"closed"/
  );
  assert.doesNotMatch(
    loadLogFn[0],
    /includeSystem:\s*!state\.diceOnly\s*,/
  );

  // Worker 側ゲートとも整合（open + include_system 要求は拒否）
  assert.equal(SR.shouldIncludeSystemMessages({ status: "open" }, true), false);
  assert.equal(SR.shouldIncludeSystemMessages({ status: "closed" }, true), true);

  // 本チケットでは卓終了時の部屋自動クローズはしない
  assert.doesNotMatch(detailSource, /completeRun[\s\S]{0,400}session-rooms\/close/);
});

test("Issue #31 M-1: 汎用ダイス結果が [object Object] にならない", () => {
  const one = SessionRoomChat.formatDiceResult({
    type: "generic",
    label: "",
    total: 6,
    terms: [
      { sign: 1, dice: { count: 1, sides: 6, rolls: [4] } },
      { sign: 1, const: 2 }
    ]
  });
  assert.equal(one, "1d6(4)+2 = 6");
  assert.doesNotMatch(one, /\[object Object\]/);

  const two = SessionRoomChat.formatDiceResult({
    type: "generic",
    total: 8,
    terms: [{ sign: 1, dice: { count: 2, sides: 6, rolls: [3, 5] } }]
  });
  assert.equal(two, "2d6(3,5) = 8");

  const hard = SessionRoomChat.formatDiceResult({
    type: "coc_check",
    target: 60,
    roll: 25,
    outcome: "hard",
    label: "目星"
  });
  assert.equal(hard, "1d100<=60 【目星】 ＞ 25 ＞ ハード");
  assert.doesNotMatch(hard, /ハード成功/);

  const legacy = SessionRoomChat.formatDiceResult({
    type: "coc_check",
    target: 60,
    roll: 25,
    outcome: "hard",
    label: "【目星】"
  });
  assert.equal(legacy, "1d100<=60 【目星】 ＞ 25 ＞ ハード");

  const legacyGeneric = SessionRoomChat.formatDiceResult({
    type: "generic",
    label: "【ダメージ判定】",
    total: 6,
    terms: [{ sign: 1, dice: { count: 1, sides: 6, rolls: [6] } }]
  });
  assert.equal(legacyGeneric, "1d6(6) = 6 【ダメージ判定】");
});

test("Issue #31 M-2: 部屋パレットがシート側と一致（DB suffix・幸運フォールバック）", () => {
  const coc6 = CcfoliaPalette.buildCocPaletteCommandsFromRows({
    character: { system: "CoC6" },
    skills: [{ name: "目星", display_value: 50 }],
    statusParams: [
      { kind: "param", label: "STR", value: 15 },
      { kind: "param", label: "SIZ", value: 15 },
      { kind: "param", label: "INT", value: 10 },
      { kind: "param", label: "POW", value: 10 },
      { kind: "param", label: "EDU", value: 10 }
    ],
    attributes: []
  });
  assert.equal(coc6[0], "CC<={SAN} 【正気度ロール】");
  assert.ok(coc6.includes("1d3+1d4 【ダメージ判定】"), "CoC6 STR15+SIZ15 → DB +1d4");
  assert.ok(coc6.includes("1d4+1d4 【ダメージ判定】"));
  assert.ok(coc6.includes("1d6+1d4 【ダメージ判定】"));
  // ダメージ行は能力×5より前（シート順）
  const dmgIdx = coc6.indexOf("1d3+1d4 【ダメージ判定】");
  const strIdx = coc6.indexOf("CCB<={STR}*5 【STR × 5】");
  assert.ok(dmgIdx >= 0 && strIdx > dmgIdx);

  const sameViaShared = CcfoliaPalette.buildCocPaletteCommands({
    system: "CoC6",
    cocStat: (k) => ({ STR: 15, SIZ: 15, INT: 10, POW: 10, EDU: 10, CON: 10, DEX: 10, APP: 10 }[k] || 0),
    skills: [{ name: "目星", display_value: 50 }]
  });
  assert.deepEqual(coc6, sameViaShared);

  // 7版: status に幸運が無く LUCK 属性のみ → CC<={幸運}
  const coc7LuckAttr = CcfoliaPalette.buildCocPaletteCommandsFromRows({
    character: { system: "CoC7" },
    skills: [],
    statusParams: [
      { kind: "param", label: "STR", value: 50 },
      { kind: "param", label: "SIZ", value: 50 },
      { kind: "param", label: "INT", value: 60 },
      { kind: "param", label: "POW", value: 55 },
      { kind: "param", label: "EDU", value: 70 }
    ],
    attributes: [{ key: "LUCK", value_int: 45 }]
  });
  assert.ok(coc7LuckAttr.includes("CC<={幸運} 【幸運】"));
  assert.ok(!coc7LuckAttr.includes("CC<=55 【幸運】"));
  // STR50+SIZ50 = 100 → DB 0（suffix なし）
  assert.ok(coc7LuckAttr.includes("1d3 【ダメージ判定】"));
  assert.ok(coc7LuckAttr.includes("1d6 【ダメージ判定】"));

  // 7版: 幸運も LUCK も無い → POW フォールバック
  const coc7Pow = CcfoliaPalette.buildCocPaletteCommandsFromRows({
    character: { system: "CoC7" },
    skills: [],
    statusParams: [
      { kind: "param", label: "POW", value: 40 },
      { kind: "param", label: "INT", value: 50 },
      { kind: "param", label: "EDU", value: 50 },
      { kind: "param", label: "STR", value: 50 },
      { kind: "param", label: "SIZ", value: 50 }
    ],
    attributes: []
  });
  assert.ok(coc7Pow.includes("CC<=40 【幸運】"));
});

test("Issue #31 M-3: PL 発言者は自分のキャラ＋地の文のみ", () => {
  const chars = new Map([
    ["c-mine", { id: "c-mine", name: "自分" }],
    ["c-other", { id: "c-other", name: "他人" }]
  ]);
  const pl = SessionRoomChat.buildSpeakerOptions({
    isGm: false,
    myCharacterIds: ["c-mine"],
    charactersById: chars
  });
  assert.deepEqual(pl.map((o) => o.value), ["narration", "char:c-mine"]);
  assert.ok(!pl.some((o) => o.value === "char:c-other"));
  assert.ok(!pl.some((o) => o.value === "npc"));

  const plNone = SessionRoomChat.buildSpeakerOptions({
    isGm: false,
    myCharacterIds: [],
    charactersById: chars
  });
  assert.deepEqual(plNone.map((o) => o.value), ["narration"]);

  const gm = SessionRoomChat.buildSpeakerOptions({
    isGm: true,
    myCharacterIds: ["c-mine"],
    charactersById: chars
  });
  assert.ok(gm.some((o) => o.value === "npc"));
  assert.ok(gm.some((o) => o.value === "char:c-mine"));
  assert.ok(gm.some((o) => o.value === "char:c-other"));
});

test("Issue #31 R: maxlength 除去・モバイル境界 767px・hard ラベル", () => {
  const html = readFileSync(join(root, "tools", "session-room.html"), "utf8");
  const css = readFileSync(join(root, "css", "style.css"), "utf8");
  const roomSource = readFileSync(join(root, "js", "session-room.js"), "utf8");
  assert.doesNotMatch(html, /id="sr-input"[^>]*maxlength=/);
  assert.match(html, /ccfolia-palette\.js/);
  assert.match(css, /@media \(max-width: 767px\)/);
  assert.doesNotMatch(css, /@media \(max-width: 768px\)[\s\S]*\.session-room-chat/);
  assert.match(roomSource, /commands\.map\(/);
  assert.doesNotMatch(roomSource, /commands\.slice\(0,\s*40\)/);
  assert.equal(SessionRoomChat.OUTCOME_JA.hard, "ハード");
  assert.match(roomSource, /speakerLabel: "地の文"/);
  assert.match(roomSource, /ステータスは整数で入力してください/);
});

test("Issue #32: 資料投稿ダイアログと既存 document API 配線", () => {
  const html = readFileSync(join(root, "tools", "session-room.html"), "utf8");
  const roomSource = readFileSync(join(root, "js", "session-room.js"), "utf8");
  const apiClient = readFileSync(join(root, "js", "session-room-api.js"), "utf8");

  assert.match(html, /id="sr-doc-compose-btn"/);
  assert.match(html, /id="sr-document-compose-modal"[^>]*class="modal"/);
  assert.match(html, /id="sr-doc-compose-title"/);
  assert.match(html, /id="sr-doc-compose-body"/);
  assert.match(html, /id="sr-doc-compose-error"/);
  assert.match(html, /id="sr-doc-compose-submit"/);
  // 切り捨て防止のため maxlength は付けない（超過はエラー表示）
  assert.doesNotMatch(html, /id="sr-doc-compose-title"[^>]*maxlength=/);
  assert.doesNotMatch(html, /id="sr-doc-compose-body"[^>]*maxlength=/);

  assert.match(apiClient, /function postDocument\(/);
  assert.match(apiClient, /kind:\s*"document"/);
  assert.match(apiClient, /postDocument,/);
  // 新規 API パスを増やさない（既存 session-messages）
  assert.doesNotMatch(apiClient, /session-message-documents["'].*POST|apiPost\(\s*"session-message-documents/);

  assert.match(roomSource, /openDocumentComposeModal|sr-doc-compose-btn/);
  assert.match(roomSource, /submitDocumentCompose|sr-doc-compose-submit/);
  assert.match(roomSource, /SessionRoomApi\.postDocument/);
  assert.match(roomSource, /assertDocumentCompose/);
  // closed / 読取専用時は入力行ごと隠す（資料入口も含む）
  assert.match(roomSource, /sr-chat-input-row"\)\) \$?\("sr-chat-input-row"\)\.hidden = closed|sr-chat-input-row.*\.hidden = closed/);

  assert.equal(SessionRoomChat.DOCUMENT_TITLE_MAX, SR.DOCUMENT_TITLE_MAX);
  assert.equal(SessionRoomChat.DOCUMENT_BODY_MAX, SR.DOCUMENT_BODY_MAX);
  assert.equal(SessionRoomChat.assertDocumentCompose("題", "本文").ok, true);
  assert.equal(SessionRoomChat.assertDocumentCompose("あ".repeat(100), "本文").ok, true);
  assert.equal(SessionRoomChat.assertDocumentCompose("あ".repeat(101), "本文").ok, false);
  assert.equal(SessionRoomChat.assertDocumentCompose("題", "あ".repeat(20000)).ok, true);
  assert.equal(SessionRoomChat.assertDocumentCompose("題", "あ".repeat(20001)).ok, false);
  assert.equal(SessionRoomChat.assertDocumentCompose("  ", "本文").ok, false);
  assert.equal(SessionRoomChat.assertDocumentCompose("題", "").ok, false);
});

test("Issue #38: ヘッダーメニューの hidden が display に負けない", () => {
  const html = readFileSync(join(root, "tools", "session-room.html"), "utf8");
  const css = readFileSync(join(root, "css", "style.css"), "utf8");
  const roomSource = readFileSync(join(root, "js", "session-room.js"), "utf8");

  assert.match(html, /id="sr-tools-menu" class="session-room-dropdown" hidden/);
  assert.match(html, /id="sr-settings-menu" class="session-room-dropdown" hidden/);
  assert.match(html, /id="sr-settings-wrap" hidden/);
  assert.match(html, /id="sr-app" class="session-room-app" hidden/);
  assert.match(html, /id="sr-log-filter-wrap" class="session-room-log-filter" hidden/);
  assert.match(html, /id="sr-palette" class="session-room-palette" hidden/);

  const selectors = [
    ".session-room-app[hidden]",
    ".session-room-dropdown[hidden]",
    ".session-room-dropdown a[hidden]",
    ".session-room-dropdown button[hidden]",
    ".session-room-log-filter[hidden]",
    ".session-room-palette[hidden]",
    ".session-room-chat-input[hidden]",
    ".session-room-scenes-create[hidden]"
  ];
  const anchor = css.indexOf(selectors[0]);
  assert.ok(anchor >= 0, selectors[0]);
  const open = css.indexOf("{", anchor);
  const close = css.indexOf("}", open);
  const prelude = css.slice(css.lastIndexOf("}", open) + 1, open);
  const body = css.slice(open, close);
  for (const sel of selectors) {
    assert.ok(prelude.includes(sel), `${sel} が hidden ガードに無い`);
  }
  assert.match(body, /display:\s*none\s*;/);
  assert.doesNotMatch(body, /display:\s*(?:flex|block|grid|inline)/);

  // 開閉は hidden のまま。closeMenus と片方ずつ開くモデルは変えない。
  assert.match(roomSource, /function closeMenus\(\)/);
  assert.match(roomSource, /\$\("sr-tools-menu"\)\) \$\("sr-tools-menu"\)\.hidden = true/);
  assert.match(roomSource, /\$\("sr-settings-menu"\)\) \$\("sr-settings-menu"\)\.hidden = true/);
  assert.match(roomSource, /const open = menu\?\.hidden;/);
  assert.match(roomSource, /if \(menu\) menu\.hidden = !open;/);
  assert.match(roomSource, /settingsWrap\) settingsWrap\.hidden = state\.logMode \|\| !\(state\.isGm && state\.writable\)/);
  assert.doesNotMatch(roomSource, /sr-tools-menu[\s\S]{0,120}\.style\.display/);
  assert.doesNotMatch(roomSource, /sr-settings-menu[\s\S]{0,120}\.style\.display/);
});

test("Issue #42: ツールメニューは卓の全キャラのシートへ飛ぶ", () => {
  const html = readFileSync(join(root, "tools", "session-room.html"), "utf8");
  const roomSource = readFileSync(join(root, "js", "session-room.js"), "utf8");

  assert.match(html, /id="sr-tool-board" href="\.\/session-board\.html" target="_blank" rel="noopener">セッションボード<\/a>/);
  assert.match(html, /id="sr-tool-map" href="\.\/map-maker\.html" target="_blank" rel="noopener">マップ作成<\/a>/);
  assert.doesNotMatch(html, /自分のキャラシート/);
  assert.doesNotMatch(html, /id="sr-tool-char"/);
  assert.doesNotMatch(roomSource, /自分のキャラシート/);

  const renderStart = roomSource.indexOf("function renderToolCharacterLinks()");
  const renderEnd = roomSource.indexOf("function resolveActiveCharacterId()");
  assert.ok(renderStart >= 0 && renderEnd > renderStart);
  const renderFn = roomSource.slice(renderStart, renderEnd);
  assert.match(renderFn, /SessionRoomChat\.listRunCharacterSheetLinks\(\s*state\.runCharacterIds/);
  assert.match(renderFn, /if \(!links\.length\) return/);
  assert.match(renderFn, /anchor\.target = link\.target/);
  assert.doesNotMatch(renderFn, /isGm|myCharacterIds|selectedSpeaker/);

  const loadStart = roomSource.indexOf("async function loadSupportingData()");
  const loadEnd = roomSource.indexOf("function startRealtime()");
  assert.ok(loadStart >= 0 && loadEnd > loadStart);
  const loadFn = roomSource.slice(loadStart, loadEnd);
  assert.match(loadFn, /const fromRun = Array\.isArray\(run\?\.characters\)/);
  assert.match(loadFn, /listRunCharacterSheetLinks\(run\.characters/);
  assert.match(loadFn, /state\.runCharacterIds = fromRun/);
  assert.doesNotMatch(loadFn, /runCharacterIds[\s\S]{0,240}isGm/);

  const names = new Map([
    ["c1", { name: "アリス" }],
    ["c2", { name: "ボブ" }],
    ["gone", { name: "削除済み" }]
  ]);
  const links = SessionRoomChat.listRunCharacterSheetLinks(
    ["c2", "c1", "c2", " ", null],
    names
  );
  assert.deepEqual(links.map((link) => link.id), ["c2", "c1"]);
  assert.deepEqual(links.map((link) => link.label), ["ボブ", "アリス"]);
  assert.equal(links[0].href, "../character/detail.html?id=c2");
  assert.equal(links[0].target, "_blank");
  assert.equal(links[0].rel, "noopener");
  assert.equal(links.some((link) => link.id === "gone" || link.label === "削除済み"), false);
  assert.equal(SessionRoomChat.listRunCharacterSheetLinks([], names).length, 0);
  assert.equal(SessionRoomChat.listRunCharacterSheetLinks(null, names).length, 0);

  const unnamed = SessionRoomChat.listRunCharacterSheetLinks(["a/b"], new Map());
  assert.equal(unnamed[0].label, "a/b");
  assert.equal(unnamed[0].href, "../character/detail.html?id=a%2Fb");

  const asGm = SessionRoomChat.listRunCharacterSheetLinks(["c1", "c2"], names);
  const asPl = SessionRoomChat.listRunCharacterSheetLinks(["c1", "c2"], names);
  assert.deepEqual(asGm, asPl);
});

function memoryStorage(initial) {
  const data = new Map(initial || []);
  return {
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(key, String(value));
    }
  };
}

test("Issue #55: チャット位置の保存・復元と旧 side の移行", () => {
  const stage = { width: 1000, height: 800 };
  const box = { width: 360, height: 200 };

  const fresh = StageFloat.loadChatFloatLayout(memoryStorage());
  assert.equal(fresh.anchor, "right");
  assert.equal(fresh.x, null);
  assert.equal(fresh.width, 360);
  assert.equal(fresh.heightRatio, 0.78);
  assert.equal(fresh.minimized, false);
  const freshPos = StageFloat.resolveChatFloatPosition(fresh, stage, box);
  assert.deepEqual(freshPos, { x: 1000 - 360 - 12, y: 12 });

  const legacyLeft = memoryStorage();
  legacyLeft.setItem(StageFloat.CHAT_LAYOUT_KEY, JSON.stringify({
    side: "left",
    width: 400,
    heightRatio: 0.5,
    minimized: true
  }));
  const left = StageFloat.loadChatFloatLayout(legacyLeft);
  assert.equal(left.anchor, "left");
  assert.equal(left.x, null);
  assert.equal(left.width, 400);
  assert.equal(left.heightRatio, 0.5);
  assert.equal(left.minimized, true);
  assert.deepEqual(
    StageFloat.resolveChatFloatPosition(left, stage, { width: 400, height: 34 }),
    { x: 12, y: 12 }
  );
  const leftPos = StageFloat.resolveChatFloatPosition(left, stage, { width: 400, height: 400 });
  StageFloat.saveChatFloatLayout(legacyLeft, {
    x: leftPos.x,
    y: leftPos.y,
    width: left.width,
    heightRatio: left.heightRatio,
    minimized: left.minimized
  });
  const savedLeft = JSON.parse(legacyLeft.getItem(StageFloat.CHAT_LAYOUT_KEY));
  assert.equal(Object.prototype.hasOwnProperty.call(savedLeft, "side"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(savedLeft, "anchor"), false);
  assert.equal(savedLeft.x, 12);
  assert.equal(savedLeft.y, 12);
  assert.equal(savedLeft.width, 400);
  assert.equal(savedLeft.minimized, true);
  const restoredLeft = StageFloat.loadChatFloatLayout(legacyLeft);
  assert.equal(restoredLeft.anchor, null);
  assert.deepEqual(
    StageFloat.resolveChatFloatPosition(restoredLeft, stage, { width: 400, height: 400 }),
    { x: 12, y: 12 }
  );

  const legacyRight = memoryStorage();
  legacyRight.setItem(StageFloat.CHAT_LAYOUT_KEY, JSON.stringify({
    side: "right",
    width: 330,
    heightRatio: 0.6
  }));
  const right = StageFloat.loadChatFloatLayout(legacyRight);
  assert.equal(right.anchor, "right");
  assert.deepEqual(
    StageFloat.resolveChatFloatPosition(right, stage, { width: 330, height: 480 }),
    { x: 1000 - 330 - 12, y: 12 }
  );

  const unresolvedRight = memoryStorage();
  unresolvedRight.setItem(StageFloat.CHAT_LAYOUT_KEY, JSON.stringify({ side: "right" }));
  const unresolved = StageFloat.loadChatFloatLayout(unresolvedRight);
  assert.equal(unresolved.anchor, "right");
  assert.equal(unresolved.x, null);
  assert.equal(unresolved.y, null);
  StageFloat.saveChatFloatLayout(unresolvedRight, unresolved);
  const savedUnresolved = JSON.parse(unresolvedRight.getItem(StageFloat.CHAT_LAYOUT_KEY));
  assert.equal(Object.prototype.hasOwnProperty.call(savedUnresolved, "x"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(savedUnresolved, "y"), false);
  const keptRight = StageFloat.loadChatFloatLayout(unresolvedRight);
  assert.equal(keptRight.anchor, "right");
  assert.deepEqual(
    StageFloat.resolveChatFloatPosition(keptRight, stage, box),
    { x: 628, y: 12 }
  );

  const origin = memoryStorage();
  StageFloat.saveChatFloatLayout(origin, {
    x: 0,
    y: 0,
    width: 360,
    heightRatio: 0.78,
    minimized: false
  });
  const savedOrigin = JSON.parse(origin.getItem(StageFloat.CHAT_LAYOUT_KEY));
  assert.equal(savedOrigin.x, 0);
  assert.equal(savedOrigin.y, 0);

  const parked = memoryStorage();
  parked.setItem(StageFloat.CHAT_LAYOUT_KEY, JSON.stringify({
    x: 120,
    y: 80,
    width: 500,
    heightRatio: 0.9,
    minimized: false
  }));
  const again = StageFloat.loadChatFloatLayout(parked);
  assert.equal(again.anchor, null);
  assert.deepEqual(
    StageFloat.resolveChatFloatPosition(again, stage, { width: 500, height: 300 }),
    { x: 120, y: 80 }
  );
  StageFloat.saveChatFloatLayout(parked, again);
  const roundTrip = StageFloat.loadChatFloatLayout(parked);
  assert.equal(roundTrip.x, 120);
  assert.equal(roundTrip.y, 80);
  assert.equal(roundTrip.width, 500);
  assert.equal(roundTrip.heightRatio, 0.9);

  const preferXY = StageFloat.loadChatFloatLayout({
    getItem: () => JSON.stringify({
      side: "left",
      x: 40,
      y: 70,
      width: 360,
      heightRatio: 0.78
    })
  });
  assert.equal(preferXY.anchor, null);
  assert.deepEqual(
    StageFloat.resolveChatFloatPosition(preferXY, stage, box),
    { x: 40, y: 70 }
  );

  const outside = StageFloat.resolveChatFloatPosition(
    { x: 5000, y: -30, width: 360, heightRatio: 0.78, anchor: null },
    stage,
    box
  );
  assert.deepEqual(outside, { x: 1000 - 360, y: 0 });

  assert.deepEqual(
    StageFloat.clampStageFloatPosition(
      { x: 40, y: 50, width: 1200, height: 900 },
      stage
    ),
    { x: 0, y: 0 }
  );
  assert.deepEqual(
    StageFloat.clampStageFloatPosition(
      { x: 10, y: 20, width: 1100, height: 100 },
      stage
    ),
    { x: 0, y: 20 }
  );

  const broken = memoryStorage([[StageFloat.CHAT_LAYOUT_KEY, "{"]]);
  const fallback = StageFloat.loadChatFloatLayout(broken);
  assert.equal(fallback.anchor, "right");
  assert.equal(fallback.width, 360);
  assert.equal(fallback.x, null);
  assert.equal(StageFloat.loadChatFloatLayout({ getItem: () => "null" }).anchor, "right");
  assert.equal(StageFloat.loadChatFloatLayout({ getItem: () => { throw new Error("no"); } }).width, 360);

  const odd = StageFloat.loadChatFloatLayout({
    getItem: () => JSON.stringify({ side: "middle", width: 10, heightRatio: 5, minimized: 1, x: "no" })
  });
  assert.equal(odd.anchor, "right");
  assert.equal(odd.width, 320);
  assert.equal(odd.heightRatio, 1);
  assert.equal(odd.minimized, true);
  assert.equal(odd.x, null);

  const moved = StageFloat.stageFloatPositionFromPointer({
    clientX: 300,
    clientY: 200,
    offsetX: 10,
    offsetY: 8,
    stageLeft: 0,
    stageTop: 0,
    stageWidth: 1000,
    stageHeight: 800,
    panelWidth: 360,
    panelHeight: 200
  });
  assert.deepEqual(moved, { x: 290, y: 192 });
  const pinned = StageFloat.stageFloatPositionFromPointer({
    clientX: -100,
    clientY: 5000,
    offsetX: 0,
    offsetY: 0,
    stageLeft: 0,
    stageTop: 40,
    stageWidth: 1000,
    stageHeight: 800,
    panelWidth: 360,
    panelHeight: 200
  });
  assert.deepEqual(pinned, { x: 0, y: 600 });

  function el(tag, parent) {
    return {
      tagName: tag,
      parent,
      closest(selector) {
        const tags = selector.split(",").map((part) => part.trim().toLowerCase());
        let node = this;
        while (node) {
          if (tags.includes(String(node.tagName).toLowerCase())) return node;
          node = node.parent;
        }
        return null;
      }
    };
  }
  const header = el("div", null);
  assert.equal(StageFloat.isStageFloatInteractiveTarget(el("span", header)), false);
  assert.equal(StageFloat.isStageFloatInteractiveTarget(el("button", header)), true);
  assert.equal(StageFloat.isStageFloatInteractiveTarget(el("input", el("label", header))), true);

  const html = readFileSync(join(root, "tools", "session-room.html"), "utf8");
  const css = readFileSync(join(root, "css", "style.css"), "utf8");
  const roomSource = readFileSync(join(root, "js", "session-room.js"), "utf8");
  const floatSource = readFileSync(join(root, "js", "stage-float.js"), "utf8");
  assert.match(html, /stage-float\.js/);
  assert.doesNotMatch(html, /sr-chat-side/);
  assert.match(html, /id="sr-chat-minimize"/);
  assert.doesNotMatch(roomSource, /sr-chat-side/);
  assert.match(roomSource, /bindStageFloatDrag/);
  assert.match(roomSource, /isEnabled:\s*\(\)\s*=>\s*!isMobile\(\)/);
  assert.match(css, /resize:\s*both/);
  assert.match(css, /@media \(max-width: 767px\)[\s\S]*\.session-room-chat \{[\s\S]*bottom:\s*0 !important/);
  assert.match(floatSource, /pointerdown/);
  assert.match(floatSource, /pointermove/);
  assert.match(floatSource, /pointerup/);
  assert.match(floatSource, /button, a, input, select, textarea, label/);
});

function documentListTables() {
  return {
    sessionRooms: "session_rooms",
    runs: "runs",
    runPlayers: "run_players",
    sessionMessages: "session_messages",
    sessionMessageDocuments: "session_message_documents"
  };
}

function documentListFixture() {
  const documents = [];
  for (let seq = 1; seq <= 1001; seq += 1) {
    documents.push({
      id: `doc-${seq}`,
      seq,
      kind: "document",
      speaker_label: seq % 2 === 0 ? "探索者" : "GM",
      created_at: new Date(Date.UTC(2026, 0, 1) + seq * 1000).toISOString(),
      body: `BODY-${seq}`,
      title: `資料${seq}`
    });
  }
  const chats = [];
  for (let seq = 1002; seq <= 1081; seq += 1) {
    chats.push({
      id: `chat-${seq}`,
      seq,
      kind: "chat",
      speaker_label: "PL",
      created_at: new Date(Date.UTC(2026, 0, 2) + seq * 1000).toISOString(),
      body: `chat-${seq}`
    });
  }
  return { documents, messages: documents.concat(chats) };
}

function documentListDb(store) {
  const calls = [];
  const room = {
    id: "room-1",
    run_id: "run-1",
    status: "open",
    current_scene_id: null
  };
  const run = { id: "run-1", title: "卓", gm_id: "p-gm", status: "active" };
  const members = [{ player_id: "p-pl", sort_order: 1 }];
  const sb = async (_env, path) => {
    calls.push(path);
    if (path.includes("/session_rooms?")) return okJson([room]);
    if (path.includes("/runs?")) return okJson([run]);
    if (path.includes("/run_players?")) return okJson(members);
    if (path.includes("/session_message_documents?")) {
      const inMatch = path.match(/message_id=in\.\(([^)]*)\)/);
      const wanted = inMatch
        ? inMatch[1].split(",").filter(Boolean).map(decodeURIComponent)
        : null;
      const rows = store.documents
        .filter((doc) => !wanted || wanted.includes(doc.id))
        .map((doc) => (
          path.includes("select=message_id,title")
            ? { message_id: doc.id, title: doc.title }
            : { message_id: doc.id, title: doc.title, body: doc.body }
        ));
      return okJson(rows);
    }
    if (path.includes("/session_messages?")) {
      let rows = store.messages.slice();
      const kindEq = path.match(/kind=eq\.([^&]+)/);
      if (kindEq) {
        rows = rows.filter((row) => row.kind === decodeURIComponent(kindEq[1]));
      } else {
        const kindNeq = path.match(/kind=neq\.([^&]+)/);
        if (kindNeq) {
          rows = rows.filter((row) => row.kind !== decodeURIComponent(kindNeq[1]));
        }
      }
      const lt = path.match(/seq=lt\.(\d+)/);
      if (lt) rows = rows.filter((row) => Number(row.seq) < Number(lt[1]));
      if (path.includes("order=seq.desc")) rows.sort((a, b) => Number(b.seq) - Number(a.seq));
      else rows.sort((a, b) => Number(a.seq) - Number(b.seq));
      const limit = Number((path.match(/[?&]limit=(\d+)/) || [])[1] || rows.length);
      rows = rows.slice(0, limit);
      if (path.includes("select=id,speaker_label,seq,created_at")) {
        rows = rows.map((row) => ({
          id: row.id,
          speaker_label: row.speaker_label,
          seq: row.seq,
          created_at: row.created_at
        }));
      }
      return okJson(rows);
    }
    return okJson([]);
  };
  return { sb, calls };
}

test("Issue #56: 資料一覧は新しい順・メタのみ・チャット初期ページより古い資料も含む", async () => {
  const tables = documentListTables();
  const store = documentListFixture();
  const gmDb = documentListDb(store);
  const listed = await SessionRoomApi.listRoomDocuments(gmDb.sb, {}, tables, {
    playerId: "p-gm",
    roomId: "room-1"
  });
  assert.equal(listed.error, undefined);
  assert.equal(listed.documents.length, 1001);
  assert.equal(listed.documents[0].message_id, "doc-1001");
  assert.equal(listed.documents[0].title, "資料1001");
  assert.equal(listed.documents[0].speaker_label, "GM");
  assert.equal(listed.documents.at(-1).message_id, "doc-1");
  assert.equal(listed.documents.at(-1).title, "資料1");
  for (let index = 1; index < listed.documents.length; index += 1) {
    assert.ok(Number(listed.documents[index - 1].seq) >= Number(listed.documents[index].seq));
  }
  assert.ok(listed.documents.some((row) => row.speaker_label === "探索者"));
  for (const row of listed.documents) {
    assert.deepEqual(
      Object.keys(row).sort(),
      ["created_at", "message_id", "seq", "speaker_label", "title"]
    );
  }
  assert.equal(JSON.stringify(listed.documents).includes("BODY-"), false);

  const docQueries = gmDb.calls.filter((path) => path.includes("kind=eq.document"));
  assert.ok(docQueries.length >= 2, "チャット1ページ分を超える資料は続きも取る");
  assert.match(docQueries[0], /select=id,speaker_label,seq,created_at/);
  assert.match(docQueries[0], /order=seq\.desc/);
  assert.doesNotMatch(docQueries[0], /limit=80/);
  assert.doesNotMatch(docQueries[0], /select=[^&]*body/);
  assert.ok(docQueries.some((path) => /seq=lt\./.test(path)));
  const titleQueries = gmDb.calls.filter((path) => path.includes("/session_message_documents?"));
  assert.ok(titleQueries.length >= 1);
  assert.ok(titleQueries.every((path) => path.includes("select=message_id,title")));
  assert.ok(titleQueries.every((path) => !/select=[^&]*body/.test(path)));

  const pageDb = documentListDb(store);
  const page = await SessionRoomApi.fetchMessages(pageDb.sb, {}, tables, "room-1", {
    latest: true,
    limit: 80
  });
  const pageIds = new Set(page.messages.map((row) => row.id));
  assert.equal(page.messages.length, 80);
  assert.equal(pageIds.has("doc-1"), false);
  assert.equal(pageIds.has("doc-1001"), false);
  assert.equal(listed.documents.some((row) => row.message_id === "doc-1"), true);

  const plDb = documentListDb(store);
  const asPl = await SessionRoomApi.listRoomDocuments(plDb.sb, {}, tables, {
    playerId: "p-pl",
    roomId: "room-1"
  });
  assert.deepEqual(
    asPl.documents.map((row) => row.message_id),
    listed.documents.map((row) => row.message_id)
  );

  const deniedDb = documentListDb(store);
  const denied = await SessionRoomApi.listRoomDocuments(deniedDb.sb, {}, tables, {
    playerId: "p-out",
    roomId: "room-1"
  });
  assert.equal(denied.error.status, 403);
  assert.equal(denied.documents, undefined);
  assert.equal(deniedDb.calls.some((path) => path.includes("session_message")), false);

  const missing = await SessionRoomApi.listRoomDocuments(deniedDb.sb, {}, tables, {
    playerId: "p-gm",
    roomId: ""
  });
  assert.equal(missing.error.status, 400);

  const emptyDb = documentListDb({ documents: [], messages: [] });
  const empty = await SessionRoomApi.listRoomDocuments(emptyDb.sb, {}, tables, {
    playerId: "p-gm",
    roomId: "room-1"
  });
  assert.deepEqual(empty.documents, []);
  assert.equal(emptyDb.calls.some((path) => path.includes("/session_message_documents?")), false);
});

test("Issue #56: Worker の資料一覧ルートと画面タブ", () => {
  assert.match(workerSource, /pathname === "\/api\/session-rooms\/documents"/);
  assert.match(workerSource, /SessionRoomApi\.listRoomDocuments/);
  assert.match(workerSource, /jsonOk\(Array\.isArray\(listed\.documents\)/);
  const listSrc = apiSource.slice(
    apiSource.indexOf("const DOCUMENT_LIST_PAGE_SIZE"),
    apiSource.indexOf("async function insertMessage")
  );
  assert.ok(listSrc.includes("async function listRoomDocuments"));
  assert.match(listSrc, /capability:\s*"read_room"/);
  assert.match(listSrc, /select=id,speaker_label,seq,created_at/);
  assert.match(listSrc, /select=message_id,title/);
  assert.doesNotMatch(listSrc, /select=[^&"']*body/);

  const html = readFileSync(join(root, "tools", "session-room.html"), "utf8");
  const roomSource = readFileSync(join(root, "js", "session-room.js"), "utf8");
  const apiClient = readFileSync(join(root, "js", "session-room-api.js"), "utf8");
  const css = readFileSync(join(root, "css", "style.css"), "utf8");
  assert.match(html, /id="sr-tab-chat"[^>]*>チャット</);
  assert.match(html, /id="sr-tab-docs"[^>]*>資料 \(0\)</);
  assert.match(html, /id="sr-chat-panel"/);
  assert.match(html, /id="sr-docs-panel"[^>]*hidden/);
  assert.match(html, /id="sr-dice-only"/);
  assert.match(apiClient, /function listDocuments\(/);
  assert.match(apiClient, /session-rooms\/documents\?room_id=/);
  assert.match(roomSource, /SessionRoomApi\.listDocuments/);
  assert.match(roomSource, /renderDocumentIndexHtml/);
  assert.match(roomSource, /state\.chatTab = "docs"/);
  assert.match(roomSource, /資料 \(\$\{state\.documents\.length\}\)/);
  assert.match(roomSource, /await loadLogMessages\(\{ replace: true \}\);[\s\S]*await loadDocuments\(\)/);
  assert.match(roomSource, /state\.unread \+= state\.messages\.length - beforeCount/);
  assert.match(roomSource, /sr-chat-input-row.*\.hidden = closed/);
  assert.match(roomSource, /sr-dice-only/);
  assert.match(css, /@media \(max-width: 767px\)[\s\S]*\.session-room-chat-tabs \{ display: flex; \}/);
  assert.doesNotMatch(
    css,
    /@media \(max-width: 767px\)[\s\S]*\.session-room-chat-tab[^{]*\{[^}]*display:\s*none/
  );

  global.Utils = {
    escapeHtml(value) {
      return String(value)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
    },
    renderMultilineText(value) {
      return String(value);
    }
  };
  const card = SessionRoomChat.renderDocumentIndexHtml([{
    message_id: "m-9",
    title: "調査メモ",
    speaker_label: "探索者",
    seq: 9,
    created_at: "2026-03-15T01:02:00.000Z",
    body: "秘密の本文"
  }]);
  assert.match(card, /class="session-room-doc-card"/);
  assert.match(card, /data-message-id="m-9"/);
  assert.match(card, /session-room-doc-title">調査メモ/);
  assert.match(card, /session-room-doc-by">探索者/);
  assert.match(card, /<time /);
  assert.doesNotMatch(card, /秘密の本文/);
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
  assert.match(sqlDoc, /secret_chat' OR body IS NULL/);
  assert.match(sqlDoc, /session_message_secrets_payload_check/);
  const secretChatSql = readFileSync(join(root, "docs", "sql", "session-secret-chat-2026-12.sql.md"), "utf8");
  assert.match(secretChatSql, /ADD COLUMN IF NOT EXISTS body text NULL/);
  assert.match(secretChatSql, /secret_chat/);
  assert.match(secretChatSql, /2026-12-09 に、ユーザーが Supabase Dashboard で適用/);
  assert.match(secretChatSql, /can_view_session_message_secret/);
  assert.doesNotMatch(secretChatSql, /CREATE OR REPLACE FUNCTION public\.can_view_session_message_secret/);
  assert.match(sqlDoc, /can_view_session_message_secret/);
  assert.match(sqlDoc, /visibility text NOT NULL DEFAULT 'gm'/);
  assert.match(sqlDoc, /visible_to_player_ids text\[\] NOT NULL DEFAULT '\{\}'/);
  const visibilitySql = readFileSync(join(root, "docs", "sql", "session-dice-visibility-2026-12.sql.md"), "utf8");
  assert.match(visibilitySql, /ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'gm'/);
  assert.match(visibilitySql, /CHECK \(visibility IN \('gm', 'selected'\)\)/);
  assert.match(visibilitySql, /DROP POLICY IF EXISTS fctzs_session_message_secrets_gm_select/);
  assert.match(visibilitySql, /can_view_session_message_secret\(message_id\)/);
  assert.match(visibilitySql, /本番に未適用/);
  assert.match(sqlDoc, /image_key/);
  assert.match(sqlDoc, /last_seq/);
  assert.match(sqlDoc, /\bstatus\b.*open.*closed|CHECK \(status IN/);
});
