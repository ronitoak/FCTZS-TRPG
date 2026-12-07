"use strict";

// 卓登録に必要なシナリオ・GM・参加者を関連付け、旧文字列表現も添えて互換形式で保存する。
(() => {

Utils.domReady(async () => {
    await Utils.initAuthAndHeader('common-nav', '../');
    
    const scenarioSelect = document.getElementById("scenario-select");
    const charGrid = document.getElementById("character-selection-grid");
    const form = document.getElementById("session-form");

    let allCharacters = [];
    const playersById = new Map();
    const selectedCharIds = new Set();
    const extraPlayerIds = [];

    const imageFileInput = document.getElementById("image-file");
    const imagePreviewContainer = document.getElementById("image-preview-container");
    const imagePreview = document.getElementById("image-preview");

    Utils.setupImagePreview(imageFileInput, imagePreview, imagePreviewContainer);

    function playerNameOf(character) {
        if (character?.player_id && playersById.has(character.player_id)) {
            return playersById.get(character.player_id);
        }
        return character?.player || "未設定";
    }

    function characterMatches(character, query) {
        const q = String(query || "").trim().toLowerCase();
        if (!q) return false;
        const name = String(character?.name || "").toLowerCase();
        const playerName = String(playerNameOf(character) || "").toLowerCase();
        return name.includes(q) || playerName.includes(q);
    }

    function renderSelectedCharacters() {
        const wrap = document.getElementById("selected-characters-list");
        if (!wrap) return;
        wrap.innerHTML = [...selectedCharIds].map(id => {
            const character = allCharacters.find(row => String(row.id) === String(id));
            const label = character ? `${character.name}（${playerNameOf(character)}）` : id;
            return `<span class="tag">${Utils.escapeHtml(label)}
                <button type="button" class="btn-remove" data-remove-char="${Utils.escapeHtml(String(id))}">×</button>
            </span>`;
        }).join("");
    }

    function renderExtraPlayers() {
        const wrap = document.getElementById("extra-players-list");
        if (!wrap) return;
        wrap.innerHTML = extraPlayerIds.map((id, index) => {
            const name = playersById.get(id) || id;
            return `<span class="tag">${Utils.escapeHtml(name)}
                <button type="button" class="btn-remove" data-remove-extra="${index}">×</button>
            </span>`;
        }).join("");
    }

    function renderCharSearchResults(query) {
        if (!charGrid) return;
        const q = String(query || "").trim();
        if (!q) {
            charGrid.innerHTML = '<p class="u-muted">名前を入力すると候補が出ます</p>';
            return;
        }
        const rows = allCharacters.filter(character => characterMatches(character, q));
        if (rows.length === 0) {
            charGrid.innerHTML = '<p class="u-muted">該当するキャラクターがありません</p>';
            return;
        }
        charGrid.innerHTML = rows.map(c => {
            const playerName = playerNameOf(c);
            const checked = selectedCharIds.has(String(c.id)) ? "checked" : "";
            return `
            <label class="skill-input-item" style="cursor:pointer; display:flex; gap:10px; align-items:center;">
                <input type="checkbox" name="char_id" value="${c.id}" ${checked}
                       data-player-id="${Utils.escapeHtml(c.player_id || '')}">
                <div>
                    <div style="font-weight:bold;">${Utils.escapeHtml(c.name)}</div>
                    <small style="color:#666;">PL: ${Utils.escapeHtml(playerName)}</small>
                </div>
            </label>
            `;
        }).join("");
    }

    // 1. マスターデータの取得
    try {
        const [scenarios, characters, players] = await Promise.all([
            Utils.apiGet("scenarios"),
            Utils.apiGet("characters"),
            Utils.apiGet("players")
        ]);
        allCharacters = Array.isArray(characters) ? characters : [];

        if (Array.isArray(players)) {
            players.forEach(p => playersById.set(p.player_id, p.player_name));
        }

        const gmSelect = document.getElementById("gm-select");
        const extraPlayerSelect = document.getElementById("extra-player-select");
        
        if (gmSelect) gmSelect.innerHTML = '<option value="">選択してください</option>';
        if (extraPlayerSelect) extraPlayerSelect.innerHTML = '<option value="">-- プレイヤーを選択 --</option>';

        if (Array.isArray(players)) {
            players.forEach(p => {
                if (gmSelect) {
                    const opt = document.createElement("option");
                    opt.value = p.player_id;
                    opt.textContent = p.player_name;
                    gmSelect.appendChild(opt);
                }
                if (extraPlayerSelect) {
                    const opt = document.createElement("option");
                    opt.value = p.player_id;
                    opt.textContent = p.player_name;
                    extraPlayerSelect.appendChild(opt);
                }
            });
        }

        // シナリオ選択肢
        scenarioSelect.innerHTML = '<option value="">選択してください</option>' +
            scenarios.map(s => `<option value="${s.id}">${Utils.escapeHtml(s.title)}</option>`).join('');

        renderCharSearchResults("");
        renderSelectedCharacters();
        renderExtraPlayers();
    } catch (err) {
        console.error(err);
        charGrid.innerHTML = "<p>データの取得に失敗しました</p>";
    }

    document.getElementById("character-search")?.addEventListener("input", (e) => {
        renderCharSearchResults(e.target.value);
    });

    charGrid?.addEventListener("change", (e) => {
        const input = e.target.closest('input[name="char_id"]');
        if (!input) return;
        const id = String(input.value);
        if (input.checked) selectedCharIds.add(id);
        else selectedCharIds.delete(id);
        renderSelectedCharacters();
    });

    document.getElementById("selected-characters-list")?.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-remove-char]");
        if (!btn) return;
        selectedCharIds.delete(String(btn.getAttribute("data-remove-char")));
        renderSelectedCharacters();
        renderCharSearchResults(document.getElementById("character-search")?.value || "");
    });

    document.getElementById("btn-add-extra-player")?.addEventListener("click", () => {
        const select = document.getElementById("extra-player-select");
        const value = select?.value;
        if (!value || extraPlayerIds.includes(value)) return;
        extraPlayerIds.push(value);
        renderExtraPlayers();
        if (select) select.value = "";
    });

    document.getElementById("extra-players-list")?.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-remove-extra]");
        if (!btn) return;
        extraPlayerIds.splice(Number(btn.getAttribute("data-remove-extra")), 1);
        renderExtraPlayers();
    });

    // 2. 送信処理
    form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const submitBtn = form.querySelector("button[type=submit]");

        const charIds = [...selectedCharIds];
        const autoPlayerIds = charIds
            .map(id => allCharacters.find(row => String(row.id) === String(id))?.player_id)
            .filter(id => id && String(id).trim() !== "");

        const allPlayerIds = Array.from(new Set([...autoPlayerIds, ...extraPlayerIds]));

        if (charIds.length === 0 && allPlayerIds.length === 0) {
            Utils.showToast("キャラクターまたはプレイヤーを登録してください", "error");
            return;
        }

        submitBtn.disabled = true;

        let imageUrl = null;
        if (imageFileInput?.files[0]) {
            imageUrl = await Utils.uploadImageAsWebp(imageFileInput.files[0], "run");
        }

        const payload = {
            // IDはDB側のトリガー r-XXX_Y で自動生成されるため不要
            title: form.title.value,
            scenario_id: form.scenario_id.value,
            gm_id: form.gm_id ? form.gm_id.value : null, // 名前変更に影響されないGM識別子を保存する。
            characters: charIds, 
            player_ids: allPlayerIds,
            status: 'planning',
            image_url: imageUrl,
            create_discord_channel: Boolean(form.create_discord_channel?.checked)
        };

        try {
            const result = await Utils.apiPost("runs", payload);
            const row = Array.isArray(result) ? result[0] : result;
            if (row?.discord_channel_error) {
                sessionStorage.setItem("fctzs_discord_channel_error", String(row.discord_channel_error));
            } else if (row?.discord_channel_warning) {
                sessionStorage.setItem("fctzs_discord_channel_warning", String(row.discord_channel_warning));
            }
            Utils.showToast("セッションを登録しました", "success");
            if (row?.id) {
                location.href = `detail.html?id=${encodeURIComponent(row.id)}`;
            } else {
                location.href = "index.html";
            }
        } catch (err) {
            console.error(err);
            Utils.showToast("登録失敗: " + err.message, "error");
            submitBtn.disabled = false;
        }
    });
});
})();
