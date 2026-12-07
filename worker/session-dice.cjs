/**
 * Issue #8: サーバー側 CoC ダイス（純粋ロジック）。
 * DB I/O なし。非暗号乱数・動的コード実行による式評価は禁止（WebCrypto と再帰下降のみ）。
 */

"use strict";

const COMMAND_MAX_LEN = 200;
const MAX_DICE_COUNT = 100;
const MAX_SIDES = 1000;
const MIN_SIDES = 2;
const MAX_TERMS = 10;
const MAX_MOD_ABS = 10000;
const TARGET_MIN = 0;
const TARGET_MAX = 999;

const DICE_ERROR = Object.freeze({
  PARSE_ERROR: "parse_error",
  UNKNOWN_PLACEHOLDER: "unknown_placeholder",
  EDITION_UNRESOLVED: "edition_unresolved",
  LIMIT_EXCEEDED: "limit_exceeded"
});

function fail(reason, message) {
  return { ok: false, reason, message: message || reason };
}

/**
 * crypto.getRandomValues + 棄却サンプリングで 1..sides の一様乱数。
 * @param {number} sides
 * @param {{ getRandomValues?: (arr: Uint32Array) => Uint32Array }} [rng]
 */
function rollDie(sides, rng = globalThis.crypto) {
  const n = Number(sides);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`invalid sides: ${sides}`);
  }
  if (!rng || typeof rng.getRandomValues !== "function") {
    throw new Error("crypto.getRandomValues is required");
  }
  const max = 0x100000000;
  const limit = max - (max % n);
  const buf = new Uint32Array(1);
  for (;;) {
    rng.getRandomValues(buf);
    const v = buf[0] >>> 0;
    if (v < limit) return (v % n) + 1;
  }
}

/** 0〜9 の一の位 */
function rollUnitDie(rng) {
  return rollDie(10, rng) - 1;
}

/** 0,10,...,90 の十の位 */
function rollTensDie(rng) {
  return (rollDie(10, rng) - 1) * 10;
}

function combineD100(tens, unit) {
  const total = tens + unit;
  return total === 0 ? 100 : total;
}

/**
 * CoC6 / CoC7 へ正規化。それ以外は null。
 * CharacterStatusParams.normalizeSystem と同じ対応表。
 */
function normalizeCocEdition(system) {
  const s = String(system || "");
  if (s === "CoC6" || s === "クトゥルフ神話TRPG(6版)") return "coc6";
  if (s === "CoC7" || s === "新クトゥルフ神話TRPG(7版)") return "coc7";
  return null;
}

/**
 * 卓シナリオ → キャラ system の順で版を決める。
 * @returns {{ ok: true, edition: 'coc6'|'coc7' } | { ok: false, reason: string, message: string }}
 */
function resolveEdition({ scenarioSystem = null, characterSystem = null } = {}) {
  const fromScenario = normalizeCocEdition(scenarioSystem);
  if (fromScenario) return { ok: true, edition: fromScenario };
  const fromCharacter = normalizeCocEdition(characterSystem);
  if (fromCharacter) return { ok: true, edition: fromCharacter };
  return fail(DICE_ERROR.EDITION_UNRESOLVED, "CoC edition could not be resolved");
}

/**
 * ラベル全体が【】の1組で包まれているか。
 * 先頭の【が末尾の】まで閉じるときだけ true。途中で閉じる【A】【B】は false。
 * 表示側 js/session-room-chat.js の isWholeDiceLabelWrapped と同じ判定。
 */
function isWholeLabelWrapped(label) {
  const text = label != null ? String(label) : "";
  if (text.length < 2 || text[0] !== "【" || text[text.length - 1] !== "】") return false;
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "【") {
      depth += 1;
    } else if (ch === "】") {
      depth -= 1;
      if (depth < 0) return false;
      if (depth === 0 && i !== text.length - 1) return false;
    }
  }
  return depth === 0;
}

/**
 * 保存用ラベル。全体を包む【】が1組あるときだけ外側を外す。
 * 括弧なし、または括弧が途中だけにあるラベルはそのまま。
 */
function unwrapStoredDiceLabel(label) {
  const text = label != null ? String(label) : "";
  if (!isWholeLabelWrapped(text)) return text;
  return text.slice(1, -1);
}

/** 最初の半角／全角スペースで本体とラベルに分割 */
function splitCommandAndLabel(raw) {
  const text = raw != null ? String(raw) : "";
  const match = text.match(/^(\S+)(?:[\u0020\u3000]+(.*))?$/u);
  if (!match) return { body: "", label: "" };
  return {
    body: match[1] || "",
    label: unwrapStoredDiceLabel(match[2] != null ? String(match[2]) : "")
  };
}

function extractPlaceholderNames(expr) {
  const names = [];
  const re = /\{([^{}]+)\}/g;
  let m;
  while ((m = re.exec(String(expr || ""))) !== null) {
    names.push(m[1]);
  }
  return names;
}

/**
 * プレースホルダ解決マップを構築する。
 * 順位: 技能 → パラメータ → 部屋ステータス → シートステータス → attributes
 * 先勝ち（同名は上位が優先）。
 */
function buildPlaceholderMap({
  skills = [],
  params = [],
  roomStatuses = [],
  sheetStatuses = [],
  attributes = []
} = {}) {
  const map = Object.create(null);

  const putIfAbsent = (label, value) => {
    const key = String(label || "").trim();
    if (!key) return;
    if (Object.prototype.hasOwnProperty.call(map, key)) return;
    const num = Number(value);
    if (!Number.isFinite(num)) return;
    map[key] = Math.trunc(num);
  };

  for (const skill of skills) {
    const name = skill?.name != null ? skill.name : skill?.skill_key;
    const value = skill?.display_value ?? skill?.override_value ?? skill?.base_value ?? skill?.value;
    putIfAbsent(name, value);
  }
  for (const row of params) {
    putIfAbsent(row?.label, row?.value);
  }
  for (const row of roomStatuses) {
    putIfAbsent(row?.label, row?.value);
  }
  for (const row of sheetStatuses) {
    putIfAbsent(row?.label, row?.value);
  }
  for (const row of attributes) {
    const key = row?.key != null ? row.key : row?.label;
    const value = row?.value_int != null ? row.value_int : row?.value;
    putIfAbsent(key, value);
  }
  return map;
}

function expandPlaceholders(expr, placeholderMap) {
  const text = String(expr || "");
  const names = extractPlaceholderNames(text);
  if (names.length === 0) return { ok: true, expression: text, used: [] };

  const used = [];
  let out = text;
  for (const name of names) {
    if (!placeholderMap || !Object.prototype.hasOwnProperty.call(placeholderMap, name)) {
      return fail(DICE_ERROR.UNKNOWN_PLACEHOLDER, `unknown placeholder: {${name}}`);
    }
    const value = placeholderMap[name];
    used.push({ name, value });
    out = out.split(`{${name}}`).join(String(value));
  }
  if (/\{[^{}]+\}/.test(out)) {
    return fail(DICE_ERROR.UNKNOWN_PLACEHOLDER, "unresolved placeholder remains");
  }
  return { ok: true, expression: out, used };
}

/**
 * 整数四則（+ - * / と括弧）。除算は都度切り捨て。
 * トークン: 整数 / 演算子 / 括弧のみ。
 */
function evaluateIntegerExpression(input) {
  const src = String(input || "").replace(/\s+/g, "");
  if (!src) return fail(DICE_ERROR.PARSE_ERROR, "empty expression");
  if (!/^[0-9+\-*/()]+$/.test(src)) {
    return fail(DICE_ERROR.PARSE_ERROR, "invalid expression characters");
  }

  let i = 0;
  const peek = () => src[i] || "";
  const consume = () => src[i++];

  function parseNumber() {
    if (!/[0-9]/.test(peek())) return fail(DICE_ERROR.PARSE_ERROR, "expected number");
    let start = i;
    while (/[0-9]/.test(peek())) consume();
    const n = Number(src.slice(start, i));
    if (!Number.isInteger(n)) return fail(DICE_ERROR.PARSE_ERROR, "invalid number");
    return { ok: true, value: n };
  }

  function parseFactor() {
    if (peek() === "(") {
      consume();
      const inner = parseExpr();
      if (!inner.ok) return inner;
      if (peek() !== ")") return fail(DICE_ERROR.PARSE_ERROR, "missing )");
      consume();
      return inner;
    }
    if (peek() === "+") {
      consume();
      return parseFactor();
    }
    if (peek() === "-") {
      consume();
      const inner = parseFactor();
      if (!inner.ok) return inner;
      return { ok: true, value: -inner.value };
    }
    return parseNumber();
  }

  function parseTerm() {
    let left = parseFactor();
    if (!left.ok) return left;
    while (peek() === "*" || peek() === "/") {
      const op = consume();
      const right = parseFactor();
      if (!right.ok) return right;
      if (op === "*") {
        left = { ok: true, value: left.value * right.value };
      } else {
        if (right.value === 0) return fail(DICE_ERROR.PARSE_ERROR, "division by zero");
        left = { ok: true, value: Math.trunc(left.value / right.value) };
      }
    }
    return left;
  }

  function parseExpr() {
    let left = parseTerm();
    if (!left.ok) return left;
    while (peek() === "+" || peek() === "-") {
      const op = consume();
      const right = parseTerm();
      if (!right.ok) return right;
      left = {
        ok: true,
        value: op === "+" ? left.value + right.value : left.value - right.value
      };
    }
    return left;
  }

  const result = parseExpr();
  if (!result.ok) return result;
  if (i !== src.length) return fail(DICE_ERROR.PARSE_ERROR, "trailing input");
  if (!Number.isInteger(result.value)) return fail(DICE_ERROR.PARSE_ERROR, "non-integer result");
  return result;
}

function evaluateTargetExpression(expr, placeholderMap) {
  const names = extractPlaceholderNames(expr);
  if (names.length > 0 && !placeholderMap) {
    return fail(DICE_ERROR.UNKNOWN_PLACEHOLDER, "character required for placeholders");
  }
  const expanded = expandPlaceholders(expr, placeholderMap || Object.create(null));
  if (!expanded.ok) return expanded;
  const evaluated = evaluateIntegerExpression(expanded.expression);
  if (!evaluated.ok) return evaluated;
  const target = evaluated.value;
  if (target < TARGET_MIN || target > TARGET_MAX) {
    return fail(DICE_ERROR.LIMIT_EXCEEDED, `target out of range (${TARGET_MIN}..${TARGET_MAX})`);
  }
  return { ok: true, target, expanded: expanded.expression, used: expanded.used };
}

/**
 * 汎用ダイス式を項に分解する（ダイスを振らない）。
 * 例: 1d3+1d4-1 / 2D6+3 / D100
 */
function parseGenericExpression(body) {
  const src = String(body || "").replace(/\s+/g, "");
  if (!src) return fail(DICE_ERROR.PARSE_ERROR, "empty generic expression");
  if (/[<>]=?|==/.test(src)) {
    return fail(DICE_ERROR.PARSE_ERROR, "comparison not allowed on generic dice");
  }
  if (!/^[0-9dD+\-{}]+$/.test(src)) {
    return fail(DICE_ERROR.PARSE_ERROR, "invalid generic expression");
  }

  const terms = [];
  let i = 0;
  let expectTerm = true;
  let sign = 1;

  while (i < src.length) {
    const ch = src[i];
    if (ch === "+" || ch === "-") {
      if (expectTerm && terms.length === 0 && ch === "-") {
        // 先頭の単項マイナスは定数項の符号として扱う
        sign = -1;
        i += 1;
        continue;
      }
      if (expectTerm) return fail(DICE_ERROR.PARSE_ERROR, "unexpected operator");
      sign = ch === "-" ? -1 : 1;
      i += 1;
      expectTerm = true;
      continue;
    }
    if (!expectTerm) return fail(DICE_ERROR.PARSE_ERROR, "missing operator");

    // プレースホルダ定数 {NAME}
    if (ch === "{") {
      const end = src.indexOf("}", i);
      if (end < 0) return fail(DICE_ERROR.PARSE_ERROR, "unclosed placeholder");
      const name = src.slice(i + 1, end);
      if (!name) return fail(DICE_ERROR.PARSE_ERROR, "empty placeholder");
      terms.push({ sign, kind: "const_placeholder", name });
      i = end + 1;
      expectTerm = false;
      sign = 1;
      continue;
    }

    // 数字または D/d
    let start = i;
    while (i < src.length && /[0-9]/.test(src[i])) i += 1;
    const numText = src.slice(start, i);
    const hasNum = numText.length > 0;

    if (i < src.length && (src[i] === "d" || src[i] === "D")) {
      i += 1;
      const count = hasNum ? Number(numText) : 1;
      if (!Number.isInteger(count) || count < 1) {
        return fail(DICE_ERROR.PARSE_ERROR, "invalid dice count");
      }
      if (count > MAX_DICE_COUNT) {
        return fail(DICE_ERROR.LIMIT_EXCEEDED, `dice count > ${MAX_DICE_COUNT}`);
      }
      const sideStart = i;
      while (i < src.length && /[0-9]/.test(src[i])) i += 1;
      const sidesText = src.slice(sideStart, i);
      if (!sidesText) return fail(DICE_ERROR.PARSE_ERROR, "missing sides");
      const sides = Number(sidesText);
      if (!Number.isInteger(sides)) return fail(DICE_ERROR.PARSE_ERROR, "invalid sides");
      if (sides < MIN_SIDES || sides > MAX_SIDES) {
        return fail(DICE_ERROR.LIMIT_EXCEEDED, `sides out of range (${MIN_SIDES}..${MAX_SIDES})`);
      }
      terms.push({ sign, kind: "dice", count, sides });
      expectTerm = false;
      sign = 1;
      continue;
    }

    if (!hasNum) return fail(DICE_ERROR.PARSE_ERROR, "expected term");
    const value = Number(numText);
    if (!Number.isInteger(value)) return fail(DICE_ERROR.PARSE_ERROR, "invalid const");
    if (Math.abs(value) > MAX_MOD_ABS) {
      return fail(DICE_ERROR.LIMIT_EXCEEDED, `modifier abs > ${MAX_MOD_ABS}`);
    }
    terms.push({ sign, kind: "const", value });
    expectTerm = false;
    sign = 1;
  }

  if (expectTerm || terms.length === 0) {
    return fail(DICE_ERROR.PARSE_ERROR, "incomplete generic expression");
  }
  if (terms.length > MAX_TERMS) {
    return fail(DICE_ERROR.LIMIT_EXCEEDED, `too many terms (max ${MAX_TERMS})`);
  }
  return { ok: true, terms };
}

/**
 * コマンド本体をパースする（ダイスは振らない・プレースホルダは未展開）。
 */
function parseDiceCommand(rawCommand) {
  const raw = rawCommand != null ? String(rawCommand) : "";
  if (!raw.trim()) return fail(DICE_ERROR.PARSE_ERROR, "command required");
  if (raw.length > COMMAND_MAX_LEN) {
    return fail(DICE_ERROR.LIMIT_EXCEEDED, `command too long (max ${COMMAND_MAX_LEN})`);
  }

  const { body, label } = splitCommandAndLabel(raw);
  if (!body) return fail(DICE_ERROR.PARSE_ERROR, "empty command body");

  // 個数指定 CCB[2] 等は v1 非対応
  if (/^CC[BP]?\s*\[/i.test(body)) {
    return fail(DICE_ERROR.PARSE_ERROR, "bonus/penalty count notation not supported");
  }

  const cocMatch = body.match(/^CC([BP])?\s*<=\s*(.+)$/i);
  if (cocMatch) {
    const suffix = (cocMatch[1] || "").toUpperCase();
    const commandKind = suffix === "B" ? "CCB" : suffix === "P" ? "CCP" : "CC";
    const targetExpr = cocMatch[2];
    if (!targetExpr || /[<>]/.test(targetExpr.replace(/<=/g, ""))) {
      // target 内に別の比較は想定しない
    }
    return {
      ok: true,
      type: "coc_check",
      commandKind,
      targetExpr,
      label,
      rawCommand: raw
    };
  }

  // 汎用＋比較は拒否（1d100<=60 等）
  if (/[dD].*[<>]=?|[<>]=?.*[dD]/.test(body) || /<=|>=|==|<|>/.test(body)) {
    return fail(DICE_ERROR.PARSE_ERROR, "comparison not allowed on generic dice");
  }

  const generic = parseGenericExpression(body);
  if (!generic.ok) return generic;
  return {
    ok: true,
    type: "generic",
    terms: generic.terms,
    label,
    rawCommand: raw
  };
}

function outcomeCoc7(roll, target) {
  const special = Math.floor(target / 5);
  const hard = Math.floor(target / 2);
  if (roll === 1) return "critical";
  const fumbleFloor = target < 50 ? 96 : 100;
  if (roll >= fumbleFloor) return "fumble";
  if (roll <= special) return "special";
  if (roll <= hard) return "hard";
  if (roll <= target) return "success";
  return "failure";
}

function outcomeCoc6(roll, target) {
  return roll <= target ? "success" : "failure";
}

/**
 * CoC 判定を実行する。rollParts を渡すと決定的テスト用に乱数を固定できる。
 * rollParts: { unit, tensCandidates: number[] }
 */
function executeCocCheck({
  edition,
  commandKind,
  target,
  label = "",
  rng = globalThis.crypto,
  rollParts = null
} = {}) {
  if (edition !== "coc6" && edition !== "coc7") {
    return fail(DICE_ERROR.EDITION_UNRESOLVED, "invalid edition");
  }
  if (!Number.isInteger(target) || target < TARGET_MIN || target > TARGET_MAX) {
    return fail(DICE_ERROR.LIMIT_EXCEEDED, "target out of range");
  }

  let bonusPenalty = null;
  let needExtraTens = false;
  if (edition === "coc7") {
    if (commandKind === "CCB") {
      bonusPenalty = "bonus";
      needExtraTens = true;
    } else if (commandKind === "CCP") {
      bonusPenalty = "penalty";
      needExtraTens = true;
    }
  }

  let unit;
  let tensCandidates;
  if (rollParts) {
    unit = rollParts.unit;
    tensCandidates = [...rollParts.tensCandidates];
    // 6版や通常判定では追加十の位を採用しない（テスト用 rollParts の余剰も落とす）
    if (!needExtraTens) tensCandidates = tensCandidates.slice(0, 1);
  } else {
    unit = rollUnitDie(rng);
    tensCandidates = [rollTensDie(rng)];
    if (needExtraTens) tensCandidates.push(rollTensDie(rng));
  }

  let tensUsed;
  if (bonusPenalty === "bonus") {
    tensUsed = Math.min(...tensCandidates);
  } else if (bonusPenalty === "penalty") {
    tensUsed = Math.max(...tensCandidates);
  } else {
    tensUsed = tensCandidates[0];
  }

  const roll = combineD100(tensUsed, unit);
  const outcome = edition === "coc7"
    ? outcomeCoc7(roll, target)
    : outcomeCoc6(roll, target);

  /** @type {Record<string, unknown>} */
  const result = {
    version: 1,
    type: "coc_check",
    edition,
    command_kind: commandKind,
    label: label || "",
    target,
    bonus_penalty: bonusPenalty,
    unit_die: unit,
    tens_candidates: tensCandidates,
    tens_used: tensUsed,
    roll,
    outcome
  };
  if (edition === "coc7") {
    result.thresholds = {
      special: Math.floor(target / 5),
      hard: Math.floor(target / 2)
    };
  }
  return { ok: true, dice_result: result };
}

function executeGenericRoll({
  terms,
  label = "",
  placeholderMap = null,
  rng = globalThis.crypto,
  forcedRolls = null
} = {}) {
  const outTerms = [];
  let total = 0;
  let forcedIndex = 0;

  for (const term of terms) {
    const sign = term.sign === -1 ? -1 : 1;
    if (term.kind === "dice") {
      const rolls = [];
      for (let i = 0; i < term.count; i += 1) {
        if (forcedRolls) {
          rolls.push(forcedRolls[forcedIndex++]);
        } else {
          rolls.push(rollDie(term.sides, rng));
        }
      }
      const sub = rolls.reduce((a, b) => a + b, 0);
      total += sign * sub;
      outTerms.push({
        sign,
        dice: { count: term.count, sides: term.sides, rolls }
      });
      continue;
    }

    let value;
    if (term.kind === "const_placeholder") {
      if (!placeholderMap || !Object.prototype.hasOwnProperty.call(placeholderMap, term.name)) {
        return fail(DICE_ERROR.UNKNOWN_PLACEHOLDER, `unknown placeholder: {${term.name}}`);
      }
      value = placeholderMap[term.name];
    } else {
      value = term.value;
    }
    if (!Number.isInteger(value)) {
      return fail(DICE_ERROR.PARSE_ERROR, "invalid const value");
    }
    if (Math.abs(value) > MAX_MOD_ABS) {
      return fail(DICE_ERROR.LIMIT_EXCEEDED, `modifier abs > ${MAX_MOD_ABS}`);
    }
    total += sign * value;
    outTerms.push({ sign, const: value });
  }

  return {
    ok: true,
    dice_result: {
      version: 1,
      type: "generic",
      label: label || "",
      terms: outTerms,
      total
    }
  };
}

/**
 * パース済みコマンド＋文脈から dice_result を作る。
 * エラー時はダイスを振らない（乱数呼び出し前に return）。
 */
function rollParsedCommand(parsed, {
  edition = null,
  placeholderMap = null,
  hasCharacter = false,
  rng = globalThis.crypto,
  rollParts = null,
  forcedRolls = null
} = {}) {
  if (!parsed?.ok) return parsed;

  if (parsed.type === "coc_check") {
    if (!edition) {
      return fail(DICE_ERROR.EDITION_UNRESOLVED, "edition required for CoC check");
    }
    const names = extractPlaceholderNames(parsed.targetExpr);
    if (names.length > 0 && !hasCharacter) {
      return fail(DICE_ERROR.UNKNOWN_PLACEHOLDER, "character required for placeholders");
    }
    const targetEval = evaluateTargetExpression(parsed.targetExpr, placeholderMap);
    if (!targetEval.ok) return targetEval;

    // 6版は CCB/CCP を通常判定として扱う（元の command_kind は残す）
    return executeCocCheck({
      edition,
      commandKind: parsed.commandKind,
      target: targetEval.target,
      label: parsed.label,
      rng,
      rollParts
    });
  }

  if (parsed.type === "generic") {
    const needsPlaceholder = parsed.terms.some((t) => t.kind === "const_placeholder");
    if (needsPlaceholder && !hasCharacter) {
      return fail(DICE_ERROR.UNKNOWN_PLACEHOLDER, "character required for placeholders");
    }
    return executeGenericRoll({
      terms: parsed.terms,
      label: parsed.label,
      placeholderMap,
      rng,
      forcedRolls
    });
  }

  return fail(DICE_ERROR.PARSE_ERROR, "unknown command type");
}

/**
 * 生コマンドから一連の処理（パース〜ロール）。
 */
function rollDiceCommand(rawCommand, options = {}) {
  const parsed = parseDiceCommand(rawCommand);
  if (!parsed.ok) return parsed;
  const rolled = rollParsedCommand(parsed, options);
  if (!rolled.ok) return rolled;
  return {
    ok: true,
    parsed,
    dice_result: rolled.dice_result,
    dice_command: parsed.rawCommand
  };
}

module.exports = {
  COMMAND_MAX_LEN,
  MAX_DICE_COUNT,
  MAX_SIDES,
  MAX_TERMS,
  MAX_MOD_ABS,
  DICE_ERROR,
  rollDie,
  rollUnitDie,
  rollTensDie,
  combineD100,
  normalizeCocEdition,
  resolveEdition,
  splitCommandAndLabel,
  extractPlaceholderNames,
  buildPlaceholderMap,
  expandPlaceholders,
  evaluateIntegerExpression,
  evaluateTargetExpression,
  parseGenericExpression,
  parseDiceCommand,
  outcomeCoc7,
  outcomeCoc6,
  executeCocCheck,
  executeGenericRoll,
  rollParsedCommand,
  rollDiceCommand
};
