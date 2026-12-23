const test = require("node:test");
const assert = require("node:assert/strict");

const {
  FORBIDDEN_SNAPSHOT_SUBSTRINGS,
  assertSnapshotJsonSafe,
  buildOngoingPublic,
  buildPassedScenarioNamesByCharacter,
  buildPassedScenarioIdsByCharacter,
  buildSessionsPublic,
  countScenarioInterests,
  filterSnapshotCharacters,
  filterSnapshotScenarios,
  findForbiddenSnapshotSubstrings,
  formatSnapshotListCount,
  normalizeExcludedScenarioIds,
  pickCharacterPublic,
  pickImpressionPublic,
  pickPlayerPublic,
  pickRecruitPublic,
  pickScenarioPublic,
  pickSchedulePublic
} = require("../scripts/public-snapshot-lib.cjs");

test("スナップショット一覧検索: シナリオ（タイトル・作者・システム）", () => {
  const rows = [
    { id: "1", title: "Dark House", author: "Alice", system: "coc7" },
    { id: "2", title: "忍者", author: "Bob", system: "shinobigami" },
    { id: "3", title: "その他卓", author: "Carol", system: "other" }
  ];
  assert.equal(filterSnapshotScenarios(rows, "").length, 3);
  assert.deepEqual(
    filterSnapshotScenarios(rows, "dark").map((r) => r.id),
    ["1"]
  );
  assert.deepEqual(
    filterSnapshotScenarios(rows, "alice").map((r) => r.id),
    ["1"]
  );
  assert.deepEqual(
    filterSnapshotScenarios(rows, "COC7").map((r) => r.id),
    ["1"]
  );
  assert.deepEqual(
    filterSnapshotScenarios(rows, "シノビ").map((r) => r.id),
    ["2"]
  );
  assert.equal(filterSnapshotScenarios(rows, "nomatch").length, 0);
});

test("スナップショット一覧検索: キャラクター（名前・プレイヤー・システム・職業）", () => {
  const rows = [
    { id: "c1", name: "探偵太郎", system: "coc7", job: "私家探偵", player_name: "山田" },
    { id: "c2", name: "忍ハナ", system: "shinobigami", job: "くノ一", player_name: "佐藤" }
  ];
  assert.equal(filterSnapshotCharacters(rows, "  ").length, 2);
  assert.deepEqual(
    filterSnapshotCharacters(rows, "太郎").map((r) => r.id),
    ["c1"]
  );
  assert.deepEqual(
    filterSnapshotCharacters(rows, "山田").map((r) => r.id),
    ["c1"]
  );
  assert.deepEqual(
    filterSnapshotCharacters(rows, "クトゥルフ").map((r) => r.id),
    ["c1"]
  );
  assert.deepEqual(
    filterSnapshotCharacters(rows, "くノ").map((r) => r.id),
    ["c2"]
  );
});

test("スナップショット一覧件数表示", () => {
  assert.equal(formatSnapshotListCount(5, 5), "全 5 件");
  assert.equal(formatSnapshotListCount(2, 5), "2 件 / 全 5 件");
});

test("除外シナリオIDの正規化", () => {
  assert.deepEqual(normalizeExcludedScenarioIds([" a ", "a", "", null]), ["a"]);
  assert.deepEqual(normalizeExcludedScenarioIds({}), []);
});

test("シナリオ: 列ホワイトリストと trend_*、除外時は description null、気になる人数と通過キャラ", () => {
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
  const picked = pickScenarioPublic(
    row,
    new Set(["s1"]),
    3,
    [{ id: "c1", name: "Hero" }]
  );
  assert.equal(picked.description, null);
  assert.equal(picked.trend_story_chaos, 1);
  assert.equal(picked.title, "T");
  assert.equal(picked.official_url, "https://example.com");
  assert.equal(picked.interest_count, 3);
  assert.equal(picked.passed_characters.length, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(picked, "image_url"), false);
  const open = pickScenarioPublic(row, new Set());
  assert.equal(open.description, "secret pitch");
});

test("キャラクター: プレイヤー名・詳細パーツ・通過シナリオ", () => {
  const picked = pickCharacterPublic(
    {
      id: "c1",
      name: "N",
      system: "coc7",
      job: "J",
      state: "survived",
      age: 30,
      player_id: "p1",
      image_url: "x"
    },
    ["シナリオA"],
    ["s1"],
    "太郎",
    {
      attributes: [{ key: "STR", value_int: 50, value_emotion: null }],
      status_params: [{ kind: "status", label: "HP", value: 10, max: 10 }],
      skills: [{ name: "目星", display_value: 60 }]
    }
  );
  assert.equal(picked.player_name, "太郎");
  assert.deepEqual(picked.passed_scenario_ids, ["s1"]);
  assert.equal(picked.attributes[0].key, "STR");
  assert.equal(picked.status_params[0].label, "HP");
  assert.equal(picked.skills[0].name, "目星");
  assert.equal(Object.prototype.hasOwnProperty.call(picked, "player_id"), false);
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

test("セッション記録: GM・プレイヤー名・キャラリンク・終了卓のみ", () => {
  const runs = [
    {
      id: "r1",
      title: "卓A",
      scenario_id: "s1",
      status: "done",
      updated_at: "2026-01-02",
      gm_id: "gm1"
    },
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
  const playerNameById = new Map([
    ["gm1", "GM太郎"],
    ["pl1", "PL花子"]
  ]);
  const runPlayers = [{ run_id: "r1", player_id: "pl1" }];
  const out = buildSessionsPublic(
    runs,
    runCharacters,
    characterById,
    sessions,
    playerNameById,
    runPlayers
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].gm_name, "GM太郎");
  assert.deepEqual(out[0].player_names, ["PL花子"]);
  assert.equal(out[0].characters.length, 2);
  assert.deepEqual(out[0].character_names, ["キャラA", "キャラB"]);
});

test("募集: 募集主名・応募者名（IDなし）", () => {
  const nameMap = new Map([
    ["own1", "募集主"],
    ["app1", "応募者A"]
  ]);
  const picked = pickRecruitPublic(
    {
      id: "rec1",
      scenario_id: "s1",
      owner_role: "GM",
      target_count: 3,
      min_count: 2,
      deadline: "2099-01-01",
      status: "open",
      memo: "メモ",
      selection_mode: "lottery",
      owner_player_id: "own1"
    },
    "シナリオX",
    [{ applicant_role: "PL", player_id: "app1", is_selected: true }],
    "募集主",
    nameMap
  );
  assert.equal(picked.scenario_title, "シナリオX");
  assert.equal(picked.owner_name, "募集主");
  assert.equal(picked.applicants[0].name, "応募者A");
  assert.equal(picked.applicants[0].is_selected, true);
  assert.equal(Object.prototype.hasOwnProperty.call(picked, "owner_player_id"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(picked.applicants[0], "player_id"), false);
});

test("予定: 日時・シナリオ名・GM・プレイヤー名", () => {
  const row = pickSchedulePublic(
    { id: "ses1", start: "2026-05-01T12:00:00Z", status: "scheduled", run_id: "r1" },
    "タイトル",
    "卓名",
    "GM次郎",
    ["PL三郎"]
  );
  assert.deepEqual(row, {
    id: "ses1",
    start: "2026-05-01T12:00:00Z",
    scenario_title: "タイトル",
    run_title: "卓名",
    gm_name: "GM次郎",
    player_names: ["PL三郎"]
  });
});

test("プレイヤー: 名前・通過・キャラ要約・GMシナリオ", () => {
  const row = pickPlayerPublic(
    "太郎",
    ["A", "B", "A"],
    [{ id: "c1", name: "Hero", system: "coc7", job: "学生" }],
    ["GM卓"]
  );
  assert.equal(row.characters[0].name, "Hero");
  assert.deepEqual(row.passed_scenarios, ["A", "B"]);
  assert.deepEqual(row.gm_scenarios, ["GM卓"]);
});

test("気になる件数の集計", () => {
  const counts = countScenarioInterests([
    { scenario_id: "s1" },
    { scenario_id: "s1" },
    { scenario_id: "s2" }
  ]);
  assert.equal(counts.get("s1"), 2);
  assert.equal(counts.get("s2"), 1);
});

test("キャラ通過シナリオ名・IDの集計", () => {
  const map = new Map([["s1", "シナリオ1"]]);
  const byChar = buildPassedScenarioNamesByCharacter(
    [{ run_id: "r1", character_id: "c1" }],
    [{ id: "r1", status: "done", scenario_id: "s1" }],
    map
  );
  assert.deepEqual(byChar.get("c1"), ["シナリオ1"]);
  const byId = buildPassedScenarioIdsByCharacter(
    [{ run_id: "r1", character_id: "c1" }],
    [{ id: "r1", status: "done", scenario_id: "s1" }]
  );
  assert.deepEqual(byId.get("c1"), ["s1"]);
});

test("進行中卓: プレイヤー名なし", () => {
  const scenMap = new Map([["s1", "S"]]);
  const out = buildOngoingPublic(
    [{ id: "r1", title: "卓", scenario_id: "s1", status: "active" }],
    scenMap,
    [{ run_id: "r1", start: "2099-06-01T15:00:00Z", status: "scheduled" }]
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].scenario_title, "S");
  assert.equal(out[0].next_start, new Date("2099-06-01T15:00:00Z").toISOString());
});

test("自己チェック: 禁止部分文字列検出", () => {
  const safe = JSON.stringify({ title: "hello" });
  assert.equal(assertSnapshotJsonSafe(safe).ok, true);
  const unsafe = JSON.stringify({ x: "https://foo.r2.dev/x" });
  assert.equal(assertSnapshotJsonSafe(unsafe).ok, false);
  assert.deepEqual(findForbiddenSnapshotSubstrings('{"image_url":null}'), ["image_url"]);
  assert.deepEqual(findForbiddenSnapshotSubstrings('{"owner":"user_id_abc"}'), ["user_id"]);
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
        if (path.includes("/scenario_interests")) {
          return [{ scenario_id: "s1" }, { scenario_id: "s1" }];
        }
        if (path.includes("/character_scenarios")) {
          return [{ scenario_id: "s1", character_id: "c1" }];
        }
        if (path.includes("/character_attributes")) {
          return [{ character_id: "c1", key: "STR", value_int: 40, value_emotion: null }];
        }
        if (path.includes("/character_status_params")) {
          return [{ character_id: "c1", kind: "status", label: "HP", value: 8, max: 8 }];
        }
        if (path.includes("/character_skill_list")) {
          return [{ character_id: "c1", name: "目星", display_value: 50, sort_order: 1 }];
        }
        if (path.includes("/system_attributes")) {
          return [{ system: "coc7", key: "STR", label: "STR", kind: "int", sort_order: 1 }];
        }
        if (path.includes("/characters")) {
          return [
            {
              id: "c1",
              name: "Hero",
              system: "coc7",
              job: "学者",
              state: "survived",
              player_id: "p1"
            }
          ];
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
              updated_at: "2026-01-01",
              gm_id: "p1"
            },
            {
              id: "r2",
              title: "Active",
              scenario_id: "s1",
              status: "active",
              updated_at: "2026-01-02"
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
            },
            {
              id: "rec2",
              run_id: "r2",
              title: "次回",
              start: "2099-06-01T12:00:00Z",
              status: "scheduled"
            }
          ];
        }
        if (path.includes("/recruitments")) {
          return [
            {
              id: "rc1",
              scenario_id: "s1",
              owner_role: "PL",
              target_count: 2,
              deadline: "2099-01-01",
              status: "open",
              owner_player_id: "p1"
            }
          ];
        }
        if (path.includes("/recruitment_applicants")) {
          return [{ recruitment_id: "rc1", applicant_role: "GM", player_id: "p2" }];
        }
        if (path.includes("/players")) {
          return [
            { player_id: "p1", player_name: "太郎" },
            { player_id: "p2", player_name: "次郎" }
          ];
        }
        if (path.includes("/player_profiles")) {
          return [{ player_id: "p1", external_passed_scenarios: [{ id: "x", title: "部活外" }] }];
        }
        if (path.includes("/run_players")) {
          return [{ run_id: "r1", player_id: "p1" }];
        }
        return [];
      }
    },
    ["s1"]
  );

  assert.equal(payload.scenarios[0].description, null);
  assert.equal(payload.scenarios[0].interest_count, 2);
  assert.equal(payload.scenarios[0].passed_characters[0].name, "Hero");
  assert.equal(payload.impressions[0].body, null);
  assert.equal(payload.sessions[0].gm_name, "太郎");
  assert.equal(payload.characters[0].player_name, "太郎");
  assert.equal(payload.characters[0].skills[0].name, "目星");
  assert.equal(payload.characters[0].passed_scenario_names[0], "S");
  assert.equal(payload.recruit[0].owner_name, "太郎");
  assert.equal(payload.recruit[0].applicants[0].name, "次郎");
  assert.equal(payload.schedule.length, 1);
  assert.equal(payload.ongoing.length, 1);
  assert.equal(payload.players[0].passed_scenarios.includes("S"), true);
  assert.equal(payload.players[0].passed_scenarios.includes("部活外"), true);
  assert.equal(payload.players[0].characters[0].id, "c1");

  const dir = mkdtempSync(join(tmpdir(), "fctzs-snap-"));
  try {
    writePublicSnapshotFiles(payload, dir);
    const imp = readFileSync(join(dir, "impressions.json"), "utf8");
    assert.equal(assertSnapshotJsonSafe(imp).ok, true);
    const names = [
      "scenarios",
      "characters",
      "sessions",
      "impressions",
      "schedule",
      "recruit",
      "players",
      "ongoing"
    ];
    for (const name of names) {
      assert.equal(assertSnapshotJsonSafe(readFileSync(join(dir, `${name}.json`), "utf8")).ok, true);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("リポジトリの data/*.json は空配列で自己チェックを通す", () => {
  const { readFileSync } = require("node:fs");
  const { join } = require("node:path");
  const dir = join(__dirname, "..", "public-snapshot", "data");
  const names = [
    "scenarios",
    "characters",
    "sessions",
    "impressions",
    "schedule",
    "recruit",
    "players",
    "ongoing"
  ];
  for (const name of names) {
    const raw = readFileSync(join(dir, `${name}.json`), "utf8");
    assert.equal(assertSnapshotJsonSafe(raw).ok, true);
    assert.deepEqual(JSON.parse(raw), []);
  }
});

test("public-snapshot: 本サイト URL・Feedback ページへの参照がない", () => {
  const { readFileSync, readdirSync, statSync } = require("node:fs");
  const { join } = require("node:path");
  const root = join(__dirname, "..", "public-snapshot");

  function walk(dir, out = []) {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full, out);
      else out.push(full);
    }
    return out;
  }

  const files = walk(root);
  assert.equal(
    files.some((p) => p.replace(/\\/g, "/").endsWith("/feedback.html")),
    false,
    "feedback.html は含めない"
  );

  for (const file of files) {
    const raw = readFileSync(file, "utf8");
    assert.doesNotMatch(raw, /fctzs\.daruji/, `本サイト URL が残っている: ${file}`);
    if (/\.(html|js|md)$/i.test(file)) {
      assert.doesNotMatch(raw, /feedback\.html/, `Feedback ページ参照が残っている: ${file}`);
    }
  }
});