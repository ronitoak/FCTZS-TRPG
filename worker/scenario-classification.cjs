"use strict";

/**
 * Worker 向けシナリオ分類の検証（語彙の正は ../js/scenario-tags.js）
 */
const ScenarioTags = require("../js/scenario-tags.js");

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

/** 分類列を送らず system だけ MMG に変える PATCH か */
function isSystemOnlyPatchToMmg(body) {
  if (!body || typeof body !== "object") return false;
  if (!Object.prototype.hasOwnProperty.call(body, "system")) return false;
  if (body.system !== ScenarioTags.MMG_SYSTEM) return false;
  return !bodyTouchesClassification(body);
}

/**
 * system のみ MMG へ変える PATCH 時、既存行の stage / 秘匿HO が MMG と両立するか。
 * @param {{ system?: string, stage?: string | null, ho_format_tags?: string[] } | null | undefined} existingRow
 */
function validateExistingRowForSystemOnlyMmgPatch(existingRow) {
  if (!existingRow || typeof existingRow !== "object") {
    return { ok: true };
  }
  const existingSystem = typeof existingRow.system === "string" ? existingRow.system : "";
  if (existingSystem === ScenarioTags.MMG_SYSTEM) {
    return { ok: true };
  }
  const stage = existingRow.stage;
  const hasStage = stage !== null && stage !== undefined && stage !== "";
  const ho = existingRow.ho_format_tags;
  const hasSecretHo = Array.isArray(ho) && ho.includes(ScenarioTags.SECRET_HO_TAG);
  if (!hasStage && !hasSecretHo) {
    return { ok: true };
  }
  return {
    ok: false,
    errors: [
      {
        field: "system",
        code: "mmg_incompatible_existing_classification",
        message:
          "マーダーミステリー（MMG）では舞台（stage）と秘匿HOを設定できません。システムをMMGに変更する前に、これらの分類を外してください。"
      }
    ]
  };
}

module.exports = {
  ScenarioTags,
  CLASSIFICATION_BODY_KEYS,
  bodyTouchesClassification,
  buildValidatedClassificationForInsert,
  buildValidatedClassificationPatch,
  isSystemOnlyPatchToMmg,
  validateExistingRowForSystemOnlyMmgPatch
};