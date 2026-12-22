"use strict";

/** 外部公開スナップショット（読み取り専用・画像なし）共通 UI */
(() => {
  const DATA_BASE = new URL("../data/", window.location.href);

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatDateTime(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return escapeHtml(iso);
    return escapeHtml(d.toLocaleString("ja-JP", { hour12: false }));
  }

  async function loadData(name) {
    const res = await fetch(new URL(`${name}.json`, DATA_BASE), { cache: "no-cache" });
    if (!res.ok) throw new Error(`${name}.json: ${res.status}`);
    return res.json();
  }

  function renderNav(active) {
    const root = document.getElementById("snapshot-nav");
    if (!root) return;
    const items = [
      ["index.html", "トップ"],
      ["scenarios.html", "シナリオ"],
      ["characters.html", "キャラクター"],
      ["sessions.html", "セッション記録"],
      ["impressions.html", "感想"],
      ["terms.html", "利用規約"]
    ];
    root.innerHTML = items
      .map(([href, label]) => {
        const cls = href === active ? ' class="active"' : "";
        return `<a href="${escapeHtml(href)}"${cls}>${escapeHtml(label)}</a>`;
      })
      .join(" · ");
  }

  function renderMultiline(text) {
    return escapeHtml(text).replace(/\n/g, "<br>");
  }

  function getQueryParam(key) {
    return new URLSearchParams(window.location.search).get(key);
  }

  function scenarioTitleById(scenarios, id) {
    const row = (scenarios || []).find((s) => String(s.id) === String(id));
    return row?.title || "（不明）";
  }

  async function initScenariosPage() {
    renderNav("scenarios.html");
    const root = document.getElementById("snapshot-main");
    const id = getQueryParam("id");
    const scenarios = await loadData("scenarios");
    if (id) {
      const s = scenarios.find((row) => String(row.id) === String(id));
      if (!s) {
        root.innerHTML = "<p>シナリオが見つかりません。</p>";
        return;
      }
      const trends = Object.entries(s)
        .filter(([k]) => k.startsWith("trend_"))
        .map(([k, v]) => `<li>${escapeHtml(k)}: ${escapeHtml(v)}</li>`)
        .join("");
      root.innerHTML = `
        <p><a href="scenarios.html">← 一覧へ</a></p>
        <img class="scenarios-cover" src="img/scenario_default.png" alt="${escapeHtml(s.title || "")}">
        <h1>${escapeHtml(s.title || "（無題）")}</h1>
        <p><strong>システム:</strong> ${escapeHtml(s.system)} · <strong>作者:</strong> ${escapeHtml(s.author)}</p>
        <p><strong>人数:</strong> ${escapeHtml(s.min_players)}〜${escapeHtml(s.max_players)} · <strong>目安時間:</strong> ${escapeHtml(s.play_time_minutes)} 分</p>
        ${s.official_url ? `<p><strong>公式:</strong> <a href="${escapeHtml(s.official_url)}" rel="noopener noreferrer">${escapeHtml(s.official_url)}</a></p>` : ""}
        ${s.notes ? `<div class="detail-panel"><strong>基本情報</strong><br>${renderMultiline(s.notes)}</div>` : ""}
        ${trends ? `<div class="detail-panel"><strong>傾向</strong><ul>${trends}</ul></div>` : ""}
        ${s.description ? `<div class="detail-panel"><strong>紹介</strong><br>${renderMultiline(s.description)}</div>` : "<p class=\"u-muted\">紹介文は公開されていません。</p>"}
      `;
      document.title = `${s.title || "シナリオ"} | FCTZS 公開スナップショット`;
      return;
    }
    const cards = scenarios
      .map(
        (s) => `
      <article class="scenarios-card">
        <img class="scenarios-cover" src="img/scenario_default.png" alt="${escapeHtml(s.title)}" loading="lazy">
        <h2 class="scenarios-title"><a class="scenarios-link" href="scenarios.html?id=${encodeURIComponent(s.id)}">${escapeHtml(s.title)}</a></h2>
        <div class="scenarios-meta">
          ${s.system ? `<div>System: ${escapeHtml(s.system)}</div>` : ""}
          <div>Players: ${s.min_players === s.max_players ? `${escapeHtml(s.min_players)}人` : `${escapeHtml(s.min_players)}〜${escapeHtml(s.max_players)}人`}</div>
          ${s.play_time_minutes ? `<div>Time: ${escapeHtml(s.play_time_minutes)}分</div>` : ""}
        </div>
      </article>`
      )
      .join("");
    root.innerHTML = `
      <h1>シナリオ</h1>
      <div class="scenarios-grid">${cards || "<p>データがありません</p>"}</div>
    `;
  }

  async function initCharactersPage() {
    renderNav("characters.html");
    const root = document.getElementById("snapshot-main");
    const characters = await loadData("characters");
    const cards = characters
      .map(
        (c) => `
      <article class="character-card ${escapeHtml(c.state || "")}">
        <img class="character-thumb" src="img/character_default.png" alt="${escapeHtml(c.name)}" loading="lazy">
        <h2 class="character-title">${escapeHtml(c.name)}</h2>
        <div class="character-meta">
          <div>職業: ${escapeHtml(c.job || "—")}</div>
          <div>System: ${escapeHtml(c.system || "—")}</div>
        </div>
      </article>`
      )
      .join("");
    root.innerHTML = `
      <h1>キャラクター</h1>
      <div class="character-grid">${cards || "<p>データがありません</p>"}</div>
    `;
  }

  async function initSessionsPage() {
    renderNav("sessions.html");
    const root = document.getElementById("snapshot-main");
    const id = getQueryParam("id");
    const [sessions, scenarios] = await Promise.all([loadData("sessions"), loadData("scenarios")]);
    if (id) {
      const row = sessions.find((s) => String(s.id) === String(id));
      if (!row) {
        root.innerHTML = "<p>セッション記録が見つかりません。</p>";
        return;
      }
      const recs = (row.records || [])
        .map(
          (r) =>
            `<li>${formatDateTime(r.start)} — ${escapeHtml(r.title || "（無題）")}</li>`
        )
        .join("");
      root.innerHTML = `
        <p><a href="sessions.html">← 一覧へ</a></p>
        <h1>${escapeHtml(row.title || "（無題）")}</h1>
        <p><strong>シナリオ:</strong> ${escapeHtml(scenarioTitleById(scenarios, row.scenario_id))}</p>
        <p><strong>参加キャラ:</strong> ${escapeHtml((row.character_names || []).join("、")) || "—"}</p>
        <h2>開催記録（終了分のみ）</h2>
        <ul>${recs || "<li>記録なし</li>"}</ul>
      `;
      return;
    }
    const cards = sessions
      .map(
        (s) => `
      <article class="sessions-card">
        <img class="scenarios-cover" src="img/scenario_default.png" alt="${escapeHtml(s.title)}" loading="lazy">
        <h2 class="scenarios-title"><a class="scenarios-link" href="sessions.html?id=${encodeURIComponent(s.id)}">${escapeHtml(s.title)}</a></h2>
        <div class="scenarios-meta">
          <div>${escapeHtml(scenarioTitleById(scenarios, s.scenario_id))}</div>
          <div>${escapeHtml((s.character_names || []).join("、"))}</div>
        </div>
      </article>`
      )
      .join("");
    root.innerHTML = `
      <h1>セッション記録</h1>
      <p class="u-muted">終了した卓のみ掲載しています（予定・進行中は含みません）。</p>
      <div class="sessions-grid">${cards || "<p>データがありません</p>"}</div>
    `;
  }

  async function initImpressionsPage() {
    renderNav("impressions.html");
    const root = document.getElementById("snapshot-main");
    const [impressions, scenarios] = await Promise.all([loadData("impressions"), loadData("scenarios")]);
    const rows = impressions
      .map((imp) => {
        const body = imp.is_spoiler
          ? '<span class="u-muted">（ネタバレのため本文非公開）</span>'
          : renderMultiline(imp.body || "");
        return `
      <article class="detail-panel" style="margin-bottom: 1rem;">
        <header><strong>${escapeHtml(imp.author || "匿名")}</strong> · ${formatDateTime(imp.created_at)} · ${escapeHtml(scenarioTitleById(scenarios, imp.scenario_id))}</header>
        <div style="margin-top: 0.5rem;">${body}</div>
      </article>`;
      })
      .join("");
    root.innerHTML = `
      <h1>感想</h1>
      <p class="u-muted">ネタバレ指定の感想は本文を掲載していません。</p>
      <div>${rows || "<p>データがありません</p>"}</div>
    `;
  }

  function initTermsPage() {
    renderNav("terms.html");
    const root = document.getElementById("snapshot-main");
    root.innerHTML = `
      <h1>利用規約</h1>
      <div class="detail-panel">
        <h2>このサイトについて</h2>
        <p>FCTZS TRPG部が、活動記録の一部を公開するために用意した読み取り専用のページです。非営利・非公式のファン活動であり、各ゲームシステム・作品の権利者とは関係ありません。システム名・作品名・作者名は、記録の対象を示すために表示しています。</p>
        <h2>権利・削除依頼の窓口</h2>
        <p>権利侵害の申告、掲載内容の削除依頼、個人情報に関する問い合わせは、Feedbackページの種別「権利・削除依頼」からお送りください。ログインは不要です。返信が必要な場合は連絡先を記載してください。依頼を受けた内容は、確認のうえ速やかに非表示・削除します。</p>
        <h2>運営について</h2>
        <p>運営は個人が行っており、対応が遅れる場合があります。開発・運営にはAIアシスタントが参加しています。フィードバックの内容は運営者とAIアシスタントが確認し、最終的な判断は運営者が行います。</p>
        <h2>プライバシーについて</h2>
        <p>この公開ページ自体は、閲覧者の個人情報を取得しません。Feedbackから送られた内容は、対応のために保存し、広告目的での利用や第三者への販売は行いません。</p>
        <h2>免責・変更</h2>
        <p>掲載内容の正確さや保存を保証するものではありません。この規約は予告なく変更する場合があります。</p>
      </div>
    `;
  }

  function initIndexPage() {
    renderNav("index.html");
    const root = document.getElementById("snapshot-main");
    root.innerHTML = `
      <h1>FCTZS TRPG部 — 公開スナップショット</h1>
      <p>本サイトは部内向けサイトの<strong>読み取り専用コピー</strong>です。ログイン・投稿・画像はありません。</p>
      <ul>
        <li><a href="scenarios.html">シナリオ一覧</a></li>
        <li><a href="characters.html">キャラクター一覧</a></li>
        <li><a href="sessions.html">セッション記録（終了卓のみ）</a></li>
        <li><a href="impressions.html">感想</a></li>
        <li><a href="terms.html">利用規約</a></li>
      </ul>
    `;
  }

  async function boot() {
    const page = document.body.dataset.page;
    try {
      if (page === "scenarios") await initScenariosPage();
      else if (page === "characters") await initCharactersPage();
      else if (page === "sessions") await initSessionsPage();
      else if (page === "impressions") await initImpressionsPage();
      else if (page === "terms") initTermsPage();
      else initIndexPage();
    } catch (err) {
      const root = document.getElementById("snapshot-main");
      if (root) {
        root.innerHTML = `<p class="error">データの読み込みに失敗しました。先に <code>node scripts/build-public-snapshot.mjs</code> で JSON を生成してください。</p><pre>${escapeHtml(err.message)}</pre>`;
      }
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();