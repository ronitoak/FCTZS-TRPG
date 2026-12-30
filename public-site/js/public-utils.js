"use strict";

(() => {
  const SYSTEM_DISPLAY_NAMES = Object.freeze({
    CoC6: "クトゥルフ神話TRPG",
    CoC7: "新クトゥルフ神話TRPG",
    "クトゥルフ神話TRPG(6版)": "クトゥルフ神話TRPG",
    "新クトゥルフ神話TRPG(7版)": "新クトゥルフ神話TRPG",
    エモクロアTRPG: "エモクロアTRPG",
    ガイアケアTRPG: "ガイアケアTRPG",
    "SW2.5": "ソード・ワールド2.5",
    "ソードワールド2.5": "ソード・ワールド2.5",
    "ソード・ワールド2.5": "ソード・ワールド2.5",
    MMG: "マーダーミステリー",
    マーダーミステリー: "マーダーミステリー"
  });

  const TREND_TAG_DEFINITIONS = [
    ["trend_story_chaos", "story", "trend-story", "物語重視"],
    ["trend_story_chaos", "chaos", "trend-chaos", "混沌歓迎"],
    ["trend_avatar_clear", "avatar", "trend-avatar", "RP・没入"],
    ["trend_avatar_clear", "clear", "trend-clear", "攻略重視"],
    ["trend_harmony_active", "harmony", "trend-harmony", "協調重視"],
    ["trend_harmony_active", "active", "trend-active", "主体推奨"]
  ];

  function escapeHtml(text) {
    return String(text ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function safeHttpUrl(url) {
    const u = String(url ?? "").trim();
    if (!u) return null;
    try {
      const parsed = new URL(u);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
      return parsed.href;
    } catch {
      return null;
    }
  }

  function systemDisplayName(system) {
    const raw = String(system || "").trim();
    if (!raw) return "";
    return SYSTEM_DISPLAY_NAMES[raw] || raw;
  }

  function renderMultilineText(text) {
    const normalized = String(text ?? "")
      .replaceAll("\r\n", "\n")
      .replaceAll("\\n", "\n");
    const escaped = escapeHtml(normalized);
    return escaped.replaceAll("\n", "<br>");
  }

  function getTrendTagsHtml(scenario, { detailed = false } = {}) {
    if (!scenario) return "";
    const tags = TREND_TAG_DEFINITIONS.filter(
      ([field, value]) => scenario[field] === value
    ).map(([, , className, label]) => `<span class="trend-tag ${className}">${label}</span>`);
    if (tags.length === 0) return "";

    const gap = detailed ? 8 : 4;
    const margin = detailed ? 10 : 8;
    return `<div class="trend-tags-container" style="display: flex; gap: ${gap}px; flex-wrap: wrap; margin-top: ${margin}px; margin-bottom: ${margin}px;">${tags.join("")}</div>`;
  }

  function buildImageAttributionHtml(officialUrl) {
    const safe = safeHttpUrl(officialUrl);
    if (!safe) {
      return `<p class="u-muted" style="font-size: 0.8rem; margin: 4px 0 0;">画像は公式ページより</p>`;
    }
    return `<p class="u-muted" style="font-size: 0.8rem; margin: 4px 0 0;">画像は<a href="${escapeHtml(safe)}" target="_blank" rel="noopener">公式ページ</a>より</p>`;
  }

  window.PublicUtils = {
    escapeHtml,
    safeHttpUrl,
    systemDisplayName,
    renderMultilineText,
    getTrendTagsHtml,
    buildImageAttributionHtml,
    DEFAULT_SCENARIO_COVER: "assets/default-scenario-cover.svg"
  };
})();