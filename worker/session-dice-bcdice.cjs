/**
 * Issue #67: セッションルームのダイスを npm bcdice で評価する。
 * DynamicLoader / StaticLoader は使わない。Cthulhu と Cthulhu7th だけを静的に読む。
 * 乱数は BCDice 標準（試験導入の決定 A）。CCB/CCP の互換変換はしない（決定 D）。
 */

"use strict";

const SD = require("./session-dice.cjs");

require("bcdice/lib/base");
require("bcdice/lib/bcdice/game_system/Cthulhu");
require("bcdice/lib/bcdice/game_system/Cthulhu7th");

const internal = require("bcdice/lib/internal");
const { getGameSystemClass } = require("bcdice/lib/loader/loader");
const cthulhuJa = require("bcdice/lib/bcdice/i18n/Cthulhu.ja_jp.json");

// 6版の「故障」などは翻訳テーブル側。7版の成功度文言はゲームシステム内に直書き。
internal.I18n.$load_translation(JSON.stringify(cthulhuJa));

const BCDICE_ENGINE = "bcdice";
const LEGACY_ENGINE = "legacy";
const BCDICE_ERROR = "bcdice_error";

const GAME_SYSTEMS = Object.freeze({
  coc6: getGameSystemClass(internal.BCDice.GameSystem.$const_get("Cthulhu")),
  coc7: getGameSystemClass(internal.BCDice.GameSystem.$const_get("Cthulhu7th"))
});

function fail(reason, message) {
  return { ok: false, reason, message: message || reason };
}

/**
 * wrangler の DICE_ENGINE。legacy 以外（未設定を含む）は bcdice。
 * @param {{ DICE_ENGINE?: string } | null | undefined} env
 * @returns {"bcdice" | "legacy"}
 */
function diceEngineFromEnv(env) {
  const raw = env && env.DICE_ENGINE != null ? String(env.DICE_ENGINE).trim().toLowerCase() : "";
  return raw === LEGACY_ENGINE ? LEGACY_ENGINE : BCDICE_ENGINE;
}

function systemForEdition(edition) {
  if (edition === "coc6" || edition === "coc7") return GAME_SYSTEMS[edition];
  return null;
}

/**
 * プレースホルダ展開まで。未解決は 400 相当。BCDice はまだ呼ばない。
 * 展開後の文字列を、変換せず eval に渡す。
 */
function prepareBcdiceCommand(rawCommand, {
  placeholderMap = null,
  hasCharacter = false
} = {}) {
  const raw = rawCommand != null ? String(rawCommand) : "";
  if (!raw.trim()) return fail(SD.DICE_ERROR.PARSE_ERROR, "command required");
  if (raw.length > SD.COMMAND_MAX_LEN) {
    return fail(SD.DICE_ERROR.LIMIT_EXCEEDED, `command too long (max ${SD.COMMAND_MAX_LEN})`);
  }
  const names = SD.extractPlaceholderNames(raw);
  if (names.length > 0 && !hasCharacter) {
    return fail(SD.DICE_ERROR.UNKNOWN_PLACEHOLDER, "character required for placeholders");
  }
  const expanded = SD.expandPlaceholders(raw, placeholderMap || Object.create(null));
  if (!expanded.ok) return expanded;
  return { ok: true, raw, expression: expanded.expression };
}

function flag(value) {
  return value === true;
}

function mapRands(rands) {
  if (!Array.isArray(rands)) return [];
  const out = [];
  for (const pair of rands) {
    if (!Array.isArray(pair) || pair.length < 2) continue;
    const value = Number(pair[0]);
    const sides = Number(pair[1]);
    if (!Number.isInteger(value) || !Number.isInteger(sides)) continue;
    out.push({ value, sides });
  }
  return out;
}

/**
 * 展開済みコマンドを BCDice に渡す。
 * null はダイスではない（通常発言）。例外は bcdice_error。
 * secret フラグは結果に残さない。
 */
function evaluateBcdiceCommand(edition, expression) {
  const system = systemForEdition(edition);
  if (!system) {
    return fail(SD.DICE_ERROR.EDITION_UNRESOLVED, "CoC edition could not be resolved");
  }
  let result;
  try {
    result = system.eval(expression);
  } catch (_) {
    return fail(BCDICE_ERROR, "bcdice eval failed");
  }
  if (result == null) return { ok: true, kind: "chat" };

  const systemId = system.ID != null ? String(system.ID) : (edition === "coc6" ? "Cthulhu" : "Cthulhu7th");
  return {
    ok: true,
    kind: "dice",
    dice_result: {
      version: 2,
      engine: BCDICE_ENGINE,
      system: systemId,
      text: result.text != null ? String(result.text) : "",
      success: flag(result.success),
      failure: flag(result.failure),
      critical: flag(result.critical),
      fumble: flag(result.fumble),
      rands: mapRands(result.rands)
    }
  };
}

module.exports = {
  BCDICE_ENGINE,
  LEGACY_ENGINE,
  BCDICE_ERROR,
  diceEngineFromEnv,
  systemForEdition,
  prepareBcdiceCommand,
  evaluateBcdiceCommand
};
