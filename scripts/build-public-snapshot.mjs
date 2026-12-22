/**
 * Supabase（Service Role）から読み取り、public-snapshot/data/*.json を生成する。
 *
 * 環境変数: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  assertSnapshotJsonSafe,
  buildSessionsPublic,
  normalizeExcludedScenarioIds,
  pickCharacterPublic,
  pickImpressionPublic,
  pickScenarioPublic
} = require("./public-snapshot-lib.cjs");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = join(root, "public-snapshot", "data");
const exclusionsPath = join(root, "scripts", "public-snapshot-exclusions.json");

const TABLES = {
  scenarios: "scenarios",
  characters: "characters",
  runs: "runs",
  sessions: "sessions",
  impressions: "impressions",
  runCharacters: "run_characters"
};

/**
 * @param {{ SUPABASE_URL?: string; SUPABASE_SERVICE_ROLE_KEY?: string }} env
 * @param {string} pathAndQuery
 */
async function supabaseServiceFetch(env, pathAndQuery) {
  const base = String(env.SUPABASE_URL || "").replace(/\/$/, "");
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) {
    throw new Error("SUPABASE_URL と SUPABASE_SERVICE_ROLE_KEY が必要です");
  }
  const url = `${base}/rest/v1${pathAndQuery.startsWith("/") ? pathAndQuery : `/${pathAndQuery}`}`;
  const res = await fetch(url, {
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      Accept: "application/json"
    }
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Supabase ${res.status}: ${text.slice(0, 500)}`);
  }
  return JSON.parse(text);
}

/**
 * @param {unknown} rows
 */
function asRows(rows) {
  return Array.isArray(rows) ? rows : [];
}

/**
 * @param {{ fetchPage: (path: string) => Promise<unknown> }} deps
 * @param {string[]} excludedScenarioIds
 */
export async function buildPublicSnapshotPayload(deps, excludedScenarioIds) {
  const excludedSet = new Set(normalizeExcludedScenarioIds(excludedScenarioIds));

  const [scenarioRows, characterRows, impressionRows] = await Promise.all([
    deps.fetchPage(`/${TABLES.scenarios}?select=*&order=title.asc`),
    deps.fetchPage(
      `/${TABLES.characters}?select=id,name,system,job,state&order=id.desc`
    ),
    deps.fetchPage(`/${TABLES.impressions}?select=*&order=created_at.desc`)
  ]);

  const runs = asRows(
    await deps.fetchPage(`/${TABLES.runs}?select=id,title,scenario_id,status,created_at,updated_at&status=eq.done&order=updated_at.desc`)
  );
  const runIds = runs.map((r) => String(r.id)).filter(Boolean);
  let runCharacterRows = [];
  let sessionRows = [];
  if (runIds.length > 0) {
    const encoded = runIds.map(encodeURIComponent).join(",");
    [runCharacterRows, sessionRows] = await Promise.all([
      deps.fetchPage(
        `/${TABLES.runCharacters}?select=run_id,character_id,sort_order&run_id=in.(${encoded})&order=sort_order.asc`
      ),
      deps.fetchPage(
        `/${TABLES.sessions}?select=id,run_id,title,start,status&run_id=in.(${encoded})&order=start.asc`
      )
    ]);
    runCharacterRows = asRows(runCharacterRows);
    sessionRows = asRows(sessionRows);
  }

  const characterById = new Map(
    asRows(characterRows).map((row) => [String(row.id), { name: row.name }])
  );

  const scenarios = asRows(scenarioRows)
    .map((row) => pickScenarioPublic(row, excludedSet))
    .filter(Boolean);
  const characters = asRows(characterRows).map(pickCharacterPublic).filter(Boolean);
  const impressions = asRows(impressionRows).map(pickImpressionPublic).filter(Boolean);
  const sessions = buildSessionsPublic(
    runs,
    runCharacterRows,
    characterById,
    sessionRows
  );

  return { scenarios, characters, sessions, impressions };
}

/**
 * @param {Record<string, unknown>} payload
 * @param {string} outDir
 */
export function writePublicSnapshotFiles(payload, outDir) {
  mkdirSync(outDir, { recursive: true });
  const files = {
    scenarios: payload.scenarios,
    characters: payload.characters,
    sessions: payload.sessions,
    impressions: payload.impressions
  };
  for (const [name, data] of Object.entries(files)) {
    const json = JSON.stringify(data, null, 2);
    const hits = assertSnapshotJsonSafe(json);
    if (!hits.ok) {
      const err = new Error(`自己チェック失敗 (${name}.json): ${hits.hits.join(", ")}`);
      err.hits = hits.hits;
      throw err;
    }
    writeFileSync(join(outDir, `${name}.json`), `${json}\n`, "utf8");
  }
}

function loadExclusions() {
  try {
    const raw = readFileSync(exclusionsPath, "utf8");
    return normalizeExcludedScenarioIds(JSON.parse(raw));
  } catch {
    return [];
  }
}

async function main() {
  const excluded = loadExclusions();
  const payload = await buildPublicSnapshotPayload(
    {
      fetchPage: (path) => supabaseServiceFetch(process.env, path)
    },
    excluded
  );
  writePublicSnapshotFiles(payload, dataDir);
  const cssDir = join(root, "public-snapshot", "css");
  mkdirSync(cssDir, { recursive: true });
  copyFileSync(join(root, "css", "style.css"), join(cssDir, "style.css"));
  console.log(
    `Wrote public-snapshot/data/*.json (scenarios=${payload.scenarios.length}, characters=${payload.characters.length}, sessions=${payload.sessions.length}, impressions=${payload.impressions.length})`
  );
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isDirectRun) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}