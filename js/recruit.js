"use strict";

// 募集・応募者・シナリオを結合して募集状況を表示し、ログイン利用者との相性表示と新規登録を担う。
(() => {

let allPlayers = [];
let allScenarios = [];
let allRecruitments = [];
let allApplicants = [];
let currentUserProfile = null;

function findRecruitmentScenario(recruitment) {
    return allScenarios.find(s => String(s.id) === String(recruitment.scenario_id));
}

// 募集カードと登録モーダルが同じ名称を使えるよう、プレイヤーとシナリオを先に共有状態へ読み込む。
async function initData() {
    await Utils.initAuthAndHeader('common-nav', '../');
    try {
        [allPlayers, allScenarios] = await Promise.all([
            Utils.apiGet("players?select=player_id,player_name,user_id,discord_id"),
            Utils.apiGet("scenarios?select=id,title,image_url,trend_story_chaos,trend_avatar_clear,trend_harmony_active")
        ]);

        // ログイン中ユーザーに対応するプレイヤープロフィールを取得
        const { player } = await Utils.getCurrentUserPlayerContext({ players: allPlayers, loadProfile: false })
            .catch(() => ({ player: null }));
        const profiles = player
            ? await Utils.apiGet(`player_profiles?select=player_id,desire_avatar,desire_story,desire_clear,desire_chaos,desire_active,desire_harmony&player_id=eq.${encodeURIComponent(player.player_id)}`).catch(() => [])
            : [];
        currentUserProfile = Array.isArray(profiles) ? profiles[0] || null : null;

        // モーダル内のプルダウン（募集主）を生成
        const ownerSelect = document.getElementById("modal-owner-id");
        if (ownerSelect) {
            ownerSelect.innerHTML = '<option value="">-- 選択してください --</option>';
            allPlayers.forEach(p => {
                ownerSelect.innerHTML += `<option value="${Utils.escapeHtml(p.player_id)}">${Utils.escapeHtml(p.player_name)}</option>`;
            });
        }

        // モーダル内のプルダウン（シナリオ）を生成
        const scenarioSelect = document.getElementById("modal-scenario-id");
        if (scenarioSelect) {
            scenarioSelect.innerHTML = '<option value="">-- 未定 --</option>';
            allScenarios.forEach(s => {
                scenarioSelect.innerHTML += `<option value="${Utils.escapeHtml(s.id)}">${Utils.escapeHtml(s.title)}</option>`;
            });
        }

        await loadRecruitments();
    } catch (err) {
        console.error("初期データの読み込みに失敗:", err);
    }
}

// 2. 募集データの取得
async function loadRecruitments() {
    const container = document.getElementById("recruit-list-container");
    container.innerHTML = "<p>読み込み中...</p>";

    try {
        // 募集本体と応募者を同時に取得
        [allRecruitments, allApplicants] = await Promise.all([
            Utils.apiGetWithFallback(
                "recruitment_list?order=created_at.desc",
                "recruitments?select=id,owner_player_id,scenario_id,owner_role,recruit_role,target_count,min_count,deadline,selection_mode,lottery_drawn_at,memo,status,created_at&order=created_at.desc"
            ),
            Utils.apiGet("recruitment_applicants?select=recruitment_id,player_id,applicant_role,is_selected")
        ]);

        renderRecruitments();
    } catch (err) {
        console.error("募集データの読み込みに失敗:", err);
        container.innerHTML = "<p>データの取得に失敗しました。</p>";
    }
}

// 3. 募集カードの描画
function renderRecruitments() {
    const container = document.getElementById("recruit-list-container");
    container.innerHTML = "";

    // 募集中・満員・抽選待ち（締切済み）を表示
    const activeRecruitments = allRecruitments.filter(r => {
        if (r.status === "open" || r.status === "fulfilled") return true;
        if (r.status === "closed" && String(r.selection_mode) === "lottery" && !r.lottery_drawn_at) return true;
        return false;
    });

    if (activeRecruitments.length === 0) {
        container.innerHTML = "<p class='u-muted' style='text-align: center; padding: 40px 0;'>現在、募集はありません。<br>右上のボタンから新しく募集を立ててみましょう！</p>";
        return;
    }

    activeRecruitments.forEach(recruit => {
        // 関連データの紐付け
        const owner = allPlayers.find(p => p.player_id === recruit.owner_player_id);
        const ownerName = owner ? owner.player_name : "不明なプレイヤー";

        // 厳密な型比較による不一致を防ぐためStringキャスト比較
        const scenario = findRecruitmentScenario(recruit);
        const scenarioTitle = scenario ? scenario.title : "未定";
        const coverPath = scenario ? Utils.getScenarioCoverPath(scenario.id, scenario.image_url) : Utils.DEFAULT_SCENARIO_COVER;
        const fallback = Utils.DEFAULT_SCENARIO_COVER;

        const applicantsForThis = allApplicants.filter(a => a.recruitment_id === recruit.id);
        const playerNameById = new Map(allPlayers.map(p => [String(p.player_id), p.player_name]));
        const slotLines = Utils.formatRecruitSlotLines(recruit, applicantsForThis, {
            ownerName: ownerName,
            playerNameById
        });
        const capacityLabel = Utils.formatRecruitCapacity(recruit);
        const modeLabel = Utils.recruitSelectionModeLabel(recruit.selection_mode);
        const isFulfilled = recruit.status === "fulfilled";
        const isLotteryPending = recruit.status === "closed"
            && String(recruit.selection_mode) === "lottery"
            && !recruit.lottery_drawn_at
            && applicantsForThis.length > Number(recruit.target_count || 0);
        let progressLabel = `${slotLines.gmLine} ／ ${slotLines.plLine}`;
        let progressColor = "inherit";
        if (isFulfilled) {
            progressLabel = "満員御礼！";
            progressColor = "var(--success-color)";
        } else if (isLotteryPending) {
            progressLabel = `抽選待ち（${slotLines.plLine}）`;
            progressColor = "#c05621";
        }

        // カードDOMの生成
        const card = document.createElement("div");
        card.className = `card recruit-card ${slotLines.ownerRole === 'GM' ? '' : 'gm-wanted'}`;

        const match = Utils.getMatchPresentation(
            Utils.calculateMatchScore(scenario, currentUserProfile)
        );
        if (match.cardClass) card.classList.add(match.cardClass);

        // 参加者のチップ（名前タグ）を生成
        let applicantsHtml = applicantsForThis.map(a => {
            const p = allPlayers.find(pl => pl.player_id === a.player_id);
            const role = Utils.applicantRoleForRow(a, recruit);
            const suffix = role === "GM" ? "（GM）" : "";
            return `<span class="applicant-chip">${Utils.escapeHtml((p ? p.player_name : "不明") + suffix)}</span>`;
        }).join("");

        if (!applicantsHtml) applicantsHtml = "<span class='u-muted' style='font-size: 0.8rem;'>まだ応募はありません</span>";

        card.style.cursor = "pointer";
        card.onclick = () => {
            location.href = `./detail.html?id=${recruit.id}`;
        };

        const trendTagsHtml = scenario ? Utils.getTrendTagsHtml(scenario) : "";

        card.innerHTML = `
            ${match.badgeHtml}
            <div class="recruit-header">
                <span class="recruit-role-badge">参加者募集</span>
                <span class="recruit-progress" style="color: ${progressColor}">
                    ${Utils.escapeHtml(progressLabel)}
                </span>
            </div>
            <div class="recruit-slot-lines" style="font-size: 0.85rem; color: var(--text-muted);">
                <div>${Utils.escapeHtml(slotLines.gmLine)}</div>
                <div>${Utils.escapeHtml(slotLines.plLine)}</div>
                <div class="u-muted">${Utils.escapeHtml(capacityLabel)} ／ ${Utils.escapeHtml(modeLabel)}</div>
            </div>
            <img class="scenario-detail-cover"
            src="${coverPath}"
            onerror="this.onerror=null; this.src='${fallback}';"
            alt="${Utils.escapeHtml(scenarioTitle)}"
            loading="lazy">
            <h3 style="margin: 0; font-size: 1.1rem;">${Utils.escapeHtml(scenarioTitle)}</h3>
            ${trendTagsHtml}
            <div style="font-size: 0.9rem; color: var(--text-muted); margin-top: 4px;">
                募集主: <strong>${Utils.escapeHtml(ownerName)}</strong>
                ／ ${Utils.escapeHtml(modeLabel)}
                ／ 締切: ${Utils.escapeHtml(Utils.formatRecruitDeadline(recruit.deadline))}
            </div>
            ${recruit.memo ? `<div style="background: #f8fafc; padding: 12px; border-radius: 4px; font-size: 0.9rem; white-space: pre-wrap; border: 1px solid var(--border-color); margin-top: 8px;">${Utils.escapeHtml(recruit.memo)}</div>` : ''}

            <div style="margin-top: 8px;">
                <div style="font-size: 0.85rem; font-weight: bold; margin-bottom: 4px;">現在の参加者:</div>
                <div class="applicant-list">${applicantsHtml}</div>
            </div>
        `;

        container.appendChild(card);
    });

    // 4. 参加ボタンのイベント
    document.querySelectorAll(".btn-join").forEach(btn => {
        btn.addEventListener("click", async (e) => {
            const recruitId = e.target.dataset.id;
            const select = e.target.previousElementSibling;
            const playerId = select.value;

            if (!playerId) {
                Utils.showToast("参加するプレイヤーを選択してください", "error");
                return;
            }

            try {
                e.target.disabled = true;
                e.target.textContent = "処理中...";

                // player_id は Worker が JWT（Auth UUID / Discord ID）から解決する。
                await Utils.apiPost("recruitment_applicants", [{
                    recruitment_id: recruitId
                }]);
                // 満員更新は Worker（Service Role）側の checkAndNotifyIfFulfilled に任せる。
                Utils.showToast("参加しました！", "success");
                await loadRecruitments();
            } catch (err) {
                console.error(err);
                Utils.showToast("参加処理に失敗しました。すでに参加している可能性があります: " + err.message, "error");
                e.target.disabled = false;
                e.target.textContent = "参加する";
            }
        });
    });

    // 募集終了ボタン（ステータスをclosed等に変更して一覧から消す）
    document.querySelectorAll(".btn-close-recruit").forEach(btn => {
        btn.addEventListener("click", async (e) => {
            if (!confirm("この募集を終了し、一覧から非表示にしますか？")) return;

            const recruitId = e.target.dataset.id;
            try {
                // ステータスを 'closed' に更新（これにより filter から外れる）
                await Utils.apiPatch("recruitments", { status: "closed" }, `id=eq.${recruitId}`);
                Utils.showToast("募集を終了しました。", "success");
                await loadRecruitments();
            } catch (err) {
                console.error(err);
                Utils.showToast("処理に失敗しました: " + err.message, "error");
            }
        });
    });
}



// 5. 募集作成モーダルの制御
document.getElementById("btn-open-recruit-modal")?.addEventListener("click", () => {
    const deadlineInput = document.getElementById("recruit-deadline");
    if (deadlineInput && !deadlineInput.value) {
        const d = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
        const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000)
            .toISOString()
            .slice(0, 16);
        deadlineInput.value = local;
    }
    document.getElementById("recruit-modal")?.showModal();
});

// 6. 募集フォームの送信
document.getElementById("recruit-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const btn = e.target.querySelector("button[type='submit']");

    const minCount = parseInt(fd.get("min_count"), 10);
    const targetCount = parseInt(fd.get("target_count"), 10);
    const deadlineLocal = String(fd.get("deadline") || "").trim();
    if (!Number.isFinite(minCount) || !Number.isFinite(targetCount) || minCount < 1 || targetCount < minCount) {
        Utils.showToast("募集人数の下限・上限を確認してください", "error");
        return;
    }
    if (!deadlineLocal) {
        Utils.showToast("応募締切を指定してください", "error");
        return;
    }
    const deadlineIso = new Date(deadlineLocal).toISOString();

    const payload = {
        owner_player_id: fd.get("owner_player_id"),
        owner_role: fd.get("owner_role"),
        scenario_id: fd.get("scenario_id") || null,
        min_count: minCount,
        target_count: targetCount,
        selection_mode: fd.get("selection_mode") || "first_come",
        deadline: deadlineIso,
        memo: fd.get("memo")
    };

    try {
        btn.disabled = true;
        btn.textContent = "送信中...";
        await Utils.apiPost("recruitments", [payload]);
        Utils.showToast("募集を作成しました！", "success");
        document.getElementById("recruit-modal")?.close();
        e.target.reset();
        await loadRecruitments();
    } catch (err) {
        console.error(err);
        Utils.showToast("募集の作成に失敗しました: " + err.message, "error");
    } finally {
        btn.disabled = false;
        btn.textContent = "募集を開始する";
    }
});

// 起動！
Utils.domReady(initData);
})();
