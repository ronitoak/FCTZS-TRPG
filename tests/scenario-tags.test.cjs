/**
 * Issue #140 ステップ1: シナリオ分類タグ語彙と検証ロジック
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ST = require("../js/scenario-tags.js");

const VOCAB_MASTER = {
  GENRE_TAGS: [
    "ホラー",
    "コズミックホラー",
    "心理ホラー",
    "民俗ホラー",
    "ゴシックホラー",
    "B級ホラー",
    "パニックホラー",
    "サスペンス",
    "シリアス",
    "ダーク",
    "コメディ",
    "日常",
    "ほのぼの",
    "エモ",
    "ヒューマンドラマ",
    "青春",
    "恋愛",
    "家族",
    "群像劇",
    "ミステリー",
    "探索・調査",
    "謎解き",
    "冒険",
    "アクション・戦闘",
    "脱出",
    "生存",
    "捜査・刑事",
    "犯罪・怪盗",
    "陰謀・カルト",
    "救済",
    "復讐",
    "成長",
    "選択・葛藤",
    "対立・PvP"
  ],
  STAGE_OPTIONS: [
    "現代日本",
    "現代海外",
    "1920年代クラシック",
    "ガスライト",
    "大正・帝都",
    "平安・時代劇",
    "西部劇",
    "戦時・軍事",
    "近未来・SF",
    "宇宙",
    "幻夢境・異世界",
    "ダークファンタジー",
    "パルプ"
  ],
  PLACE_FORMAT_TAGS: [
    "シティ",
    "クローズド",
    "半クローズド",
    "因習村",
    "孤島・無人島",
    "館・屋敷",
    "学校・学園",
    "病院・施設",
    "船・列車",
    "旅行・ロードムービー",
    "海洋",
    "雪山・山岳",
    "遺跡・砂漠"
  ],
  MOTIF_TAGS: [
    "怪異・都市伝説",
    "幽霊",
    "呪い",
    "夢",
    "記憶",
    "時間ループ",
    "並行世界",
    "人外",
    "天使・悪魔",
    "神話生物",
    "邪神",
    "魔術・魔道書",
    "AI・電脳",
    "医療",
    "音楽・アイドル",
    "スポーツ",
    "料理・グルメ",
    "動物",
    "海洋生物"
  ],
  HO_FORMAT_TAGS: [
    "秘匿HO",
    "公開HO",
    "共通HO",
    "職業HO",
    "家族HO",
    "人外HO",
    "悪役HO",
    "協力型",
    "ソロ可",
    "タイマン",
    "キャンペーン・複数話",
    "ショート",
    "周回可",
    "継続可",
    "新規限定",
    "KPCあり",
    "キーパー不要"
  ],
  CAUTION_TAGS: [
    "グロ・ゴア",
    "性的描写",
    "自殺・自傷",
    "虐待・暴力",
    "差別表現",
    "薬物",
    "宗教・信仰",
    "高ロスト率",
    "SAN減少多め",
    "後遺症可能性"
  ]
};

function assertNoDuplicates(label, arr) {
  assert.equal(new Set(arr).size, arr.length, `${label} に重複があります`);
}

test("定数が語彙マスターと件数・順序・内容で一致する", () => {
  assert.deepEqual(ST.GENRE_TAGS, VOCAB_MASTER.GENRE_TAGS);
  assert.deepEqual(ST.STAGE_OPTIONS, VOCAB_MASTER.STAGE_OPTIONS);
  assert.deepEqual(ST.PLACE_FORMAT_TAGS, VOCAB_MASTER.PLACE_FORMAT_TAGS);
  assert.deepEqual(ST.MOTIF_TAGS, VOCAB_MASTER.MOTIF_TAGS);
  assert.deepEqual(ST.HO_FORMAT_TAGS, VOCAB_MASTER.HO_FORMAT_TAGS);
  assert.deepEqual(ST.CAUTION_TAGS, VOCAB_MASTER.CAUTION_TAGS);
  assert.equal(ST.GENRE_TAGS.length, 34);
  assert.equal(ST.STAGE_OPTIONS.length, 13);
  assert.equal(ST.PLACE_FORMAT_TAGS.length, 13);
  assert.equal(ST.MOTIF_TAGS.length, 19);
  assert.equal(ST.HO_FORMAT_TAGS.length, 17);
  assert.equal(ST.CAUTION_TAGS.length, 10);
});

test("各ファセット配列に重複がない", () => {
  assertNoDuplicates("GENRE_TAGS", ST.GENRE_TAGS);
  assertNoDuplicates("STAGE_OPTIONS", ST.STAGE_OPTIONS);
  assertNoDuplicates("PLACE_FORMAT_TAGS", ST.PLACE_FORMAT_TAGS);
  assertNoDuplicates("MOTIF_TAGS", ST.MOTIF_TAGS);
  assertNoDuplicates("HO_FORMAT_TAGS", ST.HO_FORMAT_TAGS);
  assertNoDuplicates("CAUTION_TAGS", ST.CAUTION_TAGS);
});

test("validateClassificationTagArray: 正常系と語彙外・重複・型エラー", () => {
  const ok = ST.validateClassificationTagArray(
    ["ホラー", "ミステリー"],
    "genre_tags",
    ST.GENRE_TAGS
  );
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value, ["ホラー", "ミステリー"]);

  const unknown = ST.validateClassificationTagArray(
    ["存在しないタグ"],
    "genre_tags",
    ST.GENRE_TAGS
  );
  assert.equal(unknown.ok, false);
  assert.equal(unknown.errors[0].code, "unknown_tag");

  const dup = ST.validateClassificationTagArray(
    ["ホラー", "ホラー"],
    "genre_tags",
    ST.GENRE_TAGS
  );
  assert.equal(dup.ok, false);
  assert.equal(dup.errors[0].code, "duplicate");

  const notArray = ST.validateClassificationTagArray("ホラー", "genre_tags", ST.GENRE_TAGS);
  assert.equal(notArray.ok, false);
  assert.equal(notArray.errors[0].code, "not_array");

  const badType = ST.validateClassificationTagArray([1, 2], "genre_tags", ST.GENRE_TAGS);
  assert.equal(badType.ok, false);
  assert.equal(badType.errors[0].code, "invalid_element_type");
});

test("validateStage: null・空文字・語彙内・語彙外", () => {
  assert.deepEqual(ST.validateStage(null), { ok: true, value: null });
  assert.deepEqual(ST.validateStage(undefined), { ok: true, value: null });
  assert.deepEqual(ST.validateStage(""), { ok: true, value: null });
  assert.deepEqual(ST.validateStage("  "), { ok: true, value: null });
  assert.deepEqual(ST.validateStage("現代日本"), { ok: true, value: "現代日本" });

  const bad = ST.validateStage("江戸時代");
  assert.equal(bad.ok, false);
  assert.equal(bad.errors[0].code, "unknown_stage");
});

test("validateScenarioClassification: 正常系と MMG 制約", () => {
  const ok = ST.validateScenarioClassification({
    system: "CoC7",
    genre_tags: ["ホラー"],
    stage: "現代日本",
    place_format_tags: [],
    motif_tags: [],
    ho_format_tags: ["秘匿HO"],
    caution_tags: []
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.stage, "現代日本");
  assert.deepEqual(ok.value.ho_format_tags, ["秘匿HO"]);

  const mmgBad = ST.validateScenarioClassification({
    system: "MMG",
    genre_tags: [],
    stage: "ガスライト",
    place_format_tags: [],
    motif_tags: [],
    ho_format_tags: ["秘匿HO", "公開HO"],
    caution_tags: []
  });
  assert.equal(mmgBad.ok, false);
  const codes = mmgBad.errors.map((e) => e.code);
  assert.ok(codes.includes("mmg_stage_forbidden"));
  assert.ok(codes.includes("mmg_secret_ho_forbidden"));

  const mmgOk = ST.validateScenarioClassification({
    system: "MMG",
    genre_tags: ["ミステリー"],
    stage: null,
    ho_format_tags: ["公開HO"],
    caution_tags: []
  });
  assert.equal(mmgOk.ok, true);
});

test("validateScenarioClassificationPartial: 含まれる列だけ検証する", () => {
  const partialOk = ST.validateScenarioClassificationPartial({
    system: "CoC6",
    genre_tags: ["日常"]
  });
  assert.equal(partialOk.ok, true);
  assert.deepEqual(partialOk.value.genre_tags, ["日常"]);
  assert.equal(Object.prototype.hasOwnProperty.call(partialOk.value, "stage"), false);

  const partialMmg = ST.validateScenarioClassificationPartial({
    system: "MMG",
    stage: "現代日本"
  });
  assert.equal(partialMmg.ok, false);
});

const SCENARIO_CLASSIFICATION_SQL_PATH = path.join(
  __dirname,
  "../docs/sql/scenario-classification-2026-12.sql.md"
);

/** メイン SQL 手順書ブロック（## SQL 直下の ```sql）を取得 */
function readScenarioClassificationApplySql() {
  const md = fs.readFileSync(SCENARIO_CLASSIFICATION_SQL_PATH, "utf8");
  const marker = "## SQL\n\n```sql\n";
  const start = md.indexOf(marker);
  assert.ok(start >= 0, "手順書に ## SQL ブロックがありません");
  const from = start + marker.length;
  const end = md.indexOf("\n```", from);
  assert.ok(end > from, "手順書 SQL ブロックの終端が見つかりません");
  return md.slice(from, end);
}

/** ADD CONSTRAINT … CHECK ( … ) の本文を抽出（関数定義は除外済み想定） */
function extractCheckConstraintBodies(sqlText) {
  const bodies = [];
  const re = /ADD CONSTRAINT \w+ CHECK \(\s*([\s\S]*?)\s*\);/g;
  let match;
  while ((match = re.exec(sqlText)) !== null) {
    bodies.push(match[1]);
  }
  return bodies;
}

function sqlWithoutValidateControlledTagsFunction(sqlText) {
  const fnStart = sqlText.indexOf(
    "CREATE OR REPLACE FUNCTION public.validate_controlled_tags"
  );
  if (fnStart < 0) {
    return sqlText;
  }
  const fnEnd = sqlText.indexOf("$$;", fnStart);
  assert.ok(fnEnd >= 0, "validate_controlled_tags 関数定義の終端がありません");
  return sqlText.slice(0, fnStart) + sqlText.slice(fnEnd + 4);
}

test("SQL 手順書: 配列列 CHECK はサブクエリを使わず validate_controlled_tags を呼ぶ", () => {
  const applySql = readScenarioClassificationApplySql();
  assert.match(
    applySql,
    /CREATE OR REPLACE FUNCTION public\.validate_controlled_tags\(tags text\[\], vocab text\[\]\)/
  );
  const arrayColumns = [
    "genre_tags",
    "place_format_tags",
    "motif_tags",
    "ho_format_tags",
    "caution_tags"
  ];
  for (const col of arrayColumns) {
    assert.match(
      applySql,
      new RegExp(
        `validate_controlled_tags\\(${col},\\s*ARRAY\\[`,
        "s"
      ),
      `${col} の CHECK が validate_controlled_tags を呼んでいません`
    );
  }

  const sqlForCheckScan = sqlWithoutValidateControlledTagsFunction(applySql);
  const checkBodies = extractCheckConstraintBodies(sqlForCheckScan);
  assert.ok(checkBodies.length >= 7, "CHECK 制約定義が不足しています");
  for (const body of checkBodies) {
    assert.doesNotMatch(
      body,
      /\bSELECT\b/i,
      `CHECK 内に SELECT が残っています: ${body.slice(0, 80)}…`
    );
    assert.doesNotMatch(
      body,
      /FROM\s+unnest/i,
      `CHECK 内に FROM unnest が残っています: ${body.slice(0, 80)}…`
    );
  }
});

test("SQL 手順書に JS 定数の各タグ文字列が含まれる", () => {
  const sqlText = fs.readFileSync(SCENARIO_CLASSIFICATION_SQL_PATH, "utf8");
  const allTags = [
    ...ST.GENRE_TAGS,
    ...ST.STAGE_OPTIONS,
    ...ST.PLACE_FORMAT_TAGS,
    ...ST.MOTIF_TAGS,
    ...ST.HO_FORMAT_TAGS,
    ...ST.CAUTION_TAGS
  ];
  for (const tag of allTags) {
    assert.ok(
      sqlText.includes(tag),
      `手順書にタグが見つかりません: ${tag}`
    );
  }
});