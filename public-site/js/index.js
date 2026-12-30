"use strict";

(() => {
  const PU = window.PublicUtils;
  const ScenarioFilterApi = window.ScenarioFilter;
  const ScenarioTagsApi = window.ScenarioTags;

  let allScenarios = [];

  /** @type {ReturnType<ScenarioFilterApi["emptyClassificationFilterState"]>} */
  let classificationFilterState = ScenarioFilterApi
    ? ScenarioFilterApi.emptyClassificationFilterState()
    : { genre: [], genreMode: "or", stage: [], place: [], motif: [], ho: [], excludeCaution: [] };

  let genreFacetExpanded = false;
  const GENRE_FACET_INITIAL_VISIBLE = 12;

  const LEGACY_QUERY = Object.freeze({
    keyword: "keyword",
    system: "system",
    players: "players",
    maxPlayTime: "max_play_time",
    trend: "trend"
  });

  function forceEmptyExcludeCaution(state) {
    if (state && typeof state === "object") {
      state.excludeCaution = [];
    }
    return state;
  }

  function getClassificationVocabulary() {
    if (!ScenarioTagsApi) {
      return {
        genre: new Set(),
        stage: new Set(),
        place: new Set(),
        motif: new Set(),
        ho: new Set(),
        excludeCaution: new Set()
      };
    }
    return {
      genre: ScenarioTagsApi.VOCABULARY_SET_BY_COLUMN.genre_tags,
      stage: ScenarioTagsApi.VOCABULARY_SET_BY_COLUMN.stage,
      place: ScenarioTagsApi.VOCABULARY_SET_BY_COLUMN.place_format_tags,
      motif: ScenarioTagsApi.VOCABULARY_SET_BY_COLUMN.motif_tags,
      ho: ScenarioTagsApi.VOCABULARY_SET_BY_COLUMN.ho_format_tags,
      excludeCaution: new Set()
    };
  }

  function readLegacyFiltersFromDom() {
    const keyword =
      document.getElementById("filter-keyword")?.value.trim().toLowerCase() || "";
    const systemVal = document.getElementById("filter-system")?.value || "";
    const targetPlayersVal = document.getElementById("filter-target-players")?.value || "";
    const playTimeVal = document.getElementById("filter-play-time")?.value || "";
    const targetPlayers = targetPlayersVal ? parseInt(targetPlayersVal, 10) : null;
    const maxPlayTime = playTimeVal ? parseInt(playTimeVal, 10) : null;
    const trendCheckboxes = document.querySelectorAll('input[name="filter-trend"]:checked');
    const selectedTrends = Array.from(trendCheckboxes).map((cb) => cb.value);
    return { keyword, systemVal, targetPlayers, maxPlayTime, selectedTrends };
  }

  function readClassificationStateFromDom() {
    const readSelected = (facetKey) => {
      const nodes = document.querySelectorAll(
        `button.scenario-facet-chip[data-facet="${facetKey}"].scenario-facet-chip--selected`
      );
      return Array.from(nodes)
        .map((node) => node.getAttribute("data-value"))
        .filter(Boolean);
    };

    const genreModeInput = document.querySelector('input[name="filter-genre-mode"]:checked');
    const genreMode = genreModeInput?.value === "and" ? "and" : "or";

    classificationFilterState = forceEmptyExcludeCaution({
      genre: readSelected("genre"),
      genreMode,
      stage: readSelected("stage"),
      place: readSelected("place"),
      motif: readSelected("motif"),
      ho: readSelected("ho"),
      excludeCaution: []
    });
    return classificationFilterState;
  }

  function applyLegacyFiltersFromUrl(params) {
    const keywordEl = document.getElementById("filter-keyword");
    const systemEl = document.getElementById("filter-system");
    const playersEl = document.getElementById("filter-target-players");
    const timeEl = document.getElementById("filter-play-time");

    const keyword = params.get(LEGACY_QUERY.keyword) || "";
    const system = params.get(LEGACY_QUERY.system) || "";
    const players = params.get(LEGACY_QUERY.players) || "";
    const maxTime = params.get(LEGACY_QUERY.maxPlayTime) || "";
    const trends = (params.get(LEGACY_QUERY.trend) || "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);

    if (keywordEl) keywordEl.value = keyword;
    if (systemEl && system) systemEl.value = system;
    if (playersEl) playersEl.value = players;
    if (timeEl) timeEl.value = maxTime;

    document.querySelectorAll('input[name="filter-trend"]').forEach((input) => {
      input.checked = trends.includes(input.value);
    });
  }

  function mergeLegacyIntoSearchParams(params) {
    const legacy = readLegacyFiltersFromDom();
    params.delete(LEGACY_QUERY.keyword);
    params.delete(LEGACY_QUERY.system);
    params.delete(LEGACY_QUERY.players);
    params.delete(LEGACY_QUERY.maxPlayTime);
    params.delete(LEGACY_QUERY.trend);

    if (legacy.keyword) params.set(LEGACY_QUERY.keyword, legacy.keyword);
    if (legacy.systemVal) params.set(LEGACY_QUERY.system, legacy.systemVal);
    if (legacy.targetPlayers !== null && !Number.isNaN(legacy.targetPlayers)) {
      params.set(LEGACY_QUERY.players, String(legacy.targetPlayers));
    }
    if (legacy.maxPlayTime !== null && !Number.isNaN(legacy.maxPlayTime)) {
      params.set(LEGACY_QUERY.maxPlayTime, String(legacy.maxPlayTime));
    }
    if (legacy.selectedTrends.length > 0) {
      params.set(LEGACY_QUERY.trend, legacy.selectedTrends.join(","));
    }
    return params;
  }

  function syncFiltersToUrl() {
    if (typeof window === "undefined" || !ScenarioFilterApi) return;
    readClassificationStateFromDom();
    let params = new URLSearchParams();
    params = mergeLegacyIntoSearchParams(params);
    params = ScenarioFilterApi.serializeClassificationToSearchParams(
      forceEmptyExcludeCaution({ ...classificationFilterState }),
      params
    );
    const query = params.toString();
    const newUrl = query
      ? `${window.location.pathname}?${query}`
      : window.location.pathname;
    window.history.replaceState(null, "", newUrl);
  }

  function applyFiltersFromUrl() {
    const params = new URLSearchParams(window.location.search);
    if (ScenarioFilterApi) {
      classificationFilterState = forceEmptyExcludeCaution(
        ScenarioFilterApi.parseClassificationFromSearchParams(params, getClassificationVocabulary())
      );
    }
    applyLegacyFiltersFromUrl(params);
  }

  function setGenreModeInDom(mode) {
    const value = mode === "and" ? "and" : "or";
    document.querySelectorAll('input[name="filter-genre-mode"]').forEach((input) => {
      input.checked = input.value === value;
    });
  }

  function reflectClassificationStateOnFacetChips() {
    const selectedByFacet = {
      genre: new Set(classificationFilterState.genre),
      stage: new Set(classificationFilterState.stage),
      place: new Set(classificationFilterState.place),
      motif: new Set(classificationFilterState.motif),
      ho: new Set(classificationFilterState.ho)
    };

    document.querySelectorAll("button.scenario-facet-chip").forEach((button) => {
      const facet = button.getAttribute("data-facet");
      const value = button.getAttribute("data-value");
      const allowedFacets = new Set(["genre", "stage", "place", "motif", "ho"]);
      if (!facet || !value || !allowedFacets.has(facet)) return;
      const selected = selectedByFacet[facet]?.has(value);
      button.classList.toggle("scenario-facet-chip--selected", Boolean(selected));
      button.setAttribute("aria-pressed", selected ? "true" : "false");
    });

    setGenreModeInDom(classificationFilterState.genreMode);
  }

  function createFacetChipButton({ facetKey, label, count, selected }) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "scenario-facet-chip";
    if (selected) button.classList.add("scenario-facet-chip--selected");
    button.dataset.facet = facetKey;
    button.dataset.value = label;
    button.setAttribute("aria-pressed", selected ? "true" : "false");
    const countHtml = Number.isFinite(count)
      ? `<span class="scenario-facet-chip-count">(${count})</span>`
      : "";
    button.innerHTML = `${PU.escapeHtml(label)}${countHtml}`;
    button.addEventListener("click", () => {
      button.classList.toggle("scenario-facet-chip--selected");
      const isSelected = button.classList.contains("scenario-facet-chip--selected");
      button.setAttribute("aria-pressed", isSelected ? "true" : "false");
      readClassificationStateFromDom();
      renderClassificationFilterSummary();
      syncFiltersToUrl();
      applyFilters();
    });
    return button;
  }

  function renderFacetChipGroup(containerId, facetKey, vocabulary, counts, options = {}) {
    const container = document.getElementById(containerId);
    if (!container) return;

    const { limit, expandable = false } = options;
    const selectedSet = new Set(classificationFilterState[facetKey] || []);

    container.innerHTML = "";
    const sorted = ScenarioFilterApi
      ? ScenarioFilterApi.sortTagsByFrequency(vocabulary, counts)
      : [...vocabulary];

    const visible = limit && !genreFacetExpanded ? sorted.slice(0, limit) : sorted;
    for (const tag of visible) {
      container.appendChild(
        createFacetChipButton({
          facetKey,
          label: tag,
          count: counts.get(tag) || 0,
          selected: selectedSet.has(tag)
        })
      );
    }

    if (expandable) {
      const expandBtn = document.getElementById("facet-genre-expand");
      if (expandBtn) {
        const needsExpand = sorted.length > limit;
        expandBtn.hidden = !needsExpand;
        expandBtn.textContent = genreFacetExpanded ? "折りたたむ" : "もっと見る";
      }
    }
  }

  function buildClassificationFacetUI() {
    if (!ScenarioTagsApi || !ScenarioFilterApi) return;

    const genreCounts = ScenarioFilterApi.countArrayTagFrequency(allScenarios, "genre_tags");
    const stageCounts = ScenarioFilterApi.countStageFrequency(allScenarios);
    const placeCounts = ScenarioFilterApi.countArrayTagFrequency(allScenarios, "place_format_tags");
    const motifCounts = ScenarioFilterApi.countArrayTagFrequency(allScenarios, "motif_tags");
    const hoCounts = ScenarioFilterApi.countArrayTagFrequency(allScenarios, "ho_format_tags");

    renderFacetChipGroup("facet-genre-chips", "genre", ScenarioTagsApi.GENRE_TAGS, genreCounts, {
      limit: GENRE_FACET_INITIAL_VISIBLE,
      expandable: true
    });
    renderFacetChipGroup("facet-stage-chips", "stage", ScenarioTagsApi.STAGE_OPTIONS, stageCounts);
    renderFacetChipGroup(
      "facet-place-chips",
      "place",
      ScenarioTagsApi.PLACE_FORMAT_TAGS,
      placeCounts
    );
    renderFacetChipGroup("facet-motif-chips", "motif", ScenarioTagsApi.MOTIF_TAGS, motifCounts);
    renderFacetChipGroup("facet-ho-chips", "ho", ScenarioTagsApi.HO_FORMAT_TAGS, hoCounts);
  }

  function classificationSummaryLabel(facetKey, value) {
    const labels = {
      genre: "ジャンル",
      stage: "舞台",
      place: "場所形式",
      motif: "モチーフ",
      ho: "HO形式"
    };
    const prefix = labels[facetKey] || facetKey;
    return `${prefix}: ${value}`;
  }

  function removeClassificationFacetValue(facetKey, value) {
    if (facetKey === "genre_mode") {
      classificationFilterState.genreMode = "or";
      setGenreModeInDom("or");
    } else if (Array.isArray(classificationFilterState[facetKey])) {
      classificationFilterState[facetKey] = classificationFilterState[facetKey].filter(
        (v) => v !== value
      );
    }
    forceEmptyExcludeCaution(classificationFilterState);
    reflectClassificationStateOnFacetChips();
    renderClassificationFilterSummary();
    syncFiltersToUrl();
    applyFilters();
  }

  function clearAllClassificationFilters() {
    classificationFilterState = forceEmptyExcludeCaution(
      ScenarioFilterApi.emptyClassificationFilterState()
    );
    reflectClassificationStateOnFacetChips();
    renderClassificationFilterSummary();
    syncFiltersToUrl();
    applyFilters();
  }

  function renderClassificationFilterSummary() {
    const root = document.getElementById("scenario-filter-summary");
    if (!root || !ScenarioFilterApi) return;

    /** @type {Array<{ facetKey: string, value: string, label: string }>} */
    const items = [];
    for (const value of classificationFilterState.genre) {
      items.push({
        facetKey: "genre",
        value,
        label: classificationSummaryLabel("genre", value)
      });
    }
    if (classificationFilterState.genre.length > 0 && classificationFilterState.genreMode === "and") {
      items.push({ facetKey: "genre_mode", value: "and", label: "ジャンル: すべて含む" });
    }
    for (const value of classificationFilterState.stage) {
      items.push({ facetKey: "stage", value, label: classificationSummaryLabel("stage", value) });
    }
    for (const value of classificationFilterState.place) {
      items.push({ facetKey: "place", value, label: classificationSummaryLabel("place", value) });
    }
    for (const value of classificationFilterState.motif) {
      items.push({ facetKey: "motif", value, label: classificationSummaryLabel("motif", value) });
    }
    for (const value of classificationFilterState.ho) {
      items.push({ facetKey: "ho", value, label: classificationSummaryLabel("ho", value) });
    }

    if (items.length === 0) {
      root.hidden = true;
      root.innerHTML = "";
      return;
    }

    root.hidden = false;
    root.innerHTML = `
    <div class="scenario-filter-summary-actions">
      <span style="font-weight: 600; font-size: 0.9rem;">選択中の分類条件</span>
      <button type="button" class="btn-link" id="scenario-filter-clear-all">すべて解除</button>
    </div>
    <div class="scenario-filter-summary-chips">
      ${items
        .map(
          (item) => `
        <button type="button" class="vote-chip scenario-filter-summary-chip" data-facet="${PU.escapeHtml(item.facetKey)}" data-value="${PU.escapeHtml(item.value)}">
          ${PU.escapeHtml(item.label)} ×
        </button>`
        )
        .join("")}
    </div>
  `;

    root.querySelector("#scenario-filter-clear-all")?.addEventListener("click", clearAllClassificationFilters);
    root.querySelectorAll(".scenario-filter-summary-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        const facetKey = chip.getAttribute("data-facet");
        const value = chip.getAttribute("data-value");
        if (facetKey && value) removeClassificationFacetValue(facetKey, value);
      });
    });
  }

  function updateScenarioResultMeta(filteredCount, hasActiveClassification) {
    const countEl = document.getElementById("scenario-result-count");
    if (!countEl) return;

    if (hasActiveClassification) {
      countEl.hidden = false;
      countEl.textContent = `該当 ${filteredCount} 件（分類条件で絞り込み中）`;
    } else {
      countEl.hidden = true;
      countEl.textContent = "";
    }
  }

  function setupClassificationFilterListeners() {
    document.querySelectorAll('input[name="filter-genre-mode"]').forEach((input) => {
      input.addEventListener("change", () => {
        readClassificationStateFromDom();
        renderClassificationFilterSummary();
        syncFiltersToUrl();
        applyFilters();
      });
    });

    const expandBtn = document.getElementById("facet-genre-expand");
    expandBtn?.addEventListener("click", () => {
      genreFacetExpanded = !genreFacetExpanded;
      buildClassificationFacetUI();
      reflectClassificationStateOnFacetChips();
    });
  }

  let coverObserver = null;

  function setupCoverLazyLoad(root) {
    if (coverObserver) coverObserver.disconnect();
    coverObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const img = entry.target;
          coverObserver.unobserve(img);
          const scenarioId = img.getAttribute("data-scenario-id");
          if (!scenarioId || img.dataset.coverLoaded === "1") continue;
          img.dataset.coverLoaded = "1";
          window.PublicApi.fetchScenarioCover(scenarioId)
            .then((body) => {
              const url = PU.safeHttpUrl(body?.og_image_url);
              if (url) img.src = url;
            })
            .catch(() => {
              /* デフォルト画像のまま */
            });
        }
      },
      { rootMargin: "100px" }
    );

    root.querySelectorAll("img.scenarios-cover[data-scenario-id]").forEach((img) => {
      coverObserver.observe(img);
    });
  }

  function renderScenarios(scenarios, { emptyHint } = {}) {
    const root = document.getElementById("scenarios-list");
    if (!root) return;
    root.innerHTML = "";

    if (!Array.isArray(scenarios) || scenarios.length === 0) {
      const hint =
        emptyHint ||
        "該当するシナリオがありません。分類タグの条件を緩めるか、すべて解除して再度お試しください。";
      root.innerHTML = `<p>${PU.escapeHtml(hint)}</p>`;
      return;
    }

    const grid = document.createElement("div");
    grid.className = "scenarios-grid";
    root.appendChild(grid);

    const displayScenarios = [...scenarios].sort((a, b) =>
      String(a.title || a.id).localeCompare(String(b.title || b.id), "ja")
    );

    for (const s of displayScenarios) {
      const fallback = PU.DEFAULT_SCENARIO_COVER;
      const title = PU.escapeHtml(s.title ?? s.id ?? "（無題）");
      const author = s.author ? PU.escapeHtml(s.author) : "";
      const system = PU.escapeHtml(PU.systemDisplayName(s.system));
      const minPlayers = s.min_players ?? 1;
      const maxPlayers = s.max_players ?? 4;
      const playTimeStr = s.play_time_minutes
        ? `${s.play_time_minutes}分 (約${Math.round((s.play_time_minutes / 60) * 10) / 10}時間)`
        : "未設定";

      const card = document.createElement("article");
      card.className = "scenarios-card";

      card.innerHTML = `
      <img class="scenarios-cover"
        src="${fallback}"
        data-scenario-id="${PU.escapeHtml(String(s.id))}"
        alt="${title}"
        loading="lazy"
      >
      ${PU.buildImageAttributionHtml(s.official_url)}
      <h2 class="scenarios-title">
        <a class="scenarios-link" href="./detail.html?id=${encodeURIComponent(s.id)}">
          ${title}
        </a>
      </h2>
      ${author ? `<p class="u-muted" style="margin: 0 0 6px; font-size: 0.9rem;">${author}</p>` : ""}
      ${PU.getTrendTagsHtml(s)}
      ${ScenarioFilterApi ? ScenarioFilterApi.getClassificationCardTagsHtml(s, PU.escapeHtml) : ""}
      <div class="scenarios-meta">
        ${system ? `<div>System: ${system}</div>` : ""}
        <div>Players: ${minPlayers === maxPlayers ? `${minPlayers}人` : `${minPlayers}〜${maxPlayers}人`}</div>
        <div>Time: ${playTimeStr}</div>
      </div>
    `;

      grid.appendChild(card);
    }

    setupCoverLazyLoad(grid);
  }

  function applyFilters() {
    const legacy = readLegacyFiltersFromDom();
    readClassificationStateFromDom();
    const classState = forceEmptyExcludeCaution({ ...classificationFilterState });

    const hasActiveClassification = ScenarioFilterApi
      ? ScenarioFilterApi.hasActiveClassificationFilters(classState)
      : false;

    let filtered = allScenarios;
    if (ScenarioFilterApi) {
      filtered = ScenarioFilterApi.filterScenarios(allScenarios, legacy, classState);
    }

    updateScenarioResultMeta(filtered.length, hasActiveClassification);

    const onlyClassificationEmpty =
      filtered.length === 0 &&
      hasActiveClassification &&
      !legacy.keyword &&
      !legacy.systemVal &&
      legacy.targetPlayers === null &&
      legacy.maxPlayTime === null &&
      legacy.selectedTrends.length === 0;

    renderScenarios(filtered, {
      emptyHint: onlyClassificationEmpty
        ? "分類タグの条件に一致するシナリオがありません。ジャンルの結合条件を変えるか、タグを減らしてお試しください。"
        : undefined
    });
  }

  function bindLegacyFilterListeners() {
    const ids = [
      ["filter-keyword", "input"],
      ["filter-system", "change"],
      ["filter-target-players", "input"],
      ["filter-play-time", "change"]
    ];
    for (const [id, eventName] of ids) {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener(eventName, () => {
          syncFiltersToUrl();
          applyFilters();
        });
      }
    }
    document.querySelectorAll('input[name="filter-trend"]').forEach((cb) => {
      cb.addEventListener("change", () => {
        syncFiltersToUrl();
        applyFilters();
      });
    });
  }

  async function main() {
    const root = document.getElementById("scenarios-list");
    try {
      const result = await window.PublicApi.fetchScenarioList();
      allScenarios = Array.isArray(result) ? result : [];

      if (allScenarios.length === 0 && root) {
        root.innerHTML =
          "<p>公開されているシナリオはまだありません。</p>";
      }

      const systemSelect = document.getElementById("filter-system");
      if (systemSelect) {
        const uniqueSystems = [...new Set(allScenarios.map((s) => s.system).filter(Boolean))].sort();
        uniqueSystems.forEach((sys) => {
          const option = document.createElement("option");
          option.value = sys;
          option.textContent = PU.systemDisplayName(sys);
          systemSelect.appendChild(option);
        });
      }

      bindLegacyFilterListeners();

      if (ScenarioFilterApi && ScenarioTagsApi) {
        applyFiltersFromUrl();
        buildClassificationFacetUI();
        reflectClassificationStateOnFacetChips();
        renderClassificationFilterSummary();
        setupClassificationFilterListeners();
      }

      applyFilters();
    } catch (err) {
      console.error(err);
      if (root) {
        root.innerHTML =
          "<p>シナリオ一覧の取得に失敗しました。しばらくしてから再度お試しください。</p>";
      }
    }
  }

  document.addEventListener("DOMContentLoaded", main);
})();