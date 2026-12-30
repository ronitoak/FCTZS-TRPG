"use strict";

// シナリオ本体に卓履歴・参加者・通過キャラクターを結合し、詳細表示と編集を担う。
(() => {

let currentScenarioId = null;
let currentScenarioImageUrl = null;
let currentScenario = null;
let scenarioDetailAuthDone = false;
let scenarioStaticBound = false;
let scenarioClassificationFormReady = false;

const ScenarioTagsApi = typeof window !== "undefined" ? window.ScenarioTags : null;
const ScenarioFilterApi = typeof window !== "undefined" ? window.ScenarioFilter : null;
const ScenarioClassificationUiApi =
  typeof window !== "undefined" ? window.ScenarioClassificationUi : null;

function ensureScenarioClassificationEditForm() {
  if (scenarioClassificationFormReady || !ScenarioTagsApi || !ScenarioClassificationUiApi) return;
  const mount = document.getElementById("scenario-classification-form-mount");
  const editForm = document.getElementById("edit-scenario-form");
  if (!mount || !editForm) return;
  ScenarioClassificationUiApi.mountClassificationForm(mount, ScenarioTagsApi);
  const systemSelect = editForm.querySelector('[name="system"]');
  ScenarioClassificationUiApi.bindClassificationMmgOnSystemChange(systemSelect, editForm);
  scenarioClassificationFormReady = true;
}

function buildValidatedClassificationPayload(formLike, system) {
  if (!ScenarioTagsApi || !ScenarioClassificationUiApi) return { ok: true, value: {} };
  const raw = ScenarioClassificationUiApi.readClassificationFromFormLike(formLike);
  const payload = ScenarioClassificationUiApi.buildClassificationRequestPayload(raw, system || "");
  const validated = ScenarioTagsApi.validateScenarioClassification({
    system: system || "",
    ...payload
  });
  if (!validated.ok) {
    return validated;
  }
  return { ok: true, value: validated.value };
}

async function refreshScenarioDetail() {
  Utils.closeOpenDialogs();
  await main();
}

async function main() {
  const root = document.getElementById("scenario-detail");
  if (!root) return;

  if (!scenarioDetailAuthDone) {
    await Utils.initAuthAndHeader('common-nav', '../');
    scenarioDetailAuthDone = true;
  }

  const id = Utils.getQueryParam("id");
  if (!id) {
    root.innerHTML = "<p>シナリオIDが指定されていません</p>";
    return;
  }

  try {
    // 卓にはプレイヤーIDだけが残るため、表示名へ解決するマスタも同時取得する。
    const [scenarios, runs, characters, characterIds, playersData] = await Promise.all([
      Utils.apiGet(`scenarios?id=${encodeURIComponent(id)}`),
      Utils.apiGet(`runs?scenario_id=${encodeURIComponent(id)}`),
      Utils.apiGet(`characters?scenario_id=${encodeURIComponent(id)}`).catch(() => []),
      Utils.apiGet(`character_scenarios?scenario_id=${encodeURIComponent(id)}`).catch(() => []),
      Utils.apiGet("players?select=player_id,player_name,user_id,discord_id").catch(() => [])
    ]);

    // 開催記録は当該シナリオの卓IDだけに絞り、全sessionsを載せずに次回予定を計算する。
    const relatedRunIds = (Array.isArray(runs) ? runs : []).map(run => run.id).filter(Boolean);
    const sessions = relatedRunIds.length > 0
      ? await Utils.apiGet(`sessions/detail?run_ids=${encodeURIComponent(relatedRunIds.join(","))}`).catch(() => [])
      : [];

    // 卓ごとの反復検索を避けつつ欠損IDも扱えるよう、名前解決用Mapを作る。
    const playerMapById = new Map();
    const playerMapByName = new Map();
    if (Array.isArray(playersData)) {
        playersData.forEach(p => {
            playerMapById.set(p.player_id, p);
            playerMapByName.set(p.player_name, p);
        });
    }

    const editBtn = `<button id="btn-open-scenario-edit" class="btn-secondary btn-edit-small">編集</button>`;
    // 厳密な型比較(===)による不一致を防ぐため、文字列にキャストして比較
    const scenario = (Array.isArray(scenarios) ? scenarios : []).find(s => String(s.id) === String(id));
    if (!scenario) {
      root.innerHTML = "<p>シナリオが見つかりません</p>";
      return;
    }

    const classificationDetailHtml =
      ScenarioClassificationUiApi && ScenarioFilterApi
        ? ScenarioClassificationUiApi.renderDetailClassificationHtml(
            ScenarioClassificationUiApi.classificationFromScenario(scenario),
            {
              escapeHtml: Utils.escapeHtml,
              filterApi: ScenarioFilterApi,
              listPath: "index.html"
            }
          )
        : "";

    currentScenarioId = scenario.id;
    currentScenario = scenario;
    currentScenarioImageUrl = scenario.image_url || null;

    const coverPath = Utils.getScenarioCoverPath(scenario.id, scenario.image_url);
    const fallback = Utils.DEFAULT_SCENARIO_COVER;

    const relatedRuns = (Array.isArray(runs) ? runs : []).filter(
      r => r?.scenario_id === id
    );

    const planningRuns = relatedRuns.filter(r => r?.status === "planning");
    const activeRuns = relatedRuns.filter(r => r?.status === "active");
    const doneRuns = relatedRuns.filter(r => r?.status === "done");

    const now = new Date();
    const { nextByRunId } = Utils.buildNextAndLastByRunId(sessions, now);

    activeRuns.sort((a, b) => {
      const an = nextByRunId.get(a.id)?._start?.getTime() ?? Infinity;
      const bn = nextByRunId.get(b.id)?._start?.getTime() ?? Infinity;
      return an - bn;
    });
    planningRuns.sort((a, b) => {
      const an = nextByRunId.get(a.id)?._start?.getTime() ?? Infinity;
      const bn = nextByRunId.get(b.id)?._start?.getTime() ?? Infinity;
      return an - bn;
    });
    doneRuns.sort((a, b) => {
      const an = nextByRunId.get(a.id)?._start?.getTime() ?? Infinity;
      const bn = nextByRunId.get(b.id)?._start?.getTime() ?? Infinity;
      return an - bn;
    });

    // ===== 通過キャラクター =====
    const charactersById = new Map(
      (Array.isArray(characters) ? characters : []).map(c => [c.id, c])
    );

    // 一元化により自動生成された character_scenarios から取得
    let passedCharIds = (Array.isArray(characterIds) ? characterIds : [])
      .map(row => row?.character_id)
      .filter(Boolean);

    // 関連テーブルへ未同期の旧データも表示できるよう、終了済み卓から通過者を補完する。
    if (passedCharIds.length === 0) {
        const doneRunCharIds = doneRuns.flatMap(r => Array.isArray(r.characters) ? r.characters : []);
        passedCharIds = [...new Set(doneRunCharIds)];
    }

    const passedCharacters = passedCharIds
      .map(id => charactersById.get(id))
      .filter(Boolean)
      .sort((a, b) => String(a.name ?? a.id).localeCompare(String(b.name ?? b.id), "ja"));

    const passedCharactersHtml = passedCharacters.length
      ? `
        <div class="scenario-detail-characters">
          ${passedCharacters
            .map(c => {
              const name = Utils.escapeHtml(c.name ?? c.id);
              const img = Utils.getCharacterImagePath(c.id, c.image_url);
              const fallbackImg = Utils.DEFAULT_CHARACTER_IMAGE;
              return `
                <a class="character-chip" href="../character/detail.html?id=${encodeURIComponent(c.id)}">
                  <img
                    class="character-chip-icon"
                    src="${img}"
                    onerror="this.onerror=null;this.src='${fallbackImg}';"
                    alt="${name}"
                    loading="lazy">
                  <span class="character-chip-name">${name}</span>
                </a>
              `;
            })
            .join("")}
        </div>
      `
      : `<p class="scenario-detail-muted"><small>通過キャラクターはまだ登録されていません</small></p>`;

    const { session: authSession, player: myPlayer, profile: myProfile } = await Utils.getCurrentUserPlayerContext({
      players: Array.isArray(playersData) ? playersData : [],
      loadProfile: true
    });
    const canReact = !!(authSession && myPlayer);
    let interestState = { interested: false, count: 0 };
    try {
      interestState = await Utils.apiGet("scenario_interests", `scenario_id=${encodeURIComponent(scenario.id)}`) || interestState;
    } catch (err) {
      console.warn("気になる状態の取得に失敗:", err);
    }
    let gmableIds = Array.isArray(myProfile?.gmable_scenario_ids)
      ? myProfile.gmable_scenario_ids.map(String)
      : [];
    let isGmable = gmableIds.includes(String(scenario.id));
    let hasProfileRecord = myProfile != null;

    // カード内でIDを露出させないよう、共通の名前解決Mapを描画処理へ渡す。
    root.innerHTML = `
      <header class="scenario-detail-header">
        <div class="scenario-detail-header-row">
          <h1 class="scenario-detail-title">${Utils.escapeHtml(scenario.title ?? scenario.id)}</h1>
          <div class="scenario-reaction-actions">
            <button type="button" id="btn-scenario-interest" class="btn-scenario-reaction ${interestState.interested ? "is-active" : ""}" ${canReact ? "" : "disabled"} title="${canReact ? "気になるを切り替え" : "ログインが必要です"}">
              <span class="scenario-reaction-label">${interestState.interested ? "気になる解除" : "気になる"}</span>
              <span id="scenario-interest-count" class="scenario-reaction-count">${Number(interestState.count) || 0}</span>
            </button>
            <button type="button" id="btn-scenario-gmable" class="btn-scenario-reaction ${isGmable ? "is-active" : ""}" ${canReact ? "" : "disabled"} title="${canReact ? "GM可能を切り替え" : "ログインが必要です"}">
              ${isGmable ? "GM可能を解除" : "このシナリオをGM可能にする"}
            </button>
          </div>
        </div>
        ${canReact ? "" : `<p class="scenario-detail-muted u-muted"><small>「気になる」「GM可能」の操作には Discord ログインが必要です。</small></p>`}
      </header>

      <section class="scenario-detail-top">
        <div class="scenario-detail-imagewrap">
          <img class="scenario-detail-cover"
            src="${coverPath}"
            onerror="this.onerror=null; this.src='${fallback}';"
            alt="${Utils.escapeHtml(scenario.title ?? scenario.id)}"
            loading="lazy">
          <div class="scenario-play-want-wrap">
            <button type="button" id="btn-scenario-play-want" class="btn-primary btn-scenario-play-want" ${canReact ? "" : "disabled"} title="${canReact ? "参加者募集を作成または参加" : "ログインが必要です"}">遊びたい‼️</button>
          </div>
        </div>

        <div class="scenario-detail-info">
          <h2 class="scenario-detail-h2">シナリオ情報${editBtn}</h2>
          <div class="scenario-info-meta">
            ${scenario.title ? `<div><strong>タイトル:</strong> ${Utils.escapeHtml(scenario.title)}</div>` : ""}
            ${scenario.system ? `<div><strong>システム:</strong> ${Utils.escapeHtml(Utils.systemDisplayName(scenario.system))}</div>` : ""}
            ${scenario.author ? `<div><strong>作者:</strong> ${Utils.escapeHtml(scenario.author)}</div>` : ""}
            ${/^https?:\/\//.test(String(scenario.official_url || "")) ? `<div><strong>公式ページ:</strong> <a href="${Utils.escapeHtml(scenario.official_url)}" target="_blank" rel="noopener">${Utils.escapeHtml(scenario.official_url)}</a></div>` : ""}
            <div><strong>プレイ人数:</strong> ${(scenario.min_players ?? 1) === (scenario.max_players ?? 4) ? `${scenario.min_players ?? 1}人` : `${scenario.min_players ?? 1} 〜 ${scenario.max_players ?? 4}人`}</div>
            <div><strong>プレイ時間:</strong> ${scenario.play_time_minutes ?? 180}分 (約 ${Math.round((scenario.play_time_minutes ?? 180) / 60 * 10) / 10}時間)</div>
          </div>
          ${Utils.getTrendTagsHtml(scenario, { detailed: true })}
          ${classificationDetailHtml}
          <div class="scenario-base-info">
            ${scenario.notes ? `<div><strong>基本情報:</strong><br>${Utils.renderMultilineText(scenario.notes)}</div>` : ""}
          </div>
        </div>
      </section>

      <article class="scenario-detail-panel scenario-detail-intro-card">
        <h2 class="scenario-detail-h2">イントロダクション</h2>
        <p class="scenario-detail-desc">
        ${scenario.description ? `${Utils.renderMultilineText(scenario.description)}` : ""}
        </p>
      </article>

      <section class="scenario-detail-section">
        <h2 class="scenario-detail-h2">通過キャラクター</h2>
        ${passedCharactersHtml}
      </section>

      <section class="scenario-detail-runs">
        <h2 class="scenario-detail-h2">このシナリオのセッション（卓）</h2>

        <div class="scenario-detail-runs-split">
          <section class="scenario-detail-runs-block">
            <h3 class="scenario-detail-h3">進行中セッション</h3>
            ${activeRuns.length
              ? `<div class="scenario-detail-runs-grid">
                  ${activeRuns.map(r => renderRunCard(r, "進行中", "active", nextByRunId, playerMapById, playerMapByName)).join("")}
                </div>`
              : `<p class="scenario-detail-muted"><small>進行中の卓はありません</small></p>`}
          </section>

          <section class="scenario-detail-runs-block">
            <h3 class="scenario-detail-h3">計画中セッション</h3>
            ${planningRuns.length
              ? `<div class="scenario-detail-runs-grid">
                  ${planningRuns.map(r => renderRunCard(r, "計画中", "planning", nextByRunId, playerMapById, playerMapByName)).join("")}
                </div>`
              : `<p class="scenario-detail-muted"><small>計画中の卓はありません</small></p>`}
          </section>

          <section class="scenario-detail-runs-block">
            <h3 class="scenario-detail-h3">終了済セッション</h3>
            ${doneRuns.length
              ? `<div class="scenario-detail-runs-grid">
                  ${doneRuns.map(r => renderRunCard(r, "終了済", "done", nextByRunId, playerMapById, playerMapByName)).join("")}
                </div>`
              : `<p class="scenario-detail-muted"><small>終了済の卓はありません</small></p>`}
          </section>
        </div>
      </section>
    `;

    const interestBtn = document.getElementById("btn-scenario-interest");
    const interestCountEl = document.getElementById("scenario-interest-count");
    const gmableBtn = document.getElementById("btn-scenario-gmable");

    function syncInterestButton(state) {
      if (!interestBtn) return;
      const on = !!state.interested;
      interestBtn.classList.toggle("is-active", on);
      const label = interestBtn.querySelector(".scenario-reaction-label");
      if (label) label.textContent = on ? "気になる解除" : "気になる";
      if (interestCountEl) interestCountEl.textContent = String(Number(state.count) || 0);
    }

    function syncGmableButton(on) {
      if (!gmableBtn) return;
      gmableBtn.classList.toggle("is-active", on);
      gmableBtn.textContent = on ? "GM可能を解除" : "このシナリオをGM可能にする";
    }

    interestBtn?.addEventListener("click", async () => {
      if (!canReact || !myPlayer) {
        Utils.showToast("気になるを登録するには Discord ログインが必要です。", "error");
        return;
      }
      interestBtn.disabled = true;
      try {
        if (interestState.interested) {
          const result = await Utils.apiDelete(
            "scenario_interests",
            `scenario_id=${encodeURIComponent(scenario.id)}`
          );
          interestState = {
            interested: false,
            count: Number(result?.count) || Math.max(0, (Number(interestState.count) || 1) - 1)
          };
        } else {
          const result = await Utils.apiPost("scenario_interests", { scenario_id: scenario.id });
          interestState = {
            interested: true,
            count: Number(result?.count) || (Number(interestState.count) || 0) + 1
          };
          if (result?.notified) {
            Utils.showToast("気になるを登録し、GM可能プレイヤーへ通知しました");
          } else {
            Utils.showToast("気になるを登録しました");
          }
        }
        syncInterestButton(interestState);
      } catch (err) {
        console.error(err);
        Utils.showToast("気になるの更新に失敗しました: " + (err.message || err), "error");
      } finally {
        interestBtn.disabled = false;
      }
    });

    function openScenarioPlayCreateModal() {
      const modal = document.getElementById("scenario-play-create-modal");
      const form = document.getElementById("scenario-play-create-form");
      if (!modal || !form || !scenario) return;
      form.owner_role.value = "PL";
      form.min_count.value = scenario.min_players !== undefined ? scenario.min_players : 1;
      form.target_count.value = scenario.max_players !== undefined ? scenario.max_players : 4;
      const d = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
      const deadlineInput = document.getElementById("scenario-play-deadline");
      if (deadlineInput) {
        deadlineInput.value = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      }
      form.memo.value = "";
      modal.showModal();
    }

    async function handleScenarioPlayWant() {
      if (!canReact || !myPlayer) {
        Utils.showToast("参加者募集には Discord ログインが必要です。", "error");
        return;
      }
      try {
        const openRecruits = await Utils.apiGet(
          "recruitments",
          `scenario_id=eq.${encodeURIComponent(scenario.id)}&status=eq.open&select=id,owner_player_id,owner_role,recruit_role,status&order=created_at.desc`
        );
        const list = Array.isArray(openRecruits) ? openRecruits : [];
        const mine = list.find((r) => String(r.owner_player_id) === String(myPlayer.player_id));
        if (mine?.id) {
          Utils.showToast("進行中の自分の募集へ移動します。", "info");
          location.href = `../recruit/detail.html?id=${encodeURIComponent(mine.id)}`;
          return;
        }
        const others = list.filter((r) => String(r.owner_player_id) !== String(myPlayer.player_id));
        if (others.length) {
          const choiceModal = document.getElementById("scenario-play-choice-modal");
          const actions = document.getElementById("scenario-play-choice-actions");
          if (!choiceModal || !actions) return;
          actions.innerHTML = "";
          others.forEach((rec, idx) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = idx === 0 ? "btn-primary" : "btn-secondary";
            btn.textContent = idx === 0 ? "いちばん新しい募集に応募する" : `募集（${rec.id}）を見る`;
            btn.addEventListener("click", () => {
              location.href = `../recruit/detail.html?id=${encodeURIComponent(rec.id)}`;
            });
            actions.appendChild(btn);
          });
          document.getElementById("btn-scenario-play-create-new")?.addEventListener("click", () => {
            choiceModal.close();
            openScenarioPlayCreateModal();
          }, { once: true });
          choiceModal.showModal();
          return;
        }
        openScenarioPlayCreateModal();
      } catch (err) {
        console.error(err);
        Utils.showToast("募集情報の取得に失敗しました: " + (err.message || err), "error");
      }
    }

    document.getElementById("btn-scenario-play-want")?.addEventListener("click", handleScenarioPlayWant);

    document.getElementById("scenario-play-create-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!myPlayer || !scenario) return;
      const form = e.target;
      const minCount = parseInt(form.min_count.value, 10);
      const targetCount = parseInt(form.target_count.value, 10);
      const deadlineLocal = String(form.deadline.value || "").trim();
      if (!Number.isFinite(minCount) || !Number.isFinite(targetCount) || minCount < 1 || targetCount < minCount) {
        Utils.showToast("PL人数の下限・上限を確認してください", "error");
        return;
      }
      if (!deadlineLocal) {
        Utils.showToast("応募締切を指定してください", "error");
        return;
      }
      const ownerRole = form.owner_role.value;
      const submitBtn = form.querySelector("button[type=submit]");
      if (submitBtn) submitBtn.disabled = true;
      try {
        const payload = [{
          owner_role: ownerRole,
          recruit_role: ownerRole === "GM" ? "PL" : "GM",
          scenario_id: scenario.id,
          min_count: minCount,
          target_count: targetCount,
          selection_mode: form.selection_mode.value || "first_come",
          deadline: new Date(deadlineLocal).toISOString(),
          memo: form.memo.value || null
        }];
        const created = await Utils.apiPost("recruitments", payload);
        const row = Array.isArray(created) ? created[0] : created;
        Utils.showToast("参加者募集を作成しました。", "success");
        document.getElementById("scenario-play-create-modal")?.close();
        if (row?.id) {
          location.href = `../recruit/detail.html?id=${encodeURIComponent(row.id)}`;
        }
      } catch (err) {
        console.error(err);
        Utils.showToast("募集の作成に失敗しました: " + (err.message || err), "error");
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    gmableBtn?.addEventListener("click", async () => {
      if (!canReact || !myPlayer) {
        Utils.showToast("GM可能の登録には Discord ログインが必要です。", "error");
        return;
      }
      gmableBtn.disabled = true;
      try {
        const scenarioKey = String(scenario.id);
        if (isGmable) {
          gmableIds = gmableIds.filter(id => id !== scenarioKey);
        } else {
          gmableIds = [...new Set([...gmableIds, scenarioKey])];
        }
        const payload = { gmable_scenario_ids: gmableIds };
        if (!hasProfileRecord) {
          payload.player_id = myPlayer.player_id;
          await Utils.apiPost("player_profiles", payload);
          hasProfileRecord = true;
        } else {
          await Utils.apiPatch(
            "player_profiles",
            payload,
            `player_id=eq.${encodeURIComponent(myPlayer.player_id)}`
          );
        }
        isGmable = gmableIds.includes(scenarioKey);
        syncGmableButton(isGmable);
        Utils.showToast(isGmable ? "GM可能に登録しました" : "GM可能を解除しました");
      } catch (err) {
        console.error(err);
        Utils.showToast("GM可能の更新に失敗しました: " + (err.message || err), "error");
      } finally {
        gmableBtn.disabled = false;
      }
    });

    if (!scenarioStaticBound) {
      scenarioStaticBound = true;
      document.addEventListener('click', (e) => {
        if (e.target && e.target.id === 'btn-open-scenario-edit') {
          const modal = document.getElementById('edit-scenario-modal');
          const form = document.getElementById('edit-scenario-form');
          const scenario = currentScenario;

          if (!modal || !form || !scenario) return;

          form.title.value = scenario.title || "";
          Utils.fillSystemSelect(form.system, {
            includeEmpty: true,
            emptyLabel: "選択してください",
            selectedValue: scenario.system || "",
            extraValue: scenario.system || ""
          });
          form.author.value = scenario.author || "";
          if (form.official_url) form.official_url.value = scenario.official_url || "";
          form.description.value = scenario.description || "";
          form.notes.value = scenario.notes || "";
          form.min_players.value = scenario.min_players !== undefined ? scenario.min_players : 1;
          form.max_players.value = scenario.max_players !== undefined ? scenario.max_players : 4;
          form.play_time_minutes.value = scenario.play_time_minutes !== undefined ? scenario.play_time_minutes : 180;

          const setRadioValue = (name, val) => {
            const radios = form.querySelectorAll(`input[name="${name}"]`);
            radios.forEach(r => {
              r.checked = (r.value === (val || ""));
            });
          };
          setRadioValue("trend_story_chaos", scenario.trend_story_chaos);
          setRadioValue("trend_avatar_clear", scenario.trend_avatar_clear);
          setRadioValue("trend_harmony_active", scenario.trend_harmony_active);

          ensureScenarioClassificationEditForm();
          if (ScenarioClassificationUiApi) {
            const classification = ScenarioClassificationUiApi.classificationFromScenario(scenario);
            ScenarioClassificationUiApi.fillClassificationForm(form, classification);
            const systemSelect = form.querySelector('[name="system"]');
            ScenarioClassificationUiApi.applyMmgFormConstraints(form, systemSelect?.value || "");
          }

          modal?.showModal();
        }

      });
    }

  } catch (e) {
    console.error(e);
    root.innerHTML = "<p>読み込みに失敗しました</p>";
  }
}

document.getElementById('edit-scenario-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const systemVal = String(fd.get("system") || "");
    const classificationCheck = buildValidatedClassificationPayload(fd, systemVal);
    if (!classificationCheck.ok) {
        const first = classificationCheck.errors[0];
        Utils.showToast(first?.message || "分類タグの入力が不正です", "error");
        return;
    }

    const payload = {
        title: fd.get("title"),
        system: fd.get("system"),
        author: fd.get("author") || null,
        official_url: fd.get("official_url") || null,
        description: fd.get("description") || null,
        notes: fd.get("notes") || null,
        trend_story_chaos: fd.get("trend_story_chaos") || null,
        trend_avatar_clear: fd.get("trend_avatar_clear") || null,
        trend_harmony_active: fd.get("trend_harmony_active") || null,
        min_players: fd.get("min_players") ? parseInt(fd.get("min_players"), 10) : 1,
        max_players: fd.get("max_players") ? parseInt(fd.get("max_players"), 10) : 4,
        play_time_minutes: fd.get("play_time_minutes") ? parseInt(fd.get("play_time_minutes"), 10) : 180,
        ...classificationCheck.value
    };

    const fileInput = e.target.querySelector('input[name="image_file"]');
    if (fileInput?.files[0]) {
        const uploadedUrl = await Utils.uploadImageAsWebp(fileInput.files[0], "scenario", {
            replaceUrl: currentScenarioImageUrl || null
        });
        if (uploadedUrl) {
            payload.image_url = uploadedUrl;
            currentScenarioImageUrl = uploadedUrl;
        }
    }

    if (!currentScenarioId) return;

    try {
        await Utils.apiPatch("scenarios", payload, `id=eq.${currentScenarioId}`);
        Utils.showToast("シナリオ情報を更新しました", "success");
        await refreshScenarioDetail();
    } catch (err) {
        console.error(err);
        Utils.showToast("更新に失敗しました: " + err.message, "error");
    }
});

// 卓の保存値はIDのまま保ち、表示時だけMapで名前へ解決する。
function renderRunCard(r, statusLabel, statusClass, nextByRunId, playerMapById, playerMapByName) {
  const title = Utils.escapeHtml(r.title ?? r.id);

  const { gmName: resolvedGmName, plNames } = Utils.resolveRunParticipants(r, playerMapById, playerMapByName);
  const gm = Utils.escapeHtml(resolvedGmName || "—");
  const players = Utils.escapeHtml(plNames.length > 0 ? plNames.join(" / ") : "—");

  const next = nextByRunId.get(r.id);
  const nextText = next?._start
    ? `${next._start.toLocaleDateString("ja-JP")} ${next._start.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })}`
    : null;

  return `
    <a href="../sessions/detail.html?id=${encodeURIComponent(r.id)}" class="scenario-detail-run-card-link">
      <article class="scenario-detail-run-card ${statusClass}">
        <div class="run-card-header">
          <h3 class="run-card-title">${title}</h3>
          <span class="run-status-badge">${statusLabel}</span>
        </div>
        <div class="run-card-body">
          <div class="run-meta-item"><strong>GM:</strong> ${gm}</div>
          <div class="run-meta-item"><strong>PL:</strong> ${players}</div>
          ${nextText ? `<div class="run-meta-item next"><strong>次回:</strong> ${Utils.escapeHtml(nextText)}</div>` : ""}
        </div>
        <div class="run-card-footer-info">
          <span>詳細を見る →</span>
        </div>
      </article>
    </a>
  `;
}

Utils.domReady(() => {
  ensureScenarioClassificationEditForm();
  main();
});
})();