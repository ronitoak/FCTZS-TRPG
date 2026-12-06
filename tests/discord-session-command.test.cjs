const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const {
  parseSessionStart,
  normalizeSessionStreamUrl,
  suggestSessionStarts,
  buildRunChoices,
  SESSION_SLASH_COMMAND
} = require("../worker/discord-session-command.cjs");

const NOW = new Date("2026-12-06T12:00:00+09:00");

test("年なしの未来の日時は今年のまま", () => {
  const parsed = parseSessionStart("12/10 20:00", NOW);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.iso, "2026-12-10T20:00:00+09:00");
});

test("年なしで過ぎている日時は翌年になる", () => {
  const parsed = parseSessionStart("12/1 20:00", NOW);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.iso, "2027-12-01T20:00:00+09:00");
});

test("年を書いた日時はその年のまま", () => {
  const parsed = parseSessionStart("2026/12/1 20:00", NOW);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.iso, "2026-12-01T20:00:00+09:00");
});

test("存在しない日付と空の配信URLを拒む", () => {
  assert.equal(parseSessionStart("2/31 20:00", NOW).ok, false);
  assert.equal(parseSessionStart("午後8時", NOW).ok, false);
  assert.equal(normalizeSessionStreamUrl("").value, null);
  assert.equal(normalizeSessionStreamUrl("ftp://example.com").ok, false);
  assert.equal(normalizeSessionStreamUrl("https://youtube.com/live/abc").value, "https://youtube.com/live/abc");
});

test("終了済みの卓は候補に出さない", () => {
  const runs = [
    { id: "r-1", title: "進行中卓", status: "active" },
    { id: "r-2", title: "計画中卓", status: "planning" },
    { id: "r-3", title: "終了卓", status: "done" }
  ];
  const values = buildRunChoices(runs, "").map(choice => choice.value).sort();
  assert.deepEqual(values, ["r-1", "r-2"]);
  assert.equal(buildRunChoices(runs, "終了").length, 0);
});

test("卓の候補は入力で絞り、同名はIDを添える", () => {
  const runs = [
    { id: "r-1", title: "平日夜卓" },
    { id: "r-2", title: "平日夜卓" },
    { id: "r-3", title: "週末卓" }
  ];
  const choices = buildRunChoices(runs, "平日");
  assert.equal(choices.length, 2);
  assert.match(choices[0].name, /平日夜卓（r-/);
  assert.equal(choices[0].value, "r-1");
  assert.deepEqual(buildRunChoices(runs, "週末").map(choice => choice.value), ["r-3"]);
});

test("開始日時の候補は明日から4日の20:00", () => {
  const choices = suggestSessionStarts("", NOW).map(choice => choice.value);
  assert.deepEqual(choices, ["12/7 20:00", "12/8 20:00", "12/9 20:00", "12/10 20:00"]);
  const typed = suggestSessionStarts("12/15", NOW).map(choice => choice.value);
  assert.deepEqual(typed, ["12/15 20:00"]);
});

test("スラッシュコマンドは卓と開始に候補を付ける", () => {
  assert.equal(SESSION_SLASH_COMMAND.name, "session");
  const run = SESSION_SLASH_COMMAND.options.find(option => option.name === "run");
  const start = SESSION_SLASH_COMMAND.options.find(option => option.name === "start");
  assert.equal(run.autocomplete, true);
  assert.equal(run.required, true);
  assert.equal(start.autocomplete, true);
  assert.equal(start.required, true);
  const workerSource = readFileSync(join(__dirname, "..", "worker", "index.js"), "utf8");
  assert.match(workerSource, /runSessionSlashCommand/);
  assert.match(workerSource, /upsertSessionDayNg/);
  assert.match(workerSource, /System: Session Booked \(Full Day\)/);
  assert.match(workerSource, /同じ卓の同じ開始日時の予定が既にあります/);
  assert.match(workerSource, /status: "scheduled"/);
  assert.doesNotMatch(workerSource, /type: 5, data: \{ flags: 64 \}/);
});
