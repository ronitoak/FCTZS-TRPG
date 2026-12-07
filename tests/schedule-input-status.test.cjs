/**
 * 表示月の入力状況（未入力／入力済／入力完了）の判定を固定する。
 * 実装の正本は js/utils.js の aggregateScheduleInputStatus。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const root = join(__dirname, "..");
const utilsSource = readFileSync(join(root, "js", "utils.js"), "utf8");

function loadUtils() {
  const location = { search: "", pathname: "/", href: "https://example.invalid/" };
  const window = {
    FCTZS_CONFIG: {
      API_BASE: "https://example.invalid",
      SITE_URL: "https://example.invalid",
      AUTH_REDIRECT_URL: "https://example.invalid/"
    },
    location,
    supabase: null
  };
  const document = {
    readyState: "complete",
    querySelector: () => null,
    getElementById: () => null,
    createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} } }),
    addEventListener() {}
  };
  const sandbox = {
    window,
    document,
    location,
    console,
    URL,
    URLSearchParams,
    fetch: async () => ({ ok: false, status: 500, text: async () => "" })
  };
  sandbox.window.window = window;
  sandbox.window.document = document;
  vm.runInNewContext(utilsSource, sandbox);
  return sandbox.window.Utils;
}

const Utils = loadUtils();

test("入力状況は未入力・入力済・入力完了に分かれる", () => {
  const year = 2026;
  const month = 10; // 11月
  const players = [
    { player_id: "p-unset", player_name: "未入力さん" },
    { player_id: "p-partial", player_name: "入力済さん" },
    { player_id: "p-complete", player_name: "完了さん" },
    { player_id: "p-none", player_name: "ハイフンさん" }
  ];
  const rows = [
    { player_id: "p-partial", target_date: "2026-11-01", time_slot: "afternoon", status: "ok" },
    { player_id: "p-complete", target_date: "2026-11-01", time_slot: "night", status: "ng" },
    ...Array.from({ length: 30 }, (_, index) => ({
      player_id: "p-complete",
      target_date: `2026-11-${String(index + 1).padStart(2, "0")}`,
      time_slot: "afternoon",
      status: "ok"
    })),
    { player_id: "p-none", target_date: "2026-11-01", time_slot: "afternoon", status: "none" },
    { player_id: "p-none", target_date: "2026-11-01", time_slot: "night", status: "none" }
  ];

  const result = Utils.aggregateScheduleInputStatus(players, rows, year, month);
  assert.equal(result.start_date, "2026-11-01");
  assert.equal(result.end_date, "2026-11-30");
  assert.equal(result.day_count, 30);
  assert.equal(result.counts.unset, 2);
  assert.equal(result.counts.partial, 1);
  assert.equal(result.counts.complete, 1);
  assert.deepEqual(result.players.map(player => `${player.player_id}:${player.status}`), [
    "p-none:unset",
    "p-unset:unset",
    "p-partial:partial",
    "p-complete:complete"
  ]);
});

test("昼夜どちらかに○△×があればその日は入力済み", () => {
  const players = [{ player_id: "p-1", player_name: "夜だけ" }];
  const rows = Array.from({ length: 31 }, (_, index) => ({
    player_id: "p-1",
    target_date: `2026-12-${String(index + 1).padStart(2, "0")}`,
    time_slot: "night",
    status: index % 2 === 0 ? "maybe" : "ng"
  }));
  const result = Utils.aggregateScheduleInputStatus(players, rows, 2026, 11);
  assert.equal(result.players[0].status, "complete");
  assert.equal(result.counts.unset, 0);
  assert.equal(result.counts.partial, 0);
  assert.equal(result.counts.complete, 1);
});
