"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const root = join(__dirname, "..");
const scenarioDetailSource = readFileSync(join(root, "js", "scenario_detail.js"), "utf8");

const SCENARIO_FIND_DECL =
  'const scenario = (Array.isArray(scenarios) ? scenarios : []).find(s => String(s.id) === String(id));';

test("シナリオ詳細: classificationDetailHtml は scenario 取得後に生成する（TDZ 回避）", () => {
  const mainStart = scenarioDetailSource.indexOf("async function main()");
  assert.notEqual(mainStart, -1, "main が見つかること");

  const mainSlice = scenarioDetailSource.slice(mainStart);
  const scenarioDeclAt = mainSlice.indexOf(SCENARIO_FIND_DECL);
  const classificationAt = mainSlice.indexOf("const classificationDetailHtml =");
  const scenarioNotFoundAt = mainSlice.indexOf(
    'root.innerHTML = "<p>シナリオが見つかりません</p>";'
  );

  assert.notEqual(scenarioDeclAt, -1, "scenario 宣言が見つかること");
  assert.notEqual(classificationAt, -1, "classificationDetailHtml 宣言が見つかること");
  assert.notEqual(scenarioNotFoundAt, -1, "シナリオ未検出時の分岐が見つかること");

  assert.ok(
    scenarioDeclAt < classificationAt,
    "const scenario は const classificationDetailHtml より前にあること"
  );
  assert.ok(
    scenarioNotFoundAt < classificationAt,
    "シナリオ未検出の早期 return は classificationDetailHtml 生成より前にあること"
  );
});