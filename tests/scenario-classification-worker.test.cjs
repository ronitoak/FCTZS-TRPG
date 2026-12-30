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
  assert.deepEqual(SC.ScenarioTags.CAUTION_TAGS, ST.CAUTION_TAGS);
});

test("buildValidatedClassificationForInsert: 正常系と語彙外", () => {
  const ok = SC.buildValidatedClassificationForInsert({
    system: "CoC7",
    genre_tags: ["ホラー"],
    stage: "現代日本",
    place_format_tags: [],
    motif_tags: [],
    ho_format_tags: [],
    caution_tags: []
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value.genre_tags, ["ホラー"]);

  const bad = SC.buildValidatedClassificationForInsert({
    system: "CoC7",
    genre_tags: ["不正タグ"]
  });
  assert.equal(bad.ok, false);
});

test("buildValidatedClassificationPatch: 送られた列だけ検証", () => {
  const ok = SC.buildValidatedClassificationPatch(
    { genre_tags: ["コメディ"] },
    "CoC6"
  );
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value.genre_tags, ["コメディ"]);
  assert.equal(Object.prototype.hasOwnProperty.call(ok.value, "stage"), false);

  const mmgBad = SC.buildValidatedClassificationPatch(
    { ho_format_tags: ["秘匿HO"] },
    "MMG"
  );
  assert.equal(mmgBad.ok, false);
});

test("SCENARIO_LIST_SELECT に分類6列が含まれる", () => {
  const workerSource = readFileSync(join(root, "worker", "index.js"), "utf8");
  assert.match(workerSource, /genre_tags,stage,place_format_tags,motif_tags,ho_format_tags,caution_tags/);
  assert.match(workerSource, /buildValidatedClassificationForInsert/);
});