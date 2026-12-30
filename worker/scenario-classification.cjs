"use strict";

/**
 * Worker 向けシナリオ分類の検証（語彙の正は ../js/scenario-tags.js）
 */
const { createRequire } = require("module");

const requireFromRepo = createRequire(__filename);
const ScenarioTags = requireFromRepo("../js/scenario-tags.js");

const CLASSIFICATION_BODY_KEYS = Object.freeze([
  "genre_tags",
  "stage",
  "place_format_tags",
  "motif_tags",
  "ho_format_tags",
  "caution_tags"
]);

function bodyTouchesClassification(body) {
  if (!body || typeof body !== "object") return false;
  return CLASSIFICATION_BODY_KEYS.some((key) => Object.prototype.hasOwnProperty.call(body, key));
}

/**
 * POST /api/scenarios 用。分類6列を検証し、保存オブジェクト用の値を返す。
 * @param {Record<string, unknown>} body
 * @returns {{ ok: true, value: Record<string, unknown> } | { ok: false, errors: Array<{ field: string, code: string, message: string }> }}
 */
function buildValidatedClassificationForInsert(body) {
  const system = typeof body.system === "string" ? body.system : "";
  const result = ScenarioTags.validateScenarioClassification({
    system,
    genre_tags: body.genre_tags,
    stage: body.stage,
    place_format_tags: body.place_format_tags,
    motif_tags: body.motif_tags,
    ho_format_tags: body.ho_format_tags,
    caution_tags: body.caution_tags
  });
  if (!result.ok) return result;
  return { ok: true, value: result.value };
}

/**
 * PATCH scenarios 用。送られた分類列のみ検証する。
 * @param {Record<string, unknown>} body
 * @param {string} systemForMmg MMG 制約判定用のシステム（既存行または body.system）
 */
function buildValidatedClassificationPatch(body, systemForMmg) {
  const system = typeof systemForMmg === "string" ? systemForMmg : "";
  const partialInput = { system };
  for (const key of CLASSIFICATION_BODY_KEYS) {
    if (Object.prototype.hasOwnProperty.call(body, key)) {
      partialInput[key] = body[key];
    }
  }
  return ScenarioTags.validateScenarioClassificationPartial(partialInput);
}

module.exports = {
  ScenarioTags,
  CLASSIFICATION_BODY_KEYS,
  bodyTouchesClassification,
  buildValidatedClassificationForInsert,
  buildValidatedClassificationPatch
};