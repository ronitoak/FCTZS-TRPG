"use strict";

/**
 * キャラクターの汎用ステータス／パラメータ構造（Issue #6）
 *
 * データ構造:
 *   ステータス: { label, value, max }  例 { label: "HP", value: 12, max: 12 }
 *   パラメータ: { label, value }       例 { label: "STR", value: 60 }
 * どちらのリストも項目数・ラベルを自由に編集できる。HP 等の名前はコードに必須依存しない。
 *
 * 保存先: character_status_params（docs/sql/character_status_params-2026-12.sql.md）
 *
 * 計算タイミング（2026-12-07 決定）:
 *   - 登録時（および既存キャラの遅延移行時）にシステム別レジストリで計算して保存する
 *   - 保存行が以後の正。手動編集した値を再計算で勝手に上書きしない
 *   - パラメータ／神話技能編集時、派生ステータスの最大値を再計算する
 *     （preserve_deficit: 符号付き減った量を維持／keep: 現在値は触らない。いずれもクランプしない）
 *
 * CoC SAN（FTD-16）:
 *   - max = 99 − 《クトゥルフ神話》技能（skill_key / name）。欠落は 0、結果は 0〜99 に丸める
 *   - 現在値の初期シードは従来どおり POW×5（6版）／POW（7版）で、max を超えないよう切り詰め
 *   - POW から max を捏造しない
 *
 * 既存能力編集との共存:
 *   - character_attributes は技能・感情・旧フォールバック用に残す
 *   - ステータス／パラメータの正本は本テーブル
 *   - パラメータ保存時、既知の能力キーは character_attributes へも同期して旧経路を壊さない
 */
(function (global) {
  const STATUS = "status";
  const PARAM = "param";
  const ENDPOINT = "character_status_params";
  const COC_ABILITY_KEYS = Object.freeze(["STR", "CON", "POW", "DEX", "APP", "SIZ", "INT", "EDU"]);
  /** system_skill_bases.skill_key / character_skills.name と一致するキー */
  const CTHULHU_MYTHOS_SKILL_KEY = "クトゥルフ神話";
  /** 能力マップへ技能値を載せる内部キー（表示ラベルには使わない） */
  const MYTHOS_ABILITY_KEY = "__cthulhuMythos";

  function toIntOrNull(v) {
    if (v === null || v === undefined || String(v).trim() === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? Math.trunc(n) : null;
  }

  function toIntOrZero(v) {
    const n = toIntOrNull(v);
    return n == null ? 0 : n;
  }

  function normalizeSystem(system) {
    const s = String(system || "");
    if (s === "CoC6" || s === "クトゥルフ神話TRPG(6版)") return "CoC6";
    if (s === "CoC7" || s === "新クトゥルフ神話TRPG(7版)") return "CoC7";
    if (s === "エモクロアTRPG") return "エモクロアTRPG";
    if (s === "ガイアケアTRPG") return "ガイアケアTRPG";
    return s;
  }

  function paramMap(params) {
    const map = Object.create(null);
    for (const p of Array.isArray(params) ? params : []) {
      const label = String(p?.label ?? "").trim();
      if (!label) continue;
      map[label] = toIntOrZero(p?.value);
    }
    return map;
  }

  /**
   * 《クトゥルフ神話》技能値を skills 行から取る。無ければ 0。
   * character_skill_list（display_value）／character_skills（value）／bases（skill_key）を許容。
   */
  function resolveCthulhuMythosSkillValue(skills) {
    const rows = Array.isArray(skills) ? skills : [];
    for (const s of rows) {
      const key = String(s?.skill_key ?? "").trim();
      const name = String(s?.name ?? "").trim();
      if (key !== CTHULHU_MYTHOS_SKILL_KEY && name !== CTHULHU_MYTHOS_SKILL_KEY) continue;
      if (s.display_value != null && String(s.display_value).trim() !== "") {
        return toIntOrZero(s.display_value);
      }
      if (s.value != null && String(s.value).trim() !== "") {
        return toIntOrZero(s.value);
      }
      if (s.override_value != null && String(s.override_value).trim() !== "") {
        return toIntOrZero(s.override_value);
      }
      return 0;
    }
    return 0;
  }

  /** SAN 最大値 = 99 − クトゥルフ神話。結果は 0〜99。 */
  function calcCocSanMax(mythosSkillValue) {
    return Math.max(0, Math.min(99, 99 - toIntOrZero(mythosSkillValue)));
  }

  function withMythosAbility(abilities, skills) {
    const ab = { ...(abilities || {}) };
    ab[MYTHOS_ABILITY_KEY] = resolveCthulhuMythosSkillValue(skills);
    return ab;
  }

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

  /**
   * システム別シード／再計算レジストリ。
   * statusDefs[].recalcValue:
   *   - "preserve_deficit": 符号付き減った量（oldMax − value）を維持して新 max から現在値を求める。
   *     最大値超過・負値を許容し、0〜max へのクランプはしない。
   *   - "keep": 現在値には一切触れず、max のみ差し替える（超過・負値もそのまま）。
   */
  const SYSTEM_REGISTRY = Object.freeze({
    CoC6: Object.freeze({
      paramLabels: COC_ABILITY_KEYS,
      statusDefs: Object.freeze([
        {
          label: "HP",
          maxFrom: (p) => Math.ceil((toIntOrZero(p.CON) + toIntOrZero(p.SIZ)) / 2),
          seedValueFromMax: true,
          recalcValue: "preserve_deficit"
        },
        {
          label: "MP",
          maxFrom: (p) => toIntOrZero(p.POW),
          seedValueFromMax: true,
          recalcValue: "preserve_deficit"
        },
        {
          label: "SAN",
          // max は神話技能依存。現在値シードは従来の POW×5 を max で切り詰め。
          maxFrom: (p) => calcCocSanMax(p[MYTHOS_ABILITY_KEY]),
          seedValue: (p) => Math.min(toIntOrZero(p.POW) * 5, calcCocSanMax(p[MYTHOS_ABILITY_KEY])),
          seedValueFromMax: false,
          recalcValue: "keep"
        }
      ]),
      extraParamsFrom: null
    }),
    CoC7: Object.freeze({
      paramLabels: COC_ABILITY_KEYS,
      statusDefs: Object.freeze([
        {
          label: "HP",
          maxFrom: (p) => Math.floor((toIntOrZero(p.CON) + toIntOrZero(p.SIZ)) / 10),
          seedValueFromMax: true,
          recalcValue: "preserve_deficit"
        },
        {
          label: "MP",
          maxFrom: (p) => Math.floor(toIntOrZero(p.POW) / 5),
          seedValueFromMax: true,
          recalcValue: "preserve_deficit"
        },
        {
          label: "SAN",
          // max は神話技能依存。現在値シードは従来の POW を max で切り詰め。
          maxFrom: (p) => calcCocSanMax(p[MYTHOS_ABILITY_KEY]),
          seedValue: (p) => Math.min(toIntOrZero(p.POW), calcCocSanMax(p[MYTHOS_ABILITY_KEY])),
          seedValueFromMax: false,
          recalcValue: "keep"
        },
        {
          label: "幸運",
          // 幸運は能力に依存しない固定シード。再計算では触らない。
          maxFrom: (p) => (p.LUCK == null && p["幸運"] == null)
            ? null
            : toIntOrZero(p.LUCK != null ? p.LUCK : p["幸運"]),
          seedValueFromMax: true,
          recalcValue: "keep",
          optional: true
        }
      ]),
      extraParamsFrom: (p) => {
        const sum = toIntOrZero(p.STR) + toIntOrZero(p.SIZ);
        return [
          { label: "BLD", value: calcCoc7Bld(sum) },
          { label: "MOV", value: calcCoc7Mov(toIntOrZero(p.STR), toIntOrZero(p.DEX), toIntOrZero(p.SIZ)) }
        ];
      }
    }),
    エモクロアTRPG: Object.freeze({
      paramLabels: Object.freeze(["身体", "器用", "精神", "五感", "知力", "魅力", "社会", "運勢"]),
      statusDefs: Object.freeze([
        {
          label: "HP",
          maxFrom: (p) => toIntOrZero(p["身体"]) + 10,
          seedValueFromMax: true,
          recalcValue: "preserve_deficit"
        },
        {
          label: "MP",
          maxFrom: (p) => toIntOrZero(p["精神"]) + toIntOrZero(p["知力"]),
          seedValueFromMax: true,
          recalcValue: "preserve_deficit"
        },
        {
          label: "共鳴",
          maxFrom: () => 9,
          seedValue: () => 1,
          seedValueFromMax: false,
          recalcValue: "keep"
        }
      ]),
      extraParamsFrom: null
    }),
    ガイアケアTRPG: Object.freeze({
      paramLabels: Object.freeze(["身体", "器用", "精神", "五感", "知力", "魅力", "社会", "真価"]),
      statusDefs: Object.freeze([
        {
          label: "HP",
          maxFrom: (p) => toIntOrZero(p["身体"]) + 10,
          seedValueFromMax: true,
          recalcValue: "preserve_deficit"
        },
        {
          label: "MP",
          maxFrom: (p) => toIntOrZero(p["精神"]) + toIntOrZero(p["知力"]),
          seedValueFromMax: true,
          recalcValue: "preserve_deficit"
        },
        {
          label: "共鳴",
          maxFrom: () => 9,
          seedValue: () => 1,
          seedValueFromMax: false,
          recalcValue: "keep"
        }
      ]),
      extraParamsFrom: null
    })
  });

  function getRegistry(system) {
    return SYSTEM_REGISTRY[normalizeSystem(system)] || null;
  }

  /** DB行 → { statuses, params } */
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

  /** { statuses, params } → DB行配列 */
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

  function seedStatusesFromDefs(statusDefs, abilities) {
    const statuses = [];
    for (const def of statusDefs || []) {
      const max = def.maxFrom(abilities);
      if (max == null && def.optional) continue;
      const safeMax = max == null ? 0 : max;
      const value = def.seedValueFromMax
        ? safeMax
        : (typeof def.seedValue === "function" ? toIntOrZero(def.seedValue(abilities)) : safeMax);
      statuses.push({ label: def.label, value, max: safeMax });
    }
    return statuses;
  }

  /**
   * 旧データ／登録時能力値から汎用リストをシードする。
   * input.abilities: キー→数値（CoC は STR…、エモクロアは日本語ラベル）
   * input.genericParams: レジストリ無しシステム向け [{ label, value }]
   * input.skills: SAN max 用の技能行（クトゥルフ神話）
   */
  function deriveLegacyLists(input) {
    const system = normalizeSystem(input?.system);
    const ab = withMythosAbility(input?.abilities || {}, input?.skills);
    const registry = getRegistry(system);

    if (!registry) {
      return {
        statuses: [],
        params: (Array.isArray(input?.genericParams) ? input.genericParams : [])
          .map((p) => ({ label: String(p?.label ?? "").trim(), value: toIntOrZero(p?.value) }))
          .filter((p) => p.label)
      };
    }

    const params = registry.paramLabels.map((label) => ({
      label,
      value: toIntOrZero(ab[label])
    }));
    if (typeof registry.extraParamsFrom === "function") {
      for (const extra of registry.extraParamsFrom(ab) || []) {
        params.push({ label: extra.label, value: toIntOrZero(extra.value) });
      }
    }

    // CoC7 幸運: 能力マップにあればステータスへ（optional def）
    if (system === "CoC7") {
      const luck = toIntOrNull(ab.LUCK != null ? ab.LUCK : ab["幸運"]);
      if (luck != null) ab.LUCK = luck;
    }

    return {
      statuses: seedStatusesFromDefs(registry.statusDefs, ab),
      params
    };
  }

  /**
   * キャラ本体 + 属性行 + システム属性マスタから移行用リストを作る。
   * input.skills があれば CoC SAN max に反映する。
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
    abilities["幸運"] = abilities.LUCK;

    for (const d of defs) {
      if (!d?.label || !d?.key) continue;
      const v = lookup(String(d.key), String(d.key).toLowerCase(), String(d.key).toUpperCase());
      if (v != null && abilities[d.label] == null) abilities[d.label] = v;
    }
    for (const [k, v] of byKey.entries()) {
      if (abilities[k] == null && v != null) abilities[k] = v;
    }

    const genericParams = defs
      .filter((d) => d?.kind === "int" && d?.label)
      .map((d) => ({ label: d.label, value: toIntOrZero(lookup(String(d.key))) }));

    return deriveLegacyLists({
      system: character.system,
      abilities,
      genericParams,
      skills: input?.skills
    });
  }

  /**
   * パラメータ／技能変更後に派生ステータスを再計算する。
   * - レジストリにあるラベルの max を更新
   * - 現在値は recalcValue に従う
   * - レジストリに無い手動追加ステータスはそのまま残す
   * - まだ無い派生ステータスは新規シードしない（手動削除を尊重）
   * options.skills: CoC SAN max（99−クトゥルフ神話）用
   */
  function recalculateDerivedStatuses(system, lists, options) {
    const registry = getRegistry(system);
    const statuses = (lists?.statuses || []).map((s) => ({
      label: String(s?.label ?? "").trim(),
      value: toIntOrZero(s?.value),
      max: toIntOrNull(s?.max)
    })).filter((s) => s.label);
    const params = (lists?.params || []).map((p) => ({
      label: String(p?.label ?? "").trim(),
      value: toIntOrZero(p?.value)
    })).filter((p) => p.label);

    if (!registry) {
      return { statuses, params };
    }

    const pmap = withMythosAbility(paramMap(params), options?.skills);
    // CoC7 幸運ステータスがある場合、再計算用に abilities へ載せる
    const luckStatus = statuses.find((s) => s.label === "幸運");
    if (luckStatus && pmap.LUCK == null && pmap["幸運"] == null) {
      pmap.LUCK = luckStatus.max != null ? luckStatus.max : luckStatus.value;
    }

    const nextStatuses = statuses.map((s) => {
      const def = registry.statusDefs.find((d) => d.label === s.label);
      if (!def) return s;
      const newMaxRaw = def.maxFrom(pmap);
      if (newMaxRaw == null && def.optional) return s;
      const newMax = newMaxRaw == null ? 0 : newMaxRaw;
      let newValue = s.value;
      if (def.recalcValue === "preserve_deficit") {
        // 符号付き「減った量」(oldMax − value)。超過時は負の deficit、致命傷は正のまま。
        const oldMax = s.max == null ? s.value : s.max;
        const deficit = oldMax - s.value;
        newValue = newMax - deficit;
      } else {
        // keep: 現在値は触らず max のみ更新（超過・負値も維持）
        newValue = s.value;
      }
      return { label: s.label, value: newValue, max: newMax };
    });

    // CoC7 の BLD/MOV はパラメータ側の派生。既存行があれば更新、無ければ付けない。
    let nextParams = params;
    if (typeof registry.extraParamsFrom === "function") {
      const extras = registry.extraParamsFrom(pmap) || [];
      nextParams = params.map((p) => {
        const extra = extras.find((e) => e.label === p.label);
        return extra ? { label: p.label, value: toIntOrZero(extra.value) } : p;
      });
    }

    return { statuses: nextStatuses, params: nextParams };
  }

  /**
   * CoC6/CoC7 の能力値カード用: character_status_params に保存された SAN 行があるときだけ
   * 能力値リスト末尾へ SAN を足す。テーブルに無い場合は POW から作らない。
   * statusRows は normalizeRows 後の statuses（{ label, value, max }）。
   */
  function appendSanToAbilityItems(system, abilityItems, statusRows, options) {
    const items = (Array.isArray(abilityItems) ? abilityItems : []).map((it) => ({
      label: String(it?.label ?? "").trim(),
      value: toIntOrZero(it?.value),
      ...(it?.max != null ? { max: toIntOrNull(it.max) } : {})
    })).filter((it) => it.label);
    if (!options?.storedFromTable) return items;
    const sys = normalizeSystem(system);
    if (sys !== "CoC6" && sys !== "CoC7") return items;
    if (items.some((it) => it.label === "SAN")) return items;
    const san = (Array.isArray(statusRows) ? statusRows : [])
      .find((s) => String(s?.label ?? "").trim() === "SAN");
    if (!san) return items;
    const next = {
      label: "SAN",
      value: toIntOrZero(san.value)
    };
    const max = toIntOrNull(san.max);
    if (max != null) next.max = max;
    items.push(next);
    return items;
  }

  /**
   * 能力値属性行と params を突き合わせるための同期用ペイロード。
   * 既知ラベルのみ character_attributes へ戻す（感情キーは触らない）。
   */
  function attributeSyncFromParams(characterId, system, params) {
    const registry = getRegistry(system);
    const labels = registry ? registry.paramLabels : [];
    const pmap = paramMap(params);
    const rows = [];
    for (const label of labels) {
      if (pmap[label] == null) continue;
      // CoC は大文字キー、エモクロア系は日本語キーのまま attribute key になりがち。
      // 既存 create 経路は CoC を upper、エモクロアは小文字 key。詳細編集は def.key を使う。
      const key = COC_ABILITY_KEYS.includes(label) ? label : label;
      rows.push({
        character_id: characterId,
        key,
        value_int: toIntOrZero(pmap[label]),
        value_emotion: null
      });
    }
    // 幸運がパラメータではなくステータス側だけの場合もあるため、ここでは LUCK を強制しない。
    return rows;
  }

  const api = {
    STATUS,
    PARAM,
    ENDPOINT,
    COC_ABILITY_KEYS,
    CTHULHU_MYTHOS_SKILL_KEY,
    SYSTEM_REGISTRY,
    toIntOrNull,
    toIntOrZero,
    normalizeSystem,
    normalizeRows,
    rowsFromLists,
    deriveLegacyLists,
    listsFromCharacter,
    recalculateDerivedStatuses,
    appendSanToAbilityItems,
    attributeSyncFromParams,
    resolveCthulhuMythosSkillValue,
    calcCocSanMax,
    getRegistry,
    calcCoc7Bld,
    calcCoc7Mov
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.CharacterStatusParams = api;
})(typeof window !== "undefined" ? window : globalThis);
