// 人気投票・セリフ部門（2段階目）の候補一覧と1人1票。
"use strict";

(() => {
  let candidates = [];
  let selectedQuoteId = null;

  function setMsg(text, isError = false) {
    const el = document.getElementById("vote-quotes-msg");
    if (!el) return;
    el.textContent = text || "";
    el.classList.toggle("vote-msg--error", Boolean(isError && text));
  }

  function renderCandidates() {
    const listEl = document.getElementById("vote-quotes-list");
    if (!listEl) return;
    listEl.replaceChildren();
    if (!candidates.length) {
      const empty = document.createElement("p");
      empty.className = "u-muted";
      empty.textContent = "候補がまだありません";
      listEl.appendChild(empty);
      return;
    }
    candidates.forEach(item => {
      const id = String(item.id);
      const row = document.createElement("label");
      row.className = `vote-quote-candidate${selectedQuoteId === id ? " is-selected" : ""}`;
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "vote-quote-choice";
      input.value = id;
      input.checked = selectedQuoteId === id;
      input.addEventListener("change", () => {
        selectedQuoteId = id;
        renderCandidates();
      });
      const img = document.createElement("img");
      img.alt = "";
      img.loading = "lazy";
      img.src = item.character_image_url || Utils.DEFAULT_CHARACTER_IMAGE;
      img.onerror = function onImgError() {
        this.onerror = null;
        this.src = Utils.DEFAULT_CHARACTER_IMAGE;
      };
      const meta = document.createElement("span");
      meta.className = "vote-quote-candidate-meta";
      const name = document.createElement("strong");
      name.textContent = item.character_name || "（キャラ名なし）";
      const body = document.createElement("span");
      body.className = "vote-quote-candidate-body";
      body.textContent = item.body || "";
      meta.append(name, body);
      row.append(input, img, meta);
      listEl.appendChild(row);
    });
  }

  async function submitBallot() {
    if (!selectedQuoteId) {
      setMsg("セリフを1つ選んでください", true);
      return;
    }
    setMsg("保存しています…");
    try {
      await Utils.apiPost("vote/quotes/ballot", { quote_id: selectedQuoteId });
      setMsg("投票を保存しました");
      Utils.showToast("投票を保存しました", "success");
    } catch (err) {
      setMsg(err.message || "保存に失敗しました", true);
    }
  }

  async function init() {
    Utils.initAuthAndHeader("common-nav", "../");
    const gateEl = document.getElementById("vote-quotes-gate");
    const mainEl = document.getElementById("vote-quotes-main");
    const windowEl = document.getElementById("vote-quotes-window");

    try {
      const data = await Utils.apiGet("vote/quotes/candidates");
      if (windowEl) {
        windowEl.textContent = "投票受付: 2026/12/28 朝公開〜2026/12/31 23:59（日本時間）";
      }
      if (gateEl) gateEl.replaceChildren();
      if (mainEl) mainEl.hidden = false;
      candidates = Array.isArray(data?.items) ? data.items : [];
    } catch (err) {
      const isClosed = /403|not published|公開/.test(String(err.message || "")) || err.status === 403;
      if (isClosed) {
        if (windowEl) windowEl.textContent = "";
        if (gateEl) {
          gateEl.innerHTML = "<p>セリフ候補と投票は <strong>12/28 朝</strong> に公開されます。</p>";
        }
        return;
      }
      if (gateEl) gateEl.textContent = err.message || "読み込みに失敗しました";
      return;
    }

    const { session, player } = await Utils.getCurrentUserPlayerContext({ loadProfile: false });
    if (!session) {
      if (gateEl) {
        gateEl.innerHTML = "<p>投票には Discord ログインと名簿連携が必要です。右上からログインし、このページへ戻ってください。</p>";
      }
      if (mainEl) mainEl.hidden = true;
      return;
    }
    if (!player) {
      if (gateEl) {
        gateEl.innerHTML = "<p>名簿連携が必要です。ホームの案内から自分のプレイヤー名を連携してから、このページへ戻ってください。</p>";
      }
      if (mainEl) mainEl.hidden = true;
      return;
    }

    try {
      const me = await Utils.apiGet("vote/quotes/ballot/me");
      if (me?.quote_id) selectedQuoteId = String(me.quote_id);
    } catch {
      // 未投票のまま続行
    }
    renderCandidates();
    document.getElementById("vote-quotes-submit-btn")?.addEventListener("click", () => {
      void submitBallot();
    });
  }

  Utils.domReady(init);
})();