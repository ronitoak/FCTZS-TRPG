"use strict";

// シナリオ一覧の複合検索と利用者傾向との相性計算を行い、発見しやすい順でカード表示する。
(() => {

let allScenarios = [];
let runCountByScenarioId = new Map();
let currentUserProfile = null;

const ScenarioFilterApi = window.ScenarioFilter;
const ScenarioTagsApi = window.ScenarioTags;

/** @type {ReturnType<ScenarioFilterApi["emptyClassificationFilterState"]>} */
let classificationFilterState = ScenarioFilterApi
  ? ScenarioFilterApi.emptyClassificationFilterState()
  : { genre: [], genreMode: "or", stage: [], place: [], motif: [], ho: [], excludeCaution: [] };

let genreFacetExpanded = false;

const GENRE_FACET_INITIAL_VISIBLE = 12;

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
    excludeCaution: ScenarioTagsApi.VOCABULARY_SET_BY_COLUMN.caution_tags
  };
}

function readLegacyFiltersFromDom() {
  const keyword = document.getElementById("filter-keyword")?.value.trim().toLowerCase() || "";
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

  classificationFilterState = {
    genre: readSelected("genre"),
    genreMode,
    stage: readSelected("stage"),
    place: readSelected("place"),
    motif: readSelected("motif"),
    ho: readSelected("ho"),
    excludeCaution: readSelected("exclude_caution")
  };
  return classificationFilterState;
}

function syncClassificationFilterToUrl() {
  if (!ScenarioFilterApi || typeof window === "undefined") return;
  const params = ScenarioFilterApi.serializeClassificationToSearchParams(
    classificationFilterState,
    new URLSearchParams(window.location.search)
  );
  const query = params.toString();
  const newUrl = query
    ? `${window.location.pathname}?${query}`
    : window.location.pathname;
  window.history.replaceState(null, "", newUrl);
}

function applyClassificationStateFromUrl() {
  if (!ScenarioFilterApi || typeof window === "undefined") return;
  classificationFilterState = ScenarioFilterApi.parseClassificationFromSearchParams(
    new URLSearchParams(window.location.search),
    getClassificationVocabulary()
  );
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
    ho: new Set(classificationFilterState.ho),
    exclude_caution: new Set(classificationFilterState.excludeCaution)
  };

  document.querySelectorAll("button.scenario-facet-chip").forEach((button) => {
    const facet = button.getAttribute("data-facet");
    const value = button.getAttribute("data-value");
    if (!facet || !value) return;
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
  button.innerHTML = `${Utils.escapeHtml(label)}${countHtml}`;
  button.addEventListener("click", () => {
    button.classList.toggle("scenario-facet-chip--selected");
    const isSelected = button.classList.contains("scenario-facet-chip--selected");
    button.setAttribute("aria-pressed", isSelected ? "true" : "false");
    readClassificationStateFromDom();
    renderClassificationFilterSummary();
    syncClassificationFilterToUrl();
    applyFilters();
  });
  return button;
}

function renderFacetChipGroup(containerId, facetKey, vocabulary, counts, options = {}) {
  const container = document.getElementById(containerId);
  if (!container) return;

  const { limit, expandable = false } = options;
  const selectedSet = new Set(
    facetKey === "exclude_caution"
      ? classificationFilterState.excludeCaution
      : classificationFilterState[facetKey] || []
  );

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
  const cautionCounts = ScenarioFilterApi.countArrayTagFrequency(allScenarios, "caution_tags");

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
  renderFacetChipGroup(
    "facet-exclude-caution-chips",
    "exclude_caution",
    ScenarioTagsApi.CAUTION_TAGS,
    cautionCounts
  );
}

function classificationSummaryLabel(facetKey, value) {
  const labels = {
    genre: "ジャンル",
    stage: "舞台",
    place: "場所形式",
    motif: "モチーフ",
    ho: "HO形式",
    exclude_caution: "除外"
  };
  const prefix = labels[facetKey] || facetKey;
  return `${prefix}: ${value}`;
}

function removeClassificationFacetValue(facetKey, value) {
  if (facetKey === "exclude_caution") {
    classificationFilterState.excludeCaution = classificationFilterState.excludeCaution.filter(
      (v) => v !== value
    );
  } else if (facetKey === "genre_mode") {
    classificationFilterState.genreMode = "or";
    setGenreModeInDom("or");
  } else if (Array.isArray(classificationFilterState[facetKey])) {
    classificationFilterState[facetKey] = classificationFilterState[facetKey].filter(
      (v) => v !== value
    );
  }
  reflectClassificationStateOnFacetChips();
  renderClassificationFilterSummary();
  syncClassificationFilterToUrl();
  applyFilters();
}

function clearAllClassificationFilters() {
  classificationFilterState = ScenarioFilterApi.emptyClassificationFilterState();
  reflectClassificationStateOnFacetChips();
  renderClassificationFilterSummary();
  syncClassificationFilterToUrl();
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
  for (const value of classificationFilterState.excludeCaution) {
    items.push({
      facetKey: "exclude_caution",
      value,
      label: classificationSummaryLabel("exclude_caution", value)
    });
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
        <button type="button" class="vote-chip scenario-filter-summary-chip" data-facet="${Utils.escapeHtml(item.facetKey)}" data-value="${Utils.escapeHtml(item.value)}">
          ${Utils.escapeHtml(item.label)} ×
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
      syncClassificationFilterToUrl();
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

function buildExternalScenariosHtml(profiles, players) {
  const playerNameById = new Map(
    (Array.isArray(players) ? players : []).map(player => [
      String(player.player_id),
      String(player.player_name || player.player_id)
    ])
  );
  const rows = (Array.isArray(profiles) ? profiles : []).flatMap(profile => {
    const playerId = String(profile.player_id || "");
    const playerName = playerNameById.get(playerId) || playerId || "名前不明";
    return Utils.normalizeExternalPassedScenarios(profile.external_passed_scenarios).map(scenario => ({
      ...scenario,
      playerName
    }));
  });

  rows.sort((a, b) => {
    const playerOrder = a.playerName.localeCompare(b.playerName, "ja");
    return playerOrder !== 0 ? playerOrder : a.title.localeCompare(b.title, "ja");
  });

  if (rows.length === 0) {
    return `<p class="u-muted" style="text-align: center;">部活外シナリオの登録はまだありません。</p>`;
  }

  return `
    <p class="u-muted" style="margin: 0 0 10px; font-size: 0.85rem;">全 ${rows.length} 件</p>
    <ul style="margin: 0; padding: 0; list-style: none;">
      ${rows.map(row => `
        <li style="padding: 8px 0; border-bottom: 1px solid #edf2f7;">
          <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px;">
            <span class="external-passed-badge">部活外</span>
            <strong>${Utils.escapeHtml(row.title)}</strong>
            ${row.system ? `<span style="font-size: 0.75rem; background: #e2e8f0; padding: 2px 6px; border-radius: 4px;">${Utils.escapeHtml(Utils.systemDisplayName(row.system))}</span>` : ""}
          </div>
          <small class="u-muted" style="display: block; margin-top: 3px;">
            ${Utils.escapeHtml(row.playerName)}${row.note ? ` ／ ${Utils.escapeHtml(row.note)}` : ""}
          </small>
        </li>
      `).join("")}
    </ul>
  `;
}

function setupExternalScenariosModal() {
  const openButton = document.getElementById("btn-open-external-scenarios-modal");
  const modal = document.getElementById("external-scenarios-modal");
  const list = document.getElementById("external-scenarios-list");
  if (!openButton || !modal || !list) return;

  openButton.addEventListener("click", async () => {
    list.innerHTML = "<p>読み込み中…</p>";
    modal.showModal();
    try {
      const [profiles, players] = await Promise.all([
        Utils.apiGet("player_profiles", "select=player_id,external_passed_scenarios"),
        Utils.apiGet("players", "select=player_id,player_name")
      ]);
      list.innerHTML = buildExternalScenariosHtml(profiles, players);
    } catch (error) {
      console.error("部活外シナリオ一覧の取得に失敗しました", error);
      list.innerHTML = `<p class="u-muted" style="text-align: center;">部活外シナリオの読み込みに失敗しました。</p>`;
    }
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
    root.innerHTML = `<p>${Utils.escapeHtml(hint)}</p>`;
    return;
  }

  const grid = document.createElement("div");
  grid.className = "scenarios-grid";
  root.appendChild(grid);

  // マッチ度の高い順（相性スコア降順）にソートして並べることで、自分との相性が良いシナリオを見つけやすくする
  // 同スコアの場合はID順
  const displayScenarios = [...scenarios];
  if (currentUserProfile) {
    displayScenarios.sort((a, b) => {
      const scoreA = Utils.calculateMatchScore(a, currentUserProfile);
      const scoreB = Utils.calculateMatchScore(b, currentUserProfile);
      if (scoreA !== scoreB) {
        return scoreB - scoreA;
      }
      return String(a.id).localeCompare(String(b.id));
    });
  }

  for (const s of displayScenarios) {
    const coverPath = Utils.getScenarioCoverPath(s.id, s.image_url);
    const fallback = Utils.DEFAULT_SCENARIO_COVER;
    const title = Utils.escapeHtml(s.title ?? s.id ?? "（無題）");
    const system = Utils.escapeHtml(Utils.systemDisplayName(s.system));
    const runsCount = runCountByScenarioId.get(s.id) ?? 0;

    // プレイ人数
    const minPlayers = s.min_players ?? 1;
    const maxPlayers = s.max_players ?? 4;
    // プレイ時間
    const playTimeStr = s.play_time_minutes ? `${s.play_time_minutes}分 (約${Math.round(s.play_time_minutes / 60 * 10) / 10}時間)` : "未設定";

    const card = document.createElement("article");
    card.className = "scenarios-card";

    // マッチ判定とクラス付与
    const match = Utils.getMatchPresentation(
      Utils.calculateMatchScore(s, currentUserProfile)
    );
    if (match.cardClass) card.classList.add(match.cardClass);

    card.innerHTML = `
      ${match.badgeHtml}
      <img class="scenarios-cover"
        src="${coverPath}"
        onerror="this.onerror=null; this.src='${fallback}';"
        alt="${title}"
        loading="lazy"
      >
      <h2 class="scenarios-title">
        <a class="scenarios-link" href="./detail.html?id=${encodeURIComponent(s.id)}">
          ${title}
        </a>
      </h2>
      ${Utils.getTrendTagsHtml(s)}
      ${ScenarioFilterApi ? ScenarioFilterApi.getClassificationCardTagsHtml(s, Utils.escapeHtml) : ""}
      <div class="scenarios-meta">
        ${system ? `<div>System: ${system}</div>` : ""}
        <div>Players: ${minPlayers === maxPlayers ? `${minPlayers}人` : `${minPlayers}〜${maxPlayers}人`}</div>
        <div>Time: ${playTimeStr}</div>
        <div>Runs: ${runsCount}</div>
      </div>
    `;

    grid.appendChild(card);
  }
}

function applyFilters() {
  const legacy = readLegacyFiltersFromDom();
  readClassificationStateFromDom();

  const hasActiveClassification = ScenarioFilterApi
    ? ScenarioFilterApi.hasActiveClassificationFilters(classificationFilterState)
    : false;

  let filtered = allScenarios;
  if (ScenarioFilterApi) {
    filtered = ScenarioFilterApi.filterScenarios(allScenarios, legacy, classificationFilterState);
  } else {
    filtered = allScenarios.filter((s) => {
      const keyword = legacy.keyword;
      if (keyword) {
        const title = (s.title ?? "").toLowerCase();
        const author = (s.author ?? "").toLowerCase();
        if (!title.includes(keyword) && !author.includes(keyword)) return false;
      }
      if (legacy.systemVal && s.system !== legacy.systemVal) return false;
      return true;
    });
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

async function main() {
  await Utils.initAuthAndHeader('common-nav', '../');
  setupExternalScenariosModal();

  try {
    const result = await Utils.apiGet("scenario_summary");

    allScenarios = Array.isArray(result) ? result : [];

    // ログイン中のユーザー情報を取得し、対応するプレイヤープロフィールを取得
    const { profile } = await Utils.getCurrentUserPlayerContext().catch(() => ({ profile: null }));
    currentUserProfile = profile;

    // scenario_summary の run_count を表示用Mapへ移す。
    runCountByScenarioId.clear();
    for (const scenario of allScenarios) {
      runCountByScenarioId.set(scenario.id, Number(scenario.run_count) || 0);
    }

    // システム絞り込み用セレクトボックスの選択肢を動的に生成
    const systemSelect = document.getElementById("filter-system");
    if (systemSelect) {
      const uniqueSystems = [...new Set(allScenarios.map(s => s.system).filter(Boolean))].sort();
      uniqueSystems.forEach(sys => {
        const option = document.createElement("option");
        option.value = sys;
        option.textContent = Utils.systemDisplayName(sys);
        systemSelect.appendChild(option);
      });
    }

    // フィルタイベントリスナーの設定
    const filterKeyword = document.getElementById("filter-keyword");
    const filterSystem = document.getElementById("filter-system");
    const filterTargetPlayers = document.getElementById("filter-target-players");
    const filterPlayTime = document.getElementById("filter-play-time");

    if (filterKeyword) filterKeyword.addEventListener("input", applyFilters);
    if (filterSystem) filterSystem.addEventListener("change", applyFilters);
    if (filterTargetPlayers) filterTargetPlayers.addEventListener("input", applyFilters);
    if (filterPlayTime) filterPlayTime.addEventListener("change", applyFilters);

    // チェックボックス群のイベントリスナー設定
    document.querySelectorAll('input[name="filter-trend"]').forEach(cb => {
      cb.addEventListener("change", applyFilters);
    });

    if (ScenarioFilterApi && ScenarioTagsApi) {
      applyClassificationStateFromUrl();
      buildClassificationFacetUI();
      reflectClassificationStateOnFacetChips();
      renderClassificationFilterSummary();
      setupClassificationFilterListeners();
    }

    applyFilters();

  } catch (err) {
    console.error(err);
    const root = document.getElementById("scenarios-list");
    if (root) root.innerHTML = "<p>読み込みに失敗しました</p>";
  }
}

document.addEventListener("DOMContentLoaded", main);
})();