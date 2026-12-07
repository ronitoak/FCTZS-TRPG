"use strict";

/**
 * ココフォリア向け CoC パレットコマンド生成（シート／部屋共用）。
 * 正はキャラシート側 generateCcfoliaData の commands 行と一致させる（Issue #9 §6.4 / #31 M-2）。
 */
(function (global) {
  function toIntOrNull(v) {
    if (v === null || v === undefined || String(v).trim() === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? Math.trunc(n) : null;
  }

  function normalizeSystem(system) {
    const s = String(system || "");
    if (s === "CoC6" || s === "クトゥルフ神話TRPG(6版)") return "CoC6";
    if (s === "CoC7" || s === "新クトゥルフ神話TRPG(7版)") return "CoC7";
    return s;
  }

  function coc6DbSuffix(str, siz) {
    const sum = Number(str) + Number(siz);
    let db = "0";
    if (sum >= 2 && sum <= 12) db = "-1d6";
    else if (sum >= 13 && sum <= 16) db = "-1d4";
    else if (sum >= 17 && sum <= 24) db = "0";
    else if (sum >= 25 && sum <= 32) db = "+1d4";
    else if (sum >= 33 && sum <= 40) db = "+1d6";
    else if (sum >= 41 && sum <= 46) db = "+2d6";
    else if (sum >= 47 && sum <= 56) db = "+3d6";
    return db === "0" ? "" : db;
  }

  function coc7DbSuffix(str, siz) {
    const sum = Number(str) + Number(siz);
    let db = "0";
    if (sum >= 2 && sum <= 64) db = "-2";
    else if (sum >= 65 && sum <= 84) db = "-1";
    else if (sum >= 85 && sum <= 124) db = "0";
    else if (sum >= 125 && sum <= 164) db = "+1d4";
    else if (sum >= 165 && sum <= 204) db = "+1d6";
    else if (sum >= 205 && sum <= 284) db = "+2d6";
    else if (sum >= 285 && sum <= 364) db = "+3d6";
    return db === "0" ? "" : db;
  }

  function skillValue(skill) {
    if (!skill) return null;
    const v = skill.display_value ?? skill.override_value ?? skill.base_value ?? skill.value;
    return v == null ? null : v;
  }

  /**
   * CoC6/7 のパレット行を組み立てる。
   * @param {object} opts
   * @param {string} opts.system
   * @param {(key: string) => number} opts.cocStat STR/CON/... を返す
   * @param {number|null|undefined} opts.luck CoC7 幸運（無い場合は POW フォールバック）
   * @param {Array} opts.skills
   * @returns {string[]}
   */
  function buildCocPaletteCommands({ system, cocStat, luck = null, skills = [] } = {}) {
    const normalized = normalizeSystem(system);
    if (normalized !== "CoC6" && normalized !== "CoC7") return [];

    const stat = (key) => {
      const n = Number(cocStat?.(key));
      return Number.isFinite(n) ? n : 0;
    };

    const int = stat("INT");
    const pow = stat("POW");
    const edu = stat("EDU");
    const str = stat("STR");
    const siz = stat("SIZ");
    const commands = [];
    // Issue #9 §6.4: 汎用式の比較は #8 で拒否されるため CC 記法にする
    commands.push(`CC<={SAN} 【正気度ロール】`);

    if (normalized === "CoC6") {
      commands.push(`CCB<=${int * 5} 【アイデア】`);
      commands.push(`CCB<=${pow * 5} 【幸運】`);
      commands.push(`CCB<=${edu * 5} 【知識】`);

      for (const s of skills || []) {
        const v = skillValue(s);
        if (v != null) commands.push(`CCB<=${v} 【${s.name}】`);
      }

      const dbSuffix = coc6DbSuffix(str, siz);
      commands.push(`1d3${dbSuffix} 【ダメージ判定】`);
      commands.push(`1d4${dbSuffix} 【ダメージ判定】`);
      commands.push(`1d6${dbSuffix} 【ダメージ判定】`);

      ["STR", "CON", "POW", "DEX", "APP", "SIZ", "INT", "EDU"].forEach((k) => {
        commands.push(`CCB<={${k}}*5 【${k} × 5】`);
      });
      return commands;
    }

    // CoC7
    commands.push(`CC<=${int} 【アイデア】`);
    if (luck != null && Number.isFinite(Number(luck))) {
      commands.push(`CC<={幸運} 【幸運】`);
    } else {
      commands.push(`CC<=${pow} 【幸運】`);
    }
    commands.push(`CC<=${edu} 【知識】`);

    for (const s of skills || []) {
      const v = skillValue(s);
      if (v != null) commands.push(`CC<=${v} 【${s.name}】`);
    }

    const dbSuffix = coc7DbSuffix(str, siz);
    commands.push(`1d3${dbSuffix} 【ダメージ判定】`);
    commands.push(`1d4${dbSuffix} 【ダメージ判定】`);
    commands.push(`1d6${dbSuffix} 【ダメージ判定】`);

    ["STR", "CON", "POW", "DEX", "APP", "SIZ", "INT", "EDU"].forEach((k) => {
      commands.push(`CC<={${k}}　【${k}】`);
    });
    return commands;
  }

  /**
   * 部屋画面向け: API 行からシートと同じパレットを組み立てる。
   * 幸運は status「幸運」→ 属性 LUCK／幸運の順（シート generateCcfoliaData と一致）。
   */
  function buildCocPaletteCommandsFromRows({
    character,
    skills = [],
    statusParams = [],
    attributes = []
  } = {}) {
    const system = character?.system;
    const attrMap = new Map();
    for (const row of attributes || []) {
      if (row?.key == null) continue;
      attrMap.set(String(row.key).toUpperCase(), toIntOrNull(row.value_int));
      attrMap.set(String(row.key), toIntOrNull(row.value_int));
    }
    const paramMap = new Map();
    const statusMap = new Map();
    for (const row of statusParams || []) {
      if (!row || row.label == null) continue;
      const label = String(row.label);
      const kind = String(row.kind || "");
      const value = toIntOrNull(row.value);
      if (kind === "param") paramMap.set(label, value);
      else if (kind === "status") statusMap.set(label, value);
      else {
        // kind 欠落時はラベルで推定（部屋 API の揺れ吸収）
        paramMap.set(label, value);
        statusMap.set(label, value);
      }
    }

    const cocStat = (key) => {
      if (paramMap.has(key) && paramMap.get(key) != null) return paramMap.get(key);
      const fromAttr = attrMap.get(String(key).toUpperCase()) ?? attrMap.get(key);
      return fromAttr != null ? fromAttr : 0;
    };

    const luck =
      (statusMap.has("幸運") ? statusMap.get("幸運") : null)
      ?? (attrMap.has("LUCK") ? attrMap.get("LUCK") : null)
      ?? (attrMap.has("幸運") ? attrMap.get("幸運") : null);

    return buildCocPaletteCommands({
      system,
      cocStat,
      luck,
      skills
    });
  }

  const api = Object.freeze({
    normalizeSystem,
    coc6DbSuffix,
    coc7DbSuffix,
    buildCocPaletteCommands,
    buildCocPaletteCommandsFromRows
  });

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.CcfoliaPalette = api;
})(typeof window !== "undefined" ? window : globalThis);
