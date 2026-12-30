"use strict";

(() => {
  const PU = window.PublicUtils;
  const ScenarioFilterApi = window.ScenarioFilter;

  const DETAIL_FACETS = [
    { column: "genre_tags", label: "ジャンル", queryKey: "genre" },
    { column: "stage", label: "舞台", queryKey: "stage", isStage: true },
    { column: "place_format_tags", label: "場所形式", queryKey: "place" },
    { column: "motif_tags", label: "モチーフ", queryKey: "motif" },
    { column: "ho_format_tags", label: "HO形式", queryKey: "ho" }
  ];

  function getScenarioIdFromQuery() {
    const params = new URLSearchParams(window.location.search);
    return (params.get("id") || "").trim();
  }

  function buildSingleFacetFilterHref(queryKey, value) {
    const params = new URLSearchParams();
    if (queryKey === "stage") {
      params.set("stage", value);
    } else {
      params.set(queryKey, value);
    }
    const q = params.toString();
    return q ? `./index.html?${q}` : "./index.html";
  }

  function renderDetailClassificationHtml(scenario) {
    if (!ScenarioFilterApi) return "";
    const c = ScenarioFilterApi.getScenarioClassification(scenario);
    /** @type {string[]} */
    const blocks = [];

    for (const facet of DETAIL_FACETS) {
      if (facet.isStage) {
        if (!c.stage) continue;
        const href = buildSingleFacetFilterHref(facet.queryKey, c.stage);
        blocks.push(`
          <div class="scenario-detail-classification-facet">
            <div class="scenario-detail-classification-label">${PU.escapeHtml(facet.label)}</div>
            <div class="scenario-classification-tags">
              <a class="scenario-classification-tag scenario-classification-tag-link" href="${PU.escapeHtml(href)}">${PU.escapeHtml(c.stage)}</a>
            </div>
          </div>`);
        continue;
      }
      const list = ScenarioFilterApi.normalizeStringArray(c[facet.column]);
      if (list.length === 0) continue;
      const chips = list
        .map((tag) => {
          const href = buildSingleFacetFilterHref(facet.queryKey, tag);
          return `<a class="scenario-classification-tag scenario-classification-tag-link" href="${PU.escapeHtml(href)}">${PU.escapeHtml(tag)}</a>`;
        })
        .join("");
      blocks.push(`
        <div class="scenario-detail-classification-facet">
          <div class="scenario-detail-classification-label">${PU.escapeHtml(facet.label)}</div>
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

  function formatLostRate(value) {
    if (value === null || value === undefined || value === "") return "未設定";
    return PU.escapeHtml(String(value));
  }

  async function main() {
    const root = document.getElementById("scenario-detail");
    const scenarioId = getScenarioIdFromQuery();

    if (!root) return;

    if (!scenarioId) {
      root.innerHTML = "<p>シナリオ ID が指定されていません。</p>";
      return;
    }

    try {
      const scenario = await window.PublicApi.fetchScenarioDetail(scenarioId);

      const coverUrl = PU.safeHttpUrl(scenario.og_image_url) || PU.DEFAULT_SCENARIO_COVER;
      const title = PU.escapeHtml(scenario.title ?? scenario.id);
      const officialSafe = PU.safeHttpUrl(scenario.official_url);

      const minP = scenario.min_players ?? 1;
      const maxP = scenario.max_players ?? 4;
      const playMin = scenario.play_time_minutes ?? 180;

      root.innerHTML = `
      <p><a href="./index.html">← 一覧へ戻る</a></p>

      <header class="scenario-detail-header">
        <h1 class="scenario-detail-title">${title}</h1>
      </header>

      <section class="scenario-detail-top">
        <div class="scenario-detail-imagewrap">
          <img class="scenario-detail-cover"
            src="${PU.escapeHtml(coverUrl)}"
            alt="${title}"
            loading="lazy"
            onerror="this.onerror=null; this.src='${PU.DEFAULT_SCENARIO_COVER}';"
          >
          ${PU.buildImageAttributionHtml(scenario.official_url)}
        </div>

        <div class="scenario-detail-info">
          <h2 class="scenario-detail-h2">シナリオ情報</h2>
          <div class="scenario-info-meta">
            ${scenario.title ? `<div><strong>タイトル:</strong> ${PU.escapeHtml(scenario.title)}</div>` : ""}
            ${scenario.system ? `<div><strong>システム:</strong> ${PU.escapeHtml(PU.systemDisplayName(scenario.system))}</div>` : ""}
            ${scenario.author ? `<div><strong>作者:</strong> ${PU.escapeHtml(scenario.author)}</div>` : ""}
            ${officialSafe ? `<div><strong>公式ページ:</strong> <a href="${PU.escapeHtml(officialSafe)}" target="_blank" rel="noopener">${PU.escapeHtml(officialSafe)}</a></div>` : ""}
            <div><strong>プレイ人数:</strong> ${minP === maxP ? `${minP}人` : `${minP} 〜 ${maxP}人`}</div>
            <div><strong>プレイ時間:</strong> ${playMin}分 (約 ${Math.round((playMin / 60) * 10) / 10}時間)</div>
            <div><strong>ロスト率:</strong> ${formatLostRate(scenario.lost_rate)}</div>
          </div>
          ${PU.getTrendTagsHtml(scenario, { detailed: true })}
          ${renderDetailClassificationHtml(scenario)}
          <div class="scenario-base-info">
            ${scenario.notes ? `<div><strong>基本情報:</strong><br>${PU.renderMultilineText(scenario.notes)}</div>` : ""}
          </div>
        </div>
      </section>

      <article class="scenario-detail-panel scenario-detail-intro-card">
        <h2 class="scenario-detail-h2">イントロダクション</h2>
        <p class="scenario-detail-desc">
          ${scenario.description ? PU.renderMultilineText(scenario.description) : "<span class='u-muted'>概要は登録されていません。</span>"}
        </p>
      </article>
    `;

      document.title = `${scenario.title || scenario.id} | シナリオ`;
    } catch (err) {
      console.error(err);
      const status = err && typeof err === "object" && "status" in err ? err.status : null;
      if (status === 404) {
        root.innerHTML =
          "<p>指定されたシナリオは見つかりませんでした。</p><p><a href=\"./index.html\">一覧へ戻る</a></p>";
      } else {
        root.innerHTML =
          "<p>シナリオ情報の取得に失敗しました。しばらくしてから再度お試しください。</p><p><a href=\"./index.html\">一覧へ戻る</a></p>";
      }
    }
  }

  document.addEventListener("DOMContentLoaded", main);
})();