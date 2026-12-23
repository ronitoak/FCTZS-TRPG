"use strict";

// 全画面で共有するDOM・認証・API・表示整形・予定表処理を集約し、画面ごとの契約差を吸収する。
// 公開URLは site-config.js（window.FCTZS_CONFIG）を正とし、未読込時だけ既定値へフォールバックする。
const SITE_CONFIG = Object.freeze({
  API_BASE: "https://fctzs-trpg.daruji.workers.dev",
  SITE_URL: "https://fctzs.daruji.workers.dev",
  AUTH_REDIRECT_URL: "https://fctzs.daruji.workers.dev/",
  SUPABASE_PROJECT_ID: "bcmxaqrjpelpfxafrtqu",
  R2_PUBLIC_URL: "https://pub-b7f067c04745438680b7ed7adebbba6b.r2.dev",
  ...(typeof window !== "undefined" && window.FCTZS_CONFIG ? window.FCTZS_CONFIG : {})
});
const API_BASE = SITE_CONFIG.API_BASE;
// 画像キーから共通URLを組み立て、未設定時だけローカル既定画像へフォールバックする。
const R2_PUBLIC_URL = SITE_CONFIG.R2_PUBLIC_URL;

const statusMap = {
  active: "進行中",
  planning: "計画中",
  done: "終了済み",
};

const emotions = ["自己顕示(欲望)", "所有(欲望)", "本能(欲望)", "破壊(欲望)", "優越感(欲望)", "怠惰(欲望)", "逃避(欲望)", "好奇心(欲望)", "スリル(欲望)",
  "喜び(情念)", "怒り(情念)", "哀しみ(情念)", "幸福(情念)", "不安(情念)", "嫌悪(情念)", "恐怖(情念)", "嫉妬(情念)", "恨み(情念)",
  "正義(理想)", "崇拝(理想)", "善悪(理想)", "希望(理想)", "向上(理想)", "理性(理想)", "勝利(理想)", "秩序(理想)", "憧憬(理想)", "無我(理想)",
  "友情(関係)", "愛(関係)", "恋(関係)", "依存(関係)", "尊敬(関係)", "軽蔑(関係)", "庇護(関係)", "支配(関係)", "奉仕(関係)", "甘え(関係)",
  "後悔(傷)", "孤独(傷)", "諦観(傷)", "絶望(傷)", "否定(傷)", "疑念(傷)", "罪悪感(傷)", "狂気(傷)", "劣等感(傷)"];

(function () {
  // キャッシュ用変数
  let _playerCache = null;

  // ---------- DOM ----------
  function domReady(fn) {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", fn);
    } else {
      fn();
    }
  }

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  // ---------- URL ----------
  function getQueryParam(name) {
    return new URLSearchParams(location.search).get(name);
  }

  function getBasePath() {
    // 例: /FCTZS-TRPG/character/index.html -> /FCTZS-TRPG
    const parts = window.location.pathname.split("/").filter(Boolean);
    return parts.length > 0 ? `/${parts[0]}` : "";
  }

  function assetPath(rel) {
    const base = getBasePath();
    return `${base}/${rel}`.replace(/\/+/g, "/");
  }

  const DEFAULT_CHARACTER_IMAGE = (R2_PUBLIC_URL && R2_PUBLIC_URL !== "https://pub-xxxxxx.r2.dev")
    ? `${R2_PUBLIC_URL.endsWith('/') ? R2_PUBLIC_URL : R2_PUBLIC_URL + '/'}_default/character_default.png` // 後ほどアップロードフォルダ指定
    : assetPath("img/character/default.png");

  function getCharacterImagePath(id, imageUrlFromDb = null) {
    if (id && String(id).startsWith("http")) return id;
    if (imageUrlFromDb) return imageUrlFromDb;

    // キャラクターIDから数値を抽出（c-138 や 138 から 138 を抽出）
    const numMatch = String(id ?? "").match(/\d+/);
    if (numMatch) {
      const num = parseInt(numMatch[0], 10);
      if (num > 137) {
        // 137を超えるID（新しく登録されたキャラクター）で R2 画像がない場合は、最初からデフォルト画像を返す
        return DEFAULT_CHARACTER_IMAGE;
      }
    } else if (id && id !== "default" && id !== "barry" && id !== "kuon_karin1" && id !== "kuon_karin2") {
      // 既知の例外文字列以外で、数値が含まれない未知のIDの場合はデフォルト画像を返す
      return DEFAULT_CHARACTER_IMAGE;
    }

    return assetPath(`img/character/${encodeURIComponent(String(id))}.png`);
  }

  // シナリオの default.png が無いなら、存在している s-000.png を使うのがおすすめ
  const DEFAULT_SCENARIO_COVER = (R2_PUBLIC_URL && R2_PUBLIC_URL !== "https://pub-xxxxxx.r2.dev")
    ? `${R2_PUBLIC_URL.endsWith('/') ? R2_PUBLIC_URL : R2_PUBLIC_URL + '/'}_default/scenario_default.webp`
    : assetPath("img/scenario/default.png");

  function getScenarioCoverPath(scenarioId, imageUrlFromDb = null) {
    if (scenarioId && String(scenarioId).startsWith("http")) return scenarioId;
    if (imageUrlFromDb) return imageUrlFromDb;

    // シナリオIDから数値を抽出（s-050 や 50 から 50 を抽出）
    const numMatch = String(scenarioId ?? "").match(/\d+/);
    if (numMatch) {
      const num = parseInt(numMatch[0], 10);
      if (num > 48) {
        // 48を超えるID（新しく登録されたシナリオ）で R2 画像がない場合は、最初からデフォルト画像を返す
        return DEFAULT_SCENARIO_COVER;
      }
    } else if (scenarioId && scenarioId !== "default" && scenarioId !== "unknown") {
      // 数値が含まれない未知のIDの場合もデフォルト画像を返す
      return DEFAULT_SCENARIO_COVER;
    }

    return assetPath(`img/scenario/${encodeURIComponent(String(scenarioId))}.png`);
  }

  // ---------- String / HTML ----------
  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  // 改行を <br> に変換する関数
  function renderMultilineText(text) {
    const normalized = String(text ?? "")
      .replaceAll("\r\n", "\n")
      .replaceAll("\\n", "\n");
    const escaped = escapeHtml(normalized);
    return escaped.replaceAll("\n", "<br>");
  }

  // URLをリンク化する関数（http/https のみ許可し javascript: 等を拒否する）
  function renderLink(url, label) {
    const u = String(url ?? "").trim();
    if (!u) return "";
    let parsed;
    try {
      parsed = new URL(u);
    } catch {
      return escapeHtml(u);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return escapeHtml(u);
    }
    const safe = escapeHtml(parsed.href);
    const text = escapeHtml(label ?? u);
    return `<a href="${safe}" target="_blank" rel="noopener noreferrer">${text}</a>`;
  }

  /** img/src 等の属性へ入れるURLから危険な文字・スキームを除去する。 */
  function sanitizeUrlForAttr(url) {
    const u = String(url ?? "").trim();
    if (!u) return "";
    if (/["'<>`]/.test(u) || /^javascript:/i.test(u) || /^data:/i.test(u)) {
      return "";
    }
    return u;
  }

  // 保存値（CoC6 / SW2.5 / MMG 等）を変えずに、画面上のシステム名だけ揃える。
  // 新規登録・編集のプルダウンは fillSystemSelect → SYSTEM_SELECT_OPTIONS が正本。
  // （本番で古い utils.js が残ると MMG が出ないので、デプロイ後はハードリロード推奨）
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

  function systemDisplayName(system) {
    const raw = String(system || "").trim();
    if (!raw) return "";
    return SYSTEM_DISPLAY_NAMES[raw] || raw;
  }

  const SYSTEM_SELECT_OPTIONS = Object.freeze([
    { value: "CoC6", label: "クトゥルフ神話TRPG(6版)" },
    { value: "CoC7", label: "新クトゥルフ神話TRPG(7版)" },
    { value: "エモクロアTRPG", label: "エモクロアTRPG" },
    { value: "ガイアケアTRPG", label: "ガイアケアTRPG" },
    { value: "SW2.5", label: "ソード・ワールド2.5" },
    { value: "MMG", label: "マーダーミステリー" }
  ]);

  function fillSystemSelect(selectEl, {
    includeEmpty = true,
    emptyLabel = "選択してください",
    selectedValue = "",
    extraValue = ""
  } = {}) {
    if (!selectEl) return;
    const current = String(selectedValue || selectEl.value || "").trim();
    const extra = String(extraValue || "").trim();
    const seen = new Set();
    selectEl.innerHTML = "";
    if (includeEmpty) {
      const empty = document.createElement("option");
      empty.value = "";
      empty.textContent = emptyLabel;
      selectEl.appendChild(empty);
    }
    const addOption = (value, label) => {
      const key = String(value || "").trim();
      if (!key || seen.has(key)) return;
      seen.add(key);
      const option = document.createElement("option");
      option.value = key;
      option.textContent = label || systemDisplayName(key) || key;
      selectEl.appendChild(option);
    };
    SYSTEM_SELECT_OPTIONS.forEach(item => addOption(item.value, item.label));
    if (extra) addOption(extra, systemDisplayName(extra) || extra);
    if (current) selectEl.value = current;
  }

  // ---------- Scenario Trends ----------
  const TREND_TAG_DEFINITIONS = [
    ["trend_story_chaos", "story", "trend-story", "物語重視"],
    ["trend_story_chaos", "chaos", "trend-chaos", "混沌歓迎"],
    ["trend_avatar_clear", "avatar", "trend-avatar", "RP・没入"],
    ["trend_avatar_clear", "clear", "trend-clear", "攻略重視"],
    ["trend_harmony_active", "harmony", "trend-harmony", "協調重視"],
    ["trend_harmony_active", "active", "trend-active", "主体推奨"]
  ];

  /**
   * シナリオ傾向タグを、既存画面と同じインライン余白で生成する。
   * 詳細画面だけ余白が広いため detailed オプションで差を維持する。
   */
  function getTrendTagsHtml(scenario, { detailed = false } = {}) {
    if (!scenario) return "";
    const tags = TREND_TAG_DEFINITIONS
      .filter(([field, value]) => scenario[field] === value)
      .map(([, , className, label]) => `<span class="trend-tag ${className}">${label}</span>`);
    if (tags.length === 0) return "";

    const gap = detailed ? 8 : 4;
    const margin = detailed ? 10 : 8;
    return `<div class="trend-tags-container" style="display: flex; gap: ${gap}px; flex-wrap: wrap; margin-top: ${margin}px; margin-bottom: ${margin}px;">${tags.join("")}</div>`;
  }

  /**
   * プレイヤーの欲求値4以上とシナリオ傾向が一致する軸数を返す。
   */
  function calculateMatchScore(scenario, profile) {
    if (!scenario || !profile) return 0;

    const axes = [
      ["trend_story_chaos", "story", "desire_story"],
      ["trend_story_chaos", "chaos", "desire_chaos"],
      ["trend_avatar_clear", "avatar", "desire_avatar"],
      ["trend_avatar_clear", "clear", "desire_clear"],
      ["trend_harmony_active", "harmony", "desire_harmony"],
      ["trend_harmony_active", "active", "desire_active"]
    ];
    return axes.filter(([trendField, trendValue, desireField]) => (
      scenario[trendField] === trendValue && [4, 5].includes(profile[desireField])
    )).length;
  }

  function getMatchPresentation(score) {
    const presentations = {
      3: { cardClass: "match-high", badgeHtml: '<div class="match-badge match-3">相性抜群！ ★★★</div>' },
      2: { cardClass: "match-medium", badgeHtml: '<div class="match-badge match-2">好相性！ ★★</div>' },
      1: { cardClass: "match-low", badgeHtml: '<div class="match-badge match-1">相性良！ ★</div>' }
    };
    return presentations[score] || { cardClass: "", badgeHtml: "" };
  }

  // ---------- Calendar ----------
  const CALENDAR_WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
  const AVAILABILITY_SLOTS = ["afternoon", "night"];
  const AVAILABILITY_SLOT_LABELS = { afternoon: "昼", night: "夜" };
  const AVAILABILITY_STATUS_ORDER = ["none", "ok", "maybe", "ng"];

  function toCalendarDateString(year, month, day) {
    return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  function normalizeAvailabilityStatus(status) {
    if (status === "ok" || status === "maybe" || status === "ng") return status;
    return "none";
  }

  function isEnteredAvailabilityStatus(status) {
    return status === "ok" || status === "maybe" || status === "ng";
  }

  function cycleAvailabilityStatus(status) {
    const current = normalizeAvailabilityStatus(status);
    const index = AVAILABILITY_STATUS_ORDER.indexOf(current);
    return AVAILABILITY_STATUS_ORDER[(index + 1) % AVAILABILITY_STATUS_ORDER.length];
  }

  function getAvailabilityStatusSymbol(status) {
    return { ok: "○", maybe: "△", ng: "×", none: "-" }[normalizeAvailabilityStatus(status)];
  }

  function getCalendarEventDate(event) {
    if (!event) return null;
    if (!event.start) return event.date || event.target_date || null;

    const parsed = new Date(event.start);
    if (Number.isNaN(parsed.getTime())) {
      return typeof event.start === "string" ? event.start.slice(0, 10) : null;
    }
    return toCalendarDateString(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
  }

  /**
   * 月間カレンダーを共通形式で描画する
   * @param {HTMLElement} targetEl 描画先
   * @param {number} year 年
   * @param {number} month 月（0始まり）
   * @param {object} options events / availabilities / onDateClick など
   */
  function renderCalendar(targetEl, year, month, options = {}) {
    if (!(targetEl instanceof HTMLElement)) return;

    const events = Array.isArray(options.events) ? options.events : [];
    const availabilities = Array.isArray(options.availabilities) ? options.availabilities : [];
    const today = new Date();
    const totalDays = new Date(year, month + 1, 0).getDate();
    const startDayOfWeek = new Date(year, month, 1).getDay();
    const eventsByDate = new Map();
    const availabilitiesByDate = new Map();

    events.forEach(event => {
      const date = getCalendarEventDate(event);
      if (!date) return;
      if (!eventsByDate.has(date)) eventsByDate.set(date, []);
      eventsByDate.get(date).push(event);
    });

    availabilities.forEach(availability => {
      if (!availability?.target_date) return;
      if (!availabilitiesByDate.has(availability.target_date)) {
        availabilitiesByDate.set(availability.target_date, []);
      }
      availabilitiesByDate.get(availability.target_date).push(availability);
    });

    eventsByDate.forEach(dayEvents => {
      dayEvents.sort((a, b) => new Date(a.start || a.date) - new Date(b.start || b.date));
    });

    targetEl.classList.add("calendar-grid");
    targetEl.classList.toggle("calendar-grid--compact", Boolean(options.compact));
    targetEl.replaceChildren();

    CALENDAR_WEEKDAYS.forEach((weekday, index) => {
      const header = el("div", "calendar-day-header");
      if (index === 0) header.classList.add("sunday");
      if (index === 6) header.classList.add("saturday");
      header.textContent = weekday;
      targetEl.appendChild(header);
    });

    const appendEmptyCell = () => {
      const cell = el("div", "calendar-cell other-month");
      cell.setAttribute("aria-hidden", "true");
      targetEl.appendChild(cell);
    };

    for (let i = 0; i < startDayOfWeek; i++) appendEmptyCell();

    for (let day = 1; day <= totalDays; day++) {
      const dateStr = toCalendarDateString(year, month, day);
      const dayEvents = eventsByDate.get(dateStr) || [];
      const dayAvailabilities = availabilitiesByDate.get(dateStr) || [];
      const hasEnteredAvailability = AVAILABILITY_SLOTS.some(slot => {
        const availability = dayAvailabilities.find(item => item.time_slot === slot);
        return isEnteredAvailabilityStatus(availability?.status);
      });
      const showPersonalAvailability = Boolean(options.highlightMissingAvailability) || availabilities.length > 0;
      const cell = el("div", "calendar-cell");

      if (
        year === today.getFullYear()
        && month === today.getMonth()
        && day === today.getDate()
      ) {
        cell.classList.add("today");
      }

      if (options.highlightMissingAvailability && !hasEnteredAvailability) {
        cell.classList.add("date-needs-input");
      }

      cell.dataset.date = dateStr;

      const numberEl = el("div", "calendar-date-number");
      numberEl.textContent = String(day);
      cell.appendChild(numberEl);

      if (showPersonalAvailability) {
        const availabilityList = el("div", "calendar-availability-list");
        AVAILABILITY_SLOTS.forEach(slot => {
          const availability = dayAvailabilities.find(item => item.time_slot === slot);
          const status = normalizeAvailabilityStatus(availability?.status);
          const badge = el("span", `calendar-availability-badge status-${status}`);
          badge.textContent = `${AVAILABILITY_SLOT_LABELS[slot]}${getAvailabilityStatusSymbol(status)}`;
          availabilityList.appendChild(badge);
        });
        if (availabilityList.childElementCount > 0) cell.appendChild(availabilityList);
      }

      dayEvents.forEach(event => {
        const href = typeof options.getEventHref === "function"
          ? options.getEventHref(event)
          : null;
        const badge = el(href ? "a" : "div", "calendar-session-badge");
        if (href) badge.href = href;

        const start = new Date(event.start || event.date);
        const timeEl = el("div", "badge-time");
        timeEl.textContent = Number.isNaN(start.getTime())
          ? ""
          : start.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });

        const titleEl = el("div", "badge-title");
        titleEl.textContent = typeof options.getEventTitle === "function"
          ? options.getEventTitle(event)
          : event.title || "名称未設定";

        badge.append(timeEl, titleEl);
        cell.appendChild(badge);
      });

      const context = {
        cell,
        year,
        month,
        day,
        dateStr,
        events: dayEvents,
        availabilities: dayAvailabilities
      };

      if (typeof options.onCellRender === "function") {
        options.onCellRender(cell, context);
      }

      if (typeof options.onDateClick === "function") {
        cell.classList.add("calendar-cell--clickable");
        cell.tabIndex = 0;
        cell.setAttribute("role", "button");
        cell.addEventListener("click", event => {
          if (event.target.closest("a, button")) return;
          options.onDateClick(dateStr, context);
        });
        cell.addEventListener("keydown", event => {
          if (event.target !== cell) return;
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          options.onDateClick(dateStr, context);
        });
      }

      targetEl.appendChild(cell);
    }

    const remainingCells = (7 - ((startDayOfWeek + totalDays) % 7)) % 7;
    for (let i = 0; i < remainingCells; i++) appendEmptyCell();
  }

  /**
   * 予定一括入力モーダル内の昼・夜グリッドを描画する
   */
  function renderAvailabilityGrid(targetEl, year, month, availabilities = []) {
    if (!(targetEl instanceof HTMLElement)) return;

    const totalDays = new Date(year, month + 1, 0).getDate();
    const existing = Array.isArray(availabilities) ? availabilities : [];
    targetEl.replaceChildren();

    for (let day = 1; day <= totalDays; day++) {
      const dateStr = toCalendarDateString(year, month, day);
      const dayOfWeek = new Date(year, month, day).getDay();
      const row = el("div", "bulk-row");
      const dateLabel = el("div", "bulk-date");

      if (dayOfWeek === 0) dateLabel.classList.add("sunday");
      if (dayOfWeek === 6) dateLabel.classList.add("saturday");
      dateLabel.textContent = `${day}日(${CALENDAR_WEEKDAYS[dayOfWeek]})`;
      row.appendChild(dateLabel);

      AVAILABILITY_SLOTS.forEach(slot => {
        const wrapper = el("div", "bulk-slot");
        const toggle = el("div", "bulk-slot-toggle");
        const saved = existing.find(item => item.target_date === dateStr && item.time_slot === slot);
        const initialStatus = normalizeAvailabilityStatus(saved?.status);

        toggle.dataset.date = dateStr;
        toggle.dataset.slot = slot;
        toggle.dataset.status = initialStatus;
        toggle.dataset.initial = initialStatus;
        toggle.textContent = getAvailabilityStatusSymbol(initialStatus);
        toggle.classList.add(`select-${initialStatus}`);

        toggle.addEventListener("click", () => {
          const nextStatus = cycleAvailabilityStatus(toggle.dataset.status);
          toggle.dataset.status = nextStatus;
          toggle.textContent = getAvailabilityStatusSymbol(nextStatus);
          toggle.className = `bulk-slot-toggle select-${nextStatus}`;
        });

        wrapper.appendChild(toggle);
        row.appendChild(wrapper);
      });

      targetEl.appendChild(row);
    }
  }

  function collectAvailabilityChanges(targetEl, playerId) {
    if (!(targetEl instanceof HTMLElement) || !playerId) return [];

    return Array.from(targetEl.querySelectorAll(".bulk-slot-toggle"))
      .filter(toggle => {
        return normalizeAvailabilityStatus(toggle.dataset.status)
          !== normalizeAvailabilityStatus(toggle.dataset.initial);
      })
      .map(toggle => ({
        player_id: playerId,
        target_date: toggle.dataset.date,
        time_slot: toggle.dataset.slot,
        status: normalizeAvailabilityStatus(toggle.dataset.status)
      }));
  }

  function getMonthDateRange(year, month) {
    const lastDay = new Date(year, month + 1, 0).getDate();
    return {
      start: toCalendarDateString(year, month, 1),
      end: toCalendarDateString(year, month, lastDay)
    };
  }

  async function fetchPlayerAvailabilities(playerId, year, month) {
    if (!playerId) return [];
    // 全期間取得を禁止し、カレンダー表示月だけを読み込む。
    if (!Number.isInteger(year) || !Number.isInteger(month)) {
      throw new Error("player_availabilityの取得にはyearとmonthが必要です");
    }
    const { start, end } = getMonthDateRange(year, month);
    const query = [
      "select=*",
      `player_id=eq.${encodeURIComponent(playerId)}`,
      `target_date=gte.${start}`,
      `target_date=lte.${end}`
    ].join("&");
    const data = await apiGet("player_availability", query);
    return Array.isArray(data) ? data : [];
  }

  /** 予定一括入力グリッドの取得と描画（各画面の薄いラッパー用） */
  async function loadAndRenderAvailabilityGrid(container, playerId, year, month, options = {}) {
    if (!container || !playerId) return [];
    const { monthLabel, onFetchError } = options;
    if (monthLabel) monthLabel.textContent = `${year}年 ${month + 1}月`;

    let data = [];
    try {
      data = await fetchPlayerAvailabilities(playerId, year, month);
    } catch (e) {
      if (onFetchError) {
        onFetchError(e);
        return null;
      }
      console.error("既存予定の取得に失敗:", e);
    }
    renderAvailabilityGrid(container, year, month, data);
    return data;
  }

  /** 予定一括入力グリッドの変更を保存（トースト文言は呼び出し側で指定） */
  async function saveAvailabilityFromGrid(container, playerId, options = {}) {
    const {
      successMessage = "予定を保存しました",
      noChangeMessage = "変更された予定データがありません。"
    } = options;
    const payload = collectAvailabilityChanges(container, playerId);
    if (!payload.length) {
      showToast(noChangeMessage, "info");
      return false;
    }
    const res = await apiPost("player_availability", payload);
    showToast(successMessage, "success");
    return res;
  }

  /** Auth user から Discord snowflake だけを取り出す（Auth UUID と混同しない）。 */
  function extractDiscordIdFromUser(user) {
    if (!user) return null;
    const meta = user.user_metadata || {};
    const appMeta = user.app_metadata || {};
    const identities = Array.isArray(user.identities) ? user.identities : [];
    const candidates = [
      meta.provider_id,
      meta.sub,
      meta.discord_id,
      meta.custom_claims?.provider_id,
      meta.custom_claims?.sub,
      appMeta.provider_id,
      appMeta.sub,
      ...identities.flatMap(identity => {
        const provider = String(identity?.provider || "").toLowerCase();
        if (provider && provider !== "discord") return [];
        const data = identity.identity_data || {};
        return [data.provider_id, data.sub, data.id, data.user_id, identity.id];
      })
    ];
    for (const candidate of candidates) {
      const raw = String(candidate || "").trim();
      if (!raw) continue;
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(raw)) {
        continue;
      }
      const matched = raw.match(/(\d{17,20})/);
      if (matched) return matched[1];
    }
    return null;
  }

  /**
   * Auth UUID（user_id）または Discord snowflake（discord_id）で players を探す。
   * 両者を直接比較しない。
   */
  function findPlayerForAuthUser(playerList, user) {
    const list = Array.isArray(playerList) ? playerList : [];
    if (!user?.id) return null;
    const byUserId = list.find(item => item?.user_id && String(item.user_id) === String(user.id));
    if (byUserId) return byUserId;
    const discordId = extractDiscordIdFromUser(user);
    if (!discordId) return null;
    return list.find(item => item?.discord_id && String(item.discord_id) === discordId) || null;
  }

  /**
   * Discord OAuth の provider_token で Discord API から snowflake を取得する。
   * Auth の user_metadata に provider_id が無い環境向けのフォールバック。
   */
  async function resolveDiscordIdViaProviderToken(session) {
    const token = session?.provider_token;
    if (!token) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch("https://discord.com/api/users/@me", {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal
      });
      if (!res.ok) {
        console.warn("Discord @me 取得失敗:", res.status);
        return null;
      }
      const data = await res.json();
      const id = String(data?.id || "").trim();
      return /^\d{17,20}$/.test(id) ? id : null;
    } catch (err) {
      console.warn("Discord @me 取得エラー:", err);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * /api/me・Auth・provider_token の順で Discord ID を解決する。
   */
  async function resolveDiscordIdForCurrentSession(session) {
    if (!session) return null;
    let discordId = extractDiscordIdFromUser(session.user);
    if (discordId) return discordId;
    try {
      if (window.supabase?.auth?.getUser) {
        const { data } = await window.supabase.auth.getUser();
        discordId = extractDiscordIdFromUser(data?.user);
        if (discordId) return discordId;
      }
    } catch (_) { /* ignore */ }
    return resolveDiscordIdViaProviderToken(session);
  }
  async function getCurrentUserPlayerContext({ players = null, loadProfile = true } = {}) {
    if (!window.supabase?.auth) return { session: null, player: null, profile: null };
    const { data: { session } } = await window.supabase.auth.getSession();
    if (!session) return { session: null, player: null, profile: null };

    let player = null;
    try {
      const me = await apiGet("me");
      if (me?.player?.player_id) player = me.player;
    } catch (err) {
      console.warn("/api/me 取得失敗、名簿照合へフォールバック:", err);
    }
    if (!player) {
      const playerList = Array.isArray(players) ? players : await getPlayers();
      player = findPlayerForAuthUser(playerList, session.user);
    }
    if (!player || !loadProfile) return { session, player, profile: null };

    const profiles = await apiGet(
      "player_profiles",
      `player_id=eq.${encodeURIComponent(player.player_id)}`
    );
    const profile = (Array.isArray(profiles) ? profiles : [])
      .find(item => String(item.player_id) === String(player.player_id)) || null;
    return { session, player, profile };
  }

  // ---------- render ----------
  const AUTH_RETURN_STORAGE_KEY = "fctzs_auth_return_path";

  function isSafeAuthReturnPath(path) {
    if (typeof path !== "string") return false;
    if (!path.startsWith("/") || path.startsWith("//")) return false;
    if (path.includes("://") || path.includes("\\")) return false;
    if (path.includes("\n") || path.includes("\r")) return false;
    return true;
  }

  function currentAuthReturnPath() {
    return `${window.location.pathname}${window.location.search}${window.location.hash}`;
  }

  function rememberAuthReturnPath() {
    try {
      const path = currentAuthReturnPath();
      if (!isSafeAuthReturnPath(path)) return;
      sessionStorage.setItem(AUTH_RETURN_STORAGE_KEY, path);
    } catch (err) {
      console.warn("ログイン戻り先の保存に失敗しました:", err);
    }
  }

  function consumeAuthReturnPath() {
    try {
      const stored = sessionStorage.getItem(AUTH_RETURN_STORAGE_KEY);
      if (!stored) return null;
      sessionStorage.removeItem(AUTH_RETURN_STORAGE_KEY);
      if (!isSafeAuthReturnPath(stored)) return null;
      if (stored === currentAuthReturnPath()) return null;
      return stored;
    } catch (err) {
      console.warn("ログイン戻り先の読み取りに失敗しました:", err);
      return null;
    }
  }

  function redirectIfAuthReturn() {
    const path = consumeAuthReturnPath();
    if (!path) return false;
    window.location.replace(path);
    return true;
  }

  function closeOpenDialogs() {
    document.querySelectorAll("dialog[open]").forEach(dialog => {
      if (typeof dialog.close === "function") dialog.close();
    });
  }

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    domReady(() => {
      document.addEventListener("click", (event) => {
        const trigger = event.target.closest("[data-close-modal]");
        if (!trigger) return;
        const dialog = trigger.closest("dialog");
        if (dialog && typeof dialog.close === "function") dialog.close();
      });
    });
  }

  /**
   * 認証初期化と共通ナビゲーションの描画
   */
  async function initAuthAndHeader(targetId = 'common-nav', relativePath = '../') {
    const nav = document.getElementById(targetId);
    if (!nav) return;

    if (!window.supabase?.auth) {
      renderHeader(targetId, relativePath, null);
      return null;
    }

    let session = null;
    try {
      const result = await window.supabase.auth.getSession();
      session = result?.data?.session || null;
    } catch (err) {
      console.warn("ログイン状態の取得に失敗しました:", err);
    }
    renderHeader(targetId, relativePath, session);
    if (session && redirectIfAuthReturn()) return session;

    // Supabaseのセッション状態を監視
    window.supabase.auth.onAuthStateChange((event, nextSession) => {
      renderHeader(targetId, relativePath, nextSession);
      if (nextSession && (event === "SIGNED_IN" || event === "INITIAL_SESSION")) {
        redirectIfAuthReturn();
      }
    });

    return session;
  }

  let headerMoreMenuListenersBound = false;

  function closeHeaderMoreMenu() {
    const menu = document.getElementById("nav-more-menu");
    const btn = document.getElementById("nav-more-btn");
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    if (btn) btn.setAttribute("aria-expanded", "false");
  }

  function ensureHeaderMoreMenuListeners() {
    if (headerMoreMenuListenersBound) return;
    headerMoreMenuListenersBound = true;
    document.addEventListener("click", (e) => {
      const wrap = document.getElementById("nav-more-wrap");
      if (!wrap || wrap.contains(e.target)) return;
      closeHeaderMoreMenu();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeHeaderMoreMenu();
    });
  }

  function wireHeaderMoreMenu() {
    ensureHeaderMoreMenuListeners();
    const btn = document.getElementById("nav-more-btn");
    const menu = document.getElementById("nav-more-menu");
    if (!btn || !menu) return;
    btn.onclick = (e) => {
      e.stopPropagation();
      const willOpen = menu.hidden;
      menu.hidden = !willOpen;
      btn.setAttribute("aria-expanded", willOpen ? "true" : "false");
    };
  }

  /**
   * ヘッダーの描画（認証状態を反映）
   */
   function renderHeader(targetId, relativePath, session) {
    const nav = document.getElementById(targetId);
    if (!nav) return;

    closeHeaderMoreMenu();

    const mainLinks = [
      { href: "index.html", label: "Home" },
      { href: "character/index.html", label: "Characters" },
      { href: "sessions/index.html", label: "Sessions" },
      { href: "scenarios/index.html", label: "Scenarios" },
      { href: "recruit/index.html", label: "Recruit" },
      { href: "schedule/index.html", label: "Schedule" },
      { href: "bbs/index.html", label: "なりチャ" },
    ];

    const moreLinks = [
      { href: "feedback/index.html", label: "Feedback" },
      { href: "player/index.html", label: "Players" },
      { href: "impressions/index.html", label: "Impressions" },
      { href: "tools/index.html", label: "Tools" },
      { href: "docs.html", label: "使い方" },
    ];

    const linksHtml = mainLinks.map(link =>
      `<a href="${relativePath}${link.href}">${link.label}</a>`
    ).join(" | ");

    const moreItemsHtml = moreLinks.map(link =>
      `<a role="menuitem" href="${relativePath}${link.href}">${link.label}</a>`
    ).join("");

    let authHtml;
    if (session) {
      const user = session.user.user_metadata;
      const avatar = user.avatar_url || "";
      const name = user.full_name || user.name || "User";

      authHtml = `<span class="top-nav-auth user-nav-info">
        <img src="${escapeHtml(avatar)}" class="nav-avatar" title="${escapeHtml(name)}">
        <button id="logout-btn" class="btn-small btn-secondary" style="font-size: 12px; padding: 4px 10px;">Logout</button>
      </span>`;
    } else {
      authHtml = `<span class="top-nav-auth"><button id="login-btn" class="btn-small btn-primary" style="font-size: 12px; padding: 6px 12px; border-radius: 20px;">Discord Login</button></span>`;
    }

    nav.innerHTML = `<div class="top-nav-row">
      <span class="top-nav-links">${linksHtml} |</span>
      <div class="nav-more-wrap" id="nav-more-wrap">
        <button type="button" id="nav-more-btn" class="nav-more-btn" aria-haspopup="true" aria-expanded="false" aria-controls="nav-more-menu" >その他</button>
        <div id="nav-more-menu" class="nav-more-menu" role="menu" hidden>${moreItemsHtml}</div>
      </div>
      ${authHtml}
    </div>`;

    wireHeaderMoreMenu();

    const loginBtn = document.getElementById("login-btn");
    if (loginBtn) loginBtn.onclick = loginWithDiscord;

    const logoutBtn = document.getElementById("logout-btn");
    if (logoutBtn) logoutBtn.onclick = logout;
  }

  /**
   * Discordログイン実行[cite: 12]
   */
   function loginWithDiscord() {
    rememberAuthReturnPath();
    const REDIRECT_URL = SITE_CONFIG.AUTH_REDIRECT_URL || `${SITE_CONFIG.SITE_URL}/`;
    const projectID = SITE_CONFIG.SUPABASE_PROJECT_ID;
    const authUrl = `https://${projectID}.supabase.co/auth/v1/authorize?provider=discord&redirect_to=${encodeURIComponent(REDIRECT_URL)}`;
    window.location.href = authUrl;
  }

  /**
   * ログアウト実行[cite: 12]
   */
  async function logout() {
    await window.supabase.auth.signOut();
    location.reload(); // 状態をリセットするためにリロード
  }

  // ---------- api ----------
  async function getSupabaseSession() {
    if (!window.supabase?.auth) return null;
    const result = await window.supabase.auth.getSession();
    return result?.data?.session || null;
  }

  async function requireAuthenticatedSession() {
    const session = await getSupabaseSession();
    if (!session?.access_token) {
      throw new Error("この操作にはDiscordログインが必要です。");
    }
    return session;
  }

  async function apiFetchJson(path, options = {}) {
    const url = path.startsWith("http") ? path : `${API_BASE}${path.startsWith("/") ? "" : "/"}${path}`;
    const method = String(options.method || "GET").toUpperCase();
    const { authRequired = true, omitAuth = false, ...fetchOptions } = options;
    const session = ["GET", "HEAD"].includes(method) || !authRequired
      ? await getSupabaseSession()
      : await requireAuthenticatedSession();

    // Workerが利用者単位の認可を引き継げるよう、取得済みトークンだけをAuthorizationへ加える。
    const headers = {
      ...options.headers,
      "Content-Type": "application/json",
    };

    if (!omitAuth && session?.access_token) {
      headers["Authorization"] = `Bearer ${session.access_token}`;
    }
    // ----------------------------------------------

    const res = await fetch(url, {
      cache: "no-store",
      ...fetchOptions,
      headers: headers // 組み立てたヘッダーを適用
    });

    const text = await res.text().catch(() => "");
    if (!res.ok) throw new Error(`${res.status} ${text}`);
    return text ? JSON.parse(text) : null;
  }

  async function apiGet(resource, query = "", fetchOptions = {}) {
    const q = query ? `?${query}` : "";
    // resource に既に ?query が含まれる呼び出しも許容する
    if (!query && resource.includes("?")) {
      return apiFetchJson(`/api/${resource}`, fetchOptions);
    }
    return apiFetchJson(`/api/${resource}${q}`, fetchOptions);
  }

  /**
   * 新APIが非2xxの時だけ旧APIへ切り替える。fallbackにはresource文字列または取得関数を渡せる。
   */
  async function apiGetWithFallback(primaryResource, ...fallbackResources) {
    try {
      return await (typeof primaryResource === "function"
        ? primaryResource()
        : apiGet(primaryResource));
    } catch (primaryError) {
      console.warn(`新API取得失敗のため旧APIへ切り替えます: ${String(primaryResource)}`, primaryError);
      let lastError = primaryError;
      for (const fallback of fallbackResources) {
        try {
          return await (typeof fallback === "function" ? fallback() : apiGet(fallback));
        } catch (error) {
          lastError = error;
        }
      }
      throw lastError;
    }
  }

  async function apiPost(resource, payload) {
    return apiFetchJson(`/api/${resource}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  }

  async function apiPatch(resource, payload, query = "") {
    const q = query ? `?${query}` : "";
    return apiFetchJson(`/api/${resource}${q}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  }

  // 公開共同編集を明示した専用APIだけに使用する。通常の書込みは apiPatch の認証境界を維持する。
  async function apiPublicPatch(resource, payload) {
    return apiFetchJson(`/api/${resource}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      authRequired: false,
    });
  }

  async function apiDelete(resource, query = "") {
    const q = query ? `?${query}` : "";
    return apiFetchJson(`/api/${resource}${q}`, {
      method: "DELETE",
    });
  }

  /** JSON 本文つき DELETE。掲示画像の削除で使う。 */
  async function apiDeleteJson(resource, payload) {
    return apiFetchJson(`/api/${resource}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  }

  async function apiUpload(formData, options = {}) {
    const replaceUrl = options.replaceUrl != null ? String(options.replaceUrl).trim() : "";
    if (replaceUrl) {
      formData.append("replace_url", replaceUrl);
    }
    const session = await requireAuthenticatedSession();
    const res = await fetch(`${API_BASE}/api/upload`, {
      method: "POST",
      headers: { Authorization: `Bearer ${session.access_token}` },
      body: formData
    });
    const text = await res.text().catch(() => "");
    if (!res.ok) throw new Error(`${res.status} ${text}`);
    return text ? JSON.parse(text) : null;
  }

  function createLatestRequestToken() {
    let latest = 0;
    return Object.freeze({
      issue() {
        latest += 1;
        return latest;
      },
      isLatest(token) {
        return token === latest;
      }
    });
  }

  function aggregateScheduleMatches(rawRows, playerIds, year, month) {
    const ids = ensureArray(playerIds).map(String);
    const grouped = {};
    for (const row of ensureArray(rawRows)) {
      const key = `${row.target_date}_${row.time_slot}`;
      if (!grouped[key]) grouped[key] = {};
      grouped[key][String(row.player_id)] = {
        status: row.status,
        name: row.players?.player_name || row.player_id
      };
    }

    const results = {};
    const lastDay = new Date(year, month + 1, 0).getDate();
    for (let day = 1; day <= lastDay; day++) {
      const date = toCalendarDateString(year, month, day);
      for (const slot of AVAILABILITY_SLOTS) {
        const key = `${date}_${slot}`;
        const players = Object.values(grouped[key] || {});
        const statuses = players.map(player => player.status);
        const entered = statuses.filter(isEnteredAvailabilityStatus);
        const unsetCount = ids.length - entered.length;
        if (entered.includes("ng")) {
          results[key] = { color: "red", symbol: "×", label: "不可あり" };
        } else if (unsetCount > 0) {
          results[key] = { color: "yellow", symbol: "△", label: `未入力: ${unsetCount}人` };
        } else if (entered.includes("maybe")) {
          const names = players.filter(player => player.status === "maybe").map(player => player.name);
          results[key] = { color: "yellow", symbol: "△", label: `△: ${names.join(", ")}` };
        } else if (entered.length === ids.length && entered.every(status => status === "ok")) {
          results[key] = { color: "green", symbol: "○", label: "全員空き" };
        } else {
          results[key] = { color: "red", symbol: "×", label: "不可" };
        }
      }
    }
    return results;
  }

  function classifyAvailabilityBucket(status) {
    if (status === "ok") return "ok";
    if (status === "maybe") return "maybe";
    if (status === "ng") return "ng";
    return "unset";
  }

  function sortPlayersByName(players) {
    return [...players].sort((a, b) =>
      String(a.player_name || "").localeCompare(String(b.player_name || ""), "ja")
    );
  }

  /** 特定日の空きを名簿全員分に振り分ける（APIフォールバックとテスト用）。 */
  function aggregateScheduleFree(players, rawRows, date) {
    const dateStr = String(date || "");
    const roster = ensureArray(players)
      .filter(player => player?.player_id)
      .map(player => ({
        player_id: String(player.player_id),
        player_name: player.player_name || String(player.player_id)
      }));
    const byPlayerSlot = {};
    for (const row of ensureArray(rawRows)) {
      if (dateStr && String(row.target_date || "") !== dateStr) continue;
      const playerId = String(row.player_id || "");
      const slot = row.time_slot;
      if (!playerId || (slot !== "afternoon" && slot !== "night")) continue;
      if (!byPlayerSlot[playerId]) byPlayerSlot[playerId] = {};
      byPlayerSlot[playerId][slot] = row.status;
    }

    const buildSlot = (slot) => {
      const groups = { ok: [], maybe: [], ng: [], unset: [] };
      for (const player of roster) {
        const bucket = classifyAvailabilityBucket(byPlayerSlot[player.player_id]?.[slot]);
        groups[bucket].push(player);
      }
      groups.ok = sortPlayersByName(groups.ok);
      groups.maybe = sortPlayersByName(groups.maybe);
      groups.ng = sortPlayersByName(groups.ng);
      groups.unset = sortPlayersByName(groups.unset);
      return groups;
    };

    const afternoon = buildSlot("afternoon");
    const night = buildSlot("night");
    const nightOkIds = new Set(night.ok.map(player => player.player_id));
    return {
      date: dateStr || null,
      afternoon,
      night,
      both_ok: afternoon.ok.filter(player => nightOkIds.has(player.player_id))
    };
  }

  /**
   * 表示月の入力状況を人ごとに未入力／入力済／入力完了へ分ける。
   * 入力済は ○△× があるが昼夜とも未入力の日が残っている状態。入力完了は全日で昼か夜の少なくとも一方が入っている。
   */
  function aggregateScheduleInputStatus(players, rawRows, year, month) {
    const { start, end } = getMonthDateRange(year, month);
    const lastDay = new Date(year, month + 1, 0).getDate();
    const dates = [];
    for (let day = 1; day <= lastDay; day++) {
      dates.push(toCalendarDateString(year, month, day));
    }
    const dateSet = new Set(dates);

    const byPlayerDate = {};
    for (const row of ensureArray(rawRows)) {
      const playerId = String(row.player_id || "");
      const date = String(row.target_date || "");
      const slot = row.time_slot;
      if (!playerId || !dateSet.has(date)) continue;
      if (slot !== "afternoon" && slot !== "night") continue;
      if (!byPlayerDate[playerId]) byPlayerDate[playerId] = {};
      if (!byPlayerDate[playerId][date]) byPlayerDate[playerId][date] = {};
      byPlayerDate[playerId][date][slot] = row.status;
    }

    const rank = { unset: 0, partial: 1, complete: 2 };
    const roster = ensureArray(players)
      .filter(player => player?.player_id)
      .map(player => ({
        player_id: String(player.player_id),
        player_name: player.player_name || String(player.player_id)
      }));

    const classified = roster.map(player => {
      let anyEntered = false;
      let hasEmptyDay = false;
      const days = byPlayerDate[player.player_id] || {};
      for (const date of dates) {
        const slots = days[date] || {};
        const entered = isEnteredAvailabilityStatus(slots.afternoon)
          || isEnteredAvailabilityStatus(slots.night);
        if (entered) anyEntered = true;
        else hasEmptyDay = true;
      }
      let status = "unset";
      if (anyEntered && hasEmptyDay) status = "partial";
      else if (anyEntered) status = "complete";
      return { ...player, status };
    });

    classified.sort((a, b) => {
      const byStatus = rank[a.status] - rank[b.status];
      if (byStatus) return byStatus;
      return String(a.player_name || "").localeCompare(String(b.player_name || ""), "ja");
    });

    const counts = { unset: 0, partial: 0, complete: 0 };
    classified.forEach(player => {
      counts[player.status] += 1;
    });

    return {
      start_date: start,
      end_date: end,
      day_count: dates.length,
      players: classified,
      counts
    };
  }

  // プレイヤー本体と任意プロフィールの結合規則を各画面で重複させないための共通処理。

  /**
   * プレイヤー名簿をAPIから取得（キャッシュ付き）
   */
  async function getPlayers() {
    if (_playerCache) return _playerCache;
    try {
      const players = await apiGet("players");
      _playerCache = Array.isArray(players) ? players : [];
      return _playerCache;
    } catch (err) {
      console.error("名簿の取得に失敗しました:", err);
      return [];
    }
  }

  // ---------- Date / Collections / Sessions ----------
  // ---------- Date ----------
  function toDate(iso) {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function formatDateTime(d) {
    return `${d.toLocaleDateString("ja-JP", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
    })} ${d.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })}`;
  }

  // ---------- Collections ----------
  function ensureArray(v) {
    return Array.isArray(v) ? v : [];
  }

  function indexById(items) {
    const map = new Map();
    for (const it of ensureArray(items)) {
      if (it?.id) map.set(it.id, it);
    }
    return map;
  }

  function groupBy(items, keyFn) {
    const map = new Map();
    for (const it of ensureArray(items)) {
      const k = keyFn(it);
      if (k == null) continue;
      const arr = map.get(k) ?? [];
      arr.push(it);
      map.set(k, arr);
    }
    return map;
  }

  // ---------- Sessions helpers ----------
  // sessionsから run_id ごとに「次回（未来scheduled最短）」と「最終（過去最新）」を作る
  function buildNextAndLastByRunId(sessions, now = new Date()) {
    const nextByRunId = new Map();
    const lastByRunId = new Map();

    for (const s of ensureArray(sessions)) {
      if (!s?.run_id) continue;
      const d = toDate(s.start);
      if (!d) continue;

      // 最終：過去の最新
      if (d <= now) {
        const cur = lastByRunId.get(s.run_id);
        if (!cur || d > cur._start) lastByRunId.set(s.run_id, { ...s, _start: d });
      }

      // 次回：未来 scheduled の最短
      if (s.status === "scheduled" && d > now) {
        const cur = nextByRunId.get(s.run_id);
        if (!cur || d < cur._start) nextByRunId.set(s.run_id, { ...s, _start: d });
      }
    }

    return { nextByRunId, lastByRunId };
  }

  /**
   * 卓の GM / PL 表示名を players Map から解決する
   */
  function resolveRunParticipants(run, playersById, playersByName = null) {
    let gmName = run?.gm_name ?? "";
    if (!gmName && run?.gm_id && playersById?.has(run.gm_id)) {
      const gmObj = playersById.get(run.gm_id);
      gmName = gmObj?.player_name ?? (typeof gmObj === "string" ? gmObj : "");
    }

    let plNames = Array.isArray(run?.player_names) ? run.player_names : [];
    if (plNames.length === 0 && Array.isArray(run?.player_ids) && run.player_ids.length > 0) {
      plNames = run.player_ids.map(id => {
        const pObj = playersById?.get(id) || playersByName?.get(id);
        if (pObj) return pObj.player_name ?? id;
        return id;
      });
    }

    return { gmName: gmName || "", plNames };
  }

  function createExternalPassedId() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    return `ext-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function normalizeExternalPassedScenarios(raw, { withId = false, max = null } = {}) {
    let rows = raw;
    if (typeof rows === "string") {
      try {
        rows = JSON.parse(rows);
      } catch {
        return [];
      }
    }
    if (!Array.isArray(rows)) return [];

    const normalized = rows
      .map(item => {
        if (!item || typeof item !== "object") return null;
        const title = String(item.title || "").trim();
        if (!title) return null;
        const row = {
          title,
          system: String(item.system || "").trim(),
          note: String(item.note || "").trim()
        };
        const linked = String(item.linked_scenario_id || item.scenario_id || "").trim();
        if (linked) row.linked_scenario_id = linked;
        if (withId) {
          row.id = String(item.id || createExternalPassedId());
        }
        return row;
      })
      .filter(Boolean);

    return max != null ? normalized.slice(0, max) : normalized;
  }

  /**
   * 指定した日の全時間帯スロットを 'ng' に更新する (TRPG用の一日占有処理)
   * Worker経由で卓メンバー検証後に更新する。Supabase直書きは行わない。
   * @param {string|Date} sessionDate - セッションの開始日
   * @param {string[]} playerIds - 参加者のplayer_id配列
   * @param {string} runId - 対象卓ID
   */
  async function syncSchedulesForFullDay(sessionDate, playerIds, runId) {
    if (!playerIds || playerIds.length === 0) return;
    if (!runId) throw new Error("run_id が必要です");

    await apiPost("player_availability/session_block", {
      run_id: runId,
      session_date: sessionDate,
      player_ids: playerIds
    });
  }

  // ---------- Charts (NEW) ----------
  function renderRadarChart(playerData, canvasId) {
    const ctx = document.getElementById(canvasId);
    if (!ctx) return;

    const data = [
      playerData.desire_story || 3,
      playerData.desire_avatar || 3,
      playerData.desire_harmony || 3,
      playerData.desire_chaos || 3,
      playerData.desire_clear || 3,
      playerData.desire_active || 3
    ];

    // ※ Chart.js が読み込まれているかチェック
    if (typeof Chart === 'undefined') {
        console.warn("Chart.js is not loaded.");
        return;
    }

    new Chart(ctx, {
      type: 'radar',
      data: {
        labels: ['📖 物語欲', '🎭 没入欲', '🤝 協調欲', '🌪 混沌欲', '🧩 攻略欲', '✨ 主体欲'],
        datasets: [{
          label: 'プレイスタイル傾向',
          data: data,
          backgroundColor: 'rgba(66, 153, 225, 0.2)',
          borderColor: 'rgba(66, 153, 225, 1)',
          pointBackgroundColor: 'rgba(66, 153, 225, 1)',
          pointBorderColor: '#fff',
          pointHoverBackgroundColor: '#fff',
          pointHoverBorderColor: 'rgba(66, 153, 225, 1)'
        }]
      },
      options: {
        scales: {
          r: { min: 0, max: 5, ticks: { stepSize: 1, display: false }, pointLabels: { font: { size: 11, weight: 'bold' } } }
        },
        plugins: { legend: { display: false } }
      }
    });
  }

  // ---------- Toast Notification ----------
  function showToast(message, type = 'success') {
    let container = document.getElementById('toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toast-container';
      container.className = 'toast-container';
      document.body.appendChild(container);
    }

    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;

    container.appendChild(toast);

    // 強制リフロー
    toast.offsetHeight;

    toast.classList.add('show');

    setTimeout(() => {
      toast.classList.remove('show');
      toast.addEventListener('transitionend', () => {
        toast.remove();
        if (container.children.length === 0) {
          container.remove();
        }
      });
    }, 3000);
  }

  /**
   * 画像ファイルを長辺 maxSide 程度にリサイズし、指定 MIME で再エンコードする。
   * @param {File} file - 元の画像ファイル
   * @param {number} maxSide - 長辺の最大ピクセル数（デフォルト1000）
   * @param {number} quality - 圧縮品質 0.0 〜 1.0（デフォルト0.8。PNG では無視）
   * @param {string} outputType - 出力 MIME（デフォルト image/webp）
   * @param {{ skipIfWithinLimit?: boolean }} options - skipIfWithinLimit 時は縮小不要なら元ファイルを返す
   * @returns {Promise<Blob|File>}
   */
  function compressAndResizeImage(file, maxSide = 1000, quality = 0.8, outputType = "image/webp", options = {}) {
    return new Promise((resolve) => {
      // 画像ファイル以外はそのまま返す
      if (!file || !file.type.startsWith("image/")) {
        resolve(file);
        return;
      }

      const img = new Image();
      const objectUrl = URL.createObjectURL(file);
      const mimeOut = outputType || "image/webp";
      const skipIfWithinLimit = Boolean(options?.skipIfWithinLimit);

      img.onload = () => {
        URL.revokeObjectURL(objectUrl);

        let width = img.width;
        let height = img.height;
        const needsResize = width > maxSide || height > maxSide;

        // シーン画像など: 長辺が上限以下なら無加工で送る
        if (skipIfWithinLimit && !needsResize) {
          resolve(file);
          return;
        }

        // 長辺がmaxSideを超えている場合にアスペクト比を維持して縮小
        if (needsResize) {
          if (width > height) {
            height = Math.round((height * maxSide) / width);
            width = maxSide;
          } else {
            width = Math.round((width * maxSide) / height);
            height = maxSide;
          }
        }

        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(file);
          return;
        }

        ctx.drawImage(img, 0, 0, width, height);

        // PNG は可逆のため品質引数なし。JPEG/WebP は quality を渡す。
        const blobCallback = (blob) => {
          if (blob) {
            resolve(blob);
          } else {
            resolve(file);
          }
        };
        if (mimeOut === "image/png") {
          canvas.toBlob(blobCallback, mimeOut);
        } else {
          canvas.toBlob(blobCallback, mimeOut, quality);
        }
      };

      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        resolve(file);
      };

      img.src = objectUrl;
    });
  }

  /**
   * シーン背景用: 形式を維持しつつ長辺 2560px でリサイズ（JPEG/WebP は品質圧縮）。
   * 長辺が上限以下なら無加工。Issue #10 / #9 向け。
   */
  function compressSceneImageKeepFormat(file, maxSide = 2560, quality = 0.8) {
    const mime = file?.type ? String(file.type).toLowerCase() : "";
    const allowed = ["image/png", "image/jpeg", "image/webp"];
    const outputType = allowed.includes(mime) ? mime : "image/png";
    return compressAndResizeImage(file, maxSide, quality, outputType, { skipIfWithinLimit: true });
  }

  /** 画像ファイル選択時にプレビューを表示／非表示する */
  function setupImagePreview(fileInput, previewImg, container) {
    if (!fileInput || !previewImg || !container) return;
    fileInput.addEventListener("change", () => {
      const file = fileInput.files[0];
      if (file) {
        const reader = new FileReader();
        reader.onload = (e) => {
          previewImg.src = e.target.result;
          container.style.display = "block";
        };
        reader.readAsDataURL(file);
      } else {
        previewImg.src = "";
        container.style.display = "none";
      }
    });
  }

  /** 画像を WebP に圧縮してアップロードし、URL を返す（失敗時は null） */
  async function uploadImageAsWebp(file, type, { replaceUrl } = {}) {
    try {
      const compressedBlob = await compressAndResizeImage(file);
      const formData = new FormData();
      const fileBaseName = file.name.includes(".")
        ? file.name.substring(0, file.name.lastIndexOf("."))
        : file.name;
      const fileName = `${fileBaseName}.webp`;
      formData.append("file", compressedBlob, fileName);
      formData.append("type", type);
      const uploadResult = await apiUpload(formData, { replaceUrl: replaceUrl || null });
      return uploadResult?.url || null;
    } catch (err) {
      console.error("画像アップロードエラー:", err);
      return null;
    }
  }

  /**
   * シーン画像を専用エンドポイントへ送る（形式維持・maxSide 2560）。
   * 汎用 uploadImageAsWebp /api/upload は使わない。Issue #10。
   * @returns {Promise<{ scene_id: string, image_key: string, image_url: string }|null>}
   */
  async function uploadSessionSceneImage(file, { roomId, sceneId } = {}) {
    try {
      if (!roomId || !sceneId) throw new Error("roomId and sceneId required");
      if (!file) throw new Error("file required");
      const prepared = await compressSceneImageKeepFormat(file, 2560, 0.8);
      const mime = (prepared.type || file.type || "image/png").toLowerCase();
      let ext = ".png";
      if (mime === "image/jpeg") ext = ".jpg";
      else if (mime === "image/webp") ext = ".webp";
      else if (mime === "image/png") ext = ".png";
      else {
        const fromName = String(file.name || "").match(/\.[^.]+$/);
        if (fromName) ext = fromName[0].toLowerCase() === ".jpeg" ? ".jpg" : fromName[0].toLowerCase();
      }
      const formData = new FormData();
      formData.append("room_id", String(roomId));
      formData.append("scene_id", String(sceneId));
      formData.append("file", prepared, `scene${ext}`);
      const session = await requireAuthenticatedSession();
      const res = await fetch(`${API_BASE}/api/session-scenes/image`, {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}` },
        body: formData
      });
      const text = await res.text().catch(() => "");
      if (!res.ok) throw new Error(`${res.status} ${text}`);
      return text ? JSON.parse(text) : null;
    } catch (err) {
      console.error("シーン画像アップロードエラー:", err);
      return null;
    }
  }

  /**
   * 掲示・スポット画像を専用エンドポイントへ送る。
   * シーン画像と同じく形式を維持して長辺 2560px に揃える。
   */
  async function uploadSessionRoomImage(path, file, fields) {
    if (!file) throw new Error("file required");
    const prepared = await compressSceneImageKeepFormat(file, 2560, 0.8);
    const mime = (prepared.type || file.type || "image/png").toLowerCase();
    let ext = ".png";
    if (mime === "image/jpeg") ext = ".jpg";
    else if (mime === "image/webp") ext = ".webp";
    else if (mime === "image/png") ext = ".png";
    const formData = new FormData();
    for (const [key, value] of Object.entries(fields || {})) {
      if (value == null) continue;
      formData.append(key, String(value));
    }
    formData.append("file", prepared, `image${ext}`);
    const session = await requireAuthenticatedSession();
    const res = await fetch(`${API_BASE}/api/${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${session.access_token}` },
      body: formData
    });
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      const error = new Error(`${res.status} ${text}`);
      error.status = res.status;
      error.bodyText = text;
      throw error;
    }
    return text ? JSON.parse(text) : null;
  }

  async function uploadSessionPanelImage(file, { roomId, title = "", description = "" } = {}) {
    if (!roomId) throw new Error("roomId required");
    return uploadSessionRoomImage("session-panels", file, {
      room_id: roomId,
      title: title || "",
      description: description || ""
    });
  }

  async function uploadSessionBoardImage(file, { roomId, title = "" } = {}) {
    if (!roomId) throw new Error("roomId required");
    return uploadSessionRoomImage("session-board-images", file, {
      room_id: roomId,
      title: title || ""
    });
  }

  async function uploadSessionSpotlightImage(file, { roomId, title = "", addToBoard = false } = {}) {
    if (!roomId) throw new Error("roomId required");
    const fields = { room_id: roomId, title: title || "" };
    if (addToBoard) fields.add_to_board = "1";
    return uploadSessionRoomImage("session-rooms/spotlight-image", file, fields);
  }

  /**
   * 音源をそのまま送る。画像のような圧縮・変換はしない（Issue #70）。
   */
  async function uploadSessionAudioTrack(file, { roomId, kind, title = "" } = {}) {
    if (!roomId) throw new Error("roomId required");
    if (!kind) throw new Error("kind required");
    if (!file) throw new Error("file required");
    const formData = new FormData();
    formData.append("room_id", String(roomId));
    formData.append("kind", String(kind));
    formData.append("title", title || "");
    formData.append("file", file, file.name || "audio");
    const session = await requireAuthenticatedSession();
    const res = await fetch(`${API_BASE}/api/session-audio-tracks`, {
      method: "POST",
      headers: { Authorization: `Bearer ${session.access_token}` },
      body: formData
    });
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      const error = new Error(`${res.status} ${text}`);
      error.status = res.status;
      error.bodyText = text;
      throw error;
    }
    return text ? JSON.parse(text) : null;
  }

  /** シーン画像を取り外す（DELETE /api/session-scenes/image）。 */
  async function deleteSessionSceneImage({ roomId, sceneId } = {}) {
    if (!roomId || !sceneId) throw new Error("roomId and sceneId required");
    return apiDelete(
      "session-scenes/image",
      `room_id=${encodeURIComponent(roomId)}&scene_id=${encodeURIComponent(sceneId)}`
    );
  }

  /** 募集人数表示（下限-上限）。target_count を上限として扱う。 */
  function formatRecruitCapacity(recruit) {
    const max = Math.max(1, Number(recruit?.target_count) || 1);
    const minRaw = Number(recruit?.min_count);
    const min = Number.isFinite(minRaw) && minRaw >= 1 ? Math.min(minRaw, max) : max;
    if (min === max) return `${max}人`;
    return `${min}-${max}人`;
  }

  function formatRecruitDeadline(deadline) {
    if (!deadline) return "未設定";
    const d = new Date(deadline);
    if (Number.isNaN(d.getTime())) return "未設定";
    return d.toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });
  }

  function recruitSelectionModeLabel(mode) {
    return String(mode || "first_come") === "lottery" ? "抽選" : "先着";
  }

  function isRecruitDeadlinePassed(recruit, now = new Date()) {
    if (!recruit?.deadline) return false;
    const d = new Date(recruit.deadline);
    if (Number.isNaN(d.getTime())) return false;
    return d.getTime() <= now.getTime();
  }

  function normalizeParticipantRole(role) {
    const v = String(role ?? "").trim().toUpperCase();
    if (v === "GM" || v === "PL") return v;
    return null;
  }

  /** 募集主の役割（owner_role 優先、旧 recruit_role から推定）。 */
  function recruitOwnerRole(recruit) {
    const direct = normalizeParticipantRole(recruit?.owner_role);
    if (direct) return direct;
    const legacy = String(recruit?.recruit_role ?? "").trim().toUpperCase();
    if (legacy === "PL") return "GM";
    if (legacy === "GM") return "PL";
    return "PL";
  }

  function applicantRoleForRow(applicant, recruit) {
    const direct = normalizeParticipantRole(applicant?.applicant_role);
    if (direct) return direct;
    const legacy = String(recruit?.recruit_role ?? "").trim().toUpperCase();
    if (legacy === "PL") return "PL";
    if (legacy === "GM") return "GM";
    return "PL";
  }

  /**
   * 募集カード用の GM / PL 枠表示。
   * @param {{ ownerName?: string, playerNameById?: Map<string,string> }} opts
   */
  function formatRecruitSlotLines(recruit, applicants, opts = {}) {
    const ownerRole = recruitOwnerRole(recruit);
    const ownerName = opts.ownerName || "募集主";
    const nameById = opts.playerNameById || new Map();
    const list = Array.isArray(applicants) ? applicants : [];
    let gmName = null;
    let plCount = 0;
    list.forEach((row) => {
      const role = applicantRoleForRow(row, recruit);
      if (role === "GM" && !gmName) {
        gmName = nameById.get(String(row.player_id)) || row.player_id;
      }
      if (role === "PL") plCount += 1;
    });
    const plNeed = Math.max(1, Number(recruit?.target_count) || 1);
    const plFilled = ownerRole === "PL" ? plCount + 1 : plCount;

    let gmLine;
    if (ownerRole === "GM") {
      gmLine = `GM: ${ownerName}`;
    } else if (gmName) {
      gmLine = `GM: ${gmName}`;
    } else {
      gmLine = "GM: 募集中";
    }
    const plLine = `PL: ${plFilled}/${plNeed}人`;
    return { gmLine, plLine, ownerRole };
  }

  // ---------- Export ----------
  window.Utils = Object.freeze({
    // Constants
    statusMap, emotions,
    // DOM
    domReady, $, el,
    // URL
    getQueryParam, getBasePath, assetPath, getCharacterImagePath, getScenarioCoverPath,
    DEFAULT_CHARACTER_IMAGE, DEFAULT_SCENARIO_COVER,
    // String
    escapeHtml, renderMultilineText, renderLink, sanitizeUrlForAttr,
    systemDisplayName, fillSystemSelect,
    // Scenario trends
    getTrendTagsHtml, calculateMatchScore, getMatchPresentation,
    // Recruit helpers
    formatRecruitCapacity, formatRecruitDeadline, recruitSelectionModeLabel, isRecruitDeadlinePassed,
    recruitOwnerRole, applicantRoleForRow, formatRecruitSlotLines,
    // Render
    renderHeader, initAuthAndHeader, loginWithDiscord, logout, closeOpenDialogs,
    renderCalendar, renderAvailabilityGrid, collectAvailabilityChanges, getAvailabilityStatusSymbol,
    normalizeAvailabilityStatus, cycleAvailabilityStatus,
    getMonthDateRange, fetchPlayerAvailabilities,
    loadAndRenderAvailabilityGrid, saveAvailabilityFromGrid,
    // Fetch
    apiGet, apiGetWithFallback, apiPost, apiPatch, apiPublicPatch, apiDelete, apiDeleteJson, apiUpload,
    requireAuthenticatedSession, createLatestRequestToken,
    aggregateScheduleMatches,
    aggregateScheduleFree,
    aggregateScheduleInputStatus,
    // Players (NEW)
    getPlayers, getCurrentUserPlayerContext,
    extractDiscordIdFromUser, findPlayerForAuthUser,
    resolveDiscordIdViaProviderToken, resolveDiscordIdForCurrentSession,
    // Date
    toDate, formatDateTime,
    // Collections
    ensureArray, indexById, groupBy,
    // Sessions
    buildNextAndLastByRunId, resolveRunParticipants, syncSchedulesForFullDay,
    createExternalPassedId, normalizeExternalPassedScenarios,
    // Charts
    renderRadarChart,
    // Toast
    showToast,
    // Image Upload helper
    compressAndResizeImage, compressSceneImageKeepFormat, setupImagePreview,
    uploadImageAsWebp, uploadSessionSceneImage, uploadSessionBoardImage, uploadSessionPanelImage, uploadSessionSpotlightImage, uploadSessionAudioTrack, deleteSessionSceneImage,
  });
})();
