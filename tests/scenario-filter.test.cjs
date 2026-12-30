/**
 * Issue #140 ステップ3: シナリオ一覧の分類絞り込みロジック
 */
const test = require("node:test");
const assert = require("node:assert/strict");

const SF = require("../js/scenario-filter.js");
const ST = require("../js/scenario-tags.js");

const VOCAB = {
  genre: new Set(ST.GENRE_TAGS),
  stage: new Set(ST.STAGE_OPTIONS),
  place: new Set(ST.PLACE_FORMAT_TAGS),
  motif: new Set(ST.MOTIF_TAGS),
  ho: new Set(ST.HO_FORMAT_TAGS),
  excludeCaution: new Set(ST.CAUTION_TAGS)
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
    stage: "現代日本",
    place_format_tags: ["クローズド"],
    motif_tags: ["呪い"],
    ho_format_tags: ["秘匿HO"],
    caution_tags: ["グロ・ゴア"],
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

test("選択ありでタグ空欄・stage null は除外", () => {
  const emptyGenre = scenario({ genre_tags: [] });
  const filters = { ...SF.emptyClassificationFilterState(), genre: ["ホラー"] };
  assert.equal(SF.matchesClassificationFilters(emptyGenre, filters), false);

  const nullStage = scenario({ stage: null });
  const stageFilters = { ...SF.emptyClassificationFilterState(), stage: ["現代日本"] };
  assert.equal(SF.matchesClassificationFilters(nullStage, stageFilters), false);
});

test("ファセット間は AND、他 facet は OR", () => {
  const s = scenario();
  const ok = {
    ...SF.emptyClassificationFilterState(),
    genre: ["ホラー"],
    place: ["クローズド"],
    motif: ["呪い"]
  };
  assert.equal(SF.matchesClassificationFilters(s, ok), true);

  const failPlace = { ...ok, place: ["シティ"] };
  assert.equal(SF.matchesClassificationFilters(s, failPlace), false);

  const failGenre = { ...ok, genre: ["コメディ", "ホラー"] };
  assert.equal(SF.matchesClassificationFilters(s, failGenre), true);

  const failGenreAnd = { ...ok, genre: ["コメディ", "ホラー"], genreMode: "and" };
  assert.equal(SF.matchesClassificationFilters(s, failGenreAnd), false);
});

test("注意要素は除外フィルタ（含むシナリオを落とす）", () => {
  const s = scenario({ caution_tags: ["グロ・ゴア", "薬物"] });
  const exclude = { ...SF.emptyClassificationFilterState(), excludeCaution: ["グロ・ゴア"] };
  assert.equal(SF.matchesClassificationFilters(s, exclude), false);

  const excludeOther = { ...SF.emptyClassificationFilterState(), excludeCaution: ["性的描写"] };
  assert.equal(SF.matchesClassificationFilters(s, excludeOther), true);
});

test("URL クエリの生成・復元と語彙外の無視", () => {
  const state = {
    genre: ["ホラー", "存在しないジャンル"],
    genreMode: "and",
    stage: ["現代日本"],
    place: ["クローズド"],
    motif: [],
    ho: ["秘匿HO"],
    excludeCaution: ["グロ・ゴア", "invalid"]
  };
  const sanitized = SF.parseClassificationFromSearchParams(
    SF.serializeClassificationToSearchParams({
      ...state,
      genre: SF.filterByVocabulary(state.genre, VOCAB.genre),
      excludeCaution: SF.filterByVocabulary(state.excludeCaution, VOCAB.excludeCaution)
    }),
    VOCAB
  );
  assert.deepEqual(sanitized.genre, ["ホラー"]);
  assert.equal(sanitized.genreMode, "and");
  assert.deepEqual(sanitized.stage, ["現代日本"]);
  assert.deepEqual(sanitized.ho, ["秘匿HO"]);
  assert.deepEqual(sanitized.excludeCaution, ["グロ・ゴア"]);

  const parsed = SF.parseClassificationFromSearchParams(
    new URLSearchParams(
      "genre=ホラー,悪タグ&genre_mode=or&stage=架空&exclude_caution=グロ・ゴア"
    ),
    VOCAB
  );
  assert.deepEqual(parsed.genre, ["ホラー"]);
  assert.equal(parsed.genreMode, "or");
  assert.deepEqual(parsed.stage, []);
  assert.deepEqual(parsed.excludeCaution, ["グロ・ゴア"]);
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
      excludeCaution: ["グロ・ゴア"]
    }),
    true
  );
});