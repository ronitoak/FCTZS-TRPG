"use strict";

/**
 * シナリオ分類の詳細表示・フォーム送受信（Issue #149: ジャンルのみ）
 * ブラウザでは ScenarioClassificationUi、Node テストでは module.exports。
 */

(function (global) {
  const CLASSIFICATION_ARRAY_COLUMNS = Object.freeze(["genre_tags"]);

  const DETAIL_FACET_SECTIONS = Object.freeze([
    { column: "genre_tags", label: "ジャンル", queryKey: "genre" }
  ]);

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
  function classificationFromScenario(scenario) {
    const row = scenario && typeof scenario === "object" ? scenario : {};
    return {
      genre_tags: normalizeStringArray(row.genre_tags)
    };
  }

  /**
   * FormData 互換（get / getAll）から分類フィールドを読む。
   * @param {{ get: (name: string) => FormDataEntryValue | null, getAll: (name: string) => FormDataEntryValue[] }} formLike
   */
  function readClassificationFromFormLike(formLike) {
    /** @type {Record<string, string[]>} */
    const arrays = {};
    for (const column of CLASSIFICATION_ARRAY_COLUMNS) {
      const raw = formLike.getAll(column);
      arrays[column] = raw
        .map((entry) => (typeof entry === "string" ? entry : String(entry ?? "")))
        .filter(Boolean);
    }
    return {
      genre_tags: arrays.genre_tags
    };
  }

  /**
   * @param {ReturnType<classificationFromScenario>} classification
   * @param {string} _system
   */
  function buildClassificationRequestPayload(classification, _system) {
    return {
      genre_tags: [...classification.genre_tags]
    };
  }

  /**
   * @param {string} queryKey genre
   * @param {string} tagValue
   * @param {{ emptyClassificationFilterState: Function, serializeClassificationToSearchParams: Function }} filterApi
   */
  function buildSingleFacetFilterSearchParams(queryKey, tagValue, filterApi) {
    const state = filterApi.emptyClassificationFilterState();
    if (queryKey === "genre") state.genre = [tagValue];
    else {
      throw new Error(`unsupported facet query key: ${queryKey}`);
    }
    return filterApi.serializeClassificationToSearchParams(state);
  }

  /**
   * @param {string} queryKey
   * @param {string} tagValue
   * @param {{ emptyClassificationFilterState: Function, serializeClassificationToSearchParams: Function }} filterApi
   * @param {string} [listPath]
   */
  function buildSingleFacetFilterHref(queryKey, tagValue, filterApi, listPath = "index.html") {
    const params = buildSingleFacetFilterSearchParams(queryKey, tagValue, filterApi);
    const query = params.toString();
    return query ? `${listPath}?${query}` : listPath;
  }

  /**
   * @param {ReturnType<classificationFromScenario>} classification
   * @param {{
   *   escapeHtml: (s: string) => string,
   *   filterApi: { emptyClassificationFilterState: Function, serializeClassificationToSearchParams: Function },
   *   listPath?: string
   * }} options
   */
  function renderDetailClassificationHtml(classification, options) {
    const { escapeHtml, filterApi, listPath = "index.html" } = options;
    /** @type {string[]} */
    const blocks = [];

    for (const facet of DETAIL_FACET_SECTIONS) {
      const tags = classification[facet.column];
      if (!tags || tags.length === 0) continue;
      const chips = tags
        .map((tag) => {
          const href = buildSingleFacetFilterHref(facet.queryKey, tag, filterApi, listPath);
          return `<a class="scenario-classification-tag scenario-classification-tag-link" href="${escapeHtml(href)}">${escapeHtml(tag)}</a>`;
        })
        .join("");
      blocks.push(`
        <div class="scenario-detail-classification-facet">
          <div class="scenario-detail-classification-label">${escapeHtml(facet.label)}</div>
          <div class="scenario-classification-tags">${chips}</div>
        </div>`);
    }

    if (blocks.length === 0) return "";

    return `
      <section class="scenario-detail-classification" aria-label="シナリオ分類">
        <h3 class="scenario-detail-classification-heading">分類タグ</h3>
        ${blocks.join("")}
      </section>`;
  }

  /**
   * @param {string} name
   * @param {string} label
   * @param {readonly string[]} options
   */
  function renderCheckboxGroupHtml(name, label, options) {
    const items = options
      .map((opt) => {
        const id = `classification-${name}-${opt}`.replace(/[^\w\u3040-\u30ff\u4e00-\u9faf-]/g, "_");
        return `<label class="scenario-classification-checkbox" for="${id}"><input type="checkbox" id="${id}" name="${name}" value="${opt.replace(/"/g, "&quot;")}"> ${opt}</label>`;
      })
      .join("");
    return `
      <div class="form-group scenario-classification-group" data-classification-group="${name}">
        <div class="scenario-classification-group-label">${label}</div>
        <div class="scenario-classification-checkbox-grid">${items}</div>
      </div>`;
  }

  /**
   * @param {{ GENRE_TAGS: readonly string[] }} tagsApi
   */
  function renderClassificationFormFieldsHtml(tagsApi) {
    return `
      <fieldset class="form-section scenario-classification-form">
        <legend>分類タグ（任意）</legend>
        ${renderCheckboxGroupHtml("genre_tags", "ジャンル", tagsApi.GENRE_TAGS)}
      </fieldset>`;
  }

  /**
   * @param {HTMLElement} container
   * @param {{ GENRE_TAGS: readonly string[] }} tagsApi
   */
  function mountClassificationForm(container, tagsApi) {
    if (!container || container.dataset.classificationMounted === "1") return;
    container.innerHTML = renderClassificationFormFieldsHtml(tagsApi);
    container.dataset.classificationMounted = "1";
  }

  /**
   * @param {HTMLElement} formRoot
   * @param {ReturnType<classificationFromScenario>} classification
   */
  function fillClassificationForm(formRoot, classification) {
    if (!formRoot) return;
    for (const column of CLASSIFICATION_ARRAY_COLUMNS) {
      const selected = new Set(classification[column]);
      formRoot.querySelectorAll(`input[type="checkbox"][name="${column}"]`).forEach((input) => {
        if (input instanceof HTMLInputElement) {
          input.checked = selected.has(input.value);
        }
      });
    }
  }

  const api = {
    CLASSIFICATION_ARRAY_COLUMNS,
    DETAIL_FACET_SECTIONS,
    normalizeStringArray,
    classificationFromScenario,
    readClassificationFromFormLike,
    buildClassificationRequestPayload,
    buildSingleFacetFilterSearchParams,
    buildSingleFacetFilterHref,
    renderDetailClassificationHtml,
    renderClassificationFormFieldsHtml,
    mountClassificationForm,
    fillClassificationForm
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.ScenarioClassificationUi = api;
})(typeof window !== "undefined" ? window : globalThis);