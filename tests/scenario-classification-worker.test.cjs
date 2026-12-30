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

test("buildValidatedClassificationPatch: 空 stage は null に正規化される", () => {
  const normalized = SC.buildValidatedClassificationPatch({ stage: "" }, "CoC7");
  assert.equal(normalized.ok, true);
  assert.equal(normalized.value.stage, null);
});

test("isSystemOnlyPatchToMmg: 分類列なしの MMG 変更のみ true", () => {
  assert.equal(SC.isSystemOnlyPatchToMmg({ system: "MMG" }), true);
  assert.equal(SC.isSystemOnlyPatchToMmg({ system: "MMG", title: "x" }), true);
  assert.equal(SC.isSystemOnlyPatchToMmg({ system: "CoC7" }), false);
  assert.equal(SC.isSystemOnlyPatchToMmg({ system: "MMG", stage: null }), false);
});

test("validateExistingRowForSystemOnlyMmgPatch", () => {
  assert.equal(SC.validateExistingRowForSystemOnlyMmgPatch({ system: "MMG" }).ok, true);
  assert.equal(
    SC.validateExistingRowForSystemOnlyMmgPatch({
      system: "CoC7",
      stage: null,
      ho_format_tags: []
    }).ok,
    true
  );
  const stageBad = SC.validateExistingRowForSystemOnlyMmgPatch({
    system: "CoC7",
    stage: "現代日本",
    ho_format_tags: []
  });
  assert.equal(stageBad.ok, false);
  assert.match(stageBad.errors[0].message, /舞台/);

  const hoBad = SC.validateExistingRowForSystemOnlyMmgPatch({
    system: "CoC7",
    stage: null,
    ho_format_tags: ["秘匿HO"]
  });
  assert.equal(hoBad.ok, false);
  assert.match(hoBad.errors[0].message, /秘匿HO/);
});

test("scenarios PATCH は検証後の body を JSON.stringify して転送する", () => {
  const workerSource = readFileSync(join(root, "worker", "index.js"), "utf8");
  assert.match(workerSource, /patchBody = \{ \.\.\.body, \.\.\.classificationValidated\.value \}/);
  assert.match(workerSource, /body: JSON\.stringify\(patchBody\)/);
});

test("SCENARIO_LIST_SELECT に分類6列が含まれる", () => {
  const workerSource = readFileSync(join(root, "worker", "index.js"), "utf8");
  assert.match(workerSource, /genre_tags,stage,place_format_tags,motif_tags,ho_format_tags,caution_tags/);
  assert.match(workerSource, /buildValidatedClassificationForInsert/);
});