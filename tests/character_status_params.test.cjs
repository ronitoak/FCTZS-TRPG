/**
 * Issue #6: 汎用ステータス／パラメータ構造の純粋ロジックを固定する。
 * 外部APIや実ブラウザには接続しない。
 */
const test = require("node:test");
const assert = require("node:assert/strict");

const CSP = require("../js/character_status_params.js");

test("normalizeRows: kind で振り分け、sort_order 順に並べ、空ラベルを捨てる", () => {
  const lists = CSP.normalizeRows([
    { kind: "param", label: "INT", value: 70, sort_order: 1 },
    { kind: "status", label: "HP", value: 10, max_value: 12, sort_order: 0 },
    { kind: "status", label: "SAN", value: 55, max_value: 99, sort_order: 1 },
    { kind: "param", label: "STR", value: 50, sort_order: 0 },
    { kind: "status", label: "  ", value: 1, max_value: 1, sort_order: 2 },
    { kind: "unknown", label: "X", value: 1, sort_order: 0 }
  ]);
  assert.deepEqual(lists.statuses, [
    { label: "HP", value: 10, max: 12 },
    { label: "SAN", value: 55, max: 99 }
  ]);
  assert.deepEqual(lists.params, [
    { label: "STR", value: 50 },
    { label: "INT", value: 70 }
  ]);
});

test("rowsFromLists -> normalizeRows で往復できる（任意ラベル・任意項目数）", () => {
  const lists = {
    statuses: [
      { label: "体力", value: 8, max: 10 },
      { label: "気力", value: 3, max: null }
    ],
    params: [
      { label: "筋力", value: 14 },
      { label: "敏捷", value: 12 },
      { label: "独自パラメータ", value: 1 }
    ]
  };
  const rows = CSP.rowsFromLists("c-999", lists);
  assert.equal(rows.length, 5);
  assert.ok(rows.every((r) => r.character_id === "c-999"));
  assert.deepEqual(CSP.normalizeRows(rows), lists);
});

test("deriveLegacyLists CoC6: HP/MP は従来どおり、SAN max は 99−神話", () => {
  const lists = CSP.deriveLegacyLists({
    system: "CoC6",
    abilities: { STR: 50, CON: 60, POW: 55, DEX: 40, APP: 45, SIZ: 65, INT: 70, EDU: 80 }
  });
  // HP = ceil((60+65)/2) = 63, MP = POW = 55
  // SAN max = 99−0 = 99、現在値シード = min(POW*5, max) = min(275, 99) = 99
  assert.deepEqual(lists.statuses, [
    { label: "HP", value: 63, max: 63 },
    { label: "MP", value: 55, max: 55 },
    { label: "SAN", value: 99, max: 99 }
  ]);
  assert.deepEqual(
    lists.params.map((p) => p.label),
    ["STR", "CON", "POW", "DEX", "APP", "SIZ", "INT", "EDU"]
  );
});

test("deriveLegacyLists CoC7: HP/MP・幸運・BLD・MOV は従来どおり、SAN max は 99−神話", () => {
  const lists = CSP.deriveLegacyLists({
    system: "CoC7",
    abilities: { STR: 50, CON: 60, POW: 55, DEX: 40, APP: 45, SIZ: 65, INT: 70, EDU: 80, LUCK: 45 }
  });
  // HP = floor((60+65)/10) = 12, MP = floor(55/5) = 11
  // SAN max = 99、現在値シード = min(POW, max) = 55
  assert.deepEqual(lists.statuses.slice(0, 3), [
    { label: "HP", value: 12, max: 12 },
    { label: "MP", value: 11, max: 11 },
    { label: "SAN", value: 55, max: 99 }
  ]);
  assert.deepEqual(lists.statuses[3], { label: "幸運", value: 45, max: 45 });
  // STR+SIZ = 115 -> BLD 0, STR<SIZ かつ DEX < SIZ -> MOV 8
  assert.deepEqual(lists.params.at(-2), { label: "BLD", value: 0 });
  assert.deepEqual(lists.params.at(-1), { label: "MOV", value: 8 });
});

test("deriveLegacyLists CoC: SAN max は クトゥルフ神話技能を差し引く", () => {
  const coc6 = CSP.deriveLegacyLists({
    system: "CoC6",
    abilities: { STR: 50, CON: 60, POW: 14, DEX: 40, APP: 45, SIZ: 65, INT: 70, EDU: 80 },
    skills: [{ name: "クトゥルフ神話", value: 20 }]
  });
  // max=79, seed=min(POW*5=70, 79)=70
  assert.deepEqual(coc6.statuses.find((s) => s.label === "SAN"), { label: "SAN", value: 70, max: 79 });

  const coc7 = CSP.deriveLegacyLists({
    system: "CoC7",
    abilities: { STR: 50, CON: 60, POW: 55, DEX: 40, APP: 45, SIZ: 65, INT: 70, EDU: 80 },
    skills: [{ skill_key: "クトゥルフ神話", display_value: 12 }]
  });
  // max=87, seed=min(55, 87)=55
  assert.deepEqual(coc7.statuses.find((s) => s.label === "SAN"), { label: "SAN", value: 55, max: 87 });
});

test("calcCocSanMax / resolveCthulhuMythosSkillValue: 欠落は0、99超え神話は0に丸める", () => {
  assert.equal(CSP.resolveCthulhuMythosSkillValue([]), 0);
  assert.equal(CSP.resolveCthulhuMythosSkillValue([{ name: "図書館", value: 50 }]), 0);
  assert.equal(CSP.resolveCthulhuMythosSkillValue([{ name: "クトゥルフ神話", value: 8 }]), 8);
  assert.equal(CSP.calcCocSanMax(0), 99);
  assert.equal(CSP.calcCocSanMax(50), 49);
  assert.equal(CSP.calcCocSanMax(120), 0);
  assert.equal(CSP.calcCocSanMax(-5), 99);
});

test("deriveLegacyLists CoC7: 幸運が無いキャラには幸運ステータスを作らない", () => {
  const lists = CSP.deriveLegacyLists({
    system: "CoC7",
    abilities: { STR: 50, CON: 60, POW: 55, DEX: 40, APP: 45, SIZ: 65, INT: 70, EDU: 80 }
  });
  assert.equal(lists.statuses.length, 3);
});

test("deriveLegacyLists エモクロア: HP=身体+10, MP=精神+知力, 共鳴 1/9", () => {
  const lists = CSP.deriveLegacyLists({
    system: "エモクロアTRPG",
    abilities: { "身体": 3, "精神": 2, "知力": 4, "器用": 3, "五感": 2, "魅力": 1, "社会": 2, "運勢": 3 }
  });
  assert.deepEqual(lists.statuses, [
    { label: "HP", value: 13, max: 13 },
    { label: "MP", value: 6, max: 6 },
    { label: "共鳴", value: 1, max: 9 }
  ]);
  assert.equal(lists.params.length, 8);
  assert.equal(lists.params.at(-1).label, "運勢");
});

test("listsFromCharacter: 旧列 ability_* と属性行の両方から換算できる", () => {
  const fromColumns = CSP.listsFromCharacter({
    character: {
      system: "CoC6",
      ability_str: 50, ability_con: 60, ability_pow: 55, ability_dex: 40,
      ability_app: 45, ability_siz: 65, ability_int: 70, ability_edu: 80
    },
    attrRows: [],
    systemAttrDefs: []
  });
  assert.deepEqual(fromColumns.statuses[0], { label: "HP", value: 63, max: 63 });

  const fromRows = CSP.listsFromCharacter({
    character: { system: "CoC6" },
    attrRows: [
      { key: "STR", value_int: 50 }, { key: "CON", value_int: 60 },
      { key: "POW", value_int: 55 }, { key: "DEX", value_int: 40 },
      { key: "APP", value_int: 45 }, { key: "SIZ", value_int: 65 },
      { key: "INT", value_int: 70 }, { key: "EDU", value_int: 80 }
    ],
    systemAttrDefs: []
  });
  assert.deepEqual(fromRows, fromColumns);
});

test("listsFromCharacter: その他システムはマスタの int 属性をパラメータにする", () => {
  const lists = CSP.listsFromCharacter({
    character: { system: "SW2.5" },
    attrRows: [
      { key: "dex", value_int: 12 },
      { key: "agi", value_int: 9 }
    ],
    systemAttrDefs: [
      { key: "dex", label: "器用度", kind: "int", sort_order: 0 },
      { key: "agi", label: "敏捷度", kind: "int", sort_order: 1 },
      { key: "note", label: "備考", kind: "emotion", sort_order: 2 }
    ]
  });
  assert.deepEqual(lists.statuses, []);
  assert.deepEqual(lists.params, [
    { label: "器用度", value: 12 },
    { label: "敏捷度", value: 9 }
  ]);
});

test("recalculateDerivedStatuses: HP は減った量を維持し、SAN は現在値を keep する", () => {
  const before = {
    statuses: [
      { label: "HP", value: 8, max: 12 },   // deficit 4
      { label: "MP", value: 11, max: 11 },
      { label: "SAN", value: 40, max: 55 },  // 現在値が記録
      { label: "独自", value: 3, max: 5 }    // レジストリ外はそのまま
    ],
    params: [
      { label: "STR", value: 50 }, { label: "CON", value: 70 }, { label: "POW", value: 60 },
      { label: "DEX", value: 40 }, { label: "APP", value: 45 }, { label: "SIZ", value: 65 },
      { label: "INT", value: 70 }, { label: "EDU", value: 80 },
      { label: "BLD", value: 0 }, { label: "MOV", value: 8 }
    ]
  };
  // CON 60→70: HP max floor((70+65)/10)=13, MP floor(60/5)=12
  // SAN max = 99−0 = 99（POW 非依存）、現在値 40 は keep
  const after = CSP.recalculateDerivedStatuses("CoC7", before);
  assert.deepEqual(after.statuses.find((s) => s.label === "HP"), { label: "HP", value: 9, max: 13 });
  assert.deepEqual(after.statuses.find((s) => s.label === "MP"), { label: "MP", value: 12, max: 12 });
  assert.deepEqual(after.statuses.find((s) => s.label === "SAN"), { label: "SAN", value: 40, max: 99 });
  assert.deepEqual(after.statuses.find((s) => s.label === "独自"), { label: "独自", value: 3, max: 5 });
});

test("recalculateDerivedStatuses: SAN keep は超過・負値を維持し max だけ差し替える", () => {
  const over = CSP.recalculateDerivedStatuses("CoC7", {
    statuses: [{ label: "SAN", value: 80, max: 90 }],
    params: [
      { label: "STR", value: 50 }, { label: "CON", value: 60 }, { label: "POW", value: 50 },
      { label: "DEX", value: 40 }, { label: "APP", value: 45 }, { label: "SIZ", value: 65 },
      { label: "INT", value: 70 }, { label: "EDU", value: 80 }
    ]
  }, { skills: [{ name: "クトゥルフ神話", value: 30 }] });
  // max = 99−30 = 69、現在値 80 は keep（切り詰めない）
  assert.deepEqual(over.statuses[0], { label: "SAN", value: 80, max: 69 });

  const negative = CSP.recalculateDerivedStatuses("CoC7", {
    statuses: [{ label: "SAN", value: -5, max: 99 }],
    params: [
      { label: "STR", value: 50 }, { label: "CON", value: 60 }, { label: "POW", value: 50 },
      { label: "DEX", value: 40 }, { label: "APP", value: 45 }, { label: "SIZ", value: 65 },
      { label: "INT", value: 70 }, { label: "EDU", value: 80 }
    ]
  }, { skills: [] });
  assert.deepEqual(negative.statuses[0], { label: "SAN", value: -5, max: 99 });
});

test("recalculateDerivedStatuses: preserve_deficit は超過・負値を符号付きで維持する", () => {
  const params = [
    { label: "STR", value: 50 }, { label: "CON", value: 70 }, { label: "POW", value: 55 },
    { label: "DEX", value: 40 }, { label: "APP", value: 45 }, { label: "SIZ", value: 65 },
    { label: "INT", value: 70 }, { label: "EDU", value: 80 }
  ];
  // HP 18/12（一時的装甲）→ max 13 で deficit −6 を維持 → 19/13
  const excess = CSP.recalculateDerivedStatuses("CoC7", {
    statuses: [{ label: "HP", value: 18, max: 12 }],
    params
  });
  assert.deepEqual(excess.statuses[0], { label: "HP", value: 19, max: 13 });

  // HP −3/12（致命傷）→ max 13 で deficit 15 を維持 → −2/13
  const lethal = CSP.recalculateDerivedStatuses("CoC7", {
    statuses: [{ label: "HP", value: -3, max: 12 }],
    params
  });
  assert.deepEqual(lethal.statuses[0], { label: "HP", value: -2, max: 13 });
});

test("コードパスは HP/MP/SAN 名に必須依存しない（任意ラベルで往復可能）", () => {
  const lists = {
    statuses: [{ label: "生命力", value: 5, max: 10 }],
    params: [{ label: "腕力", value: 12 }]
  };
  assert.deepEqual(CSP.normalizeRows(CSP.rowsFromLists("x", lists)), lists);
});

test("attributeSyncFromParams: value_emotion を送らず既知ラベルだけ upsert する", () => {
  const rows = CSP.attributeSyncFromParams("c-1", "CoC7", [
    { label: "STR", value: 50 },
    { label: "独自", value: 9 },
    { label: "POW", value: 55 }
  ]);
  assert.deepEqual(rows, [
    { character_id: "c-1", key: "STR", value_int: 50 },
    { character_id: "c-1", key: "POW", value_int: 55 }
  ]);
  assert.ok(rows.every((r) => !Object.prototype.hasOwnProperty.call(r, "value_emotion")));
});

test("attributeKeysAbsentFromParams: 消えた既知ラベルと別名キーを返す", () => {
  const keys = CSP.attributeKeysAbsentFromParams("CoC7", [
    { label: "STR", value: 50 },
    { label: "CON", value: 60 },
    { label: "POW", value: 55 },
    { label: "APP", value: 45 },
    { label: "SIZ", value: 65 },
    { label: "INT", value: 70 },
    { label: "EDU", value: 80 }
    // DEX 欠落
  ]);
  assert.ok(keys.includes("DEX"));
  assert.ok(keys.includes("dex"));
  assert.equal(keys.includes("STR"), false);

  const emo = CSP.attributeKeysAbsentFromParams("エモクロアTRPG", [
    { label: "器用", value: 3 },
    { label: "精神", value: 2 },
    { label: "五感", value: 2 },
    { label: "知力", value: 4 },
    { label: "魅力", value: 1 },
    { label: "社会", value: 2 },
    { label: "運勢", value: 3 }
    // 身体 欠落
  ]);
  assert.ok(emo.includes("身体"));
  assert.ok(emo.includes("STRENGTH"));
  assert.ok(emo.includes("strength"));
});

test("patchParamsFromAbilities: 既存 params だけ更新し削除ラベルは復活させない", () => {
  const patched = CSP.patchParamsFromAbilities(
    [
      { label: "STR", value: 40 },
      { label: "独自", value: 1 }
    ],
    { STR: 55, CON: 60, 独自: 9 }
  );
  assert.deepEqual(patched, [
    { label: "STR", value: 55 },
    { label: "独自", value: 9 }
  ]);
  assert.equal(patched.some((p) => p.label === "CON"), false);
});

test("appendSanToAbilityItems: CoC は保存済み SAN 行があるときだけ能力値へ足す", () => {
  const params = [
    { label: "STR", value: 50 },
    { label: "POW", value: 55 }
  ];
  const withSan = CSP.appendSanToAbilityItems(
    "CoC7",
    params,
    [{ label: "SAN", value: 40, max: 55 }],
    { storedFromTable: true }
  );
  assert.deepEqual(withSan.at(-1), { label: "SAN", value: 40, max: 55 });

  const missing = CSP.appendSanToAbilityItems(
    "CoC7",
    params,
    [{ label: "HP", value: 12, max: 12 }],
    { storedFromTable: true }
  );
  assert.equal(missing.some((i) => i.label === "SAN"), false);

  const notStored = CSP.appendSanToAbilityItems(
    "CoC6",
    params,
    [{ label: "SAN", value: 275, max: 275 }],
    { storedFromTable: false }
  );
  assert.equal(notStored.some((i) => i.label === "SAN"), false);

  const emoklore = CSP.appendSanToAbilityItems(
    "エモクロアTRPG",
    [{ label: "身体", value: 3 }],
    [{ label: "SAN", value: 1, max: 1 }],
    { storedFromTable: true }
  );
  assert.equal(emoklore.some((i) => i.label === "SAN"), false);
});
