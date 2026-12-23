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
  buildOngoingPublic,
  buildPassedCharactersByScenario,
  buildPassedScenarioIdsByCharacter,
  buildPassedScenarioNamesByCharacter,
  buildSessionsPublic,
  countScenarioInterests,
  extractExternalPassedTitles,
  groupRowsByCharacterId,
  normalizeExcludedScenarioIds,
  pickCharacterPublic,
  pickCharacterAttributePublic,
  pickCharacterSkillPublic,
  pickCharacterStatusParamPublic,
  pickImpressionPublic,
  pickPlayerPublic,
  pickRecruitPublic,
  pickScenarioPublic,
  pickSchedulePublic,
  pickSystemAttributeDefPublic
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
  runCharacters: "run_characters",
  runPlayers: "run_players",
  players: "players",
  playerProfiles: "player_profiles",
  characterScenarios: "character_scenarios",
  characterAttributes: "character_attributes",
  characterStatusParams: "character_status_params",
  characterSkillList: "character_skill_list",
  systemAttributes: "system_attributes",
  scenarioInterests: "scenario_interests",
  recruitments: "recruitments",
  recruitmentApplicants: "recruitment_applicants"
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

function scenarioTitleById(scenarioRows) {
  const map = new Map();
  for (const row of asRows(scenarioRows)) {
    const id = String(row?.id ?? "").trim();
    if (!id) continue;
    map.set(id, row.title ?? null);
  }
  return map;
}

function isActiveRecruitment(recruit) {
  if (!recruit) return false;
  if (recruit.status === "open" || recruit.status === "fulfilled") return true;
  if (
    recruit.status === "closed" &&
    String(recruit.selection_mode) === "lottery" &&
    !recruit.lottery_drawn_at
  ) {
    return true;
  }
  return false;
}

/**
 * @param {{ fetchPage: (path: string) => Promise<unknown> }} deps
 * @param {string[]} excludedScenarioIds
 */
export async function buildPublicSnapshotPayload(deps, excludedScenarioIds) {
  const excludedSet = new Set(normalizeExcludedScenarioIds(excludedScenarioIds));

  const [scenarioRows, characterRows, impressionRows, allRuns, allSessions] = await Promise.all([
    deps.fetchPage(`/${TABLES.scenarios}?select=*&order=title.asc`),
    deps.fetchPage(
      `/${TABLES.characters}?select=id,name,reading,system,job,state,age,gender,height,weight,origin,memo,race,original_species,player_id&order=id.desc`
    ),
    deps.fetchPage(`/${TABLES.impressions}?select=*&order=created_at.desc`),
    deps.fetchPage(
      `/${TABLES.runs}?select=id,title,scenario_id,status,updated_at,gm_id&order=updated_at.desc`
    ),
    deps.fetchPage(`/${TABLES.sessions}?select=id,run_id,title,start,status&order=start.asc`)
  ]);

  const [
    interestRows,
    characterScenarioRows,
    allCharAttributes,
    allStatusParams,
    allSkillRows,
    systemAttrRows
  ] = await Promise.all([
    deps.fetchPage(`/${TABLES.scenarioInterests}?select=scenario_id`),
    deps.fetchPage(
      `/${TABLES.characterScenarios}?select=scenario_id,character_id`
    ),
    deps.fetchPage(
      `/${TABLES.characterAttributes}?select=character_id,key,value_int,value_emotion`
    ),
    deps.fetchPage(
      `/${TABLES.characterStatusParams}?select=character_id,kind,label,value,max_value,sort_order&order=kind.asc,sort_order.asc`
    ),
    deps.fetchPage(
      `/${TABLES.characterSkillList}?select=character_id,name,sort_order,base_value,override_value,display_value`
    ),
    deps.fetchPage(
      `/${TABLES.systemAttributes}?select=system,key,label,kind,sort_order&order=system.asc,sort_order.asc`
    )
  ]);

  const interestCountByScenario = countScenarioInterests(interestRows);
  const attrsByChar = groupRowsByCharacterId(allCharAttributes);
  const statusByChar = groupRowsByCharacterId(allStatusParams);
  const skillsByChar = groupRowsByCharacterId(allSkillRows);
  const systemDefsBySystem = new Map();
  for (const row of asRows(systemAttrRows)) {
    const sys = String(row?.system ?? "").trim();
    if (!sys) continue;
    if (!systemDefsBySystem.has(sys)) systemDefsBySystem.set(sys, []);
    const picked = pickSystemAttributeDefPublic(row);
    if (picked) systemDefsBySystem.get(sys).push(picked);
  }

  const scenarioTitleMap = scenarioTitleById(scenarioRows);
  const runs = asRows(allRuns);
  const sessionRows = asRows(allSessions);

  const doneRuns = runs.filter((r) => String(r?.status ?? "") === "done");
  const runIds = doneRuns.map((r) => String(r.id)).filter(Boolean);
  let runCharacterRows = [];
  let doneSessionRows = sessionRows;
  if (runIds.length > 0) {
    const encoded = runIds.map(encodeURIComponent).join(",");
    runCharacterRows = asRows(
      await deps.fetchPage(
        `/${TABLES.runCharacters}?select=run_id,character_id,sort_order&run_id=in.(${encoded})&order=sort_order.asc`
      )
    );
    doneSessionRows = sessionRows.filter((s) => runIds.includes(String(s.run_id)));
  }

  const characterById = new Map(
    asRows(characterRows).map((row) => [String(row.id), { name: row.name }])
  );
  const passedCharsByScenario = buildPassedCharactersByScenario(
    characterScenarioRows,
    characterById
  );

  const passedByChar = buildPassedScenarioNamesByCharacter(
    runCharacterRows,
    doneRuns,
    scenarioTitleMap
  );
  const passedIdsByChar = buildPassedScenarioIdsByCharacter(runCharacterRows, doneRuns);
  for (const row of asRows(characterScenarioRows)) {
    const cid = String(row?.character_id ?? "").trim();
    const sid = String(row?.scenario_id ?? "").trim();
    if (!cid || !sid) continue;
    if (!passedIdsByChar.has(cid)) passedIdsByChar.set(cid, []);
    const list = passedIdsByChar.get(cid);
    if (!list.includes(sid)) list.push(sid);
  }

  const scenarios = asRows(scenarioRows)
    .map((row) => {
      const sid = String(row?.id ?? "").trim();
      const passed = passedCharsByScenario.get(sid) || [];
      const interest = interestCountByScenario.get(sid) || 0;
      return pickScenarioPublic(row, excludedSet, interest, passed);
    })
    .filter(Boolean);

  const [playerRowsEarly] = await Promise.all([
    deps.fetchPage(`/${TABLES.players}?select=player_id,player_name&order=player_name.asc`)
  ]);
  const playerNameById = new Map(
    asRows(playerRowsEarly).map((p) => [String(p.player_id), p.player_name ?? null])
  );

  const characters = asRows(characterRows)
    .map((row) => {
      const cid = String(row.id);
      const pid = String(row.player_id ?? "").trim();
      const playerName = pid ? playerNameById.get(pid) ?? null : null;
      const passedNames = [...(passedByChar.get(cid) || [])];
      const passedIds = [...(passedIdsByChar.get(cid) || [])];
      for (const sid of passedIds) {
        const title = scenarioTitleMap.get(sid);
        if (title && !passedNames.includes(title)) passedNames.push(title);
      }
      const sys = String(row.system ?? "").trim();
      const detailParts = {
        attributes: (attrsByChar.get(cid) || [])
          .map(pickCharacterAttributePublic)
          .filter(Boolean),
        status_params: (statusByChar.get(cid) || [])
          .map(pickCharacterStatusParamPublic)
          .filter(Boolean),
        skills: (skillsByChar.get(cid) || []).map(pickCharacterSkillPublic).filter(Boolean),
        system_attribute_defs: systemDefsBySystem.get(sys) || []
      };
      return pickCharacterPublic(row, passedNames, passedIds, playerName, detailParts);
    })
    .filter(Boolean);
  const impressions = asRows(impressionRows).map(pickImpressionPublic).filter(Boolean);
  const [recruitmentRows, applicantRows, profileRows, runPlayerRows] = await Promise.all([
    deps.fetchPage(
      `/${TABLES.recruitments}?select=id,scenario_id,owner_role,recruit_role,target_count,min_count,deadline,selection_mode,lottery_drawn_at,status,created_at,memo,owner_player_id&order=created_at.desc`
    ),
    deps.fetchPage(
      `/${TABLES.recruitmentApplicants}?select=recruitment_id,applicant_role,player_id,is_selected`
    ),
    deps.fetchPage(
      `/${TABLES.playerProfiles}?select=player_id,external_passed_scenarios`
    ),
    deps.fetchPage(`/${TABLES.runPlayers}?select=run_id,player_id`)
  ]);

  const playerRows = playerRowsEarly;

  const sessions = buildSessionsPublic(
    doneRuns,
    runCharacterRows,
    characterById,
    doneSessionRows,
    playerNameById,
    runPlayerRows
  );

  const scheduledSessions = sessionRows.filter((s) => String(s?.status ?? "") === "scheduled");
  const runById = new Map(runs.map((r) => [String(r.id), r]));
  const playersByRun = new Map();
  for (const link of asRows(runPlayerRows)) {
    const runId = String(link?.run_id ?? "").trim();
    const pid = String(link?.player_id ?? "").trim();
    if (!runId || !pid) continue;
    if (!playersByRun.has(runId)) playersByRun.set(runId, []);
    const name = playerNameById.get(pid);
    if (name) playersByRun.get(runId).push(name);
  }
  const schedule = scheduledSessions
    .map((row) => {
      const run = runById.get(String(row.run_id));
      const title = scenarioTitleMap.get(String(run?.scenario_id ?? "")) || run?.title || null;
      const gmId = String(run?.gm_id ?? "").trim();
      const gmName = gmId ? playerNameById.get(gmId) ?? null : null;
      const plNames = playersByRun.get(String(row.run_id)) || [];
      return pickSchedulePublic(row, title, run?.title ?? null, gmName, plNames);
    })
    .filter(Boolean)
    .sort((a, b) => String(a.start).localeCompare(String(b.start)));

  const ongoing = buildOngoingPublic(runs, scenarioTitleMap, sessionRows);

  const applicantsByRecruitment = new Map();
  for (const row of asRows(applicantRows)) {
    const id = String(row?.recruitment_id ?? "").trim();
    if (!id) continue;
    if (!applicantsByRecruitment.has(id)) applicantsByRecruitment.set(id, []);
    applicantsByRecruitment.get(id).push(row);
  }

  const recruit = asRows(recruitmentRows)
    .filter(isActiveRecruitment)
    .map((row) => {
      const scenarioTitle =
        scenarioTitleMap.get(String(row.scenario_id ?? "")) || null;
      const applicants = applicantsByRecruitment.get(String(row.id)) || [];
      const ownerId = String(row.owner_player_id ?? "").trim();
      const ownerName = ownerId ? playerNameById.get(ownerId) ?? null : null;
      return pickRecruitPublic(row, scenarioTitle, applicants, ownerName, playerNameById);
    })
    .filter(Boolean);

  const profilesByPlayer = new Map(
    asRows(profileRows).map((p) => [String(p.player_id), p])
  );
  const doneRunIds = new Set(doneRuns.map((r) => String(r.id)));
  const passedTitlesByPlayer = new Map();
  for (const link of asRows(runPlayerRows)) {
    const runId = String(link?.run_id ?? "").trim();
    const playerId = String(link?.player_id ?? "").trim();
    if (!runId || !playerId || !doneRunIds.has(runId)) continue;
    const run = runs.find((r) => String(r.id) === runId);
    const title = scenarioTitleMap.get(String(run?.scenario_id ?? "")) || "";
    if (!title) continue;
    if (!passedTitlesByPlayer.has(playerId)) passedTitlesByPlayer.set(playerId, []);
    const list = passedTitlesByPlayer.get(playerId);
    if (!list.includes(title)) list.push(title);
  }

  const charactersByPlayerId = new Map();
  for (const ch of asRows(characterRows)) {
    const pid = String(ch.player_id ?? "").trim();
    if (!pid) continue;
    if (!charactersByPlayerId.has(pid)) charactersByPlayerId.set(pid, []);
    charactersByPlayerId.get(pid).push(ch);
  }
  const gmTitlesByPlayer = new Map();
  for (const link of asRows(runPlayerRows)) {
    const runId = String(link?.run_id ?? "").trim();
    const playerId = String(link?.player_id ?? "").trim();
    if (!runId || !playerId) continue;
    const run = runs.find((r) => String(r.id) === runId);
    if (String(run?.gm_id ?? "") !== playerId) continue;
    const title = scenarioTitleMap.get(String(run?.scenario_id ?? "")) || "";
    if (!title) continue;
    if (!gmTitlesByPlayer.has(playerId)) gmTitlesByPlayer.set(playerId, []);
    const list = gmTitlesByPlayer.get(playerId);
    if (!list.includes(title)) list.push(title);
  }

  const players = asRows(playerRows)
    .map((row) => {
      const playerId = String(row.player_id ?? "").trim();
      const fromRuns = passedTitlesByPlayer.get(playerId) || [];
      const profile = profilesByPlayer.get(playerId);
      const external = extractExternalPassedTitles(profile?.external_passed_scenarios);
      const charSummaries = charactersByPlayerId.get(playerId) || [];
      const gmTitles = gmTitlesByPlayer.get(playerId) || [];
      return pickPlayerPublic(
        row.player_name,
        [...fromRuns, ...external],
        charSummaries,
        gmTitles
      );
    })
    .filter((p) => p.name);

  return {
    scenarios,
    characters,
    sessions,
    impressions,
    schedule,
    recruit,
    players,
    ongoing
  };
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
    impressions: payload.impressions,
    schedule: payload.schedule,
    recruit: payload.recruit,
    players: payload.players,
    ongoing: payload.ongoing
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
    `Wrote public-snapshot/data/*.json (scenarios=${payload.scenarios.length}, characters=${payload.characters.length}, sessions=${payload.sessions.length}, impressions=${payload.impressions.length}, schedule=${payload.schedule.length}, recruit=${payload.recruit.length}, players=${payload.players.length}, ongoing=${payload.ongoing.length})`
  );
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isDirectRun) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}