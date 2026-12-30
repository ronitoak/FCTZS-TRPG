"use strict";

/**
 * シナリオ分類タグの統制語彙と検証（Issue #149: ジャンルのみ）
 *
 * 語彙の正はこのファイル。DB 上の廃止列（stage 等）はステップ2で SQL 手順書を別途。
 * beginner_fit / stream_fit は対象外。
 */

(function (global) {
  const GENRE_TAGS = Object.freeze([
    "ホラー",
    "コズミックホラー",
    "心理ホラー",
    "民俗ホラー",
    "ゴシックホラー",
    "B級ホラー",
    "パニックホラー",
    "サスペンス",
    "シリアス",
    "ダーク",
    "コメディ",
    "日常",
    "ほのぼの",
    "エモ",
    "ヒューマンドラマ",
    "青春",
    "恋愛",
    "家族",
    "群像劇",
    "ミステリー",
    "探索・調査",
    "謎解き",
    "冒険",
    "アクション・戦闘",
    "脱出",
    "生存",
    "捜査・刑事",
    "犯罪・怪盗",
    "陰謀・カルト",
    "救済",
    "復讐",
    "成長",
    "選択・葛藤",
    "対立・PvP"
  ]);

  /** API・フォームで受け付けない廃止分類列（DB 列は残存） */
  const REMOVED_CLASSIFICATION_FIELDS = Object.freeze([
    "stage",
    "place_format_tags",
    "motif_tags",
    "ho_format_tags",
    "caution_tags"
  ]);

  /** @type {Readonly<Record<string, readonly string[]>>} */
  const CLASSIFICATION_ARRAY_FACETS = Object.freeze({
    genre_tags: GENRE_TAGS
  });

  const CLASSIFICATION_ARRAY_COLUMNS = Object.freeze(
    Object.keys(CLASSIFICATION_ARRAY_FACETS)
  );

  const genreSet = new Set(GENRE_TAGS);

  const VOCABULARY_SET_BY_COLUMN = Object.freeze({
    genre_tags: genreSet
  });

  /**
   * @param {{ field: string, code: string, message: string }} item
   * @returns {{ ok: false, errors: Array<{ field: string, code: string, message: string }> }}
   */
  function fail(...items) {
    return { ok: false, errors: items };
  }

  /**
   * @param {unknown} input
   * @returns {Array<{ field: string, code: string, message: string }>}
   */
  function collectRemovedClassificationFieldErrors(input) {
    const base = input && typeof input === "object" ? /** @type {Record<string, unknown>} */ (input) : {};
    /** @type {Array<{ field: string, code: string, message: string }>} */
    const errors = [];
    for (const field of REMOVED_CLASSIFICATION_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(base, field)) {
        errors.push({
          field,
          code: "removed_field",
          message: `${field} は廃止されました（genre_tags のみ利用可能です）`
        });
      }
    }
    return errors;
  }

  /**
   * @param {unknown} value
   * @param {string} columnKey
   * @param {readonly string[]} vocabulary
   * @returns {{ ok: true, value: string[] } | { ok: false, errors: Array<{ field: string, code: string, message: string }> }}
   */
  function validateClassificationTagArray(value, columnKey, vocabulary) {
    const field = columnKey;
    if (!Array.isArray(value)) {
      return fail({
        field,
        code: "not_array",
        message: `${field} は配列である必要があります`
      });
    }
    /** @type {string[]} */
    const normalized = [];
    const seen = new Set();
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      if (typeof item !== "string") {
        return fail({
          field,
          code: "invalid_element_type",
          message: `${field}[${i}] は文字列である必要があります`
        });
      }
      if (seen.has(item)) {
        return fail({
          field,
          code: "duplicate",
          message: `${field} に重複があります: ${item}`
        });
      }
      if (!vocabulary.includes(item)) {
        return fail({
          field,
          code: "unknown_tag",
          message: `${field} に語彙外の値があります: ${item}`
        });
      }
      seen.add(item);
      normalized.push(item);
    }
    return { ok: true, value: normalized };
  }

  /**
   * PATCH など一部フィールドのみ送る経路用。input に含まれる分類列だけ検証する。
   * @param {unknown} input
   * @returns {{
   *   ok: true,
   *   value: Partial<{ genre_tags: string[] }>
   * } | { ok: false, errors: Array<{ field: string, code: string, message: string }> }}
   */
  function validateScenarioClassificationPartial(input) {
    const base = input && typeof input === "object" ? /** @type {Record<string, unknown>} */ (input) : {};

    /** @type {Array<{ field: string, code: string, message: string }>} */
    const errors = collectRemovedClassificationFieldErrors(base);
    /** @type {Record<string, string[]>} */
    const value = {};

    for (const columnKey of CLASSIFICATION_ARRAY_COLUMNS) {
      if (!Object.prototype.hasOwnProperty.call(base, columnKey)) continue;
      const vocab = CLASSIFICATION_ARRAY_FACETS[columnKey];
      const result = validateClassificationTagArray(base[columnKey], columnKey, vocab);
      if (!result.ok) {
        errors.push(...result.errors);
      } else {
        value[columnKey] = result.value;
      }
    }

    if (errors.length > 0) {
      return { ok: false, errors };
    }

    return { ok: true, value };
  }

  /**
   * @param {unknown} input
   * @returns {{
   *   ok: true,
   *   value: { genre_tags: string[] }
   * } | { ok: false, errors: Array<{ field: string, code: string, message: string }> }}
   */
  function validateScenarioClassification(input) {
    const base = input && typeof input === "object" ? /** @type {Record<string, unknown>} */ (input) : {};

    /** @type {Array<{ field: string, code: string, message: string }>} */
    const errors = collectRemovedClassificationFieldErrors(base);
    /** @type {Record<string, string[]>} */
    const arrays = {};

    for (const columnKey of CLASSIFICATION_ARRAY_COLUMNS) {
      const vocab = CLASSIFICATION_ARRAY_FACETS[columnKey];
      const raw = Object.prototype.hasOwnProperty.call(base, columnKey) ? base[columnKey] : [];
      const result = validateClassificationTagArray(raw, columnKey, vocab);
      if (!result.ok) {
        errors.push(...result.errors);
      } else {
        arrays[columnKey] = result.value;
      }
    }

    if (errors.length > 0) {
      return { ok: false, errors };
    }

    return {
      ok: true,
      value: {
        genre_tags: arrays.genre_tags
      }
    };
  }

  /**
   * @param {Record<string, unknown> | null | undefined} row
   */
  function stripRemovedClassificationFields(row) {
    if (!row || typeof row !== "object") return row;
    const out = { ...row };
    for (const key of REMOVED_CLASSIFICATION_FIELDS) {
      delete out[key];
    }
    return out;
  }

  const api = {
    GENRE_TAGS,
    REMOVED_CLASSIFICATION_FIELDS,
    CLASSIFICATION_ARRAY_FACETS,
    CLASSIFICATION_ARRAY_COLUMNS,
    VOCABULARY_SET_BY_COLUMN,
    collectRemovedClassificationFieldErrors,
    validateClassificationTagArray,
    validateScenarioClassification,
    validateScenarioClassificationPartial,
    stripRemovedClassificationFields
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.ScenarioTags = api;
})(typeof window !== "undefined" ? window : globalThis);