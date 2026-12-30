"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const ST = require("../js/scenario-tags.js");
const SC = require("../worker/scenario-classification.cjs");

const root = join(__dirname, "..");

test("Worker 分類検証は scenario-tags.js を require している", () => {
  assert.equal(SC.ScenarioTags.GENRE_TAGS.length, ST.GENRE_TAGS.length);
  assert.deepEqual(SC.ScenarioTags.GENRE_TAGS, ST.GENRE_TAGS);
});

test("buildValidatedClassificationForInsert: 正常系と語彙外", () => {
  const ok = SC.buildValidatedClassificationForInsert({
    genre_tags: ["ホラー"]
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value.genre_tags, ["ホラー"]);

  const bad = SC.buildValidatedClassificationForInsert({
    genre_tags: ["不正タグ"]
  });
  assert.equal(bad.ok, false);
});

test("buildValidatedClassificationForInsert: 廃止列は拒否", () => {
  const bad = SC.buildValidatedClassificationForInsert({
    genre_tags: [],
    stage: "現代日本"
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors[0].code, "removed_field");
});

test("buildValidatedClassificationPatch: genre_tags のみ検証", () => {
  const ok = SC.buildValidatedClassificationPatch({ genre_tags: ["コメディ"] });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value.genre_tags, ["コメディ"]);
  assert.equal(Object.prototype.hasOwnProperty.call(ok.value, "stage"), false);

  const removed = SC.buildValidatedClassificationPatch({ stage: "現代日本" });
  assert.equal(removed.ok, false);
});

test("bodyTouchesClassification: genre または廃止列", () => {
  assert.equal(SC.bodyTouchesClassification({ genre_tags: [] }), true);
  assert.equal(SC.bodyTouchesClassification({ title: "x" }), false);
  assert.equal(SC.bodyTouchesClassification({ caution_tags: [] }), true);
});

test("sanitizeScenarioClassificationResponse: 廃止列を除去", () => {
  const row = {
    id: "a",
    genre_tags: ["ホラー"],
    stage: "現代日本",
    caution_tags: ["グロ・ゴア"]
  };
  const one = SC.sanitizeScenarioClassificationResponse(row);
  assert.equal(one.genre_tags[0], "ホラー");
  assert.equal(Object.prototype.hasOwnProperty.call(one, "stage"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(one, "caution_tags"), false);

  const list = SC.sanitizeScenarioClassificationResponse([row]);
  assert.equal(list.length, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(list[0], "stage"), false);
});

test("omitRemovedClassificationKeysFromPatchBody", () => {
  const next = SC.omitRemovedClassificationKeysFromPatchBody({
    title: "t",
    genre_tags: ["ホラー"],
    stage: "現代日本"
  });
  assert.equal(next.title, "t");
  assert.deepEqual(next.genre_tags, ["ホラー"]);
  assert.equal(Object.prototype.hasOwnProperty.call(next, "stage"), false);
});

test("scenarios PATCH は検証後の body を JSON.stringify して転送する", () => {
  const workerSource = readFileSync(join(root, "worker", "index.js"), "utf8");
  assert.match(workerSource, /omitRemovedClassificationKeysFromPatchBody/);
  assert.match(workerSource, /body: JSON\.stringify\(patchBody\)/);
});

test("SCENARIO_LIST_SELECT は genre_tags のみ分類列", () => {
  const workerSource = readFileSync(join(root, "worker", "index.js"), "utf8");
  assert.match(workerSource, /genre_tags/);
  assert.doesNotMatch(workerSource, /SCENARIO_LIST_SELECT = "[^"]*stage/);
  assert.match(workerSource, /buildValidatedClassificationForInsert/);
});