"use strict";

(() => {
  function apiBase() {
    const base = String(window.PUBLIC_API_BASE_URL || "").replace(/\/$/, "");
    if (!base) throw new Error("PUBLIC_API_BASE_URL が未設定です");
    return base;
  }

  async function fetchPublicJson(path) {
    const url = `${apiBase()}${path.startsWith("/") ? path : `/${path}`}`;
    const res = await fetch(url, { method: "GET", credentials: "omit" });
    if (!res.ok) {
      const err = new Error(`API error ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  async function fetchScenarioList() {
    return fetchPublicJson("/api/public/scenarios");
  }

  async function fetchScenarioDetail(id) {
    return fetchPublicJson(`/api/public/scenarios/${encodeURIComponent(id)}`);
  }

  async function fetchScenarioCover(id) {
    return fetchPublicJson(`/api/public/scenarios/${encodeURIComponent(id)}/cover`);
  }

  window.PublicApi = {
    fetchScenarioList,
    fetchScenarioDetail,
    fetchScenarioCover
  };
})();