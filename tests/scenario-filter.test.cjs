/**
 * Issue #140 ステップ3 / Issue #149: シナリオ一覧の分類絞り込み（ジャンルのみ）
 */
const test = require("node:test");
const assert = require("node:assert/strict");

const SF = require("../js/scenario-filter.js");
const ST = require("../js/scenario-tags.js");

const VOCAB = {
  genre: new Set(ST.GENRE_TAGS)
};

function scenario(overrides = {}) {
  return {
    id: "s1",
    title: "テスト",
    author: "作者",
    system: "CoC7",
    min_players: 3,
    max_players: 4,
    play_time_minutes: 180,
    trend_story_chaos: "story",
    trend_avatar_clear: "avatar",
    trend_harmony_active: "harmony",
    genre_tags: ["ホラー", "ミステリー"],
    ...overrides
  };
}

test("ジャンル facet: OR はいずれか一致、AND はすべて必要", () => {
  const s = scenario({ genre_tags: ["ホラー", "日常"] });
  assert.equal(SF.matchesGenreFacet(s.genre_tags, ["ミステリー"], "or"), false);
  assert.equal(SF.matchesGenreFacet(s.genre_tags, ["ホラー"], "or"), true);
  assert.equal(SF.matchesGenreFacet(s.genre_tags, ["ホラー", "日常"], "and"), true);
  assert.equal(SF.matchesGenreFacet(s.genre_tags, ["ホラー", "ミステリー"], "and"), false);
});

test("ジャンル未選択なら空ジャンルでも通過", () => {
  const s = scenario({ genre_tags: [] });
  assert.equal(SF.matchesGenreFacet(s.genre_tags, [], "or"), true);
  assert.equal(SF.matchesClassificationFilters(s, SF.emptyClassificationFilterState()), true);
});

test("選択ありでタグ空欄は除外", () => {
  const emptyGenre = scenario({ genre_tags: [] });
  const filters = { ...SF.emptyClassificationFilterState(), genre: ["ホラー"] };
  assert.equal(SF.matchesClassificationFilters(emptyGenre, filters), false);
});

test("複数ジャンル選択（OR / AND）", () => {
  const s = scenario();
  const okOr = {
    ...SF.emptyClassificationFilterState(),
    genre: ["ホラー"],
    genreMode: "or"
  };
  assert.equal(SF.matchesClassificationFilters(s, okOr), true);

  const failGenre = { ...okOr, genre: ["コメディ", "ホラー"] };
  assert.equal(SF.matchesClassificationFilters(s, failGenre), true);

  const failGenreAnd = { ...okOr, genre: ["コメディ", "ホラー"], genreMode: "and" };
  assert.equal(SF.matchesClassificationFilters(s, failGenreAnd), false);
});

test("URL クエリの生成・復元と語彙外・廃止パラメータの無視", () => {
  const state = {
    genre: ["ホラー", "存在しないジャンル"],
    genreMode: "and"
  };
  const sanitized = SF.parseClassificationFromSearchParams(
    SF.serializeClassificationToSearchParams({
      ...state,
      genre: SF.filterByVocabulary(state.genre, VOCAB.genre)
    }),
    VOCAB
  );
  assert.deepEqual(sanitized.genre, ["ホラー"]);
  assert.equal(sanitized.genreMode, "and");

  const parsed = SF.parseClassificationFromSearchParams(
    new URLSearchParams(
      "genre=ホラー,悪タグ&genre_mode=or&stage=現代日本&place=クローズド&exclude_caution=グロ・ゴア"
    ),
    VOCAB
  );
  assert.deepEqual(parsed.genre, ["ホラー"]);
  assert.equal(parsed.genreMode, "or");

  const serialized = SF.serializeClassificationToSearchParams(parsed);
  assert.equal(serialized.get("stage"), null);
  assert.equal(serialized.get("exclude_caution"), null);
});

test("既存条件と分類条件は AND 結合（filterScenarios）", () => {
  const list = [
    scenario({ id: "a", title: "ホラー卓", genre_tags: ["ホラー"] }),
    scenario({ id: "b", title: "別件", genre_tags: ["コメディ"], system: "CoC6" }),
    scenario({ id: "c", title: "ホラー別", genre_tags: ["ホラー"], system: "CoC6" })
  ];
  const legacy = { keyword: "ホラー", systemVal: "CoC7", selectedTrends: [] };
  const classification = { ...SF.emptyClassificationFilterState(), genre: ["ホラー"] };
  const result = SF.filterScenarios(list, legacy, classification);
  assert.deepEqual(result.map((r) => r.id), ["a"]);
});

test("hasActiveClassificationFilters", () => {
  assert.equal(SF.hasActiveClassificationFilters(SF.emptyClassificationFilterState()), false);
  assert.equal(
    SF.hasActiveClassificationFilters({
      ...SF.emptyClassificationFilterState(),
      genre: ["ホラー"]
    }),
    true
  );
});

test("カード用タグ HTML はジャンルのみ最大3件", () => {
  const html = SF.getClassificationCardTagsHtml(
    scenario({
      genre_tags: ["ホラー", "ミステリー", "日常", "コメディ"]
    }),
    (s) => s
  );
  assert.match(html, /ホラー/);
  assert.match(html, /ミステリー/);
  assert.match(html, /日常/);
  assert.doesNotMatch(html, /コメディ/);
});