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

  const publicRoll = await SessionRoomApi.postDiceRoll(sb, {}, DICE_TABLES, {
    ...diceRollBase(),
    visibility: "all"
  });
  assert.equal(publicRoll.kind, "dice");
  assert.equal(publicRoll.message.kind, "dice");
  assert.equal(publicRoll.message.dice_result.total >= 1, true);
  assert.equal(calls.some((c) => c.path.includes("session_message_secrets")), false);

  calls.length = 0;
  const gmOnly = await SessionRoomApi.postDiceRoll(sb, {}, DICE_TABLES, {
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
  assert.equal(calls.find((c) => c.path.includes("session_messages"))?.body?.[0].dice_result, null);
  assert.equal(calls.find((c) => c.path.includes("session_messages"))?.body?.[0].kind, "secret_dice");

  calls.length = 0;
  const selected = await SessionRoomApi.postDiceRoll(sb, {}, DICE_TABLES, {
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
