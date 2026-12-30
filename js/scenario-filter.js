"use strict";

/**
 * シナリオ一覧の分類ファセット絞り込み（Issue #140 ステップ3）
 * ブラウザでは ScenarioFilter、Node テストでは module.exports。
 */

(function (global) {
  const MODERN_JAPAN_STAGE = "現代日本";

  const CLASSIFICATION_QUERY_KEYS = Object.freeze([
    "genre",
    "genre_mode",
    "stage",
    "place",
    "motif",
    "ho",
    "exclude_caution"
  ]);

  /**
   * @typedef {object} ScenarioClassificationFilterState
   * @property {string[]} genre
   * @property {"and"|"or"} genreMode
   * @property {string[]} stage
   * @property {string[]} place
   * @property {string[]} motif
   * @property {string[]} ho
   * @property {string[]} excludeCaution
   */

  /**
   * @returns {ScenarioClassificationFilterState}
   */
  function emptyClassificationFilterState() {
    return {
      genre: [],
      genreMode: "or",
      stage: [],
      place: [],
      motif: [],
      ho: [],
      excludeCaution: []
    };
  }

  /**
   * @param {unknown} value
   * @returns {string[]}
   */
  function normalizeStringArray(value) {
    if (!Array.isArray(value)) return [];
    return value.filter((item) => typeof item === "string");
  }

  /**
   * @param {unknown} value
   * @returns {string | null}
   */
  function normalizeStageValue(value) {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed === "" ? null : trimmed;
  }

  /**
   * @param {Record<string, unknown>} scenario
   */
  function getScenarioClassification(scenario) {
    return {
      genre_tags: normalizeStringArray(scenario.genre_tags),
      stage: normalizeStageValue(scenario.stage),
      place_format_tags: normalizeStringArray(scenario.place_format_tags),
      motif_tags: normalizeStringArray(scenario.motif_tags),
      ho_format_tags: normalizeStringArray(scenario.ho_format_tags),
      caution_tags: normalizeStringArray(scenario.caution_tags)
    };
  }

  /**
   * @param {string} raw
   * @returns {string[]}
   */
  function splitCommaSeparatedParam(raw) {
    if (typeof raw !== "string" || raw.trim() === "") return [];
    return raw
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
  }

  /**
   * @param {string[]} values
   * @param {Set<string>} vocabulary
   * @returns {string[]}
   */
  function filterByVocabulary(values, vocabulary) {
    if (!vocabulary || typeof vocabulary.has !== "function") return [];
    const out = [];
    const seen = new Set();
    for (const value of values) {
      if (!vocabulary.has(value) || seen.has(value)) continue;
      seen.add(value);
      out.push(value);
    }
    return out;
  }

  /**
   * @param {URLSearchParams | Record<string, string>} input
   * @param {{
   *   genre: Set<string>,
   *   stage: Set<string>,
   *   place: Set<string>,
   *   motif: Set<string>,
   *   ho: Set<string>,
   *   excludeCaution: Set<string>
   * }} vocabulary
   * @returns {ScenarioClassificationFilterState}
   */
  function parseClassificationFromSearchParams(input, vocabulary) {
    const params =
      input instanceof URLSearchParams
        ? input
        : new URLSearchParams(
            input && typeof input === "object" ? /** @type {Record<string, string>} */ (input) : {}
          );

    const genreModeRaw = (params.get("genre_mode") || "or").toLowerCase();
    const genreMode = genreModeRaw === "and" ? "and" : "or";

    return {
      genre: filterByVocabulary(
        splitCommaSeparatedParam(params.get("genre") || ""),
        vocabulary.genre
      ),
      genreMode,
      stage: filterByVocabulary(
        splitCommaSeparatedParam(params.get("stage") || ""),
        vocabulary.stage
      ),
      place: filterByVocabulary(
        splitCommaSeparatedParam(params.get("place") || ""),
        vocabulary.place
      ),
      motif: filterByVocabulary(
        splitCommaSeparatedParam(params.get("motif") || ""),
        vocabulary.motif
      ),
      ho: filterByVocabulary(
        splitCommaSeparatedParam(params.get("ho") || ""),
        vocabulary.ho
      ),
      excludeCaution: filterByVocabulary(
        splitCommaSeparatedParam(params.get("exclude_caution") || ""),
        vocabulary.excludeCaution
      )
    };
  }

  /**
   * @param {ScenarioClassificationFilterState} state
   * @param {URLSearchParams} [baseParams]
   * @returns {URLSearchParams}
   */
  function serializeClassificationToSearchParams(state, baseParams) {
    const params = new URLSearchParams(baseParams ? baseParams.toString() : "");
    for (const key of CLASSIFICATION_QUERY_KEYS) {
      params.delete(key);
    }

    const setList = (key, values) => {
      if (Array.isArray(values) && values.length > 0) {
        params.set(key, values.join(","));
      }
    };

    setList("genre", state.genre);
    if (state.genreMode === "and") {
      params.set("genre_mode", "and");
    }
    setList("stage", state.stage);
    setList("place", state.place);
    setList("motif", state.motif);
    setList("ho", state.ho);
    setList("exclude_caution", state.excludeCaution);

    return params;
  }

  /**
   * @param {ScenarioClassificationFilterState} state
   */
  function hasActiveClassificationFilters(state) {
    return (
      state.genre.length > 0 ||
      state.stage.length > 0 ||
      state.place.length > 0 ||
      state.motif.length > 0 ||
      state.ho.length > 0 ||
      state.excludeCaution.length > 0
    );
  }

  /**
   * @param {string[]} scenarioTags
   * @param {string[]} selected
   * @param {"and"|"or"} mode
   */
  function matchesGenreFacet(scenarioTags, selected, mode) {
    if (selected.length === 0) return true;
    if (scenarioTags.length === 0) return false;
    if (mode === "and") {
      return selected.every((tag) => scenarioTags.includes(tag));
    }
    return selected.some((tag) => scenarioTags.includes(tag));
  }

  /**
   * @param {string[]} scenarioTags
   * @param {string[]} selected
   */
  function matchesOrTagFacet(scenarioTags, selected) {
    if (selected.length === 0) return true;
    if (scenarioTags.length === 0) return false;
    return selected.some((tag) => scenarioTags.includes(tag));
  }

  /**
   * @param {string | null} stage
   * @param {string[]} selected
   */
  function matchesStageFacet(stage, selected) {
    if (selected.length === 0) return true;
    if (stage === null) return false;
    return selected.includes(stage);
  }

  /**
   * @param {string[]} cautionTags
   * @param {string[]} exclude
   */
  function matchesExcludeCautionFacet(cautionTags, exclude) {
    if (exclude.length === 0) return true;
    return !exclude.some((tag) => cautionTags.includes(tag));
  }

  /**
   * @param {Record<string, unknown>} scenario
   * @param {ScenarioClassificationFilterState} filters
   */
  function matchesClassificationFilters(scenario, filters) {
    const c = getScenarioClassification(scenario);

    if (!matchesGenreFacet(c.genre_tags, filters.genre, filters.genreMode)) {
      return false;
    }
    if (!matchesStageFacet(c.stage, filters.stage)) {
      return false;
    }
    if (!matchesOrTagFacet(c.place_format_tags, filters.place)) {
      return false;
    }
    if (!matchesOrTagFacet(c.motif_tags, filters.motif)) {
      return false;
    }
    if (!matchesOrTagFacet(c.ho_format_tags, filters.ho)) {
      return false;
    }
    if (!matchesExcludeCautionFacet(c.caution_tags, filters.excludeCaution)) {
      return false;
    }
    return true;
  }

  /**
   * @param {{
   *   keyword?: string,
   *   systemVal?: string,
   *   targetPlayers?: number | null,
   *   maxPlayTime?: number | null,
   *   selectedTrends?: string[]
   * }} legacy
   * @param {Record<string, unknown>} scenario
   */
  function matchesScenarioListLegacyFilters(scenario, legacy) {
    const keyword = (legacy.keyword ?? "").trim().toLowerCase();
    const systemVal = legacy.systemVal ?? "";
    const targetPlayers =
      legacy.targetPlayers === null || legacy.targetPlayers === undefined
        ? null
        : legacy.targetPlayers;
    const maxPlayTime =
      legacy.maxPlayTime === null || legacy.maxPlayTime === undefined
        ? null
        : legacy.maxPlayTime;
    const selectedTrends = Array.isArray(legacy.selectedTrends)
      ? legacy.selectedTrends
      : [];

    if (keyword) {
      const title = String(scenario.title ?? "").toLowerCase();
      const author = String(scenario.author ?? "").toLowerCase();
      if (!title.includes(keyword) && !author.includes(keyword)) {
        return false;
      }
    }

    if (systemVal && scenario.system !== systemVal) {
      return false;
    }

    if (targetPlayers !== null) {
      const sMin = scenario.min_players ?? 1;
      const sMax = scenario.max_players ?? 4;
      if (targetPlayers < sMin || targetPlayers > sMax) {
        return false;
      }
    }

    if (maxPlayTime !== null) {
      const sTime = scenario.play_time_minutes ?? 180;
      if (sTime > maxPlayTime) {
        return false;
      }
    }

    if (selectedTrends.length > 0) {
      const trendsOfScenario = [];
      if (scenario.trend_story_chaos) trendsOfScenario.push(scenario.trend_story_chaos);
      if (scenario.trend_avatar_clear) trendsOfScenario.push(scenario.trend_avatar_clear);
      if (scenario.trend_harmony_active) trendsOfScenario.push(scenario.trend_harmony_active);

      const hasMatch = selectedTrends.some((t) => trendsOfScenario.includes(t));
      if (!hasMatch) {
        return false;
      }
    }

    return true;
  }

  /**
   * @param {Record<string, unknown>[]} scenarios
   * @param {Parameters<typeof matchesScenarioListLegacyFilters>[1]} legacy
   * @param {ScenarioClassificationFilterState} classification
   */
  function filterScenarios(scenarios, legacy, classification) {
    const list = Array.isArray(scenarios) ? scenarios : [];
    return list.filter(
      (scenario) =>
        matchesScenarioListLegacyFilters(scenario, legacy) &&
        matchesClassificationFilters(scenario, classification)
    );
  }

  /**
   * @param {Record<string, unknown>[]} scenarios
   * @param {string} arrayField
   */
  function countArrayTagFrequency(scenarios, arrayField) {
    /** @type {Map<string, number>} */
    const counts = new Map();
    for (const scenario of Array.isArray(scenarios) ? scenarios : []) {
      const tags = normalizeStringArray(scenario[arrayField]);
      const seen = new Set(tags);
      for (const tag of seen) {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }
    return counts;
  }

  /**
   * @param {Record<string, unknown>[]} scenarios
   */
  function countStageFrequency(scenarios) {
    /** @type {Map<string, number>} */
    const counts = new Map();
    for (const scenario of Array.isArray(scenarios) ? scenarios : []) {
      const stage = normalizeStageValue(scenario.stage);
      if (stage) {
        counts.set(stage, (counts.get(stage) || 0) + 1);
      }
    }
    return counts;
  }

  /**
   * @param {readonly string[]} vocabularyOrder
   * @param {Map<string, number>} counts
   */
  function sortTagsByFrequency(vocabularyOrder, counts) {
    return [...vocabularyOrder].sort((a, b) => {
      const diff = (counts.get(b) || 0) - (counts.get(a) || 0);
      if (diff !== 0) return diff;
      return vocabularyOrder.indexOf(a) - vocabularyOrder.indexOf(b);
    });
  }

  /**
   * @param {Record<string, unknown>} scenario
   * @param {(s: string) => string} escapeHtml
   */
  function getClassificationCardTagsHtml(scenario, escapeHtml) {
    const c = getScenarioClassification(scenario);
    /** @type {string[]} */
    const labels = c.genre_tags.slice(0, 3);
    if (c.stage && c.stage !== MODERN_JAPAN_STAGE) {
      labels.push(c.stage);
    }
    if (labels.length === 0) return "";
    const chips = labels
      .map(
        (label) =>
          `<span class="scenario-classification-tag">${escapeHtml(label)}</span>`
      )
      .join("");
    return `<div class="scenario-classification-tags">${chips}</div>`;
  }

  const api = {
    MODERN_JAPAN_STAGE,
    CLASSIFICATION_QUERY_KEYS,
    emptyClassificationFilterState,
    normalizeStringArray,
    normalizeStageValue,
    getScenarioClassification,
    splitCommaSeparatedParam,
    filterByVocabulary,
    parseClassificationFromSearchParams,
    serializeClassificationToSearchParams,
    hasActiveClassificationFilters,
    matchesGenreFacet,
    matchesOrTagFacet,
    matchesStageFacet,
    matchesExcludeCautionFacet,
    matchesClassificationFilters,
    matchesScenarioListLegacyFilters,
    filterScenarios,
    countArrayTagFrequency,
    countStageFrequency,
    sortTagsByFrequency,
    getClassificationCardTagsHtml
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.ScenarioFilter = api;
})(typeof window !== "undefined" ? window : globalThis);