/**
 * Issue #77 案A: getCharacterList と GET /api/characters の
 * character_scenarios 先行取得が Service Role 経路であること、
 * および RLS SQL 文書が 14 テーブル・2 ポリシーであることを固定する。
 * 外部 API や本番 DB には接続しない。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const root = join(__dirname, "..");
const workerSource = readFileSync(join(root, "worker", "index.js"), "utf8");
const sqlDoc = readFileSync(join(root, "docs", "sql", "rls-legacy-tables-2026-12.sql.md"), "utf8");
const dbOverview = readFileSync(join(root, "docs", "DB-overview.md"), "utf8");
const apiContract = readFileSync(join(root, "docs", "api-contract.md"), "utf8");

const LEGACY_TABLES = [
  "character_attributes",
  "character_scenarios",
  "character_skills",
  "characters",
  "comments",
  "player_availability",
  "player_profiles",
  "players",
  "posts",
  "recruitment_applicants",
  "recruitments",
  "runs",
  "scenarios",
  "sessions"
];

const REMAINING_RISK = "anon は 14 テーブルの SELECT が可能なまま（サイトで公開表示しているデータの範囲）。authenticated は全操作が可能なまま（悪用対策は Worker のチェックと案B が担う）。";

function skipFunctionSignature(source, start) {
  let i = source.indexOf("(", start);
  let paren = 0;
  let state = "code";
  for (; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (state === "code") {
      if (ch === "(") paren += 1;
      else if (ch === ")") {
        paren -= 1;
        if (paren === 0) {
          i += 1;
          break;
        }
      } else if (ch === "'" ) state = "sq";
      else if (ch === '"') state = "dq";
      else if (ch === "`") state = "tpl";
    } else if (state === "sq" || state === "dq") {
      const quote = state === "sq" ? "'" : '"';
      if (ch === "\\") i += 1;
      else if (ch === quote) state = "code";
    } else if (state === "tpl") {
      if (ch === "\\") i += 1;
      else if (ch === "`") state = "code";
    }
  }
  while (i < source.length && source[i] !== "{") i += 1;
  return i;
}

function extractAsyncFunction(source, name) {
  const marker = `async function ${name}(`;
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `${name} がありません`);
  assert.equal(source.indexOf(marker, start + marker.length), -1, `${name} が複数あります`);

  let i = skipFunctionSignature(source, start);
  let depth = 0;
  let state = "code";
  for (; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (state === "code") {
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) return source.slice(start, i + 1);
      } else if (ch === "/" && next === "/") {
        state = "line";
        i += 1;
      } else if (ch === "/" && next === "*") {
        state = "block";
        i += 1;
      } else if (ch === "'") state = "sq";
      else if (ch === '"') state = "dq";
      else if (ch === "`") state = "tpl";
    } else if (state === "line") {
      if (ch === "\n") state = "code";
    } else if (state === "block") {
      if (ch === "*" && next === "/") {
        state = "code";
        i += 1;
      }
    } else if (state === "sq" || state === "dq") {
      const quote = state === "sq" ? "'" : '"';
      if (ch === "\\") i += 1;
      else if (ch === quote) state = "code";
    } else if (state === "tpl") {
      if (ch === "\\") i += 1;
      else if (ch === "`") state = "code";
      else if (ch === "$" && next === "{") {
        i += 2;
        let expr = 1;
        let inner = "code";
        for (; i < source.length && expr > 0; i += 1) {
          const c = source[i];
          const n = source[i + 1];
          if (inner === "code") {
            if (c === "{") expr += 1;
            else if (c === "}") expr -= 1;
            else if (c === "'") inner = "sq";
            else if (c === '"') inner = "dq";
            else if (c === "`") inner = "tpl";
          } else if (inner === "sq" || inner === "dq") {
            const q = inner === "sq" ? "'" : '"';
            if (c === "\\") i += 1;
            else if (c === q) inner = "code";
          } else if (inner === "tpl") {
            if (c === "\\") i += 1;
            else if (c === "`") inner = "code";
            else if (c === "$" && n === "{") {
              expr += 1;
              i += 1;
            }
          }
        }
        i -= 1;
      }
    }
  }
  throw new Error(`${name} の末尾が見つかりません`);
}

function loadAsyncFunction(source, name, deps) {
  const decl = extractAsyncFunction(source, name);
  const keys = Object.keys(deps);
  const factory = new Function(...keys, `${decl}\nreturn ${name};`);
  return factory(...keys.map((key) => deps[key]));
}

function charactersGetBlock() {
  const start = workerSource.indexOf('url.pathname === "/api/characters"');
  const end = workerSource.indexOf('url.pathname === "/api/player_profiles"');
  assert.ok(start >= 0 && end > start);
  return workerSource.slice(start, end);
}

test("旧中核14テーブルのRLS SQLは2ポリシーとロールバックを持つ", () => {
  assert.equal(LEGACY_TABLES.length, 14);
  assert.match(sqlDoc, /2026-12-09 にユーザーが Supabase Dashboard で適用/);
  assert.match(sqlDoc, /SQL Editor/);
  assert.ok(sqlDoc.includes(REMAINING_RISK));
  assert.doesNotMatch(sqlDoc, /未適用/);

  const apply = sqlDoc.slice(sqlDoc.indexOf("## SQL"), sqlDoc.indexOf("## 確認"));
  const rollback = sqlDoc.slice(sqlDoc.indexOf("## ロールバック"));
  assert.doesNotMatch(apply, /\bGRANT\b/);
  assert.doesNotMatch(rollback, /\bGRANT\b/);
  assert.equal((apply.match(/ENABLE ROW LEVEL SECURITY/g) || []).length, 14);
  assert.equal((apply.match(/DISABLE ROW LEVEL SECURITY/g) || []).length, 0);
  assert.equal((rollback.match(/DISABLE ROW LEVEL SECURITY/g) || []).length, 14);
  assert.equal((rollback.match(/ENABLE ROW LEVEL SECURITY/g) || []).length, 0);
  assert.match(sqlDoc, /rowsecurity = false/);

  for (const table of LEGACY_TABLES) {
    assert.match(apply, new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY;`));
    for (const policy of [`fctzs_${table}_select_anon`, `fctzs_${table}_all_authenticated`]) {
      const dropAt = apply.indexOf(`DROP POLICY IF EXISTS ${policy} ON public.${table};`);
      const createAt = apply.indexOf(`CREATE POLICY ${policy} ON public.${table}`);
      assert.ok(dropAt >= 0 && createAt > dropAt, `${policy} は DROP のあと CREATE`);
      assert.doesNotMatch(apply.slice(dropAt, createAt), /CREATE POLICY/);
      const rollbackDrop = rollback.indexOf(`DROP POLICY IF EXISTS ${policy} ON public.${table};`);
      assert.ok(rollbackDrop >= 0, `ロールバックに ${policy} がありません`);
    }
    assert.match(
      apply,
      new RegExp(
        `CREATE POLICY fctzs_${table}_select_anon ON public\\.${table}\\s+FOR SELECT TO anon\\s+USING \\(true\\);`
      )
    );
    assert.match(
      apply,
      new RegExp(
        `CREATE POLICY fctzs_${table}_all_authenticated ON public\\.${table}\\s+FOR ALL TO authenticated\\s+USING \\(true\\)\\s+WITH CHECK \\(true\\);`
      )
    );
    assert.match(rollback, new RegExp(`ALTER TABLE public\\.${table} DISABLE ROW LEVEL SECURITY;`));
  }
});

test("DB概要とAPI契約に案AのRLS方針を書く", () => {
  for (const doc of [dbOverview, apiContract]) {
    assert.match(doc, /rls-legacy-tables-2026-12\.sql\.md/);
    assert.match(doc, /fctzs_<table>_select_anon/);
    assert.match(doc, /fctzs_<table>_all_authenticated/);
    assert.match(doc, /2026-12-09 にユーザーが Supabase Dashboard で適用/);
    assert.ok(doc.includes(REMAINING_RISK));
    for (const table of LEGACY_TABLES) {
      assert.ok(doc.includes(table), `${table} が文書にありません`);
    }
  }
});

test("getCharacterList は Service Role で id,name,image_url を読み、失敗時は空配列", async () => {
  const supabaseRest = loadAsyncFunction(workerSource, "supabaseRest", {});
  const sbServiceFetch = loadAsyncFunction(workerSource, "sbServiceFetch", { supabaseRest });
  const getCharacterList = loadAsyncFunction(workerSource, "getCharacterList", {
    sbServiceFetch,
    SUPABASE_TABLES: { characters: "characters" }
  });
  const fnSource = extractAsyncFunction(workerSource, "getCharacterList");
  assert.match(fnSource, /select=id,name,image_url/);
  assert.doesNotMatch(fnSource, /SUPABASE_ANON_KEY/);
  assert.doesNotMatch(fnSource, /(?<!e)sbFetch\(/);

  const calls = [];
  const original = globalThis.fetch;
  const originalError = console.error;
  console.error = () => {};
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify([
        { id: "c-1", name: "右坂", image_url: "https://img.example/a.png" }
      ])
    };
  };

  const env = {
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_ANON_KEY: "anon-key",
    SUPABASE_SERVICE_ROLE_KEY: "service-key"
  };

  try {
    const rows = await getCharacterList(env);
    assert.deepEqual(rows, [
      { id: "c-1", name: "右坂", image_url: "https://img.example/a.png" }
    ]);
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0].url,
      "https://example.supabase.co/rest/v1/characters?select=id,name,image_url"
    );
    assert.equal(calls[0].options.headers.apikey, "service-key");
    assert.equal(calls[0].options.headers.Authorization, "Bearer service-key");

    calls.length = 0;
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => "[]"
    });
    assert.deepEqual(await getCharacterList(env), []);

    globalThis.fetch = async () => ({
      ok: false,
      status: 401,
      text: async () => "{\"message\":\"denied\"}"
    });
    assert.deepEqual(await getCharacterList(env), []);

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => "not-json"
    });
    assert.deepEqual(await getCharacterList(env), []);

    globalThis.fetch = async () => {
      throw new Error("network");
    };
    assert.deepEqual(await getCharacterList(env), []);

    assert.deepEqual(await getCharacterList({
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_ANON_KEY: "anon-key"
    }), []);
  } finally {
    globalThis.fetch = original;
    console.error = originalError;
  }
});

test("character_scenarios 先行取得は Service Role で、失敗時は絞り込まない", async () => {
  const supabaseRest = loadAsyncFunction(workerSource, "supabaseRest", {});
  const sbServiceFetch = loadAsyncFunction(workerSource, "sbServiceFetch", { supabaseRest });
  const prefetch = loadAsyncFunction(workerSource, "prefetchCharacterIdsByScenario", {
    sbServiceFetch,
    SUPABASE_TABLES: { characterScenarios: "character_scenarios" }
  });
  const fnSource = extractAsyncFunction(workerSource, "prefetchCharacterIdsByScenario");
  assert.match(fnSource, /select=character_id/);
  assert.doesNotMatch(fnSource, /SUPABASE_ANON_KEY/);
  assert.doesNotMatch(fnSource, /(?<!e)sbFetch\(/);

  const calls = [];
  const original = globalThis.fetch;
  const originalError = console.error;
  console.error = () => {};
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), headers: options.headers });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify([
        { character_id: "c-1" },
        { character_id: "c-2" }
      ])
    };
  };
  const env = {
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_ANON_KEY: "anon-key",
    SUPABASE_SERVICE_ROLE_KEY: "service-key"
  };

  try {
    assert.deepEqual(await prefetch(env, "s-021"), ["c-1", "c-2"]);
    assert.equal(
      calls[0].url,
      "https://example.supabase.co/rest/v1/character_scenarios?select=character_id&scenario_id=eq.s-021"
    );
    assert.equal(calls[0].headers.apikey, "service-key");
    assert.equal(calls[0].headers.Authorization, "Bearer service-key");

    calls.length = 0;
    globalThis.fetch = async (url, options) => {
      calls.push({ url: String(url), headers: options.headers });
      return { ok: true, status: 200, text: async () => "[]" };
    };
    assert.deepEqual(await prefetch(env, "a/b"), []);
    assert.match(calls[0].url, /scenario_id=eq\.a%2Fb$/);
    assert.equal(calls[0].headers.apikey, "service-key");

    globalThis.fetch = async () => ({
      ok: false,
      status: 403,
      text: async () => "{}"
    });
    assert.equal(await prefetch(env, "s-021"), null);

    await assert.rejects(
      () => prefetch({ SUPABASE_URL: "https://example.supabase.co" }, "s-021"),
      /Service Role is not configured/
    );
  } finally {
    globalThis.fetch = original;
    console.error = originalError;
  }
});

test("GET /api/characters の本体取得は sbFetch のまま", () => {
  const block = charactersGetBlock();
  assert.match(block, /prefetchCharacterIdsByScenario\(env, scenarioId\)/);
  assert.match(block, /if \(Array\.isArray\(charIds\)\)/);
  assert.match(block, /if \(charIds\.length === 0\)/);
  assert.match(block, /JSON\.stringify\(\[\]\)/);
  assert.match(block, /await sbFetch\(env, request,apiUrl\)/);
  assert.match(block, /CHARACTER_LIST_SELECT/);
  assert.doesNotMatch(block, /SUPABASE_ANON_KEY/);
  assert.doesNotMatch(block, /sbServiceFetch\(/);
  const emptyAt = block.indexOf("JSON.stringify([])");
  const fetchAt = block.indexOf("await sbFetch(env, request,apiUrl)");
  assert.ok(emptyAt >= 0 && emptyAt < fetchAt, "0件の空配列は本体取得より前に返す");
});
