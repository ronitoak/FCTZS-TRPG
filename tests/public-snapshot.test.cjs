const test = require("node:test");
const assert = require("node:assert/strict");

const {
  FORBIDDEN_SNAPSHOT_SUBSTRINGS,
  assertSnapshotJsonSafe,
  buildSessionsPublic,
  findForbiddenSnapshotSubstrings,
  normalizeExcludedScenarioIds,
  pickCharacterPublic,
  pickImpressionPublic,
  pickScenarioPublic
} = require("../scripts/public-snapshot-lib.cjs");

test("除外シナリオIDの正規化", () => {
  assert.deepEqual(normalizeExcludedScenarioIds([" a ", "a", "", null]), ["a"]);
  assert.deepEqual(normalizeExcludedScenarioIds({}), []);
});

test("シナリオ: 列ホワイトリストと trend_*、除外時は description null", () => {
  const row = {
    id: "s1",
    title: "T",
    system: "coc7",
    author: "A",
    min_players: 3,
    max_players: 4,
    play_time_minutes: 180,
    notes: "n",
    official_url: "https://example.com",
    description: "secret pitch",
    trend_story_chaos: 1,
    image_url: "https://evil",
    user_id: "u1"
  };
  const picked = pickScenarioPublic(row, new Set(["s1"]));
  assert.equal(picked.description, null);
  assert.equal(picked.trend_story_chaos, 1);
  assert.equal(picked.title, "T");
  assert.equal(picked.official_url, "https://example.com");
  assert.equal(Object.prototype.hasOwnProperty.call(picked, "image_url"), false);
  const open = pickScenarioPublic(row, new Set());
  assert.equal(open.description, "secret pitch");
});

test("キャラクター: テキスト項目のみ", () => {
  const picked = pickCharacterPublic({
    id: "c1",
    name: "N",
    system: "coc7",
    job: "J",
    state: "survived",
    player_id: "p1",
    image_url: "x"
  });
  assert.deepEqual(picked, {
    id: "c1",
    name: "N",
    system: "coc7",
    job: "J",
    state: "survived"
  });
});

test("感想: ネタバレは本文 null、投稿者名のみ付随情報なし", () => {
  const spoiler = pickImpressionPublic({
    id: 1,
    author: "Alice",
    author_player_id: "pl1",
    is_spoiler: true,
    body: "ネタ"
  });
  assert.equal(spoiler.body, null);
  assert.equal(spoiler.author, "Alice");
  assert.equal(Object.prototype.hasOwnProperty.call(spoiler, "author_player_id"), false);

  const plain = pickImpressionPublic({ id: 2, author: "Bob", is_spoiler: false, body: "ok" });
  assert.equal(plain.body, "ok");
});

test("セッション記録: 終了卓のみ・予定セッション除外・キャラ名のみ", () => {
  const runs = [
    { id: "r1", title: "卓A", scenario_id: "s1", status: "done", updated_at: "2026-01-02" },
    { id: "r2", title: "予定卓", scenario_id: "s1", status: "active", updated_at: "2026-01-03" }
  ];
  const runCharacters = [
    { run_id: "r1", character_id: "c1", sort_order: 1 },
    { run_id: "r1", character_id: "c2", sort_order: 0 }
  ];
  const characterById = new Map([
    ["c1", { name: "キャラB" }],
    ["c2", { name: "キャラA" }]
  ]);
  const sessions = [
    { id: "ses1", run_id: "r1", title: "完走", start: "2026-01-01T12:00:00Z", status: "done" },
    { id: "ses2", run_id: "r1", title: "予定回", start: "2099-01-01T12:00:00Z", status: "scheduled" }
  ];
  const out = buildSessionsPublic(runs, runCharacters, characterById, sessions);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "r1");
  assert.deepEqual(out[0].character_names, ["キャラA", "キャラB"]);
  assert.equal(out[0].records.length, 1);
  assert.equal(out[0].records[0].title, "完走");
  assert.equal(Object.prototype.hasOwnProperty.call(out[0], "gm_id"), false);
});

test("自己チェック: 禁止部分文字列検出", () => {
  const safe = JSON.stringify({ title: "hello" });
  assert.equal(assertSnapshotJsonSafe(safe).ok, true);
  const unsafe = JSON.stringify({ x: "https://foo.r2.dev/x" });
  assert.equal(assertSnapshotJsonSafe(unsafe).ok, false);
  assert.deepEqual(findForbiddenSnapshotSubstrings('{"image_url":null}'), ["image_url"]);
  assert.equal(FORBIDDEN_SNAPSHOT_SUBSTRINGS.includes("discord_id"), true);
});

test("buildPublicSnapshotPayload: モック Supabase で整形結果を検証", async () => {
  const { buildPublicSnapshotPayload, writePublicSnapshotFiles } = await import(
    "../scripts/build-public-snapshot.mjs"
  );
  const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
  const { join } = require("node:path");
  const { tmpdir } = require("node:os");

  const payload = await buildPublicSnapshotPayload(
    {
      fetchPage: async (path) => {
        if (path.includes("/scenarios")) {
          return [
            {
              id: "s1",
              title: "S",
              system: "coc7",
              author: "A",
              description: "d",
              image_url: "hide",
              trend_story_chaos: 2
            }
          ];
        }
        if (path.includes("/characters")) {
          return [{ id: "c1", name: "Hero", system: "coc7", job: "学者", state: "survived" }];
        }
        if (path.includes("/impressions")) {
          return [
            {
              id: 9,
              author: "X",
              author_player_id: "p",
              scenario_id: "s1",
              is_spoiler: true,
              body: "spoiler"
            }
          ];
        }
        if (path.includes("/runs")) {
          return [
            {
              id: "r1",
              title: "Run",
              scenario_id: "s1",
              status: "done",
              updated_at: "2026-01-01"
            }
          ];
        }
        if (path.includes("/run_characters")) {
          return [{ run_id: "r1", character_id: "c1", sort_order: 0 }];
        }
        if (path.includes("/sessions")) {
          return [
            {
              id: "rec1",
              run_id: "r1",
              title: "完走",
              start: "2026-01-01",
              status: "done"
            }
          ];
        }
        return [];
      }
    },
    ["s1"]
  );

  assert.equal(payload.scenarios[0].description, null);
  assert.equal(payload.impressions[0].body, null);
  assert.equal(payload.sessions[0].character_names[0], "Hero");

  const dir = mkdtempSync(join(tmpdir(), "fctzs-snap-"));
  try {
    writePublicSnapshotFiles(payload, dir);
    const imp = readFileSync(join(dir, "impressions.json"), "utf8");
    assert.equal(assertSnapshotJsonSafe(imp).ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});