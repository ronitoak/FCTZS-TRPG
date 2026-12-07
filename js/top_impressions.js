// トップ画面向けの新着感想。ゲストでもメタは見えるが、ネタバレ本文は API 側で伏せる。
(function () {
  const HOME_LIMIT = 5;

  function scenarioHref(item) {
    if (!item?.scenario_id) return "./impressions/index.html";
    return `./scenarios/detail.html?id=${encodeURIComponent(item.scenario_id)}`;
  }

  function detailHref(item) {
    if (item?.run_id) {
      return `./sessions/detail.html?id=${encodeURIComponent(item.run_id)}#impressions-root`;
    }
    if (item?.scenario_id) {
      return `./scenarios/detail.html?id=${encodeURIComponent(item.scenario_id)}#impressions-root`;
    }
    return "./impressions/index.html";
  }

  // ネタバレ本文は感想ページで確認させる（トップでは伏せる）。
  function impressionsPageHref(item) {
    if (item?.scenario_id) {
      return `./impressions/index.html?scenario_id=${encodeURIComponent(item.scenario_id)}`;
    }
    return "./impressions/index.html";
  }

  function targetLabel(item) {
    const scenario = item?.scenario_title || item?.scenario_id || "シナリオ";
    if (item?.run_title) return `${scenario} / ${item.run_title}`;
    if (item?.run_id) return `${scenario} / 卓`;
    return String(scenario);
  }

  function bodyHtml(item) {
    if (item?.is_spoiler) {
      return `
        <div class="top-comments-body top-impressions-body--spoiler">
          <a class="top-impressions-spoiler-link" href="${impressionsPageHref(item)}">ネタバレを含む感想です</a>
        </div>`;
    }
    const text = item?.body != null ? String(item.body) : "";
    return `
      <div class="top-comments-body">
        ${Utils.escapeHtml(text).replaceAll("\n", "<br>")}
      </div>`;
  }

  async function mount(containerId) {
    const root = document.getElementById(containerId);
    if (!root) return;

    const parsedLimit = Number.parseInt(root.dataset.limit || "", 10);
    const limit = Number.isFinite(parsedLimit) && parsedLimit > 0
      ? parsedLimit
      : HOME_LIMIT;

    root.innerHTML = `<p>読み込み中…</p>`;

    try {
      const data = await Utils.apiGet(
        "impressions/recent",
        `limit=${encodeURIComponent(limit)}`
      );
      const items = Array.isArray(data?.items) ? data.items : [];

      if (!items.length) {
        root.innerHTML = `<p class="u-muted">まだ感想はありません</p>`;
        return;
      }

      root.innerHTML = `
        <ul class="top-comments">
          ${items
            .map((item) => {
              const when = item.created_at ? new Date(item.created_at).toLocaleString() : "";
              return `
                <li class="top-comments-item">
                  <div class="top-comments-meta">
                    <a href="${scenarioHref(item)}" class="top-comments-target">
                      ${Utils.escapeHtml(targetLabel(item))}
                    </a>
                    <a href="${detailHref(item)}" class="top-comments-author">
                      ${Utils.escapeHtml(String(item.author || ""))}
                    </a>
                    <time>${Utils.escapeHtml(String(when))}</time>
                  </div>
                  ${bodyHtml(item)}
                </li>`;
            })
            .join("")}
        </ul>`;
    } catch (e) {
      root.innerHTML = `<p class="error">読み込みに失敗しました</p>`;
      console.error(e);
    }
  }

  window.TopImpressions = { mount };
})();
