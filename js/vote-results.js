// 人気投票・結果発表（特設ページ）。
"use strict";

(() => {
  // 順位は実集計どおり。票数はネタとして巨大な数字で表示する。
  function jokeVotes(rank, seed) {
    const r = Math.max(1, Number(rank) || 1);
    const base = 57328957 * seed;
    const value = Math.floor(base / Math.pow(r, 1.25) + ((Math.round(seed * 7919) + r * 104729) % 90000));
    return value.toLocaleString("ja-JP");
  }

  function renderRankedSection(containerId, rows, { imageFor, seed }) {
    const el = document.getElementById(containerId);
    if (!el) return;
    el.replaceChildren();
    if (!rows.length) {
      const empty = document.createElement("p");
      empty.className = "u-muted";
      empty.textContent = "該当データがありません";
      el.appendChild(empty);
      return;
    }
    const ol = document.createElement("ol");
    ol.className = "vote-results-list";
    rows.forEach(row => {
      const li = document.createElement("li");
      li.className = "vote-results-item";
      const rank = document.createElement("span");
      rank.className = "vote-results-rank";
      rank.textContent = `${row.rank}位`;
      if (imageFor) {
        const img = document.createElement("img");
        img.alt = "";
        img.loading = "lazy";
        img.src = imageFor(row);
        img.onerror = function onImgError() {
          this.onerror = null;
          this.src = imageFor === scenarioImage ? Utils.DEFAULT_SCENARIO_COVER : Utils.DEFAULT_CHARACTER_IMAGE;
        };
        li.append(rank, img);
      } else {
        li.append(rank);
      }
      const label = document.createElement("div");
      label.className = "vote-results-label";
      const title = document.createElement("strong");
      title.textContent = row.name || row.title || row.id || "";
      const stats = document.createElement("small");
      stats.textContent = `${jokeVotes(row.rank, seed)}票`;
      label.append(title, stats);
      li.append(label);
      ol.appendChild(li);
    });
    el.appendChild(ol);
  }

  function scenarioImage(row) {
    return Utils.getScenarioCoverPath(row.id, row.image_url);
  }

  function characterImage(row) {
    return Utils.getCharacterImagePath(row.id, row.image_url);
  }

  function renderNpcSection(rows) {
    const el = document.getElementById("vote-results-npc");
    if (!el) return;
    el.replaceChildren();
    if (!rows.length) {
      const empty = document.createElement("p");
      empty.className = "u-muted";
      empty.textContent = "該当データがありません";
      el.appendChild(empty);
      return;
    }
    const ol = document.createElement("ol");
    ol.className = "vote-results-list";
    rows.forEach((row, index) => {
      const li = document.createElement("li");
      li.className = "vote-results-item";
      const rank = document.createElement("span");
      rank.className = "vote-results-rank";
      rank.textContent = `${index + 1}位`;
      const label = document.createElement("div");
      label.className = "vote-results-label";
      const title = document.createElement("strong");
      const sc = String(row.npc_scenario || "").trim();
      const nm = String(row.npc_name || "").trim();
      title.textContent = sc && nm ? `${sc} — ${nm}` : (sc || nm || "（名称なし）");
      const stats = document.createElement("small");
      stats.textContent = `${jokeVotes(index + 1, 0.83)}票`;
      label.append(title, stats);
      li.append(rank, label);
      ol.appendChild(li);
    });
    el.appendChild(ol);
  }

  function renderQuotesSection(rows) {
    const el = document.getElementById("vote-results-quotes");
    if (!el) return;
    el.replaceChildren();
    if (!rows.length) {
      const empty = document.createElement("p");
      empty.className = "u-muted";
      empty.textContent = "該当データがありません";
      el.appendChild(empty);
      return;
    }
    const ol = document.createElement("ol");
    ol.className = "vote-results-list vote-results-quotes";
    rows.forEach(row => {
      const li = document.createElement("li");
      li.className = "vote-results-item vote-results-quote-item";
      const rank = document.createElement("span");
      rank.className = "vote-results-rank";
      rank.textContent = `${row.rank}位`;
      const img = document.createElement("img");
      img.alt = "";
      img.loading = "lazy";
      img.src = row.character_image_url || Utils.DEFAULT_CHARACTER_IMAGE;
      img.onerror = function onImgError() {
        this.onerror = null;
        this.src = Utils.DEFAULT_CHARACTER_IMAGE;
      };
      const label = document.createElement("div");
      label.className = "vote-results-label";
      const title = document.createElement("strong");
      title.textContent = row.character_name || "（キャラ名なし）";
      const body = document.createElement("p");
      body.className = "vote-results-quote-body";
      body.textContent = row.body || "";
      const stats = document.createElement("small");
      stats.textContent = `${jokeVotes(row.rank, 1.37)}票`;
      label.append(title, body, stats);
      li.append(rank, img, label);
      ol.appendChild(li);
    });
    el.appendChild(ol);
  }

  async function init() {
    Utils.initAuthAndHeader("common-nav", "../");
    const gateEl = document.getElementById("vote-results-gate");
    const mainEl = document.getElementById("vote-results-main");

    try {
      const data = await Utils.apiGet("vote/results");
      if (gateEl) gateEl.replaceChildren();
      if (mainEl) mainEl.hidden = false;
      renderRankedSection("vote-results-characters", data?.characters || [], { imageFor: characterImage, seed: 1 });
      renderRankedSection("vote-results-scenarios", data?.scenarios || [], { imageFor: scenarioImage, seed: 1.61 });
      renderNpcSection(data?.npc || []);
      renderQuotesSection(data?.quotes || []);
    } catch (err) {
      const isClosed = /403|not published|公開/.test(String(err.message || "")) || err.status === 403;
      if (isClosed) {
        if (gateEl) {
          gateEl.innerHTML = "<p>結果は <strong>2027/1/1 0:00</strong>（日本時間）に公開されます。</p>";
        }
        return;
      }
      if (gateEl) gateEl.textContent = err.message || "読み込みに失敗しました";
    }
  }

  Utils.domReady(init);
})();