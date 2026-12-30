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
    caution_tags: ["グロ・ゴア"]
  });
  assert.deepEqual(c.genre_tags, ["ホラー"]);
  assert.equal(Object.prototype.hasOwnProperty.call(c, "stage"), false);
});

test("フォーム往復: read + build が validate と一致する", () => {
  const values = {
    genre_tags: ["ホラー", "ミステリー"]
  };
  const formLike = {
    get() {
      return null;
    },
    getAll(name) {
      return values[name] || [];
    }
  };

  const read = UI.readClassificationFromFormLike(formLike);
  const payload = UI.buildClassificationRequestPayload(read, "CoC7");
  const validated = ST.validateScenarioClassification(payload);
  assert.equal(validated.ok, true);
  assert.deepEqual(validated.value.genre_tags, ["ホラー", "ミステリー"]);

  const fromScenario = UI.classificationFromScenario(validated.value);
  assert.deepEqual(fromScenario.genre_tags, read.genre_tags);
});

test("語彙外タグは validate で弾かれる", () => {
  const payload = UI.buildClassificationRequestPayload(
    {
      genre_tags: ["存在しないジャンル"]
    },
    "CoC6"
  );
  const validated = ST.validateScenarioClassification(payload);
  assert.equal(validated.ok, false);
});

test("詳細タグリンクのクエリは scenario-filter と一致する", () => {
  const params = UI.buildSingleFacetFilterSearchParams("genre", "ホラー", SF);
  assert.equal(params.get("genre"), "ホラー");
  assert.equal(params.get("genre_mode"), null);

  assert.throws(() => UI.buildSingleFacetFilterSearchParams("stage", "現代日本", SF));

  const href = UI.buildSingleFacetFilterHref("genre", "ホラー", SF, "index.html");
  assert.equal(href, "index.html?genre=%E3%83%9B%E3%83%A9%E3%83%BC");
});

test("renderDetailClassificationHtml: ジャンルのみ・免責文なし", () => {
  const html = UI.renderDetailClassificationHtml(
    {
      genre_tags: ["ホラー"]
    },
    { escapeHtml: (s) => s, filterApi: SF, listPath: "index.html" }
  );
  assert.match(html, /分類タグ/);
  assert.match(html, /ジャンル/);
  assert.doesNotMatch(html, /場所形式/);
  assert.doesNotMatch(html, /注意要素/);
  assert.doesNotMatch(html, /公開情報で確認できた注意要素のみ/);
  assert.match(html, /index\.html\?genre=%E3%83%9B%E3%83%A9%E3%83%BC/);
});

test("renderClassificationFormFieldsHtml: ジャンルチェックボックスのみ", () => {
  const html = UI.renderClassificationFormFieldsHtml(ST);
  assert.match(html, /name="genre_tags"/);
  assert.doesNotMatch(html, /name="stage"/);
  assert.doesNotMatch(html, /注意要素/);
});