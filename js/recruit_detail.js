"use strict";

// 募集本体と応募者を詳細表示へ統合し、参加・取消・締切・抽選・募集削除の整合性を保つ。
(() => {

let currentRecruit = null;
let allPlayers = [];
let allScenarios = [];
let currentApplicants = [];
let recruitDetailAuthDone = false;
let recruitDetailCommentsMounted = false;
let recruitEditBound = false;

async function refreshRecruitDetail() {
    Utils.closeOpenDialogs();
    await main();
}

function toLocalDateTimeValue(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

async function main() {
    if (!recruitDetailAuthDone) {
        await Utils.initAuthAndHeader('common-nav', '../');
        recruitDetailAuthDone = true;
    }

    const recruitId = Utils.getQueryParam("id");
    if (!recruitId) {
        document.getElementById("recruit-detail-root").innerHTML = "<p>募集IDが指定されていません。</p>";
        return;
    }

    try {
        const [players, scenarios, recruitments, applicants] = await Promise.all([
            Utils.apiGet("players"),
            Utils.apiGet("scenarios"),
            Utils.apiGet("recruitments", `id=eq.${recruitId}`),
            Utils.apiGet("recruitment_applicants", `recruitment_id=eq.${recruitId}`)
        ]);

        allPlayers = Array.isArray(players) ? players : [];
        allScenarios = Array.isArray(scenarios) ? scenarios : [];
        currentApplicants = Array.isArray(applicants) ? applicants : [];

        if (!recruitments || recruitments.length === 0) {
            document.getElementById("recruit-detail-root").innerHTML = "<p>対象の募集が見つかりません（削除された可能性があります）。</p>";
            return;
        }
        currentRecruit = recruitments[0];

        renderDetail();
        setupActionForms();

        if (!recruitDetailCommentsMounted && window.Comments && typeof window.Comments.mount === "function") {
            window.Comments.mount("comments-root", "recruitment", recruitId);
            recruitDetailCommentsMounted = true;
        }

    } catch (err) {
        console.error(err);
        document.getElementById("recruit-detail-root").innerHTML = `<p>エラーが発生しました: ${Utils.escapeHtml(err.message)}</p>`;
    }
}

function renderDetail() {
    const root = document.getElementById("recruit-detail-root");

    const ownerObj = allPlayers.find(p => p.player_id === currentRecruit.owner_player_id);
    const ownerName = ownerObj ? ownerObj.player_name : "不明なプレイヤー";

    const scenarioObj = allScenarios.find(s => String(s.id) === String(currentRecruit.scenario_id));
    const scenarioName = scenarioObj ? scenarioObj.title : "未定・オリジナル";

    const scenarioImage = scenarioObj
        ? Utils.getScenarioCoverPath(scenarioObj.id, scenarioObj.image_url)
        : Utils.DEFAULT_SCENARIO_COVER;
    const fallback = Utils.DEFAULT_SCENARIO_COVER;

    const ownerRole = Utils.recruitOwnerRole(currentRecruit);
    const roleBadge = `<span class="recruit-role-badge" style="background:#edf2f7; color:#2d3748; border: 1px solid #cbd5e0; padding: 4px 8px; border-radius: 4px; font-size: 0.9em; font-weight: bold;">参加者募集（募集主: ${ownerRole}）</span>`;

    const playerNameById = new Map(allPlayers.map(p => [String(p.player_id), p.player_name]));
    const slotLines = Utils.formatRecruitSlotLines(currentRecruit, currentApplicants, {
        ownerName: ownerName,
        playerNameById
    });

    let statusText = "募集中";
    if (currentRecruit.status === "fulfilled") statusText = "満員";
    if (currentRecruit.status === "closed") statusText = "締切";

    const capacityLabel = Utils.formatRecruitCapacity(currentRecruit);
    const modeLabel = Utils.recruitSelectionModeLabel(currentRecruit.selection_mode);
    const deadlineLabel = Utils.formatRecruitDeadline(currentRecruit.deadline);
    const deadlinePassed = Utils.isRecruitDeadlinePassed(currentRecruit);
    const canApply = currentRecruit.status === "open" && !deadlinePassed;
    const plApplicantCount = currentApplicants.filter(
        (a) => Utils.applicantRoleForRow(a, currentRecruit) === "PL"
    ).length;
    const plSlotCap = ownerRole === "PL"
        ? Math.max(0, Number(currentRecruit.target_count || 1) - 1)
        : Number(currentRecruit.target_count || 1);
    const needsLottery = String(currentRecruit.selection_mode) === "lottery"
        && !currentRecruit.lottery_drawn_at
        && (currentRecruit.status === "closed" || deadlinePassed)
        && plApplicantCount > plSlotCap;

    const trendTagsHtml = scenarioObj ? Utils.getTrendTagsHtml(scenarioObj) : "";

    const applicantTags = currentApplicants.map(app => {
        const pObj = allPlayers.find(p => p.player_id === app.player_id);
        const name = pObj ? pObj.player_name : app.player_id;
        const roleTag = Utils.applicantRoleForRow(app, currentRecruit) === "GM" ? "GM" : "PL";
        let suffix = `（${roleTag}）`;
        if (app.is_selected === true) suffix += "当選";
        if (app.is_selected === false) suffix += "落選";
        return `<span class="tag" style="display: inline-block; background: var(--bg-color); padding: 4px 10px; border-radius: 12px; margin: 4px; border: 1px solid var(--border-color);">${Utils.escapeHtml(name + suffix)}</span>`;
    }).join("");

    root.innerHTML = `
      <header class="scenario-detail-header" style="display: flex; justify-content: space-between; align-items: center;">
        <h1 class="scenario-detail-title">${Utils.escapeHtml(scenarioName)}</h1>
        ${roleBadge}
      </header>

      <div class="detail-next-actions" aria-label="次の操作">
        <span class="detail-next-actions-label">次にやること</span>
        ${canApply
          ? `<button type="button" class="btn-primary" onclick="document.getElementById('btn-apply')?.click()">応募する</button>`
          : `<span class="u-muted">現在は応募を受け付けていません</span>`}
        <a class="btn-secondary" href="#recruit-manage">募集を管理</a>
      </div>

      <section class="scenario-detail-top">
        <div class="scenario-detail-imagewrap">
          <img class="scenario-detail-cover"
            src="${scenarioImage}"
            onerror="this.onerror=null; this.src='${fallback}';"
            alt="${Utils.escapeHtml(scenarioName)}"
            loading="lazy">
        </div>

        <div class="scenario-detail-info">
            <h2 class="scenario-detail-h2">募集情報</h2>
            <div class="scenario-info-meta">
                <div><strong>シナリオ</strong> ${scenarioObj ? `<a class="session-detail-link" href="../scenarios/detail.html?id=${encodeURIComponent(currentRecruit.scenario_id)}">${Utils.escapeHtml(scenarioName ?? currentRecruit.scenario_id)}</a>` : "（不明）"}</div>
                <div><strong>募集主:</strong> ${Utils.escapeHtml(ownerName)}</div>
                <div><strong>募集状態:</strong> ${Utils.escapeHtml(statusText)}</div>
                <div><strong>枠:</strong> ${Utils.escapeHtml(slotLines.gmLine)} ／ ${Utils.escapeHtml(slotLines.plLine)}</div>
                <div><strong>PL人数レンジ:</strong> ${Utils.escapeHtml(capacityLabel)} （応募行: ${currentApplicants.length}件）</div>
                <div><strong>方式:</strong> ${Utils.escapeHtml(modeLabel)}</div>
                <div><strong>応募締切:</strong> ${Utils.escapeHtml(deadlineLabel)}</div>
            </div>
            ${trendTagsHtml}
            <div class="scenario-base-info">
                <div><strong>自由記入欄:</strong><br>${Utils.renderMultilineText(currentRecruit.memo)}</div>
            </div>
        </div>
      </section>

      <section class="scenario-detail-section">
        <div style="display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid var(--border-color, #eee); padding-bottom: 8px; margin-bottom: 15px; flex-wrap: wrap; gap: 10px;">
            <h2 class="scenario-detail-h2" style="margin: 0; border: none; padding: 0;">現在の応募者</h2>

            <div class="input-group" style="display: flex; gap: 8px; align-items: center; margin: 0;">
                <span id="action-player-label" class="u-muted" style="font-size: 0.9em;"></span>
                <button type="button" id="btn-apply" class="btn-primary btn-join" style="padding: 6px 12px; font-size: 0.95em;">応募する</button>
                <button type="button" id="btn-cancel-apply" class="btn-cancel" style="padding: 6px 12px; font-size: 0.95em;">取り消す</button>
            </div>
        </div>

        <div class="scenario-detail-characters">
            ${applicantTags || '<p class="scenario-detail-muted"><small>まだ応募はありません</small></p>'}
        </div>
      </section>

        <section id="recruit-manage" class="scenario-detail-section" style="margin-top: 30px;">
        <fieldset class="form-section" style="border: 1px solid #fc8181; background: #fff5f5; padding: 15px;">
            <legend style="color: #c53030; font-weight: bold;">募集の管理（募集主用）</legend>
            <p style="font-size: 0.9em; margin-bottom: 10px; color: #666;">
                ※応募締切を過ぎると自動で締め切ります（削除はしません）。<br>
                ※抽選募集は締切後、応募が上限を超えている場合に抽選できます。<br>
                ※募集を完全に中止・削除する場合は「削除する」を押してください。
            </p>
            <div style="display: flex; gap: 15px; flex-wrap: wrap; margin-bottom: 12px;">
                <button type="button" id="btn-edit-recruit" class="btn-secondary" style="padding: 6px 12px; font-size: 0.95em;" hidden>募集内容を編集</button>
                <button type="button" id="btn-close-recruit" class="btn-secondary" style="padding: 6px 12px; font-size: 0.95em;">募集を締め切る</button>
                <button type="button" id="btn-draw-lottery" class="btn-primary" style="padding: 6px 12px; font-size: 0.95em;" ${needsLottery ? "" : "disabled"}>抽選する</button>
                <button type="button" id="btn-extend-recruit" class="btn-primary btn-join" style="padding: 6px 12px; font-size: 0.95em;">締切を延長する</button>
                <button type="button" id="btn-delete-recruit" class="btn-cancel" style="padding: 6px 12px; font-size: 0.95em;">この募集を削除する</button>
            </div>
            <div class="form-group" style="margin: 0; max-width: 320px;">
                <label for="extend-deadline">延長後の締切</label>
                <input type="datetime-local" id="extend-deadline" class="form-control">
            </div>
        </fieldset>
      </section>
    `;
}

async function setupActionForms() {
    const { session, player: me } = await Utils.getCurrentUserPlayerContext({
      players: allPlayers,
      loadProfile: false
    });
    const label = document.getElementById("action-player-label");
    const applyBtn = document.getElementById("btn-apply");
    const cancelBtn = document.getElementById("btn-cancel-apply");
    const deadlinePassed = Utils.isRecruitDeadlinePassed(currentRecruit);
    const canApply = currentRecruit.status === "open" && !deadlinePassed;

    if (!session) {
      if (label) label.textContent = "応募にはDiscordログインが必要です";
      if (applyBtn) applyBtn.disabled = true;
      if (cancelBtn) cancelBtn.disabled = true;
    } else if (!me) {
      if (label) label.textContent = "プレイヤー名簿との連携がありません（discord_id未登録の可能性）";
      if (applyBtn) applyBtn.disabled = true;
      if (cancelBtn) cancelBtn.disabled = true;
    } else if (label) {
      label.textContent = `応募者: ${me.player_name}`;
    }
    if (applyBtn && !canApply) applyBtn.disabled = true;

    const isOwner = !!(me && String(me.player_id) === String(currentRecruit.owner_player_id));
    const editBtn = document.getElementById("btn-edit-recruit");
    if (editBtn) editBtn.hidden = !isOwner;
    editBtn?.addEventListener("click", () => {
        const modal = document.getElementById("edit-recruit-modal");
        const form = document.getElementById("edit-recruit-form");
        if (!modal || !form) return;
        form.owner_role.value = Utils.recruitOwnerRole(currentRecruit) || "PL";
        form.min_count.value = currentRecruit.min_count || 1;
        form.target_count.value = currentRecruit.target_count || 1;
        form.selection_mode.value = currentRecruit.selection_mode || "first_come";
        form.deadline.value = toLocalDateTimeValue(currentRecruit.deadline);
        form.memo.value = currentRecruit.memo || "";
        const scenarioSelect = document.getElementById("edit-recruit-scenario");
        if (scenarioSelect) {
            scenarioSelect.innerHTML = '<option value="">未定・オリジナル</option>' +
                allScenarios
                    .slice()
                    .sort((a, b) => String(a.title || "").localeCompare(String(b.title || ""), "ja"))
                    .map(s => `<option value="${Utils.escapeHtml(String(s.id))}">${Utils.escapeHtml(s.title || s.id)}</option>`)
                    .join("");
            scenarioSelect.value = currentRecruit.scenario_id ? String(currentRecruit.scenario_id) : "";
        }
        modal.showModal();
    });

    if (!recruitEditBound) {
        recruitEditBound = true;
        document.getElementById("edit-recruit-form")?.addEventListener("submit", async (e) => {
            e.preventDefault();
            const form = e.target;
            const minCount = parseInt(form.min_count.value, 10);
            const targetCount = parseInt(form.target_count.value, 10);
            const deadlineLocal = String(form.deadline.value || "").trim();
            if (!Number.isFinite(minCount) || !Number.isFinite(targetCount) || minCount < 1 || targetCount < 1) {
                Utils.showToast("募集人数を確認してください", "error");
                return;
            }
            if (minCount > targetCount) {
                Utils.showToast("下限は上限以下にしてください", "error");
                return;
            }
            if (!deadlineLocal) {
                Utils.showToast("応募締切を指定してください", "error");
                return;
            }
            const deadlineIso = new Date(deadlineLocal).toISOString();
            const ownerRole = form.owner_role.value;
            const submitBtn = form.querySelector("button[type=submit]");
            if (submitBtn) submitBtn.disabled = true;
            try {
                await Utils.apiPatch("recruitments", {
                    owner_role: ownerRole,
                    recruit_role: ownerRole === "GM" ? "PL" : "GM",
                    scenario_id: form.scenario_id.value || null,
                    min_count: minCount,
                    target_count: targetCount,
                    selection_mode: form.selection_mode.value,
                    deadline: deadlineIso,
                    memo: form.memo.value
                }, `id=eq.${currentRecruit.id}`);
                Utils.showToast("募集内容を更新しました", "success");
                await refreshRecruitDetail();
            } catch (err) {
                console.error(err);
                Utils.showToast("更新に失敗しました: " + (err.message || err), "error");
                if (submitBtn) submitBtn.disabled = false;
            }
        });
    }

    const extendInput = document.getElementById("extend-deadline");
    if (extendInput) {
        const base = currentRecruit.deadline ? new Date(currentRecruit.deadline) : new Date();
        const next = new Date(Math.max(base.getTime(), Date.now()) + 7 * 24 * 60 * 60 * 1000);
        extendInput.value = new Date(next.getTime() - next.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    }

    async function submitApplication(applicantRole) {
        if (!me?.player_id) {
          Utils.showToast("ログイン中のプレイヤーを解決できません。", "error");
          return;
        }
        if (!canApply) {
          Utils.showToast("この募集は現在受け付けていません。", "error");
          return;
        }
        if (currentApplicants.some(a => a.player_id === me.player_id)) {
          Utils.showToast("すでにこの募集に応募しています。", "error");
          return;
        }

        const btn = document.getElementById("btn-apply");
        btn.disabled = true;

        try {
            const payload = { recruitment_id: currentRecruit.id };
            if (Utils.recruitOwnerRole(currentRecruit) === "PL") {
                payload.applicant_role = applicantRole;
            }
            await Utils.apiPost("recruitment_applicants", [payload]);
            Utils.showToast("応募しました！", "success");
            document.getElementById("apply-role-modal")?.close();
            await refreshRecruitDetail();
        } catch (err) {
            console.error(err);
            Utils.showToast("応募に失敗しました: " + (err.message || "特設サイト関連に報告してください。"), "error");
            btn.disabled = false;
        }
    }

    document.getElementById("btn-apply")?.addEventListener("click", async () => {
        const ownerIsPl = Utils.recruitOwnerRole(currentRecruit) === "PL";
        if (ownerIsPl) {
            const gmTaken = currentApplicants.some(
                (a) => Utils.applicantRoleForRow(a, currentRecruit) === "GM"
            );
            const modal = document.getElementById("apply-role-modal");
            const select = document.getElementById("apply-applicant-role");
            const hint = document.getElementById("apply-role-hint");
            if (select) {
                select.innerHTML = "";
                const plOpt = document.createElement("option");
                plOpt.value = "PL";
                plOpt.textContent = "プレイヤー（PL）";
                select.appendChild(plOpt);
                if (!gmTaken) {
                    const gmOpt = document.createElement("option");
                    gmOpt.value = "GM";
                    gmOpt.textContent = "ゲームマスター（GM）";
                    select.appendChild(gmOpt);
                }
            }
            if (hint) {
                hint.textContent = gmTaken
                    ? "GM 枠は埋まっています。PL として応募できます。"
                    : "GM 枠は先着1人です。";
            }
            modal?.showModal();
            return;
        }
        await submitApplication("PL");
    });

    document.getElementById("apply-role-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const role = document.getElementById("apply-applicant-role")?.value || "PL";
        await submitApplication(role);
    });

    document.getElementById("btn-cancel-apply")?.addEventListener("click", async () => {
        if (!me?.player_id) {
          Utils.showToast("ログイン中のプレイヤーを解決できません。", "error");
          return;
        }
        if (!currentApplicants.some(a => a.player_id === me.player_id)) {
          Utils.showToast("この募集には応募していません。", "info");
          return;
        }
        if (!confirm("本当に参加を取り消しますか？")) return;

        const btn = document.getElementById("btn-cancel-apply");
        btn.disabled = true;

        try {
            await Utils.apiDelete(
              "recruitment_applicants",
              `recruitment_id=eq.${currentRecruit.id}&player_id=eq.${encodeURIComponent(me.player_id)}`
            );
            Utils.showToast("参加を取り消しました。", "success");
            await refreshRecruitDetail();
        } catch (err) {
            console.error(err);
            Utils.showToast("取り消しに失敗しました: " + (err.message || "特設サイト関連に報告してください。"), "error");
            btn.disabled = false;
        }
    });

    // 募集の削除ボタン
    document.getElementById("btn-delete-recruit")?.addEventListener("click", async () => {
        if (!confirm("本当にこの募集を削除（中止）しますか？")) return;

        const btn = document.getElementById("btn-delete-recruit");
        btn.disabled = true;

        try {
            await Utils.apiDelete("recruitments", `id=eq.${currentRecruit.id}`);
            Utils.showToast("募集を削除しました。", "success");
            location.href = "./index.html";
        } catch (err) {
            console.error(err);
            Utils.showToast("削除に失敗しました。特設サイト関連に報告してください。", "error");
            btn.disabled = false;
        }
    });

    document.getElementById("btn-close-recruit")?.addEventListener("click", async () => {
        if (!confirm("この募集を締め切りますか？")) return;
        try {
            await Utils.apiPatch("recruitments", { status: "closed" }, `id=eq.${currentRecruit.id}`);
            Utils.showToast("募集を締め切りました。", "success");
            await refreshRecruitDetail();
        } catch (err) {
            console.error(err);
            Utils.showToast("締め切りに失敗しました: " + err.message, "error");
        }
    });

    document.getElementById("btn-draw-lottery")?.addEventListener("click", async () => {
        if (!confirm("抽選を実行します。よろしいですか？")) return;
        const btn = document.getElementById("btn-draw-lottery");
        btn.disabled = true;
        try {
            await Utils.apiPost("recruitments/draw", { recruitment_id: currentRecruit.id });
            Utils.showToast("抽選が完了しました。", "success");
            await refreshRecruitDetail();
        } catch (err) {
            console.error(err);
            Utils.showToast("抽選に失敗しました: " + err.message, "error");
            btn.disabled = false;
        }
    });

    // 募集の延長ボタン
    document.getElementById("btn-extend-recruit")?.addEventListener("click", async () => {
        const local = document.getElementById("extend-deadline")?.value;
        if (!local) {
            Utils.showToast("延長後の締切を指定してください", "error");
            return;
        }
        const iso = new Date(local).toISOString();
        if (new Date(iso).getTime() <= Date.now()) {
            Utils.showToast("締切は未来の日時にしてください", "error");
            return;
        }
        if (!confirm("応募締切を延長しますか？")) return;

        const btn = document.getElementById("btn-extend-recruit");
        btn.disabled = true;

        try {
            const patch = { deadline: iso };
            if (currentRecruit.status === "closed" && !currentRecruit.lottery_drawn_at) {
                patch.status = "open";
            }
            await Utils.apiPatch("recruitments", patch, `id=eq.${currentRecruit.id}`);
            Utils.showToast("締切を延長しました！", "success");
            await refreshRecruitDetail();
        } catch (err) {
            console.error(err);
            Utils.showToast("延長に失敗しました。", "error");
            btn.disabled = false;
        }
    });
}

Utils.domReady(main);
})();
