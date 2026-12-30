"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");

const ST = require("../js/scenario-tags.js");
const SF = require("../js/scenario-filter.js");
const UI = require("../js/scenario-classification-ui.js");

test("classificationFromScenario: DB 行から正規化する", () => {
  const c = UI.classificationFromScenario({
    genre_tags: ["ホラー", 1],
    stage: " 現代日本 ",
    place_format_tags: null,
    caution_tags: ["グロ・ゴア"]
  });
  assert.deepEqual(c.genre_tags, ["ホラー"]);
  assert.equal(c.stage, "現代日本");
  assert.deepEqual(c.place_format_tags, []);
  assert.deepEqual(c.caution_tags, ["グロ・ゴア"]);
});

test("フォーム往復: read + build が validate と一致する", () => {
  const values = {
    genre_tags: ["ホラー", "ミステリー"],
    place_format_tags: ["クローズド"],
    motif_tags: [],
    ho_format_tags: ["公開HO"],
    caution_tags: ["薬物"]
  };
  const formLike = {
    get(name) {
      return name === "stage" ? "現代海外" : null;
    },
    getAll(name) {
      return values[name] || [];
    }
  };

  const read = UI.readClassificationFromFormLike(formLike);
  const payload = UI.buildClassificationRequestPayload(read, "CoC7");
  const validated = ST.validateScenarioClassification({ system: "CoC7", ...payload });
  assert.equal(validated.ok, true);
  assert.deepEqual(validated.value.genre_tags, ["ホラー", "ミステリー"]);
  assert.equal(validated.value.stage, "現代海外");

  const fromScenario = UI.classificationFromScenario(validated.value);
  assert.deepEqual(fromScenario.genre_tags, read.genre_tags);
  assert.equal(fromScenario.stage, read.stage);
});

test("語彙外タグは validate で弾かれる", () => {
  const payload = UI.buildClassificationRequestPayload(
    {
      genre_tags: ["存在しないジャンル"],
      stage: null,
      place_format_tags: [],
      motif_tags: [],
      ho_format_tags: [],
      caution_tags: []
    },
    "CoC6"
  );
  const validated = ST.validateScenarioClassification({ system: "CoC6", ...payload });
  assert.equal(validated.ok, false);
});

test("MMG: 舞台と秘匿HOが制約で外れる", () => {
  const raw = {
    genre_tags: ["ミステリー"],
    stage: "現代日本",
    place_format_tags: [],
    motif_tags: [],
    ho_format_tags: ["秘匿HO", "公開HO"],
    caution_tags: []
  };
  const constrained = UI.applyMmgClassificationConstraints(raw, "MMG");
  assert.equal(constrained.stage, null);
  assert.deepEqual(constrained.ho_format_tags, ["公開HO"]);

  const payload = UI.buildClassificationRequestPayload(raw, "MMG");
  const validated = ST.validateScenarioClassification({ system: "MMG", ...payload });
  assert.equal(validated.ok, true);
});

test("詳細タグリンクのクエリは scenario-filter と一致する", () => {
  const params = UI.buildSingleFacetFilterSearchParams("genre", "ホラー", SF);
  assert.equal(params.get("genre"), "ホラー");
  assert.equal(params.get("genre_mode"), null);

  const stageParams = UI.buildSingleFacetFilterSearchParams("stage", "現代日本", SF);
  assert.equal(stageParams.get("stage"), "現代日本");

  const href = UI.buildSingleFacetFilterHref(
    "motif",
    "怪異・都市伝説",
    SF,
    "index.html"
  );
  assert.equal(href, "index.html?motif=%E6%80%AA%E7%95%B0%E3%83%BB%E9%83%BD%E5%B8%82%E4%BC%9D%E8%AA%AC");

  const andGenre = UI.buildSingleFacetFilterSearchParams("genre", "ホラー,ミステリー".split(",")[0], SF);
  const manual = SF.serializeClassificationToSearchParams({
    ...SF.emptyClassificationFilterState(),
    genre: ["ホラー"]
  });
  assert.equal(andGenre.toString(), manual.toString());
});

test("renderDetailClassificationHtml: 空ファセットは出さず注意要素に免責文", () => {
  const html = UI.renderDetailClassificationHtml(
    {
      genre_tags: ["ホラー"],
      stage: null,
      place_format_tags: [],
      motif_tags: [],
      ho_format_tags: [],
      caution_tags: ["虐待・暴力"]
    },
    { escapeHtml: (s) => s, filterApi: SF, listPath: "index.html" }
  );
  assert.match(html, /分類タグ/);
  assert.match(html, /ジャンル/);
  assert.doesNotMatch(html, /場所形式/);
  assert.match(html, /公開情報で確認できた注意要素のみ/);
  assert.match(html, /虐待・暴力/);
  assert.doesNotMatch(html, /scenario-classification-tag-link[^>]+虐待/);
  assert.match(html, /index\.html\?genre=%E3%83%9B%E3%83%A9%E3%83%BC/);
});