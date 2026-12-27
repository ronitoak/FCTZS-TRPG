const test = require("node:test");
const assert = require("node:assert/strict");

const Vote = require("../worker/vote.cjs");

const CANDIDATES_START_MS = Date.parse("2026-12-28T07:30:00+09:00");
const BALLOT_END_MS = Date.parse("2026-12-31T23:59:59+09:00");
const RESULTS_START_MS = Date.parse("2027-01-01T00:00:00+09:00");

test("セリフ候補 API は公開時刻未設定なら閉じたまま", () => {
  const unset = Vote.resolveQuoteCandidatesGate({}, CANDIDATES_START_MS);
  assert.equal(unset.open, false);
  const env = { VOTE_QUOTE_CANDIDATES_START: "2026-12-28T07:30:00+09:00" };
  const before = Vote.resolveQuoteCandidatesGate(env, CANDIDATES_START_MS - 1);
  assert.equal(before.open, false);
  const at = Vote.resolveQuoteCandidatesGate(env, CANDIDATES_START_MS);
  assert.equal(at.open, true);
});

test("セリフ投票は公開〜年末のみ受付", () => {
  const env = { VOTE_QUOTE_CANDIDATES_START: "2026-12-28T07:30:00+09:00" };
  const tooEarly = Vote.resolveQuoteBallotWindow(env, CANDIDATES_START_MS - 1);
  assert.equal(tooEarly.open, false);
  const mid = Vote.resolveQuoteBallotWindow(env, CANDIDATES_START_MS + 60_000);
  assert.equal(mid.open, true);
  const tooLate = Vote.resolveQuoteBallotWindow(env, BALLOT_END_MS + 1);
  assert.equal(tooLate.open, false);
});

test("総合結果は 2027-01-01 0:00 JST 以降のみ公開", () => {
  const before = Vote.resolveVoteResultsGate({}, RESULTS_START_MS - 1);
  assert.equal(before.open, false);
  const at = Vote.resolveVoteResultsGate({}, RESULTS_START_MS);
  assert.equal(at.open, true);
});

test("キャラ・シナリオは順位点（3/2/1）と票数を集計する", () => {
  const ballots = [
    { character_ids: ["c-a", "c-b"], scenario_ids: ["s-1", "s-2", "s-3"] },
    { character_ids: ["c-a", "c-c"], scenario_ids: ["s-1"] }
  ];
  const charAgg = Vote.aggregateRankedDepartment(ballots, "character_ids");
  const characters = Vote.buildRankedResults(charAgg.pointMap, charAgg.voteMap, new Map([
    ["c-a", { name: "Alpha", image_url: null }],
    ["c-b", { name: "Beta", image_url: null }],
    ["c-c", { name: "Gamma", image_url: null }]
  ]));
  const leader = characters.find(row => row.id === "c-a");
  assert.equal(leader.points, 6);
  assert.equal(leader.votes, 2);
  assert.equal(leader.rank, 1);

  const scAgg = Vote.aggregateRankedDepartment(ballots, "scenario_ids");
  const scenarios = Vote.buildRankedResults(scAgg.pointMap, scAgg.voteMap, new Map([
    ["s-1", { name: "One", image_url: null }]
  ]));
  const s1 = scenarios.find(row => row.id === "s-1");
  assert.equal(s1.points, 6);
  assert.equal(s1.votes, 2);
});

test("NPC はシナリオ名と NPC 名の組で票数集計", () => {
  const npc = Vote.aggregateNpcResults([
    { npc_scenario: "館", npc_name: "執事" },
    { npc_scenario: "館", npc_name: "執事" },
    { npc_scenario: "街", npc_name: "警官" }
  ]);
  assert.equal(npc[0].votes, 2);
  assert.equal(npc[0].npc_scenario, "館");
  assert.equal(npc[0].npc_name, "執事");
});

test("セリフ部門は票数順・候補メタを含む", () => {
  const quoteMeta = new Map([
    ["q-1", { body: "セリフA", character_id: "c-1", character_name: "太郎", character_image_url: "https://ex/img.png" }]
  ]);
  const quotes = Vote.aggregateQuoteResults([
    { quote_id: "q-1" },
    { quote_id: "q-1" },
    { quote_id: "q-2" }
  ], quoteMeta);
  assert.equal(quotes[0].id, "q-1");
  assert.equal(quotes[0].votes, 2);
  assert.equal(quotes[0].body, "セリフA");
  assert.equal(quotes[0].character_name, "太郎");
});

test("POST セリフ投票 body は quote_id 必須", () => {
  assert.equal(Vote.parseQuoteBallotBody({}).error, "quote_id required");
  assert.deepEqual(Vote.parseQuoteBallotBody({ quote_id: "abc" }), { quoteId: "abc" });
});

test("キャラ画像 URL は R2 デフォルトとレガシー id を扱う", () => {
  const url = Vote.resolveCharacterImageUrl({
    characterId: "c-200",
    imageUrlFromDb: null,
    defaultImageUrl: "https://r2/default.png",
    siteUrl: "https://site.test"
  });
  assert.equal(url, "https://r2/default.png");
  const legacy = Vote.resolveCharacterImageUrl({
    characterId: "c-10",
    imageUrlFromDb: null,
    defaultImageUrl: "https://r2/default.png",
    siteUrl: "https://site.test"
  });
  assert.equal(legacy, "https://site.test/img/character/c-10.png");
});