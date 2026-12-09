/**
 * Issue #8 §9 受け入れ: サーバー側 CoC ダイスの純粋ロジック。
 * 外部 API / 実 DB には接続しない。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const crypto = require("node:crypto");

const SD = require("../worker/session-dice.cjs");
const BCDICE = require("../worker/session-dice-bcdice.cjs");
const SR = require("../worker/session-room.cjs");
const SessionRoomApi = require("../worker/session-room-api.cjs");
const SessionRoomChat = require("../js/session-room-chat.js");

const root = join(__dirname, "..");
const diceSource = readFileSync(join(root, "worker", "session-dice.cjs"), "utf8");
const apiSource = readFileSync(join(root, "worker", "session-room-api.cjs"), "utf8");
const workerSource = readFileSync(join(root, "worker", "index.js"), "utf8");

const nodeCrypto = {
  getRandomValues(arr) {
    return crypto.getRandomValues(arr);
  }
};

test("文法: CC / CCB プレースホルダ / STR*5 / 複合汎用 / 個数省略を受理する", () => {
  assert.equal(SD.parseDiceCommand("CC<=60 目星").ok, true);
  assert.equal(SD.parseDiceCommand("CC<=60 目星").type, "coc_check");
  assert.equal(SD.parseDiceCommand("CC<=60 目星").label, "目星");

  assert.equal(SD.parseDiceCommand("CCB<={目星}").ok, true);
  assert.equal(SD.parseDiceCommand("CCB<={目星}").commandKind, "CCB");

  const str5 = SD.parseDiceCommand("CC<={STR}*5");
  assert.equal(str5.ok, true);
  assert.equal(str5.targetExpr, "{STR}*5");

  const compound = SD.parseDiceCommand("1d3+1d4");
  assert.equal(compound.ok, true);
  assert.equal(compound.type, "generic");
  assert.equal(compound.terms.length, 2);

  const omit = SD.parseDiceCommand("1D6");
  assert.equal(omit.ok, true);
  assert.equal(omit.terms[0].count, 1);
  assert.equal(omit.terms[0].sides, 6);

  const d100 = SD.parseDiceCommand("D100");
  assert.equal(d100.ok, true);
  assert.equal(d100.terms[0].count, 1);
  assert.equal(d100.terms[0].sides, 100);
});

test("文法: 汎用＋比較と個数指定は parse_error。全角スペース区切りは受理", () => {
  const cmp = SD.parseDiceCommand("1D100<=60");
  assert.equal(cmp.ok, false);
  assert.equal(cmp.reason, SD.DICE_ERROR.PARSE_ERROR);

  const san = SD.parseDiceCommand("1d100<={SAN} 【正気度ロール】");
  assert.equal(san.ok, false);
  assert.equal(san.reason, SD.DICE_ERROR.PARSE_ERROR);

  const count = SD.parseDiceCommand("CCB[2]<=60");
  assert.equal(count.ok, false);
  assert.equal(count.reason, SD.DICE_ERROR.PARSE_ERROR);

  const zenkaku = SD.parseDiceCommand("CC<={STR}　【STR】");
  assert.equal(zenkaku.ok, true);
  assert.equal(zenkaku.label, "STR");
  assert.equal(zenkaku.targetExpr, "{STR}");
});

test("Issue #41: 全体を包む【】は保存時に1組だけ外す。途中の括弧はそのまま", () => {
  const bracketed = SD.parseDiceCommand("CC<=60 【目星】");
  assert.equal(bracketed.ok, true);
  assert.equal(bracketed.type, "coc_check");
  assert.equal(bracketed.label, "目星");
  assert.equal(bracketed.rawCommand, "CC<=60 【目星】");

  const plain = SD.parseDiceCommand("CC<=60 目星");
  assert.equal(plain.ok, true);
  assert.equal(plain.label, "目星");

  const fullwidth = SD.parseDiceCommand("CC<={STR}　【目星】");
  assert.equal(fullwidth.ok, true);
  assert.equal(fullwidth.label, "目星");
  assert.equal(fullwidth.targetExpr, "{STR}");

  const middle = SD.parseDiceCommand("CC<=60 目星【補足】");
  assert.equal(middle.ok, true);
  assert.equal(middle.label, "目星【補足】");

  const adjacent = SD.parseDiceCommand("CC<=60 【A】【B】");
  assert.equal(adjacent.ok, true);
  assert.equal(adjacent.label, "【A】【B】");

  const generic = SD.parseDiceCommand("1d3+1d4 【ダメージ判定】");
  assert.equal(generic.ok, true);
  assert.equal(generic.type, "generic");
  assert.equal(generic.label, "ダメージ判定");

  const rolled = SD.rollParsedCommand(bracketed, {
    edition: "coc7",
    rollParts: { unit: 2, tensCandidates: [40] }
  });
  assert.equal(rolled.ok, true);
  assert.equal(rolled.dice_result.label, "目星");

  const rolledGeneric = SD.rollParsedCommand(generic, { forcedRolls: [1, 2] });
  assert.equal(rolledGeneric.ok, true);
  assert.equal(rolledGeneric.dice_result.label, "ダメージ判定");
});

test("7版判定の境界: critical / fumble / special / hard / success", () => {
  assert.equal(SD.outcomeCoc7(1, 1), "critical");
  assert.equal(SD.outcomeCoc7(1, 99), "critical");

  assert.equal(SD.outcomeCoc7(96, 49), "fumble");
  assert.equal(SD.outcomeCoc7(96, 50), "failure"); // T=50 は 96 がファンブルではない
  assert.equal(SD.outcomeCoc7(100, 50), "fumble");

  const t = 60;
  const special = Math.floor(t / 5); // 12
  const hard = Math.floor(t / 2); // 30
  assert.equal(SD.outcomeCoc7(special, t), "special");
  assert.equal(SD.outcomeCoc7(special + 1, t), "hard");
  assert.equal(SD.outcomeCoc7(hard, t), "hard");
  assert.equal(SD.outcomeCoc7(hard + 1, t), "success");
  assert.equal(SD.outcomeCoc7(t, t), "success");
  assert.equal(SD.outcomeCoc7(t + 1, t), "failure");
});

test("7版 CCB/CCP: tens_candidates が2要素。ボーナスは小・ペナルティは大", () => {
  const bonus = SD.executeCocCheck({
    edition: "coc7",
    commandKind: "CCB",
    target: 60,
    label: "目星",
    rollParts: { unit: 4, tensCandidates: [70, 20] }
  });
  assert.equal(bonus.ok, true);
  assert.deepEqual(bonus.dice_result.tens_candidates, [70, 20]);
  assert.equal(bonus.dice_result.tens_used, 20);
  assert.equal(bonus.dice_result.roll, 24);
  assert.equal(bonus.dice_result.bonus_penalty, "bonus");
  assert.equal(bonus.dice_result.outcome, "hard"); // floor(60/5)=12 超〜floor(60/2)=30
  assert.deepEqual(bonus.dice_result.thresholds, { special: 12, hard: 30 });

  const penalty = SD.executeCocCheck({
    edition: "coc7",
    commandKind: "CCP",
    target: 60,
    rollParts: { unit: 4, tensCandidates: [20, 70] }
  });
  assert.equal(penalty.ok, true);
  assert.equal(penalty.dice_result.tens_used, 70);
  assert.equal(penalty.dice_result.roll, 74);
  assert.equal(penalty.dice_result.bonus_penalty, "penalty");
  assert.equal(penalty.dice_result.outcome, "failure");
});

test("6版: CCB/CCP を通常判定として受理し outcome は success/failure のみ", () => {
  const ccb = SD.executeCocCheck({
    edition: "coc6",
    commandKind: "CCB",
    target: 50,
    rollParts: { unit: 3, tensCandidates: [40, 90] }
  });
  assert.equal(ccb.ok, true);
  assert.equal(ccb.dice_result.command_kind, "CCB");
  assert.equal(ccb.dice_result.bonus_penalty, null);
  assert.equal(ccb.dice_result.tens_candidates.length, 1);
  assert.equal(ccb.dice_result.roll, 43);
  assert.equal(ccb.dice_result.outcome, "success");
  assert.equal(Object.prototype.hasOwnProperty.call(ccb.dice_result, "thresholds"), false);

  const ccpFail = SD.executeCocCheck({
    edition: "coc6",
    commandKind: "CCP",
    target: 40,
    rollParts: { unit: 0, tensCandidates: [50] }
  });
  assert.equal(ccpFail.dice_result.outcome, "failure");
  assert.ok(["success", "failure"].includes(ccpFail.dice_result.outcome));
});

test("版決定: 卓シナリオが正。無い場合はキャラ。どちらも無ければ edition_unresolved", () => {
  const fromTable = SD.resolveEdition({
    scenarioSystem: "新クトゥルフ神話TRPG(7版)",
    characterSystem: "CoC6"
  });
  assert.equal(fromTable.ok, true);
  assert.equal(fromTable.edition, "coc7");

  const fromChar = SD.resolveEdition({
    scenarioSystem: null,
    characterSystem: "クトゥルフ神話TRPG(6版)"
  });
  assert.equal(fromChar.ok, true);
  assert.equal(fromChar.edition, "coc6");

  const unresolved = SD.resolveEdition({
    scenarioSystem: "エモクロアTRPG",
    characterSystem: null
  });
  assert.equal(unresolved.ok, false);
  assert.equal(unresolved.reason, SD.DICE_ERROR.EDITION_UNRESOLVED);

  // 卓が CoC7 なら CoC6 キャラでも 7版判定
  const rolled = SD.rollDiceCommand("CC<=50", {
    edition: "coc7",
    hasCharacter: false,
    rollParts: { unit: 0, tensCandidates: [0] }
  });
  // rollParts は execute 経路。rollDiceCommand 経由では rollParts を渡す
  const check = SD.executeCocCheck({
    edition: SD.resolveEdition({
      scenarioSystem: "CoC7",
      characterSystem: "CoC6"
    }).edition,
    commandKind: "CC",
    target: 50,
    rollParts: { unit: 1, tensCandidates: [0] }
  });
  assert.equal(check.dice_result.edition, "coc7");
  assert.equal(check.dice_result.outcome, "critical"); // roll 1
  assert.ok(rolled); // silence unused in some runners
});

test("プレースホルダ: 技能→パラメータ→部屋ステータス→シートステータス→attributes の順位", () => {
  const map = SD.buildPlaceholderMap({
    skills: [{ name: "目星", display_value: 60 }],
    params: [{ label: "STR", value: 50 }, { label: "目星", value: 1 }],
    roomStatuses: [{ label: "SAN", value: 40 }, { label: "STR", value: 1 }],
    sheetStatuses: [{ label: "SAN", value: 99 }, { label: "HP", value: 12 }],
    attributes: [{ key: "POW", value_int: 45 }, { key: "HP", value_int: 1 }]
  });
  assert.equal(map["目星"], 60); // 技能が優先
  assert.equal(map.STR, 50); // パラメータが部屋より優先
  assert.equal(map.SAN, 40); // 部屋がシートより優先
  assert.equal(map.HP, 12); // シートが attributes より優先
  assert.equal(map.POW, 45);

  const ok = SD.rollDiceCommand("CCB<={目星}", {
    edition: "coc7",
    hasCharacter: true,
    placeholderMap: map,
    rollParts: { unit: 0, tensCandidates: [10] }
  });
  // rollDiceCommand は rollParts を未対応なので rollParsedCommand を使う
  const parsed = SD.parseDiceCommand("CCB<={目星}");
  const rolled = SD.rollParsedCommand(parsed, {
    edition: "coc7",
    hasCharacter: true,
    placeholderMap: map,
    rollParts: { unit: 0, tensCandidates: [10, 50] }
  });
  assert.equal(rolled.ok, true);
  assert.equal(rolled.dice_result.target, 60);
  assert.equal(ok.ok, true); // 乱数でも成功パス

  const str5 = SD.evaluateTargetExpression("{STR}*5", map);
  assert.equal(str5.ok, true);
  assert.equal(str5.target, 250);

  const missing = SD.rollParsedCommand(SD.parseDiceCommand("CC<={存在しない名前}"), {
    edition: "coc7",
    hasCharacter: true,
    placeholderMap: map
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, SD.DICE_ERROR.UNKNOWN_PLACEHOLDER);

  const noChar = SD.rollParsedCommand(SD.parseDiceCommand("CC<={目星}"), {
    edition: "coc7",
    hasCharacter: false,
    placeholderMap: null
  });
  assert.equal(noChar.ok, false);
  assert.equal(noChar.reason, SD.DICE_ERROR.UNKNOWN_PLACEHOLDER);
});

test("dice_command は未展開の原文のまま（ロール結果の target だけ展開後）", () => {
  const raw = "CC<={STR}*5 【STR×5】";
  const parsed = SD.parseDiceCommand(raw);
  const rolled = SD.rollParsedCommand(parsed, {
    edition: "coc7",
    hasCharacter: true,
    placeholderMap: { STR: 12 },
    rollParts: { unit: 5, tensCandidates: [30] }
  });
  assert.equal(parsed.rawCommand, raw);
  assert.equal(rolled.dice_result.target, 60);
  assert.equal(rolled.dice_result.label, "STR×5");
});

test("Issue #41: 保存ラベルは表示で【】を1組だけ付ける。過去の括弧込みも二重にしない", () => {
  const fresh = SessionRoomChat.formatDiceResult({
    type: "coc_check",
    target: 60,
    roll: 42,
    outcome: "success",
    label: "目星"
  });
  assert.equal(fresh, "1d100<=60 【目星】 ＞ 42 ＞ 成功");

  const legacy = SessionRoomChat.formatDiceResult({
    type: "coc_check",
    target: 60,
    roll: 42,
    outcome: "success",
    label: "【目星】"
  });
  assert.equal(legacy, "1d100<=60 【目星】 ＞ 42 ＞ 成功");

  const generic = SessionRoomChat.formatDiceResult({
    type: "generic",
    label: "ダメージ判定",
    total: 5,
    terms: [
      { sign: 1, dice: { count: 1, sides: 3, rolls: [2] } },
      { sign: 1, dice: { count: 1, sides: 4, rolls: [3] } }
    ]
  });
  assert.equal(generic, "1d3(2)+1d4(3) = 5 【ダメージ判定】");

  const legacyGeneric = SessionRoomChat.formatDiceResult({
    type: "generic",
    label: "【ダメージ判定】",
    total: 5,
    terms: [
      { sign: 1, dice: { count: 1, sides: 3, rolls: [2] } },
      { sign: 1, dice: { count: 1, sides: 4, rolls: [3] } }
    ]
  });
  assert.equal(legacyGeneric, "1d3(2)+1d4(3) = 5 【ダメージ判定】");

  const middle = SessionRoomChat.formatDiceResult({
    type: "coc_check",
    target: 60,
    roll: 10,
    outcome: "special",
    label: "目星【補足】"
  });
  assert.equal(middle, "1d100<=60 【目星【補足】】 ＞ 10 ＞ スペシャル");
});

test("秘匿: PL 向け表現に dice_result キーが出ない。GM には出る", () => {
  const secretMsg = {
    id: "m-secret",
    room_id: "room",
    seq: 9,
    kind: "secret_dice",
    dice_command: "CC<={目星}",
    dice_result: null,
    speaker_label: "GM",
    body: null
  };
  const result = {
    version: 1,
    type: "coc_check",
    edition: "coc7",
    target: 60,
    roll: 23,
    outcome: "success"
  };
  const pl = SR.presentMessageForViewer(secretMsg, result, false);
  assert.equal(Object.prototype.hasOwnProperty.call(pl, "dice_result"), false);
  assert.equal(pl.dice_command, "CC<={目星}");
  assert.deepEqual(SR.findSecretLeaksInPayload({ messages: [pl] }), []);

  const gm = SR.presentMessageForViewer(secretMsg, result, true);
  assert.deepEqual(gm.dice_result, result);
  assert.equal(gm.visibility, "gm");

  // GM / PL どちらも秘匿を振れる
  assert.equal(SR.roleCan("pl", "post_secret_dice"), true);
  assert.equal(SR.roleCan("gm", "post_secret_dice"), true);
  assert.equal(SR.roleCan("pl", "post_dice"), true);
});

test("乱数: 非暗号乱数・動的コード評価を呼ばない。棄却サンプリングの分布スモーク", () => {
  // コメント中の禁止語ではなく、呼び出し形だけを見る
  assert.doesNotMatch(diceSource, /(?<![\w.])Math\.random\s*\(/);
  assert.doesNotMatch(diceSource, /(?<![\w.])eval\s*\(/);
  assert.doesNotMatch(diceSource, /new\s+Function\s*\(/);
  assert.match(diceSource, /getRandomValues/);

  const counts = new Map();
  const sides = 6;
  const n = 6000;
  for (let i = 0; i < n; i += 1) {
    const v = SD.rollDie(sides, nodeCrypto);
    counts.set(v, (counts.get(v) || 0) + 1);
  }
  assert.equal(counts.size, 6);
  const expected = n / sides;
  for (let face = 1; face <= sides; face += 1) {
    const c = counts.get(face);
    assert.ok(c > expected * 0.7, `face ${face} too rare: ${c}`);
    assert.ok(c < expected * 1.3, `face ${face} too common: ${c}`);
  }
});

test("上限: 個数101・面数1001・項数11は limit_exceeded", () => {
  assert.equal(SD.parseDiceCommand("101d6").reason, SD.DICE_ERROR.LIMIT_EXCEEDED);
  assert.equal(SD.parseDiceCommand("1d1001").reason, SD.DICE_ERROR.LIMIT_EXCEEDED);

  const eleven = "1d6+1d6+1d6+1d6+1d6+1d6+1d6+1d6+1d6+1d6+1d6";
  assert.equal(SD.parseDiceCommand(eleven).reason, SD.DICE_ERROR.LIMIT_EXCEEDED);

  const longCmd = `CC<=${"1".repeat(200)}`;
  assert.equal(SD.parseDiceCommand(longCmd).reason, SD.DICE_ERROR.LIMIT_EXCEEDED);

  const targetOver = SD.evaluateTargetExpression("1000", {});
  assert.equal(targetOver.reason, SD.DICE_ERROR.LIMIT_EXCEEDED);
});

test("汎用ロール: 個別出目を残し合計のみ（成否なし）", () => {
  const parsed = SD.parseDiceCommand("1d3+1d4-1 ダメージ");
  const rolled = SD.rollParsedCommand(parsed, {
    forcedRolls: [2, 3]
  });
  assert.equal(rolled.ok, true);
  assert.equal(rolled.dice_result.type, "generic");
  assert.equal(rolled.dice_result.total, 4);
  assert.equal(rolled.dice_result.terms[0].dice.rolls[0], 2);
  assert.equal(rolled.dice_result.terms[1].dice.rolls[0], 3);
  assert.equal(rolled.dice_result.terms[2].const, 1);
  assert.equal(rolled.dice_result.terms[2].sign, -1);
  assert.equal(Object.prototype.hasOwnProperty.call(rolled.dice_result, "outcome"), false);
});

test("整数式: 除算は都度切り捨て。括弧可", () => {
  assert.equal(SD.evaluateIntegerExpression("(5+3)/2").value, 4);
  assert.equal(SD.evaluateIntegerExpression("5+3/2").value, 6); // 3/2=1 → 5+1
  assert.equal(SD.evaluateIntegerExpression("({x})".replace("{x}", "7")).value, 7);
  assert.equal(SD.evaluateTargetExpression("({DEX}+{STR})/2", { DEX: 5, STR: 4 }).target, 4);
});

test("0+0 の出目は 100", () => {
  assert.equal(SD.combineD100(0, 0), 100);
  const r = SD.executeCocCheck({
    edition: "coc7",
    commandKind: "CC",
    target: 50,
    rollParts: { unit: 0, tensCandidates: [0] }
  });
  assert.equal(r.dice_result.roll, 100);
  assert.equal(r.dice_result.outcome, "fumble");
});

test("Worker / API が POST /api/session-dice-rolls と理由コードを公開する", () => {
  assert.match(workerSource, /\/api\/session-dice-rolls/);
  assert.match(workerSource, /SessionRoomApi\.postDiceRoll/);
  assert.match(apiSource, /postDiceRoll/);
  assert.match(apiSource, /loadPlaceholderContext/);
  assert.match(apiSource, /resolveEditionForRun/);
  assert.match(apiSource, /session-dice\.cjs/);
  assert.match(workerSource, /error\.reason/);
  assert.match(workerSource, /invalid_visibility|normalizeDiceVisibility|visibility: body\?\.visibility/);
  assert.doesNotMatch(workerSource, /body\?\.secret/);
  assert.match(apiSource, /visibility/);
  assert.match(apiSource, /visible_to_player_ids/);
});

const DICE_TABLES = Object.freeze({
  sessionMessages: "session_messages",
  sessionMessageSecrets: "session_message_secrets"
});

const LEGACY_DICE_ENV = Object.freeze({ DICE_ENGINE: "legacy" });

function diceRollBase() {
  return {
    room: { id: "room-1", status: "open" },
    run: { id: "run-1", gm_id: "p-gm", status: "active" },
    role: "pl",
    playerId: "p-pl",
    command: "1d6",
    participantIds: ["p-gm", "p-pl", "p-a", "p-b"]
  };
}

test("不正な公開範囲は 400 invalid_visibility で行を作らない", async () => {
  const calls = [];
  const sb = async (_env, path, options = {}) => {
    calls.push({ path, method: options.method || "GET", body: options.body });
    return { res: { ok: true, status: 201 }, text: "[]" };
  };
  const cases = [
    { visibility: "friends" },
    { visibility: "selected", visibleToPlayerIds: [] },
    { visibility: "selected", visibleToPlayerIds: ["p-stranger"] },
    { visibility: "selected", visibleToPlayerIds: "p-a" },
    { visibility: 1 }
  ];
  for (const extra of cases) {
    const posted = await SessionRoomApi.postDiceRoll(sb, {}, DICE_TABLES, {
      ...diceRollBase(),
      ...extra
    });
    assert.equal(posted.error.status, 400, JSON.stringify(extra));
    assert.equal(posted.error.reason, "invalid_visibility");
  }
  assert.equal(calls.length, 0);
});

test("PL の gm / selected は 403 にならず、全員公開は secret 行を作らない", async () => {
  const calls = [];
  const sb = async (_env, path, options = {}) => {
    const method = options.method || "GET";
    calls.push({ path: String(path), method, body: options.body });
    if (method === "POST" && String(path).includes("session_messages")) {
      const row = options.body[0];
      return {
        res: { ok: true, status: 201 },
        text: JSON.stringify([{
          id: "m1",
          room_id: row.room_id,
          seq: 3,
          kind: row.kind,
          dice_command: row.dice_command,
          dice_result: row.dice_result,
          sender_player_id: row.sender_player_id,
          speaker_label: row.speaker_label,
          body: null
        }])
      };
    }
    if (method === "POST" && String(path).includes("session_message_secrets")) {
      return {
        res: { ok: true, status: 201 },
        text: JSON.stringify([{ message_id: "m1" }])
      };
    }
    return { res: { ok: true, status: 200 }, text: "[]" };
  };

  const publicRoll = await SessionRoomApi.postDiceRoll(sb, LEGACY_DICE_ENV, DICE_TABLES, {
    ...diceRollBase(),
    visibility: "all"
  });
  assert.equal(publicRoll.kind, "dice");
  assert.equal(publicRoll.message.kind, "dice");
  assert.equal(publicRoll.message.dice_result.total >= 1, true);
  assert.equal(calls.some((c) => c.path.includes("session_message_secrets")), false);

  calls.length = 0;
  const gmOnly = await SessionRoomApi.postDiceRoll(sb, LEGACY_DICE_ENV, DICE_TABLES, {
    ...diceRollBase(),
    role: "pl",
    playerId: "p-pl",
    visibility: "gm"
  });
  assert.equal(gmOnly.error, undefined);
  assert.equal(gmOnly.kind, "secret_dice");
  assert.equal(gmOnly.message.visibility, "gm");
  assert.ok(gmOnly.message.dice_result);
  assert.equal(gmOnly.message.dice_result == null, false);
  const secretBody = calls.find((c) => c.path.includes("session_message_secrets"))?.body?.[0];
  assert.equal(secretBody.visibility, "gm");
  assert.deepEqual(secretBody.visible_to_player_ids, []);
  assert.equal(Object.prototype.hasOwnProperty.call(secretBody, "body"), false);
  assert.equal(calls.find((c) => c.path.includes("session_messages"))?.body?.[0].dice_result, null);
  assert.equal(calls.find((c) => c.path.includes("session_messages"))?.body?.[0].kind, "secret_dice");

  calls.length = 0;
  const selected = await SessionRoomApi.postDiceRoll(sb, LEGACY_DICE_ENV, DICE_TABLES, {
    ...diceRollBase(),
    role: "pl",
    visibility: "selected",
    visibleToPlayerIds: ["p-a", "p-b"]
  });
  assert.equal(selected.error, undefined);
  assert.equal(selected.kind, "secret_dice");
  assert.deepEqual(selected.message.visible_to_player_ids, ["p-a", "p-b"]);
  const selectedBody = calls.find((c) => c.path.includes("session_message_secrets"))?.body?.[0];
  assert.equal(selectedBody.visibility, "selected");
  assert.deepEqual(selectedBody.visible_to_player_ids, ["p-a", "p-b"]);
  assert.equal(selectedBody.dice_result.type, "generic");
  assert.equal(Object.prototype.hasOwnProperty.call(selectedBody, "body"), false);
});

test("画面は結果がある秘匿だけ出目を描き、無いときは秘匿とだけ出す", () => {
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
    kind: "secret_dice",
    dice_command: "1d6",
    seq: 1,
    speaker_label: "PL",
    sender_player_id: "p-pl"
  }, { isGm: true, myPlayerId: "p-other" });
  assert.match(hidden, /秘匿/);
  assert.doesNotMatch(hidden, /session-room-line-dice/);

  const shown = SessionRoomChat.renderMessageHtml({
    kind: "secret_dice",
    dice_command: "1d6",
    dice_result: { type: "generic", total: 4, terms: [{ sign: 1, dice: { count: 1, sides: 6, rolls: [4] } }] },
    seq: 2,
    speaker_label: "PL",
    sender_player_id: "p-pl"
  }, { isGm: false, myPlayerId: "p-pl" });
  assert.match(shown, /session-room-line-dice/);
  assert.match(shown, /1d6\(4\) = 4/);
  assert.doesNotMatch(shown, /class="session-room-line-secret"/);

  const html = readFileSync(join(root, "tools", "session-room.html"), "utf8");
  const roomSource = readFileSync(join(root, "js", "session-room.js"), "utf8");
  const apiClient = readFileSync(join(root, "js", "session-room-api.js"), "utf8");
  assert.match(html, /id="sr-visibility"/);
  assert.match(html, /参加者を選ぶ/);
  assert.match(html, /GMのみ/);
  assert.doesNotMatch(html, /id="sr-secret"/);
  assert.match(roomSource, /readDiceVisibility/);
  assert.match(roomSource, /resetDiceVisibility/);
  assert.doesNotMatch(roomSource, /sr-secret/);
  assert.match(apiClient, /visibility/);
  assert.doesNotMatch(apiClient, /secret:\s*Boolean/);
});

const bcdiceAdapterSource = readFileSync(join(root, "worker", "session-dice-bcdice.cjs"), "utf8");
const paletteSource = readFileSync(join(root, "js", "ccfolia-palette.js"), "utf8");
const wranglerSource = readFileSync(join(root, "worker", "wrangler.toml"), "utf8");

test("Issue #67: Cthulhu と Cthulhu7th だけを静的に読み、DICE_ENGINE の既定は bcdice", () => {
  assert.match(bcdiceAdapterSource, /game_system\/Cthulhu["']/);
  assert.match(bcdiceAdapterSource, /game_system\/Cthulhu7th["']/);
  assert.doesNotMatch(bcdiceAdapterSource, /require\([^)]*(?:dynamic_loader|static_loader)/);
  assert.doesNotMatch(bcdiceAdapterSource, /new DynamicLoader|new StaticLoader/);
  assert.doesNotMatch(bcdiceAdapterSource, /require\([^)]*game_system\/(?!Cthulhu)/);
  assert.doesNotMatch(bcdiceAdapterSource, /evaluateTargetExpression|evaluateIntegerExpression/);
  assert.match(apiSource, /session-dice-bcdice\.cjs/);
  assert.match(apiSource, /diceEngineFromEnv/);
  assert.match(wranglerSource, /DICE_ENGINE\s*=\s*"bcdice"/);
  assert.equal(BCDICE.diceEngineFromEnv({}), "bcdice");
  assert.equal(BCDICE.diceEngineFromEnv({ DICE_ENGINE: "bcdice" }), "bcdice");
  assert.equal(BCDICE.diceEngineFromEnv({ DICE_ENGINE: " legacy " }), "legacy");
  assert.equal(BCDICE.systemForEdition("coc6").ID, "Cthulhu");
  assert.equal(BCDICE.systemForEdition("coc7").ID, "Cthulhu7th");
  assert.equal(BCDICE.systemForEdition("other"), null);
  // パレット生成は変更しない
  assert.match(paletteSource, /CCB<=\$\{/);
  assert.match(paletteSource, /buildCocPaletteCommands/);
});

test("Issue #67: プレースホルダ展開後のコマンドを変換せず BCDice に渡す", () => {
  const missing = BCDICE.prepareBcdiceCommand("CC<={目星}", {
    hasCharacter: true,
    placeholderMap: {}
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, SD.DICE_ERROR.UNKNOWN_PLACEHOLDER);

  const noChar = BCDICE.prepareBcdiceCommand("CC<={目星}", { hasCharacter: false });
  assert.equal(noChar.ok, false);
  assert.equal(noChar.reason, SD.DICE_ERROR.UNKNOWN_PLACEHOLDER);

  const expanded = BCDICE.prepareBcdiceCommand("CCB<={STR}*5 【STR × 5】", {
    hasCharacter: true,
    placeholderMap: { STR: 12 }
  });
  assert.equal(expanded.ok, true);
  assert.equal(expanded.expression, "CCB<=12*5 【STR × 5】");
  assert.equal(expanded.raw, "CCB<={STR}*5 【STR × 5】");

  const tooLong = BCDICE.prepareBcdiceCommand(`CC<=${"1".repeat(200)}`);
  assert.equal(tooLong.reason, SD.DICE_ERROR.LIMIT_EXCEEDED);
  assert.equal(BCDICE.prepareBcdiceCommand("   ").reason, SD.DICE_ERROR.PARSE_ERROR);
});

test("Issue #67: 6版・7版の CC と個数指定、CCB/CCP の破棄、choice、故障ナンバー", () => {
  const coc7 = BCDICE.evaluateBcdiceCommand("coc7", "CC<=50 【目星】");
  assert.equal(coc7.ok, true);
  assert.equal(coc7.kind, "dice");
  assert.equal(coc7.dice_result.version, 2);
  assert.equal(coc7.dice_result.engine, "bcdice");
  assert.equal(coc7.dice_result.system, "Cthulhu7th");
  assert.match(coc7.dice_result.text, /^\(1D100<=50\)/);
  assert.equal(Object.prototype.hasOwnProperty.call(coc7.dice_result, "secret"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(coc7.dice_result, "thresholds"), false);
  assert.ok(coc7.dice_result.rands.length >= 1);
  assert.equal(typeof coc7.dice_result.rands[0].value, "number");
  assert.equal(typeof coc7.dice_result.rands[0].sides, "number");

  const bonus = BCDICE.evaluateBcdiceCommand("coc7", "CC(1)<=50");
  assert.equal(bonus.kind, "dice");
  assert.match(bonus.dice_result.text, /ボーナス・ペナルティダイス\[1\]/);
  const penalty = BCDICE.evaluateBcdiceCommand("coc7", "CC(-1)<=75");
  assert.match(penalty.dice_result.text, /ボーナス・ペナルティダイス\[-1\]/);

  assert.equal(BCDICE.evaluateBcdiceCommand("coc7", "CCB<=50").kind, "chat");
  assert.equal(BCDICE.evaluateBcdiceCommand("coc7", "CCP<=75").kind, "chat");
  assert.equal(BCDICE.evaluateBcdiceCommand("coc6", "CCP<=50").kind, "chat");
  assert.equal(BCDICE.evaluateBcdiceCommand("coc7", "こんにちは").kind, "chat");

  const coc6 = BCDICE.evaluateBcdiceCommand("coc6", "CCB<=50 【目星】");
  assert.equal(coc6.kind, "dice");
  assert.equal(coc6.dice_result.system, "Cthulhu");
  assert.match(coc6.dice_result.text, /\(1D100<=50\)/);

  const coc6Formula = BCDICE.evaluateBcdiceCommand("coc6", "CCB<=12*5 【STR × 5】");
  assert.equal(coc6Formula.kind, "dice");
  assert.match(coc6Formula.dice_result.text, /\(1D100<=60\)/);

  const broken = BCDICE.evaluateBcdiceCommand("coc6", "CC(2)<=80");
  assert.equal(broken.kind, "dice");
  assert.match(broken.dice_result.text, /故障ナンバー\[2\]/);

  const choice = BCDICE.evaluateBcdiceCommand("coc7", "choice[赤,青]");
  assert.equal(choice.kind, "dice");
  assert.match(choice.dice_result.text, /choice\[赤,青\]/);
  assert.deepEqual(
    choice.dice_result.rands.map((pair) => pair.sides),
    [2]
  );

  const secretPrefix = BCDICE.evaluateBcdiceCommand("coc7", "SCC<=50");
  assert.equal(secretPrefix.kind, "dice");
  assert.equal(Object.prototype.hasOwnProperty.call(secretPrefix.dice_result, "secret"), false);

  const boom = BCDICE.evaluateBcdiceCommand("coc7", "100000d6");
  assert.equal(boom.ok, false);
  assert.equal(boom.reason, BCDICE.BCDICE_ERROR);

  assert.equal(
    BCDICE.evaluateBcdiceCommand(null, "1d6").reason,
    SD.DICE_ERROR.EDITION_UNRESOLVED
  );
});

test("Issue #67: 7版の成功度が text に出る", () => {
  const words = ["レギュラー成功", "ハード成功", "イクストリーム成功", "クリティカル", "ファンブル", "失敗"];
  const seen = new Map();
  for (let i = 0; i < 8000 && seen.size < words.length; i += 1) {
    const rolled = BCDICE.evaluateBcdiceCommand("coc7", "CC<=50");
    assert.equal(rolled.kind, "dice");
    const text = rolled.dice_result.text;
    for (const word of words) {
      if (!text.includes(word) || seen.has(word)) continue;
      seen.set(word, rolled.dice_result);
    }
  }
  for (const word of words) {
    assert.ok(seen.has(word), `text に ${word} が現れない`);
  }
  assert.equal(seen.get("クリティカル").critical, true);
  assert.equal(seen.get("クリティカル").success, true);
  assert.equal(seen.get("ファンブル").fumble, true);
  assert.equal(seen.get("ファンブル").failure, true);
  assert.equal(seen.get("失敗").failure, true);
  assert.equal(seen.get("失敗").fumble, false);
  assert.equal(seen.get("レギュラー成功").success, true);
  assert.equal(seen.get("ハード成功").success, true);
  assert.equal(seen.get("イクストリーム成功").success, true);
  assert.equal(seen.get("レギュラー成功").critical, false);
});

test("Issue #67: v2 は text と四フラグの色。v1 のチップは出さない。旧形式は残す", () => {
  const v2 = {
    version: 2,
    engine: "bcdice",
    system: "Cthulhu7th",
    text: "(1D100<=50) ボーナス・ペナルティダイス[0] ＞ 13 ＞ ハード成功",
    success: true,
    failure: false,
    critical: false,
    fumble: false,
    rands: [{ value: 1, sides: 10 }, { value: 3, sides: 10 }],
    thresholds: { special: 10, hard: 25 }
  };
  assert.equal(SessionRoomChat.formatDiceResult(v2), v2.text);
  assert.equal(SessionRoomChat.diceResultToneClass(v2), " is-success");
  assert.equal(SessionRoomChat.diceResultToneClass({ ...v2, critical: true }), " is-critical");
  assert.equal(
    SessionRoomChat.diceResultToneClass({ ...v2, success: false, failure: true, fumble: true }),
    " is-fumble"
  );
  assert.equal(
    SessionRoomChat.diceResultToneClass({ ...v2, success: false, failure: true, critical: false }),
    " is-failure"
  );
  assert.equal(
    SessionRoomChat.diceResultToneClass({ version: 2, success: false, failure: false, critical: false, fumble: false, text: "(1D6) ＞ 4" }),
    ""
  );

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
  const html = SessionRoomChat.renderMessageHtml({
    kind: "dice",
    dice_command: "CC<=50 【目星】",
    dice_result: v2,
    seq: 4,
    speaker_label: "PL",
    sender_player_id: "p-pl"
  });
  assert.match(html, /session-room-line-dice is-success/);
  assert.match(html, /ハード成功/);
  assert.doesNotMatch(html, /thresholds|special|チップ/);
  assert.match(html, /CC&lt;=50 【目星】/);

  const v1 = SessionRoomChat.formatDiceResult({
    type: "coc_check",
    target: 60,
    roll: 42,
    outcome: "success",
    label: "目星",
    thresholds: { special: 12, hard: 30 }
  });
  assert.equal(v1, "1d100<=60 【目星】 ＞ 42 ＞ 成功");
  assert.equal(SessionRoomChat.diceResultToneClass({ type: "coc_check", outcome: "success" }), "");
  const generic = SessionRoomChat.formatDiceResult({
    type: "generic",
    label: "ダメージ判定",
    total: 5,
    terms: [{ sign: 1, dice: { count: 1, sides: 6, rolls: [5] } }]
  });
  assert.equal(generic, "1d6(5) = 5 【ダメージ判定】");

  assert.equal(SessionRoomChat.looksLikeDiceCommand("choice[赤,青]"), true);
  assert.equal(SessionRoomChat.looksLikeDiceCommand("CC(1)<=50"), true);
  assert.equal(SessionRoomChat.looksLikeDiceCommand("CCB<=50"), true);
  assert.equal(SessionRoomChat.looksLikeDiceCommand("1d3+1d4 【ダメージ判定】"), true);
  assert.equal(SessionRoomChat.looksLikeDiceCommand("こんにちは"), false);
});

const BCDICE_TABLES = Object.freeze({
  sessionMessages: "session_messages",
  sessionMessageSecrets: "session_message_secrets",
  scenarios: "scenarios",
  characters: "characters",
  characterSkillList: "character_skill_list",
  characterSkills: "character_skills",
  characterStatusParams: "character_status_params",
  sessionRoomStatuses: "session_room_statuses",
  characterAttributes: "character_attributes"
});

function bcdiceRoomSb({ system = "新クトゥルフ神話TRPG(7版)", character = null, skills = [] } = {}) {
  const calls = [];
  const sb = async (_env, path, options = {}) => {
    const method = options.method || "GET";
    const target = String(path);
    calls.push({ path: target, method, body: options.body });
    if (method === "GET" && target.includes("/scenarios")) {
      return {
        res: { ok: true, status: 200 },
        text: JSON.stringify([{ id: "sc-1", system }])
      };
    }
    if (method === "GET" && target.includes("/characters?")) {
      return {
        res: { ok: true, status: 200 },
        text: JSON.stringify(character ? [character] : [])
      };
    }
    if (method === "GET" && target.includes("character_skill_list")) {
      return { res: { ok: true, status: 200 }, text: JSON.stringify(skills) };
    }
    if (method === "POST" && target.includes("session_messages")) {
      const row = options.body[0];
      return {
        res: { ok: true, status: 201 },
        text: JSON.stringify([{
          id: "m-bcdice",
          room_id: row.room_id,
          seq: 8,
          kind: row.kind,
          body: row.body ?? null,
          dice_command: row.dice_command,
          dice_result: row.dice_result,
          sender_player_id: row.sender_player_id,
          speaker_label: row.speaker_label
        }])
      };
    }
    if (method === "POST" && target.includes("session_message_secrets")) {
      return { res: { ok: true, status: 201 }, text: JSON.stringify([{ message_id: "m-bcdice" }]) };
    }
    return { res: { ok: true, status: 200 }, text: "[]" };
  };
  return { sb, calls };
}

function bcdicePostBase(extra = {}) {
  return {
    room: { id: "room-1", status: "open" },
    run: { id: "run-1", gm_id: "p-gm", status: "active", scenario_id: "sc-1" },
    role: "pl",
    playerId: "p-pl",
    participantIds: ["p-gm", "p-pl", "p-a", "p-b"],
    ...extra
  };
}

test("Issue #67: 投稿は v2 を保存し、null はチャット、未解決と例外は 400 で行を作らない", async () => {
  const skillRoom = bcdiceRoomSb({
    character: { id: "c1", system: "CoC7", name: "探索者" },
    skills: [{ name: "目星", display_value: 60 }]
  });
  const rolled = await SessionRoomApi.postDiceRoll(skillRoom.sb, {}, BCDICE_TABLES, bcdicePostBase({
    command: "CC<={目星} 【目星】",
    senderCharacterId: "c1",
    visibility: "all"
  }));
  assert.equal(rolled.kind, "dice");
  assert.equal(rolled.dice_result.version, 2);
  assert.equal(rolled.dice_result.system, "Cthulhu7th");
  assert.match(rolled.dice_result.text, /\(1D100<=60\)/);
  assert.equal(rolled.message.dice_command, "CC<={目星} 【目星】");
  const messageBody = skillRoom.calls.find((call) => call.method === "POST" && call.path.includes("session_messages")).body[0];
  assert.equal(messageBody.dice_command, "CC<={目星} 【目星】");
  assert.equal(messageBody.dice_result.version, 2);
  assert.equal(skillRoom.calls.some((call) => call.path.includes("session_message_secrets")), false);

  const chatRoom = bcdiceRoomSb();
  const chat = await SessionRoomApi.postDiceRoll(chatRoom.sb, {}, BCDICE_TABLES, bcdicePostBase({
    command: "CCB<=50",
    visibility: "all"
  }));
  assert.equal(chat.kind, "chat");
  assert.equal(chat.message.kind, "chat");
  assert.equal(chat.message.body, "CCB<=50");
  assert.equal(chat.dice_result, null);
  const chatRow = chatRoom.calls.find((call) => call.method === "POST" && call.path.includes("session_messages")).body[0];
  assert.equal(chatRow.kind, "chat");
  assert.equal(chatRow.body, "CCB<=50");
  assert.equal(chatRow.dice_result, null);
  assert.equal(chatRoom.calls.some((call) => call.path.includes("session_message_secrets")), false);

  const missingRoom = bcdiceRoomSb({
    character: { id: "c1", system: "CoC7", name: "探索者" },
    skills: []
  });
  const missing = await SessionRoomApi.postDiceRoll(missingRoom.sb, {}, BCDICE_TABLES, bcdicePostBase({
    command: "CC<={存在しない}",
    senderCharacterId: "c1"
  }));
  assert.equal(missing.error.status, 400);
  assert.equal(missing.error.reason, SD.DICE_ERROR.UNKNOWN_PLACEHOLDER);
  assert.equal(missingRoom.calls.some((call) => call.method === "POST"), false);

  const plainRoom = bcdiceRoomSb();
  const noChar = await SessionRoomApi.postDiceRoll(plainRoom.sb, {}, BCDICE_TABLES, bcdicePostBase({
    command: "CC<={目星}"
  }));
  assert.equal(noChar.error.reason, SD.DICE_ERROR.UNKNOWN_PLACEHOLDER);
  assert.equal(plainRoom.calls.some((call) => call.method === "POST"), false);

  const otherRoom = bcdiceRoomSb({ system: "ソード・ワールド" });
  const other = await SessionRoomApi.postDiceRoll(otherRoom.sb, {}, BCDICE_TABLES, bcdicePostBase({
    command: "1d6"
  }));
  assert.equal(other.error.status, 400);
  assert.equal(other.error.reason, SD.DICE_ERROR.EDITION_UNRESOLVED);
  assert.equal(otherRoom.calls.some((call) => call.method === "POST"), false);

  const throwRoom = bcdiceRoomSb();
  const thrown = await SessionRoomApi.postDiceRoll(throwRoom.sb, {}, BCDICE_TABLES, bcdicePostBase({
    command: "100000d6"
  }));
  assert.equal(thrown.error.status, 400);
  assert.equal(thrown.error.reason, BCDICE.BCDICE_ERROR);
  assert.equal(throwRoom.calls.some((call) => call.method === "POST"), false);
});

test("Issue #73: BCDice が受理しない文は、gm / selected なら secret_chat。全員は公開 chat", async () => {
  const gmRoom = bcdiceRoomSb();
  const gmOnly = await SessionRoomApi.postDiceRoll(gmRoom.sb, {}, BCDICE_TABLES, bcdicePostBase({
    command: "CCB<=50",
    visibility: "gm",
    speakerLabel: "探索者",
    senderCharacterId: "c1"
  }));
  assert.equal(gmOnly.error, undefined);
  assert.equal(gmOnly.kind, "secret_chat");
  assert.equal(gmOnly.dice_result, null);
  assert.equal(gmOnly.message.kind, "secret_chat");
  assert.equal(gmOnly.message.body, "CCB<=50");
  assert.equal(gmOnly.message.speaker_label, "探索者");
  const gmRow = gmRoom.calls.find((call) => call.method === "POST" && call.path.includes("session_messages")).body[0];
  assert.equal(gmRow.kind, "secret_chat");
  assert.equal(gmRow.body, null);
  assert.equal(gmRow.dice_command, null);
  assert.equal(gmRow.dice_result, null);
  const gmSecret = gmRoom.calls.find((call) => call.path.includes("session_message_secrets")).body[0];
  assert.equal(gmSecret.body, "CCB<=50");
  assert.equal(gmSecret.visibility, "gm");
  assert.deepEqual(gmSecret.visible_to_player_ids, []);
  assert.equal(Object.prototype.hasOwnProperty.call(gmSecret, "dice_result"), false);

  const selectedRoom = bcdiceRoomSb();
  const selected = await SessionRoomApi.postDiceRoll(selectedRoom.sb, {}, BCDICE_TABLES, bcdicePostBase({
    command: "CCP<=40",
    visibility: "selected",
    visibleToPlayerIds: ["p-a"]
  }));
  assert.equal(selected.kind, "secret_chat");
  assert.equal(selected.message.body, "CCP<=40");
  assert.deepEqual(selected.message.visible_to_player_ids, ["p-a"]);
  const selectedRow = selectedRoom.calls.find((call) => call.method === "POST" && call.path.includes("session_messages")).body[0];
  assert.equal(selectedRow.kind, "secret_chat");
  assert.equal(selectedRow.body, null);
  const selectedSecret = selectedRoom.calls.find((call) => call.path.includes("session_message_secrets")).body[0];
  assert.equal(selectedSecret.body, "CCP<=40");
  assert.equal(selectedSecret.visibility, "selected");
  assert.deepEqual(selectedSecret.visible_to_player_ids, ["p-a"]);
  const outsider = SR.presentMessageForViewer(
    {
      id: "m-bcdice",
      kind: "secret_chat",
      body: null,
      sender_player_id: "p-pl",
      speaker_label: "PL"
    },
    selectedSecret,
    { isGm: false, playerId: "p-b" }
  );
  assert.equal(outsider.kind, "secret_chat");
  assert.equal(Object.prototype.hasOwnProperty.call(outsider, "body"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(outsider, "visibility"), false);

  const publicRoom = bcdiceRoomSb();
  const everyone = await SessionRoomApi.postDiceRoll(publicRoom.sb, {}, BCDICE_TABLES, bcdicePostBase({
    command: "CCB<=50",
    visibility: "all"
  }));
  assert.equal(everyone.kind, "chat");
  assert.equal(everyone.message.body, "CCB<=50");
  const publicRow = publicRoom.calls.find((call) => call.method === "POST" && call.path.includes("session_messages")).body[0];
  assert.equal(publicRow.kind, "chat");
  assert.equal(publicRow.body, "CCB<=50");
  assert.equal(publicRoom.calls.some((call) => call.path.includes("session_message_secrets")), false);

  const legacyRoom = bcdiceRoomSb();
  const legacyMiss = await SessionRoomApi.postDiceRoll(legacyRoom.sb, { DICE_ENGINE: "legacy" }, BCDICE_TABLES, bcdicePostBase({
    command: "1D100<=60",
    visibility: "gm"
  }));
  assert.equal(legacyMiss.error.status, 400);
  assert.equal(legacyMiss.error.reason, SD.DICE_ERROR.PARSE_ERROR);
  assert.equal(legacyRoom.calls.some((call) => call.method === "POST"), false);

  const legacyRollRoom = bcdiceRoomSb();
  const legacyRoll = await SessionRoomApi.postDiceRoll(legacyRollRoom.sb, { DICE_ENGINE: "legacy" }, BCDICE_TABLES, bcdicePostBase({
    command: "CCB<=50",
    visibility: "gm"
  }));
  assert.equal(legacyRoll.kind, "secret_dice");
  const legacySecret = legacyRollRoom.calls.find((call) => call.path.includes("session_message_secrets")).body[0];
  assert.equal(Object.prototype.hasOwnProperty.call(legacySecret, "body"), false);
  assert.equal(legacySecret.dice_result.command_kind, "CCB");
});

test("Issue #67: 秘匿3態は公開範囲だけで決まり、見えない相手に dice_result が無い", async () => {
  const publicRoom = bcdiceRoomSb();
  const publicRoll = await SessionRoomApi.postDiceRoll(publicRoom.sb, {}, BCDICE_TABLES, bcdicePostBase({
    command: "SCC<=50",
    visibility: "all"
  }));
  assert.equal(publicRoll.kind, "dice");
  assert.equal(publicRoll.message.kind, "dice");
  assert.equal(publicRoll.dice_result.version, 2);
  assert.equal(Object.prototype.hasOwnProperty.call(publicRoll.dice_result, "secret"), false);
  assert.equal(publicRoom.calls.some((call) => call.path.includes("session_message_secrets")), false);

  const gmRoom = bcdiceRoomSb();
  const gmOnly = await SessionRoomApi.postDiceRoll(gmRoom.sb, {}, BCDICE_TABLES, bcdicePostBase({
    command: "CC<=50",
    visibility: "gm"
  }));
  assert.equal(gmOnly.kind, "secret_dice");
  assert.equal(gmOnly.message.visibility, "gm");
  assert.equal(gmOnly.message.dice_result.version, 2);
  const gmMessage = gmRoom.calls.find((call) => call.method === "POST" && call.path.includes("session_messages")).body[0];
  assert.equal(gmMessage.dice_result, null);
  assert.equal(gmMessage.kind, "secret_dice");
  const gmSecret = gmRoom.calls.find((call) => call.path.includes("session_message_secrets")).body[0];
  assert.equal(gmSecret.visibility, "gm");
  assert.equal(gmSecret.dice_result.version, 2);
  assert.equal(Object.prototype.hasOwnProperty.call(gmSecret.dice_result, "secret"), false);

  const hidden = SR.presentMessageForViewer(
    {
      id: "m-bcdice",
      room_id: "room-1",
      seq: 8,
      kind: "secret_dice",
      dice_command: "CC<=50",
      dice_result: null,
      sender_player_id: "p-pl",
      body: null
    },
    gmSecret,
    { isGm: false, playerId: "p-other" }
  );
  assert.equal(Object.prototype.hasOwnProperty.call(hidden, "dice_result"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(hidden, "visibility"), false);

  const selectedRoom = bcdiceRoomSb();
  const selected = await SessionRoomApi.postDiceRoll(selectedRoom.sb, {}, BCDICE_TABLES, bcdicePostBase({
    command: "1d6",
    visibility: "selected",
    visibleToPlayerIds: ["p-a"]
  }));
  assert.equal(selected.kind, "secret_dice");
  assert.deepEqual(selected.message.visible_to_player_ids, ["p-a"]);
  const selectedSecret = selectedRoom.calls.find((call) => call.path.includes("session_message_secrets")).body[0];
  assert.equal(selectedSecret.visibility, "selected");
  assert.deepEqual(selectedSecret.visible_to_player_ids, ["p-a"]);
  assert.equal(selectedSecret.dice_result.version, 2);
  assert.match(selectedSecret.dice_result.text, /\(1D6\)/);

  const outsider = SR.presentMessageForViewer(
    {
      id: "m-bcdice",
      kind: "secret_dice",
      dice_command: "1d6",
      dice_result: null,
      sender_player_id: "p-pl"
    },
    selectedSecret,
    { isGm: false, playerId: "p-b" }
  );
  assert.equal(Object.prototype.hasOwnProperty.call(outsider, "dice_result"), false);
  const invitee = SR.presentMessageForViewer(
    {
      id: "m-bcdice",
      kind: "secret_dice",
      dice_command: "1d6",
      dice_result: null,
      sender_player_id: "p-pl"
    },
    selectedSecret,
    { isGm: false, playerId: "p-a" }
  );
  assert.equal(invitee.dice_result.version, 2);
});

test("Issue #67: DICE_ENGINE=legacy は独自実装の v1 に戻る", async () => {
  const room = bcdiceRoomSb();
  const generic = await SessionRoomApi.postDiceRoll(room.sb, LEGACY_DICE_ENV, BCDICE_TABLES, bcdicePostBase({
    command: "1d6"
  }));
  assert.equal(generic.kind, "dice");
  assert.equal(generic.dice_result.version, 1);
  assert.equal(generic.dice_result.type, "generic");
  assert.equal(generic.dice_result.total >= 1, true);

  const checkRoom = bcdiceRoomSb();
  const check = await SessionRoomApi.postDiceRoll(checkRoom.sb, { DICE_ENGINE: "legacy" }, BCDICE_TABLES, bcdicePostBase({
    command: "CC<=60 目星"
  }));
  assert.equal(check.dice_result.type, "coc_check");
  assert.equal(check.dice_result.edition, "coc7");
  assert.equal(check.dice_result.version, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(check.dice_result, "engine"), false);

  // 判定のみフィルタは kind のまま。v2 も dice 行としてログに出る。
  assert.deepEqual(SR.DICE_FILTER_KINDS, ["dice", "secret_dice"]);
  const logHtml = SessionRoomChat.renderMessagesHtml([
    {
      kind: "chat",
      body: "通常",
      seq: 1,
      speaker_label: "PL",
      created_at: "2026-12-09T00:00:00.000Z"
    },
    {
      kind: "dice",
      dice_command: "CC<=50",
      dice_result: {
        version: 2,
        text: "(1D100<=50) ＞ 40 ＞ レギュラー成功",
        success: true,
        failure: false,
        critical: false,
        fumble: false
      },
      seq: 2,
      speaker_label: "PL",
      created_at: "2026-12-09T00:01:00.000Z"
    }
  ], { showTime: true });
  assert.match(logHtml, /レギュラー成功/);
  assert.match(logHtml, /session-room-line-time/);
});
