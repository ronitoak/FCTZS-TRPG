"use strict";

/**
 * シナリオ一覧の分類ファセット絞り込み（Issue #149: ジャンルのみ）
 * ブラウザでは ScenarioFilter、Node テストでは module.exports。
 */

(function (global) {
  const CLASSIFICATION_QUERY_KEYS = Object.freeze(["genre", "genre_mode"]);

  /**
   * @typedef {object} ScenarioClassificationFilterState
   * @property {string[]} genre
   * @property {"and"|"or"} genreMode
   */

  /**
   * @returns {ScenarioClassificationFilterState}
   */
  function emptyClassificationFilterState() {
    return {
      genre: [],
      genreMode: "or"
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
   * @param {Record<string, unknown>} scenario
   */
  function getScenarioClassification(scenario) {
    return {
      genre_tags: normalizeStringArray(scenario.genre_tags)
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
   * @param {{ genre: Set<string> }} vocabulary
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
      genreMode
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
    params.delete("stage");
    params.delete("place");
    params.delete("motif");
    params.delete("ho");
    params.delete("exclude_caution");

    const setList = (key, values) => {
      if (Array.isArray(values) && values.length > 0) {
        params.set(key, values.join(","));
      }
    };

    setList("genre", state.genre);
    if (state.genreMode === "and") {
      params.set("genre_mode", "and");
    }

    return params;
  }

  /**
   * @param {ScenarioClassificationFilterState} state
   */
  function hasActiveClassificationFilters(state) {
    return state.genre.length > 0;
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
   * @param {Record<string, unknown>} scenario
   * @param {ScenarioClassificationFilterState} filters
   */
  function matchesClassificationFilters(scenario, filters) {
    const c = getScenarioClassification(scenario);
    return matchesGenreFacet(c.genre_tags, filters.genre, filters.genreMode);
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
    const labels = c.genre_tags.slice(0, 3);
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
    CLASSIFICATION_QUERY_KEYS,
    emptyClassificationFilterState,
    normalizeStringArray,
    getScenarioClassification,
    splitCommaSeparatedParam,
    filterByVocabulary,
    parseClassificationFromSearchParams,
    serializeClassificationToSearchParams,
    hasActiveClassificationFilters,
    matchesGenreFacet,
    matchesClassificationFilters,
    matchesScenarioListLegacyFilters,
    filterScenarios,
    countArrayTagFrequency,
    sortTagsByFrequency,
    getClassificationCardTagsHtml
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.ScenarioFilter = api;
})(typeof window !== "undefined" ? window : globalThis);