"use strict";

/**
 * シナリオ分類タグの統制語彙と検証（Issue #140 ステップ1）
 *
 * 語彙の正はこのファイル。変更時は docs/sql/scenario-classification-2026-12.sql.md
 * の CHECK 制約も同じ PR で更新すること。
 *
 * DB 列: genre_tags, stage, place_format_tags, motif_tags, ho_format_tags, caution_tags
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

  const STAGE_OPTIONS = Object.freeze([
    "現代日本",
    "現代海外",
    "1920年代クラシック",
    "ガスライト",
    "大正・帝都",
    "平安・時代劇",
    "西部劇",
    "戦時・軍事",
    "近未来・SF",
    "宇宙",
    "幻夢境・異世界",
    "ダークファンタジー",
    "パルプ"
  ]);

  const PLACE_FORMAT_TAGS = Object.freeze([
    "シティ",
    "クローズド",
    "半クローズド",
    "因習村",
    "孤島・無人島",
    "館・屋敷",
    "学校・学園",
    "病院・施設",
    "船・列車",
    "旅行・ロードムービー",
    "海洋",
    "雪山・山岳",
    "遺跡・砂漠"
  ]);

  const MOTIF_TAGS = Object.freeze([
    "怪異・都市伝説",
    "幽霊",
    "呪い",
    "夢",
    "記憶",
    "時間ループ",
    "並行世界",
    "人外",
    "天使・悪魔",
    "神話生物",
    "邪神",
    "魔術・魔道書",
    "AI・電脳",
    "医療",
    "音楽・アイドル",
    "スポーツ",
    "料理・グルメ",
    "動物",
    "海洋生物"
  ]);

  const HO_FORMAT_TAGS = Object.freeze([
    "秘匿HO",
    "公開HO",
    "共通HO",
    "職業HO",
    "家族HO",
    "人外HO",
    "悪役HO",
    "協力型",
    "ソロ可",
    "タイマン",
    "キャンペーン・複数話",
    "ショート",
    "周回可",
    "継続可",
    "新規限定",
    "KPCあり",
    "キーパー不要"
  ]);

  const CAUTION_TAGS = Object.freeze([
    "グロ・ゴア",
    "性的描写",
    "自殺・自傷",
    "虐待・暴力",
    "差別表現",
    "薬物",
    "宗教・信仰",
    "高ロスト率",
    "SAN減少多め",
    "後遺症可能性"
  ]);

  /** @type {Readonly<Record<string, readonly string[]>>} */
  const CLASSIFICATION_ARRAY_FACETS = Object.freeze({
    genre_tags: GENRE_TAGS,
    place_format_tags: PLACE_FORMAT_TAGS,
    motif_tags: MOTIF_TAGS,
    ho_format_tags: HO_FORMAT_TAGS,
    caution_tags: CAUTION_TAGS
  });

  const CLASSIFICATION_ARRAY_COLUMNS = Object.freeze(
    Object.keys(CLASSIFICATION_ARRAY_FACETS)
  );

  const MMG_SYSTEM = "MMG";
  const SECRET_HO_TAG = "秘匿HO";

  const genreSet = new Set(GENRE_TAGS);
  const stageSet = new Set(STAGE_OPTIONS);
  const placeSet = new Set(PLACE_FORMAT_TAGS);
  const motifSet = new Set(MOTIF_TAGS);
  const hoSet = new Set(HO_FORMAT_TAGS);
  const cautionSet = new Set(CAUTION_TAGS);

  const VOCABULARY_SET_BY_COLUMN = Object.freeze({
    genre_tags: genreSet,
    place_format_tags: placeSet,
    motif_tags: motifSet,
    ho_format_tags: hoSet,
    caution_tags: cautionSet,
    stage: stageSet
  });

  /**
   * @param {{ field: string, code: string, message: string }} item
   * @returns {{ ok: false, errors: Array<{ field: string, code: string, message: string }> }}
   */
  function fail(...items) {
    return { ok: false, errors: items };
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
   * @param {unknown} value
   * @returns {{ ok: true, value: string | null } | { ok: false, errors: Array<{ field: string, code: string, message: string }> }}
   */
  function validateStage(value) {
    const field = "stage";
    if (value === null || value === undefined) {
      return { ok: true, value: null };
    }
    if (typeof value !== "string") {
      return fail({
        field,
        code: "invalid_type",
        message: "stage は文字列または null である必要があります"
      });
    }
    const trimmed = value.trim();
    if (trimmed === "") {
      return { ok: true, value: null };
    }
    if (!stageSet.has(trimmed)) {
      return fail({
        field,
        code: "unknown_stage",
        message: `stage に語彙外の値があります: ${trimmed}`
      });
    }
    return { ok: true, value: trimmed };
  }

  /**
   * @param {unknown} input
   * @returns {{
   *   ok: true,
   *   value: {
   *     genre_tags: string[],
   *     stage: string | null,
   *     place_format_tags: string[],
   *     motif_tags: string[],
   *     ho_format_tags: string[],
   *     caution_tags: string[]
   *   }
   * } | { ok: false, errors: Array<{ field: string, code: string, message: string }> }}
   */
  /**
   * PATCH など一部フィールドのみ送る経路用。input に含まれる分類列だけ検証する。
   * @param {unknown} input
   * @returns {{
   *   ok: true,
   *   value: Partial<{
   *     genre_tags: string[],
   *     stage: string | null,
   *     place_format_tags: string[],
   *     motif_tags: string[],
   *     ho_format_tags: string[],
   *     caution_tags: string[]
   *   }>
   * } | { ok: false, errors: Array<{ field: string, code: string, message: string }> }}
   */
  function validateScenarioClassificationPartial(input) {
    const base = input && typeof input === "object" ? /** @type {Record<string, unknown>} */ (input) : {};
    const system = typeof base.system === "string" ? base.system : "";

    /** @type {Array<{ field: string, code: string, message: string }>} */
    const errors = [];
    /** @type {Record<string, string[] | string | null>} */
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

    if (Object.prototype.hasOwnProperty.call(base, "stage")) {
      const stageResult = validateStage(base.stage);
      if (!stageResult.ok) {
        errors.push(...stageResult.errors);
      } else if (stageResult.ok) {
        value.stage = stageResult.value;
      }
    }

    if (errors.length > 0) {
      return { ok: false, errors };
    }

    if (system === MMG_SYSTEM) {
      if (Object.prototype.hasOwnProperty.call(value, "stage") && value.stage !== null) {
        errors.push({
          field: "stage",
          code: "mmg_stage_forbidden",
          message: "マーダーミステリー（MMG）では舞台（stage）を設定できません"
        });
      }
      if (
        Object.prototype.hasOwnProperty.call(value, "ho_format_tags")
        && Array.isArray(value.ho_format_tags)
        && value.ho_format_tags.includes(SECRET_HO_TAG)
      ) {
        errors.push({
          field: "ho_format_tags",
          code: "mmg_secret_ho_forbidden",
          message: "マーダーミステリー（MMG）では秘匿HOを設定できません"
        });
      }
    }

    if (errors.length > 0) {
      return { ok: false, errors };
    }

    return { ok: true, value };
  }

  function validateScenarioClassification(input) {
    const base = input && typeof input === "object" ? /** @type {Record<string, unknown>} */ (input) : {};
    const system = typeof base.system === "string" ? base.system : "";

    /** @type {Array<{ field: string, code: string, message: string }>} */
    const errors = [];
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

    const stageResult = validateStage(
      Object.prototype.hasOwnProperty.call(base, "stage") ? base.stage : null
    );
    if (!stageResult.ok) {
      errors.push(...stageResult.errors);
    }

    if (errors.length > 0) {
      return { ok: false, errors };
    }

    const stage = stageResult.ok ? stageResult.value : null;
    const ho_format_tags = arrays.ho_format_tags;

    if (system === MMG_SYSTEM) {
      if (stage !== null) {
        errors.push({
          field: "stage",
          code: "mmg_stage_forbidden",
          message: "マーダーミステリー（MMG）では舞台（stage）を設定できません"
        });
      }
      if (ho_format_tags.includes(SECRET_HO_TAG)) {
        errors.push({
          field: "ho_format_tags",
          code: "mmg_secret_ho_forbidden",
          message: "マーダーミステリー（MMG）では秘匿HOを設定できません"
        });
      }
    }

    if (errors.length > 0) {
      return { ok: false, errors };
    }

    return {
      ok: true,
      value: {
        genre_tags: arrays.genre_tags,
        stage,
        place_format_tags: arrays.place_format_tags,
        motif_tags: arrays.motif_tags,
        ho_format_tags,
        caution_tags: arrays.caution_tags
      }
    };
  }

  const api = {
    GENRE_TAGS,
    STAGE_OPTIONS,
    PLACE_FORMAT_TAGS,
    MOTIF_TAGS,
    HO_FORMAT_TAGS,
    CAUTION_TAGS,
    CLASSIFICATION_ARRAY_FACETS,
    CLASSIFICATION_ARRAY_COLUMNS,
    VOCABULARY_SET_BY_COLUMN,
    MMG_SYSTEM,
    SECRET_HO_TAG,
    validateClassificationTagArray,
    validateStage,
    validateScenarioClassification,
    validateScenarioClassificationPartial
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.ScenarioTags = api;
})(typeof window !== "undefined" ? window : globalThis);