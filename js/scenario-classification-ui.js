"use strict";

/**
 * シナリオ分類の詳細表示・フォーム送受信（Issue #140 ステップ4）
 * ブラウザでは ScenarioClassificationUi、Node テストでは module.exports。
 */

(function (global) {
  const MMG_SYSTEM = "MMG";
  const SECRET_HO_TAG = "秘匿HO";

  const CLASSIFICATION_ARRAY_COLUMNS = Object.freeze([
    "genre_tags",
    "place_format_tags",
    "motif_tags",
    "ho_format_tags",
    "caution_tags"
  ]);

  const DETAIL_FACET_SECTIONS = Object.freeze([
    { column: "genre_tags", label: "ジャンル", queryKey: "genre" },
    { column: "stage", label: "舞台", queryKey: "stage", isStage: true },
    { column: "place_format_tags", label: "場所形式", queryKey: "place" },
    { column: "motif_tags", label: "モチーフ", queryKey: "motif" },
    { column: "ho_format_tags", label: "HO形式", queryKey: "ho" }
  ]);

  const CAUTION_DISCLAIMER =
    "公開情報で確認できた注意要素のみ。記載のないシナリオの安全は保証されません。";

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
    if (value === null || value === undefined) return null;
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed === "" ? null : trimmed;
  }

  /**
   * @param {Record<string, unknown>} scenario
   */
  function classificationFromScenario(scenario) {
    const row = scenario && typeof scenario === "object" ? scenario : {};
    return {
      genre_tags: normalizeStringArray(row.genre_tags),
      stage: normalizeStageValue(row.stage),
      place_format_tags: normalizeStringArray(row.place_format_tags),
      motif_tags: normalizeStringArray(row.motif_tags),
      ho_format_tags: normalizeStringArray(row.ho_format_tags),
      caution_tags: normalizeStringArray(row.caution_tags)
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
    const stageRaw = formLike.get("stage");
    const stage =
      stageRaw === null || stageRaw === undefined
        ? null
        : normalizeStageValue(typeof stageRaw === "string" ? stageRaw : String(stageRaw));
    return {
      genre_tags: arrays.genre_tags,
      stage,
      place_format_tags: arrays.place_format_tags,
      motif_tags: arrays.motif_tags,
      ho_format_tags: arrays.ho_format_tags,
      caution_tags: arrays.caution_tags
    };
  }

  /**
   * MMG 向けに舞台と秘匿HOを外した分類（UI 即時反映用）。
   * @param {ReturnType<classificationFromScenario>} classification
   * @param {string} system
   */
  function applyMmgClassificationConstraints(classification, system) {
    const next = {
      genre_tags: [...classification.genre_tags],
      stage: classification.stage,
      place_format_tags: [...classification.place_format_tags],
      motif_tags: [...classification.motif_tags],
      ho_format_tags: [...classification.ho_format_tags],
      caution_tags: [...classification.caution_tags]
    };
    if (system !== MMG_SYSTEM) return next;
    next.stage = null;
    next.ho_format_tags = next.ho_format_tags.filter((tag) => tag !== SECRET_HO_TAG);
    return next;
  }

  /**
   * @param {ReturnType<classificationFromScenario>} classification
   * @param {string} system
   */
  function buildClassificationRequestPayload(classification, system) {
    const constrained = applyMmgClassificationConstraints(classification, system);
    return {
      genre_tags: constrained.genre_tags,
      stage: constrained.stage,
      place_format_tags: constrained.place_format_tags,
      motif_tags: constrained.motif_tags,
      ho_format_tags: constrained.ho_format_tags,
      caution_tags: constrained.caution_tags
    };
  }

  /**
   * 一覧絞り込み（scenario-filter.js）と同じクエリ形式で URLSearchParams を生成する。
   * @param {string} queryKey genre | stage | place | motif | ho
   * @param {string} tagValue
   * @param {{ emptyClassificationFilterState: Function, serializeClassificationToSearchParams: Function }} filterApi
   */
  function buildSingleFacetFilterSearchParams(queryKey, tagValue, filterApi) {
    const state = filterApi.emptyClassificationFilterState();
    if (queryKey === "genre") state.genre = [tagValue];
    else if (queryKey === "stage") state.stage = [tagValue];
    else if (queryKey === "place") state.place = [tagValue];
    else if (queryKey === "motif") state.motif = [tagValue];
    else if (queryKey === "ho") state.ho = [tagValue];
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
      if (facet.isStage) {
        if (!classification.stage) continue;
        const href = buildSingleFacetFilterHref(
          facet.queryKey,
          classification.stage,
          filterApi,
          listPath
        );
        blocks.push(`
          <div class="scenario-detail-classification-facet">
            <div class="scenario-detail-classification-label">${escapeHtml(facet.label)}</div>
            <div class="scenario-classification-tags">
              <a class="scenario-classification-tag scenario-classification-tag-link" href="${escapeHtml(href)}">${escapeHtml(classification.stage)}</a>
            </div>
          </div>`);
        continue;
      }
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

    if (classification.caution_tags.length > 0) {
      const cautionChips = classification.caution_tags
        .map(
          (tag) =>
            `<span class="scenario-classification-tag scenario-classification-tag--caution">${escapeHtml(tag)}</span>`
        )
        .join("");
      blocks.push(`
        <div class="scenario-detail-classification-facet scenario-detail-classification-facet--caution">
          <div class="scenario-detail-classification-label">注意要素</div>
          <p class="scenario-caution-disclaimer">${escapeHtml(CAUTION_DISCLAIMER)}</p>
          <div class="scenario-classification-tags">${cautionChips}</div>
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
        const mmgAttr =
          name === "ho_format_tags" && opt === SECRET_HO_TAG ? ' data-mmg-restricted="1"' : "";
        return `<label class="scenario-classification-checkbox" for="${id}"><input type="checkbox" id="${id}" name="${name}" value="${opt.replace(/"/g, "&quot;")}"${mmgAttr}> ${opt}</label>`;
      })
      .join("");
    return `
      <div class="form-group scenario-classification-group" data-classification-group="${name}">
        <div class="scenario-classification-group-label">${label}</div>
        <div class="scenario-classification-checkbox-grid">${items}</div>
      </div>`;
  }

  /**
   * @param {readonly string[]} stageOptions
   */
  function renderStageSelectHtml(stageOptions) {
    const options = ['<option value="">未設定</option>']
      .concat(stageOptions.map((opt) => `<option value="${opt.replace(/"/g, "&quot;")}">${opt}</option>`))
      .join("");
    return `
      <div class="form-group scenario-classification-group" data-classification-group="stage">
        <label class="scenario-classification-group-label" for="classification-stage">舞台</label>
        <select id="classification-stage" name="stage" class="form-control" data-mmg-restricted="1">${options}</select>
      </div>`;
  }

  /**
   * @param {{
   *   GENRE_TAGS: readonly string[],
   *   STAGE_OPTIONS: readonly string[],
   *   PLACE_FORMAT_TAGS: readonly string[],
   *   MOTIF_TAGS: readonly string[],
   *   HO_FORMAT_TAGS: readonly string[],
   *   CAUTION_TAGS: readonly string[]
   * }} tagsApi
   */
  function renderClassificationFormFieldsHtml(tagsApi) {
    return `
      <fieldset class="form-section scenario-classification-form">
        <legend>分類タグ（任意）</legend>
        ${renderCheckboxGroupHtml("genre_tags", "ジャンル", tagsApi.GENRE_TAGS)}
        ${renderStageSelectHtml(tagsApi.STAGE_OPTIONS)}
        ${renderCheckboxGroupHtml("place_format_tags", "場所形式", tagsApi.PLACE_FORMAT_TAGS)}
        ${renderCheckboxGroupHtml("motif_tags", "モチーフ", tagsApi.MOTIF_TAGS)}
        ${renderCheckboxGroupHtml("ho_format_tags", "HO形式", tagsApi.HO_FORMAT_TAGS)}
        ${renderCheckboxGroupHtml("caution_tags", "注意要素", tagsApi.CAUTION_TAGS)}
      </fieldset>`;
  }

  /**
   * @param {HTMLElement} container
   * @param {{
   *   GENRE_TAGS: readonly string[],
   *   STAGE_OPTIONS: readonly string[],
   *   PLACE_FORMAT_TAGS: readonly string[],
   *   MOTIF_TAGS: readonly string[],
   *   HO_FORMAT_TAGS: readonly string[],
   *   CAUTION_TAGS: readonly string[]
   * }} tagsApi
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
    const stageSelect = formRoot.querySelector('select[name="stage"]');
    if (stageSelect instanceof HTMLSelectElement) {
      stageSelect.value = classification.stage ?? "";
    }
  }

  /**
   * @param {HTMLElement} formRoot
   * @param {string} system
   */
  function applyMmgFormConstraints(formRoot, system) {
    if (!formRoot) return;
    const isMmg = system === MMG_SYSTEM;
    formRoot.querySelectorAll("[data-mmg-restricted]").forEach((el) => {
      if (el instanceof HTMLInputElement && el.type === "checkbox") {
        el.disabled = isMmg;
        if (isMmg) el.checked = false;
      } else if (el instanceof HTMLSelectElement) {
        el.disabled = isMmg;
        if (isMmg) el.value = "";
      }
    });
  }

  /**
   * @param {HTMLSelectElement | null} systemSelect
   * @param {HTMLElement} formRoot
   */
  function bindClassificationMmgOnSystemChange(systemSelect, formRoot) {
    if (!systemSelect || !formRoot) return;
    const handler = () => {
      applyMmgFormConstraints(formRoot, systemSelect.value || "");
    };
    systemSelect.addEventListener("change", handler);
    handler();
  }

  const api = {
    MMG_SYSTEM,
    SECRET_HO_TAG,
    CLASSIFICATION_ARRAY_COLUMNS,
    DETAIL_FACET_SECTIONS,
    CAUTION_DISCLAIMER,
    normalizeStringArray,
    normalizeStageValue,
    classificationFromScenario,
    readClassificationFromFormLike,
    applyMmgClassificationConstraints,
    buildClassificationRequestPayload,
    buildSingleFacetFilterSearchParams,
    buildSingleFacetFilterHref,
    renderDetailClassificationHtml,
    renderClassificationFormFieldsHtml,
    mountClassificationForm,
    fillClassificationForm,
    applyMmgFormConstraints,
    bindClassificationMmgOnSystemChange
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.ScenarioClassificationUi = api;
})(typeof window !== "undefined" ? window : globalThis);