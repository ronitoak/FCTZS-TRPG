"use strict";

/**
 * Worker 向けシナリオ分類の検証（語彙の正は ../js/scenario-tags.js）
 */
const ScenarioTags = require("../js/scenario-tags.js");

const CLASSIFICATION_BODY_KEYS = Object.freeze(["genre_tags"]);

/** リクエスト body に廃止分類列が含まれるか（検証・PATCH 分岐用） */
const REMOVED_CLASSIFICATION_BODY_KEYS = ScenarioTags.REMOVED_CLASSIFICATION_FIELDS;

function bodyTouchesClassification(body) {
  if (!body || typeof body !== "object") return false;
  if (CLASSIFICATION_BODY_KEYS.some((key) => Object.prototype.hasOwnProperty.call(body, key))) {
    return true;
  }
  return REMOVED_CLASSIFICATION_BODY_KEYS.some((key) =>
    Object.prototype.hasOwnProperty.call(body, key)
  );
}

/**
 * POST /api/scenarios 用。genre_tags を検証し、保存オブジェクト用の値を返す。
 * @param {Record<string, unknown>} body
 * @returns {{ ok: true, value: Record<string, unknown> } | { ok: false, errors: Array<{ field: string, code: string, message: string }> }}
 */
function buildValidatedClassificationForInsert(body) {
  const input = {
    genre_tags: body.genre_tags
  };
  for (const key of REMOVED_CLASSIFICATION_BODY_KEYS) {
    if (Object.prototype.hasOwnProperty.call(body, key)) {
      input[key] = body[key];
    }
  }
  const result = ScenarioTags.validateScenarioClassification(input);
  if (!result.ok) return result;
  return { ok: true, value: result.value };
}

/**
 * PATCH scenarios 用。送られた分類列のみ検証する。
 * @param {Record<string, unknown>} body
 */
function buildValidatedClassificationPatch(body) {
  const partialInput = {};
  for (const key of CLASSIFICATION_BODY_KEYS) {
    if (Object.prototype.hasOwnProperty.call(body, key)) {
      partialInput[key] = body[key];
    }
  }
  for (const key of REMOVED_CLASSIFICATION_BODY_KEYS) {
    if (Object.prototype.hasOwnProperty.call(body, key)) {
      partialInput[key] = body[key];
    }
  }
  return ScenarioTags.validateScenarioClassificationPartial(partialInput);
}

/**
 * 廃止列を除去したシナリオ行（API 返却用）
 * @param {unknown} data
 */
function sanitizeScenarioClassificationResponse(data) {
  if (Array.isArray(data)) {
    return data.map((row) => ScenarioTags.stripRemovedClassificationFields(row));
  }
  return ScenarioTags.stripRemovedClassificationFields(
    data && typeof data === "object" ? /** @type {Record<string, unknown>} */ (data) : null
  );
}

/**
 * PATCH body から廃止分類列を落とす（他フィールドはそのまま）
 * @param {Record<string, unknown>} body
 */
function omitRemovedClassificationKeysFromPatchBody(body) {
  if (!body || typeof body !== "object") return body;
  const next = { ...body };
  for (const key of REMOVED_CLASSIFICATION_BODY_KEYS) {
    delete next[key];
  }
  return next;
}

module.exports = {
  ScenarioTags,
  CLASSIFICATION_BODY_KEYS,
  REMOVED_CLASSIFICATION_BODY_KEYS,
  bodyTouchesClassification,
  buildValidatedClassificationForInsert,
  buildValidatedClassificationPatch,
  sanitizeScenarioClassificationResponse,
  omitRemovedClassificationKeysFromPatchBody
};