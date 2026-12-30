/**
 * Issue #140 ステップ1 / Issue #149: シナリオ分類タグ（ジャンルのみ）
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ST = require("../js/scenario-tags.js");

const VOCAB_MASTER_GENRE = [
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
];

function assertNoDuplicates(label, arr) {
  assert.equal(new Set(arr).size, arr.length, `${label} に重複があります`);
}

test("GENRE_TAGS が語彙マスターと件数・順序・内容で一致する", () => {
  assert.deepEqual(ST.GENRE_TAGS, VOCAB_MASTER_GENRE);
  assert.equal(ST.GENRE_TAGS.length, 34);
});

test("GENRE_TAGS に重複がない", () => {
  assertNoDuplicates("GENRE_TAGS", ST.GENRE_TAGS);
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

test("validateScenarioClassification: 正常系と廃止列拒否", () => {
  const ok = ST.validateScenarioClassification({
    genre_tags: ["ホラー"]
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value.genre_tags, ["ホラー"]);

  const removed = ST.validateScenarioClassification({
    genre_tags: [],
    stage: "現代日本"
  });
  assert.equal(removed.ok, false);
  assert.equal(removed.errors[0].code, "removed_field");

  const removedHo = ST.validateScenarioClassification({
    genre_tags: ["ミステリー"],
    ho_format_tags: ["秘匿HO"]
  });
  assert.equal(removedHo.ok, false);
});

test("validateScenarioClassificationPartial: 含まれる列だけ検証する", () => {
  const partialOk = ST.validateScenarioClassificationPartial({
    genre_tags: ["日常"]
  });
  assert.equal(partialOk.ok, true);
  assert.deepEqual(partialOk.value.genre_tags, ["日常"]);
  assert.equal(Object.prototype.hasOwnProperty.call(partialOk.value, "stage"), false);

  const partialRemoved = ST.validateScenarioClassificationPartial({
    stage: "現代日本"
  });
  assert.equal(partialRemoved.ok, false);
});

test("stripRemovedClassificationFields", () => {
  const stripped = ST.stripRemovedClassificationFields({
    id: "x",
    genre_tags: ["ホラー"],
    stage: "現代日本",
    caution_tags: ["薬物"]
  });
  assert.equal(stripped.id, "x");
  assert.deepEqual(stripped.genre_tags, ["ホラー"]);
  assert.equal(Object.prototype.hasOwnProperty.call(stripped, "stage"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(stripped, "caution_tags"), false);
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

test("SQL 手順書に JS のジャンルタグ文字列が含まれる", () => {
  const sqlText = fs.readFileSync(SCENARIO_CLASSIFICATION_SQL_PATH, "utf8");
  for (const tag of ST.GENRE_TAGS) {
    assert.ok(
      sqlText.includes(tag),
      `手順書にジャンルタグが見つかりません: ${tag}`
    );
  }
});