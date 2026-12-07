"use strict";

/**
 * キャラクターの汎用ステータス／パラメータ構造 (Issue #6)
 *
 * データ構造:
 *   ステータス: { label, value, max }   例 { label: "HP", value: 12, max: 12 }
 *   パラメータ: { label, value }        例 { label: "STR", value: 60 }
 * どちらのリストも項目数・ラベルを自由に編集できる。HP 等の名前はコードに固定しない。
 *
 * 保存先は新テーブル character_status_params (docs/sql/character_status_params.sql)。
 * 1行 = 1項目で kind ("status" | "param") で振り分ける。
 *
 * 移行方式 (段階移行):
 *   - 新テーブルに行があるキャラは、その行が正。
 *   - 行が無いキャラは、旧データ (character_attributes / characters.ability_* 列) から
 *     listsFromCharacter() で換算したリストを下書きとして表示する。
 *     HP/MP/SAN の計算式は character_detail.js の generateCcfoliaData() と同一にし、
 *     既存のココフォリア出力・詳細表示と同等の値になることを保証する。
 *   - 編集画面で保存した時点で新テーブルへ書かれ、移行が完了する。
 *   - 旧データは一切変更しない (後方互換)。
 *
 * このファイルは純粋ロジック (Node でもテスト可能) と、ブラウザ配線
 * (詳細画面へのパネル追加・編集ダイアログ、新規作成画面の入力欄) を同居させる。
 * 既存画面の描画には手を入れず、新しいパネルを加算表示するだけなので、
 * 本モジュールが読み込まれない/失敗しても既存表示は壊れない。
 */
(function (global) {
  const STATUS = "status";
  const PARAM = "param";
  const ENDPOINT = "character_status_params";
  const PENDING_KEY = "fctzs_pending_status_params";

  // ---------- 純粋ロジック ----------

  function toIntOrNull(v) {
    if (v === null || v === undefined || String(v).trim() === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? Math.trunc(n) : null;
  }

  function toIntOrZero(v) {
    const n = toIntOrNull(v);
    return n == null ? 0 : n;
  }

  /** DB行 (character_status_params) を { statuses, params } へ正規化する。 */
  function normalizeRows(rows) {
    const statuses = [];
    const params = [];
    const sorted = (Array.isArray(rows) ? rows.slice() : [])
      .sort((a, b) => (Number(a?.sort_order ?? 0) - Number(b?.sort_order ?? 0)));
    for (const r of sorted) {
      const label = String(r?.label ?? "").trim();
      if (!label) continue;
      if (r?.kind === STATUS) {
        statuses.push({ label, value: toIntOrZero(r?.value), max: toIntOrNull(r?.max_value) });
      } else if (r?.kind === PARAM) {
        params.push({ label, value: toIntOrZero(r?.value) });
      }
    }
    return { statuses, params };
  }

  /** { statuses, params } を DB行の配列へ変換する (空ラベルは捨てる)。 */
  function rowsFromLists(characterId, lists) {
    const rows = [];
    const push = (kind, item, i) => {
      const label = String(item?.label ?? "").trim();
      if (!label) return;
      rows.push({
        character_id: characterId,
        kind,
        label,
        value: toIntOrZero(item?.value),
        max_value: kind === STATUS ? toIntOrNull(item?.max) : null,
        sort_order: i
      });
    };
    (lists?.statuses || []).forEach((s, i) => push(STATUS, s, i));
    (lists?.params || []).forEach((p, i) => push(PARAM, p, i));
    return rows;
  }

  // character_detail.js の CoC7 計算と同一。
  function calcCoc7Bld(sum) {
    if (sum >= 2 && sum <= 64) return -2;
    if (sum >= 65 && sum <= 84) return -1;
    if (sum >= 85 && sum <= 124) return 0;
    if (sum >= 125 && sum <= 164) return 1;
    if (sum >= 165 && sum <= 204) return 2;
    if (sum >= 205 && sum <= 284) return 3;
    if (sum >= 285 && sum <= 364) return 4;
    return 0;
  }

  function calcCoc7Mov(str, dex, siz) {
    if (str > siz && dex > siz) return 10;
    if (str >= siz || dex >= siz) return 9;
    return 8;
  }

  const COC_ABILITY_KEYS = ["STR", "CON", "POW", "DEX", "APP", "SIZ", "INT", "EDU"];

  /**
   * 旧データから汎用リストを換算する (移行変換)。
   * input.abilities: キー→数値 のマップ。CoC は STR/CON/...、エモクロア系は
   * 身体/精神/知力/... の日本語ラベルキーを使う (character_detail.js の計算と同一)。
   * input.genericParams: [{ label, value }] その他システム向けの素のパラメータ列。
   */
  function deriveLegacyLists(input) {
    const system = String(input?.system || "");
    const ab = input?.abilities || {};
    const get = (k) => toIntOrZero(ab[k]);

    if (system === "CoC6" || system === "クトゥルフ神話TRPG(6版)") {
      const hp = Math.ceil((get("CON") + get("SIZ")) / 2);
      const mp = get("POW");
      const san = get("POW") * 5;
      return {
        statuses: [
          { label: "HP", value: hp, max: hp },
          { label: "MP", value: mp, max: mp },
          { label: "SAN", value: san, max: san }
        ],
        params: COC_ABILITY_KEYS.map(k => ({ label: k, value: get(k) }))
      };
    }

    if (system === "CoC7" || system === "新クトゥルフ神話TRPG(7版)") {
      const hp = Math.floor((get("CON") + get("SIZ")) / 10);
      const mp = Math.floor(get("POW") / 5);
      const san = get("POW");
      const statuses = [
        { label: "HP", value: hp, max: hp },
        { label: "MP", value: mp, max: mp },
        { label: "SAN", value: san, max: san }
      ];
      const luck = toIntOrNull(ab.LUCK);
      if (luck != null) statuses.push({ label: "幸運", value: luck, max: luck });
      const sum = get("STR") + get("SIZ");
      return {
        statuses,
        params: [
          ...COC_ABILITY_KEYS.map(k => ({ label: k, value: get(k) })),
          { label: "BLD", value: calcCoc7Bld(sum) },
          { label: "MOV", value: calcCoc7Mov(get("STR"), get("DEX"), get("SIZ")) }
        ]
      };
    }

    if (system === "エモクロアTRPG" || system === "ガイアケアTRPG") {
      const isGaia = system === "ガイアケアTRPG";
      const hp = get("身体") + 10;
      const mp = get("精神") + get("知力");
      const paramKeys = isGaia
        ? ["身体", "器用", "精神", "五感", "知力", "魅力", "社会", "真価"]
        : ["身体", "器用", "精神", "五感", "知力", "魅力", "社会", "運勢"];
      return {
        statuses: [
          { label: "HP", value: hp, max: hp },
          { label: "MP", value: mp, max: mp },
          { label: "共鳴", value: 1, max: 9 }
        ],
        params: paramKeys.map(k => ({ label: k, value: get(k) }))
      };
    }

    return {
      statuses: [],
      params: (Array.isArray(input?.genericParams) ? input.genericParams : [])
        .map(p => ({ label: String(p?.label ?? "").trim(), value: toIntOrZero(p?.value) }))
        .filter(p => p.label)
    };
  }

  /**
   * キャラ本体 + 属性行 + システム属性マスタから移行用リストを作る。
   * character: characters テーブルの行 (ability_str 等の旧列を含む)
   * attrRows: character_attributes の行 [{ key, value_int, value_emotion }]
   * systemAttrDefs: system_attributes の行 [{ key, label, kind, sort_order }]
   */
  function listsFromCharacter(input) {
    const character = input?.character || {};
    const attrRows = Array.isArray(input?.attrRows) ? input.attrRows : [];
    const defs = (Array.isArray(input?.systemAttrDefs) ? input.systemAttrDefs : [])
      .slice()
      .sort((a, b) => (Number(a?.sort_order ?? 0) - Number(b?.sort_order ?? 0)));

    const byKey = new Map();
    for (const r of attrRows) {
      if (!r?.key) continue;
      byKey.set(String(r.key), r?.value_int ?? null);
    }
    const lookup = (...keys) => {
      for (const k of keys) {
        if (byKey.has(k)) return byKey.get(k);
      }
      return null;
    };

    const abilities = {};
    for (const k of COC_ABILITY_KEYS) {
      const legacy = character[`ability_${k.toLowerCase()}`];
      abilities[k] = toIntOrNull(legacy) ?? lookup(k, k.toLowerCase());
    }
    abilities.LUCK = lookup("LUCK", "luck", "幸運");

    // 日本語ラベル (エモクロア系) はマスタの key↔label 対応から解決する。
    for (const d of defs) {
      if (!d?.label || !d?.key) continue;
      const v = lookup(String(d.key));
      if (v != null && abilities[d.label] == null) abilities[d.label] = v;
    }
    // マスタが無い場合の保険: 属性キーがそのまま日本語ラベルの行も拾う。
    for (const [k, v] of byKey.entries()) {
      if (abilities[k] == null && v != null) abilities[k] = v;
    }

    const genericParams = defs
      .filter(d => d?.kind === "int" && d?.label)
      .map(d => ({ label: d.label, value: toIntOrZero(lookup(String(d.key))) }));

    return deriveLegacyLists({
      system: character.system,
      abilities,
      genericParams
    });
  }

  const api = {
    STATUS,
    PARAM,
    ENDPOINT,
    toIntOrNull,
    normalizeRows,
    rowsFromLists,
    deriveLegacyLists,
    listsFromCharacter,
    calcCoc7Bld,
    calcCoc7Mov
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.CharacterStatusParams = api;

  // ---------- ブラウザ配線 (詳細画面 / 新規作成画面) ----------
  if (typeof document === "undefined" || !global.Utils) return;
  const Utils = global.Utils;
  const esc = (v) => Utils.escapeHtml(String(v ?? ""));

  async function fetchStoredLists(characterId) {
    try {
      const rows = await Utils.apiGet(
        `${ENDPOINT}?character_id=${encodeURIComponent(characterId)}`
      );
      const lists = normalizeRows(rows);
      return (lists.statuses.length || lists.params.length) ? lists : null;
    } catch (err) {
      // テーブル未作成 / Worker 未対応の間は null (未移行扱い) に倒す。
      console.warn("character_status_params の取得に失敗しました", err);
      return null;
    }
  }

  async function saveLists(characterId, lists) {
    const rows = rowsFromLists(characterId, lists);
    await Utils.apiDelete(ENDPOINT, `character_id=eq.${encodeURIComponent(characterId)}`);
    if (rows.length > 0) {
      await Utils.apiPost(ENDPOINT, rows);
    }
    return rows;
  }

  function chipsHtml(items, isStatus) {
    if (!items.length) return `<p class="character-detail-muted">未登録</p>`;
    const chips = items.map(it => {
      const val = isStatus && it.max != null ? `${it.value} / ${it.max}` : String(it.value);
      return `<span class="character-detail-chip"><span class="character-detail-chip-key">${esc(it.label)}</span><span class="character-detail-chip-val">${esc(val)}</span></span>`;
    }).join("");
    return `<div class="character-detail-chips">${chips}</div>`;
  }

  function buildEditorRow(kind, item) {
    const row = document.createElement("div");
    row.className = "status-param-edit-row";
    row.dataset.kind = kind;
    row.style = "display:flex; gap:8px; margin-bottom:8px; align-items:center;";
    const maxInput = kind === STATUS
      ? `<input type="number" name="sp_max" class="form-control" placeholder="最大値" value="${item?.max ?? ""}" style="flex:1;">`
      : "";
    row.innerHTML = `
      <input type="text" name="sp_label" class="form-control" placeholder="ラベル" value="${esc(item?.label ?? "")}" style="flex:2;">
      <input type="number" name="sp_value" class="form-control" placeholder="値" value="${item?.value ?? ""}" style="flex:1;">
      ${maxInput}
      <button type="button" class="btn-delete-sp-row" style="background:none; border:none; color:var(--danger-color); cursor:pointer; font-size:1.2rem;">×</button>
    `;
    row.querySelector(".btn-delete-sp-row").addEventListener("click", () => row.remove());
    return row;
  }

  function collectEditorRows(container, kind) {
    if (!container) return [];
    return Array.from(container.querySelectorAll(`.status-param-edit-row[data-kind="${kind}"]`))
      .map(row => {
        const item = {
          label: row.querySelector('[name="sp_label"]')?.value ?? "",
          value: row.querySelector('[name="sp_value"]')?.value ?? ""
        };
        if (kind === STATUS) {
          const maxRaw = row.querySelector('[name="sp_max"]')?.value ?? "";
          item.max = maxRaw === "" ? null : maxRaw;
        }
        return item;
      })
      .filter(it => String(it.label).trim() !== "");
  }

  function openEditorDialog(characterId, lists) {
    let dialog = document.getElementById("edit-status-params-modal");
    if (!dialog) {
      dialog = document.createElement("dialog");
      dialog.id = "edit-status-params-modal";
      dialog.className = "modal";
      dialog.innerHTML = `
        <div class="modal-content" style="max-width: 560px;">
          <h3>ステータス／パラメータの編集</h3>
          <form id="edit-status-params-form">
            <h4 style="margin: 12px 0 6px;">ステータス (ラベル / 現在値 / 最大値)</h4>
            <div id="edit-statuses-container"></div>
            <button type="button" id="btn-add-status-row" class="btn-secondary" style="width:100%;">+ ステータスを追加</button>
            <h4 style="margin: 16px 0 6px;">パラメータ (ラベル / 値)</h4>
            <div id="edit-params2-container"></div>
            <button type="button" id="btn-add-param-row" class="btn-secondary" style="width:100%;">+ パラメータを追加</button>
            <div class="modal-actions" style="margin-top: 20px;">
              <button type="submit" class="btn-primary">保存</button>
              <button type="button" id="btn-close-status-params-edit" class="btn-secondary">キャンセル</button>
            </div>
          </form>
        </div>`;
      document.body.appendChild(dialog);
      dialog.querySelector("#btn-close-status-params-edit")
        .addEventListener("click", () => dialog.close());
      dialog.querySelector("#btn-add-status-row")
        .addEventListener("click", () => {
          dialog.querySelector("#edit-statuses-container")
            .appendChild(buildEditorRow(STATUS, null));
        });
      dialog.querySelector("#btn-add-param-row")
        .addEventListener("click", () => {
          dialog.querySelector("#edit-params2-container")
            .appendChild(buildEditorRow(PARAM, null));
        });
      dialog.querySelector("#edit-status-params-form")
        .addEventListener("submit", async (e) => {
          e.preventDefault();
          const next = {
            statuses: collectEditorRows(dialog.querySelector("#edit-statuses-container"), STATUS),
            params: collectEditorRows(dialog.querySelector("#edit-params2-container"), PARAM)
          };
          try {
            await saveLists(characterId, next);
            Utils.showToast("ステータス／パラメータを保存しました", "success");
            dialog.close();
            location.reload();
          } catch (err) {
            console.error(err);
            Utils.showToast(
              "保存に失敗しました: " + err.message
              + " (character_status_params テーブル / Worker 対応が未適用の可能性があります)",
              "error"
            );
          }
        });
    }
    const sContainer = dialog.querySelector("#edit-statuses-container");
    const pContainer = dialog.querySelector("#edit-params2-container");
    sContainer.innerHTML = "";
    pContainer.innerHTML = "";
    (lists.statuses || []).forEach(s => sContainer.appendChild(buildEditorRow(STATUS, s)));
    (lists.params || []).forEach(p => pContainer.appendChild(buildEditorRow(PARAM, p)));
    dialog.showModal();
  }

  // ----- 詳細画面: パネルを加算表示する (既存描画には触れない) -----
  async function initDetailPage() {
    const root = document.getElementById("character-detail");
    if (!root) return;
    const id = Utils.getQueryParam("id");
    if (!id) return;

    // 既存の詳細描画が終わるまで待つ (最大15秒)。
    const deadline = Date.now() + 15000;
    while (!root.querySelector(".character-detail-bottom") && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 300));
    }
    if (document.getElementById("character-status-params-section")) return;

    let lists = await fetchStoredLists(id);
    let stored = !!lists;

    // 新規作成画面からの引き継ぎがあれば、まず保存を試みる。
    if (!stored) {
      try {
        const pendingRaw = sessionStorage.getItem(PENDING_KEY);
        if (pendingRaw) {
          sessionStorage.removeItem(PENDING_KEY);
          const pending = JSON.parse(pendingRaw);
          if (pending && (pending.statuses?.length || pending.params?.length)) {
            try {
              await saveLists(id, pending);
              lists = pending;
              stored = true;
            } catch (err) {
              console.warn("作成時ステータス／パラメータの保存に失敗しました", err);
              lists = pending;
            }
          }
        }
      } catch (err) {
        console.warn("引き継ぎデータの処理に失敗しました", err);
      }
    }

    if (!lists) {
      // 未移行キャラ: 旧データから換算した下書きを表示する。
      try {
        const [characters, attrRows, ] = await Promise.all([
          Utils.apiGet(`characters?id=${encodeURIComponent(id)}`),
          Utils.apiGet(`character_attributes?character_id=${encodeURIComponent(id)}`).catch(() => [])
        ]);
        const c = (Array.isArray(characters) ? characters : []).find(ch => ch?.id === id);
        if (!c) return;
        const defs = await Utils.apiGet(
          `system_attributes?system=${encodeURIComponent(c.system ?? "")}`
        ).catch(() => []);
        lists = listsFromCharacter({
          character: c,
          attrRows: Array.isArray(attrRows) ? attrRows : [],
          systemAttrDefs: Array.isArray(defs) ? defs : []
        });
      } catch (err) {
        console.error(err);
        return;
      }
    }

    const section = document.createElement("section");
    section.id = "character-status-params-section";
    section.innerHTML = `
      <div class="character-detail-panels">
        <div class="character-detail-tripanel">
          <article class="character-detail-panel">
            <h2 class="character-detail-h2">ステータス
              <button id="btn-open-status-params-edit" class="btn-secondary" style="padding: 2px 8px; font-size: 0.8rem; margin-left: 10px;">編集</button>
            </h2>
            ${chipsHtml(lists.statuses, true)}
          </article>
          <article class="character-detail-panel">
            <h2 class="character-detail-h2">パラメータ</h2>
            ${chipsHtml(lists.params, false)}
          </article>
        </div>
        ${stored ? "" : `<p class="character-detail-muted">※ 未移行のため旧データから換算した値を表示しています。「編集」から保存すると新しい汎用構造へ移行します。</p>`}
      </div>`;
    const bottom = root.querySelector(".character-detail-bottom");
    if (bottom) bottom.after(section);
    else root.appendChild(section);

    section.querySelector("#btn-open-status-params-edit")
      ?.addEventListener("click", () => openEditorDialog(id, lists));
  }

  // ----- 新規作成画面: 入力欄を加算し、送信時に sessionStorage へ退避する -----
  function initCreatePage() {
    const form = document.getElementById("character-form");
    const dynamicContainer = document.getElementById("dynamic-fields-container");
    const systemSelect = document.getElementById("system-select");
    if (!form || !dynamicContainer || !systemSelect) return;
    if (document.getElementById("status-params-fieldset")) return;

    const fieldset = document.createElement("fieldset");
    fieldset.className = "form-section";
    fieldset.id = "status-params-fieldset";
    fieldset.innerHTML = `
      <legend>ステータス／パラメータ (任意・自由に追加できます)</legend>
      <h4 style="margin: 8px 0 6px;">ステータス (ラベル / 現在値 / 最大値)</h4>
      <div id="create-statuses-container"></div>
      <button type="button" id="btn-add-create-status" class="btn-secondary">+ ステータスを追加</button>
      <h4 style="margin: 16px 0 6px;">パラメータ (ラベル / 値)</h4>
      <div id="create-params-container"></div>
      <button type="button" id="btn-add-create-param" class="btn-secondary">+ パラメータを追加</button>
      <p class="u-muted" style="margin-top: 8px; font-size: 0.85rem;">作成後に開く詳細画面で自動的に保存されます。空欄の項目は保存されません。</p>`;
    dynamicContainer.after(fieldset);

    const sContainer = fieldset.querySelector("#create-statuses-container");
    const pContainer = fieldset.querySelector("#create-params-container");
    fieldset.querySelector("#btn-add-create-status")
      .addEventListener("click", () => sContainer.appendChild(buildEditorRow(STATUS, null)));
    fieldset.querySelector("#btn-add-create-param")
      .addEventListener("click", () => pContainer.appendChild(buildEditorRow(PARAM, null)));

    // システム選択後、能力値入力欄のラベルからパラメータ行を初期生成する。
    let prefillTimer = null;
    systemSelect.addEventListener("change", () => {
      if (prefillTimer) clearTimeout(prefillTimer);
      prefillTimer = setTimeout(() => {
        sContainer.innerHTML = "";
        pContainer.innerHTML = "";
        const system = systemSelect.value;
        const defaultStatuses = (system === "CoC6" || system === "CoC7")
          ? ["HP", "MP", "SAN"]
          : (system === "エモクロアTRPG" || system === "ガイアケアTRPG")
            ? ["HP", "MP", "共鳴"]
            : [];
        defaultStatuses.forEach(label =>
          sContainer.appendChild(buildEditorRow(STATUS, { label, value: "", max: "" })));
        dynamicContainer.querySelectorAll('[name^="attr_"]').forEach(el => {
          const label = el.closest(".attr-input-item")?.querySelector("label")?.textContent?.trim();
          if (label) pContainer.appendChild(buildEditorRow(PARAM, { label, value: "" }));
        });
      }, 900);
    });

    // character_create.js の送信処理には触れず、値を退避だけする。
    // 作成成功後は詳細画面へ遷移するので、そちらで保存する (initDetailPage)。
    form.addEventListener("submit", () => {
      const lists = {
        statuses: collectEditorRows(sContainer, STATUS),
        params: collectEditorRows(pContainer, PARAM)
      };
      try {
        if (lists.statuses.length || lists.params.length) {
          sessionStorage.setItem(PENDING_KEY, JSON.stringify(lists));
        } else {
          sessionStorage.removeItem(PENDING_KEY);
        }
      } catch (err) {
        console.warn("ステータス／パラメータの引き継ぎに失敗しました", err);
      }
    });
  }

  Utils.domReady(() => {
    initDetailPage().catch(err => console.error(err));
    initCreatePage();
  });
})(typeof window !== "undefined" ? window : globalThis);
