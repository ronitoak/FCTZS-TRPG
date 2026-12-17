// バグ報告・要望フォーム（/feedback/）
"use strict";

(() => {
  const TITLE_MAX = 100;
  const BODY_MAX = 4000;

  function setMsg(text, isError = false) {
    const el = document.getElementById("feedback-msg");
    if (!el) return;
    el.textContent = text || "";
    el.classList.toggle("vote-msg--error", Boolean(isError && text));
  }

  function parseWorkerError(err) {
    const raw = err?.message || String(err || "");
    const jsonStart = raw.indexOf("{");
    if (jsonStart >= 0) {
      try {
        const body = JSON.parse(raw.slice(jsonStart));
        if (body?.error && typeof body.error === "string") return body.error;
      } catch (_) {
        // ignore
      }
    }
    return raw || "送信に失敗しました";
  }

  function updateCount(inputId, countId, max) {
    const input = document.getElementById(inputId);
    const countEl = document.getElementById(countId);
    if (!input || !countEl) return;
    const len = String(input.value || "").length;
    countEl.textContent = `${len} / ${max}`;
  }

  function resetForm() {
    const form = document.getElementById("feedback-form");
    if (!form) return;
    form.reset();
    const bugRadio = form.querySelector('input[name="kind"][value="bug"]');
    if (bugRadio) bugRadio.checked = true;
    updateCount("feedback-title", "feedback-title-count", TITLE_MAX);
    updateCount("feedback-body", "feedback-body-count", BODY_MAX);
  }

  function showThanks(reportId) {
    const form = document.getElementById("feedback-form");
    const thanks = document.getElementById("feedback-thanks");
    const idEl = document.getElementById("feedback-received-id");
    if (form) form.hidden = true;
    if (thanks) thanks.hidden = false;
    if (idEl) idEl.textContent = String(reportId);
    setMsg("");
  }

  async function onSubmit(event) {
    event.preventDefault();
    const submitBtn = document.getElementById("feedback-submit");
    const title = String(document.getElementById("feedback-title")?.value || "").trim();
    const body = String(document.getElementById("feedback-body")?.value || "").trim();
    const kindInput = document.querySelector('#feedback-form input[name="kind"]:checked');
    const kind = kindInput ? String(kindInput.value) : "";

    if (!kind || !title || !body) {
      setMsg("種別・タイトル・本文を入力してください", true);
      return;
    }
    if (title.length > TITLE_MAX || body.length > BODY_MAX) {
      setMsg(`タイトルは${TITLE_MAX}字、本文は${BODY_MAX}字以内で入力してください`, true);
      return;
    }

    if (submitBtn) submitBtn.disabled = true;
    setMsg("送信中…");
    try {
      const result = await Utils.apiPost("feedback", { kind, title, body });
      resetForm();
      showThanks(result?.id);
      Utils.showToast("送信しました", "success");
    } catch (err) {
      setMsg(parseWorkerError(err), true);
      const form = document.getElementById("feedback-form");
      const thanks = document.getElementById("feedback-thanks");
      if (form) form.hidden = false;
      if (thanks) thanks.hidden = true;
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  async function init() {
    Utils.initAuthAndHeader("common-nav", "../");
    const gateEl = document.getElementById("feedback-gate");
    const mainEl = document.getElementById("feedback-main");

    const titleInput = document.getElementById("feedback-title");
    const bodyInput = document.getElementById("feedback-body");
    titleInput?.addEventListener("input", () => updateCount("feedback-title", "feedback-title-count", TITLE_MAX));
    bodyInput?.addEventListener("input", () => updateCount("feedback-body", "feedback-body-count", BODY_MAX));
    updateCount("feedback-title", "feedback-title-count", TITLE_MAX);
    updateCount("feedback-body", "feedback-body-count", BODY_MAX);

    document.getElementById("feedback-form")?.addEventListener("submit", onSubmit);

    const { session, player } = await Utils.getCurrentUserPlayerContext({ loadProfile: false });
    if (!session) {
      if (gateEl) {
        gateEl.innerHTML = "<p>投稿するには右上の <strong>Discord Login</strong> からログインしてください。ログイン後、このページへ戻ってフォームから送れます。</p>";
      }
      return;
    }
    if (!player) {
      if (gateEl) {
        gateEl.innerHTML = "<p>名簿連携が必要です。ホームの案内から自分のプレイヤー名を連携してから、このページへ戻ってください。</p>";
      }
      return;
    }

    if (gateEl) gateEl.replaceChildren();
    if (mainEl) mainEl.hidden = false;
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();