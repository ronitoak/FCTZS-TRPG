"use strict";

/**
 * 外部公開スナップショット用の整形・自己チェック（単体テスト対象）。
 */

const FORBIDDEN_SNAPSHOT_SUBSTRINGS = Object.freeze([
  "image_url",
  "discord_id",
  "user_id",
  "r2.dev"
]);

const SNAPSHOT_SYSTEM_LABELS = Object.freeze({
  coc6: "クトゥルフ神話TRPG 6版",
  coc7: "クトゥルフ神話TRPG 7版",
  shinobigami: "シノビガミ",
  swordworld: "ソードワールド2.5",
  other: "その他"
});

function snapshotSystemDisplayName(system) {
  const key = String(system ?? "").trim();
  return SNAPSHOT_SYSTEM_LABELS[key] || key || "";
}

function normalizeSnapshotSearchKeyword(keyword) {
  return String(keyword ?? "").trim().toLowerCase();
}

function formatSnapshotListCount(shown, total) {
  const n = Number(shown) || 0;
  const t = Number(total) || 0;
  if (n === t) return `全 ${t} 件`;
  return `${n} 件 / 全 ${t} 件`;
}

function scenarioMatchesSnapshotKeyword(scenario, keywordLower) {
  if (!keywordLower) return true;
  const title = String(scenario?.title ?? "").toLowerCase();
  const author = String(scenario?.author ?? "").toLowerCase();
  const systemKey = String(scenario?.system ?? "").toLowerCase();
  const systemLabel = snapshotSystemDisplayName(scenario?.system).toLowerCase();
  return (
    title.includes(keywordLower) ||
    author.includes(keywordLower) ||
    systemKey.includes(keywordLower) ||
    systemLabel.includes(keywordLower)
  );
}

function filterSnapshotScenarios(scenarios, keyword) {
  const list = Array.isArray(scenarios) ? scenarios : [];
  const kw = normalizeSnapshotSearchKeyword(keyword);
  if (!kw) return list.slice();
  return list.filter((row) => scenarioMatchesSnapshotKeyword(row, kw));
}

function characterMatchesSnapshotKeyword(character, keywordLower) {
  if (!keywordLower) return true;
  const name = String(character?.name ?? "").toLowerCase();
  const job = String(character?.job ?? "").toLowerCase();
  const player = String(character?.player_name ?? "").toLowerCase();
  const systemKey = String(character?.system ?? "").toLowerCase();
  const systemLabel = snapshotSystemDisplayName(character?.system).toLowerCase();
  return (
    name.includes(keywordLower) ||
    job.includes(keywordLower) ||
    player.includes(keywordLower) ||
    systemKey.includes(keywordLower) ||
    systemLabel.includes(keywordLower)
  );
}

function filterSnapshotCharacters(characters, keyword) {
  const list = Array.isArray(characters) ? characters : [];
  const kw = normalizeSnapshotSearchKeyword(keyword);
  if (!kw) return list.slice();
  return list.filter((row) => characterMatchesSnapshotKeyword(row, kw));
}

const SCENARIO_BASE_KEYS = [
  "id",
  "title",
  "system",
  "author",
  "min_players",
  "max_players",
  "play_time_minutes",
  "notes",
  "official_url",
  "description"
];

function normalizeExcludedScenarioIds(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of value) {
    const id = String(raw ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function pickScenarioPassedCharacterPublic(characterRow) {
  if (!characterRow || typeof characterRow !== "object") return null;
  const id = String(characterRow.id ?? "").trim();
  if (!id) return null;
  return {
    id,
    name: characterRow.name ?? null
  };
}

function pickScenarioPublic(
  row,
  excludedDescriptionIds,
  interestCount = 0,
  passedCharacters = []
) {
  if (!row || typeof row !== "object") return null;
  const out = {};
  for (const key of SCENARIO_BASE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(row, key)) {
      out[key] = row[key] ?? null;
    } else {
      out[key] = null;
    }
  }
  for (const [key, val] of Object.entries(row)) {
    if (key.startsWith("trend_")) {
      out[key] = val ?? null;
    }
  }
  const id = String(out.id ?? "").trim();
  if (id && excludedDescriptionIds.has(id)) {
    out.description = null;
  }
  const count = Number(interestCount);
  out.interest_count = Number.isFinite(count) && count >= 0 ? count : 0;
  const passed = Array.isArray(passedCharacters)
    ? passedCharacters.map(pickScenarioPassedCharacterPublic).filter(Boolean)
    : [];
  out.passed_characters = passed;
  return out;
}

const CHARACTER_PROFILE_KEYS = Object.freeze([
  "reading",
  "age",
  "gender",
  "height",
  "weight",
  "origin",
  "memo",
  "race",
  "original_species"
]);

function pickSystemAttributeDefPublic(row) {
  if (!row || typeof row !== "object") return null;
  return {
    system: row.system ?? null,
    key: row.key ?? null,
    label: row.label ?? null,
    sort_order: row.sort_order ?? null,
    kind: row.kind ?? null
  };
}

function pickCharacterAttributePublic(row) {
  if (!row || typeof row !== "object") return null;
  return {
    key: row.key ?? null,
    value_int: row.value_int ?? null,
    value_emotion: row.value_emotion ?? null
  };
}

function pickCharacterStatusParamPublic(row) {
  if (!row || typeof row !== "object") return null;
  return {
    kind: row.kind ?? null,
    label: row.label ?? null,
    value: row.value ?? null,
    max: row.max_value ?? row.max ?? null,
    sort_order: row.sort_order ?? null
  };
}

function pickCharacterSkillPublic(row) {
  if (!row || typeof row !== "object") return null;
  const display =
    row.display_value ?? row.override_value ?? row.base_value ?? null;
  if (display == null) return null;
  return {
    name: row.name ?? null,
    display_value: display,
    sort_order: row.sort_order ?? null
  };
}

/**
 * @param {object} row characters 行
 * @param {string[]} passedScenarioNames
 * @param {string[]} passedScenarioIds
 * @param {string|null} playerName
 * @param {{
 *   attributes?: object[];
 *   status_params?: object[];
 *   skills?: object[];
 *   system_attribute_defs?: object[];
 * }} detailParts
 */
function pickCharacterPublic(
  row,
  passedScenarioNames = [],
  passedScenarioIds = [],
  playerName = null,
  detailParts = null
) {
  if (!row || typeof row !== "object") return null;
  const names = Array.isArray(passedScenarioNames)
    ? passedScenarioNames.map((t) => String(t ?? "").trim()).filter(Boolean)
    : [];
  const scenarioIds = Array.isArray(passedScenarioIds)
    ? passedScenarioIds.map((t) => String(t ?? "").trim()).filter(Boolean)
    : [];
  const out = {
    id: row.id ?? null,
    name: row.name ?? null,
    system: row.system ?? null,
    job: row.job ?? null,
    state: row.state ?? null,
    player_name: playerName != null ? String(playerName) : null,
    passed_scenario_names: names,
    passed_scenario_ids: scenarioIds
  };
  for (const key of CHARACTER_PROFILE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(row, key)) {
      out[key] = row[key] ?? null;
    }
  }
  const parts = detailParts && typeof detailParts === "object" ? detailParts : {};
  const attrs = Array.isArray(parts.attributes)
    ? parts.attributes.map(pickCharacterAttributePublic).filter(Boolean)
    : [];
  const statusParams = Array.isArray(parts.status_params)
    ? parts.status_params.map(pickCharacterStatusParamPublic).filter(Boolean)
    : [];
  const skills = Array.isArray(parts.skills)
    ? parts.skills.map(pickCharacterSkillPublic).filter(Boolean)
    : [];
  const sysDefs = Array.isArray(parts.system_attribute_defs)
    ? parts.system_attribute_defs.map(pickSystemAttributeDefPublic).filter(Boolean)
    : [];
  if (attrs.length) out.attributes = attrs;
  if (statusParams.length) out.status_params = statusParams;
  if (skills.length) out.skills = skills;
  if (sysDefs.length) out.system_attribute_defs = sysDefs;
  return out;
}

function pickImpressionPublic(row) {
  if (!row || typeof row !== "object") return null;
  const isSpoiler = row.is_spoiler === true || row.is_spoiler === "true";
  return {
    id: row.id ?? null,
    created_at: row.created_at ?? null,
    author: row.author ?? null,
    scenario_id: row.scenario_id ?? null,
    run_id: row.run_id ?? null,
    is_spoiler: Boolean(isSpoiler),
    body: isSpoiler ? null : (row.body ?? null)
  };
}

function pickSessionCharacterLinkPublic(characterRow) {
  if (!characterRow || typeof characterRow !== "object") return null;
  const id = String(characterRow.id ?? "").trim();
  if (!id) return null;
  return { id, name: characterRow.name ?? null };
}

function buildSessionsPublic(
  runs,
  runCharacterRows,
  characterById,
  sessionRows,
  playerNameById = null,
  runPlayerRows = null
) {
  const charIdsByRun = new Map();
  for (const row of runCharacterRows || []) {
    const runId = String(row?.run_id ?? "").trim();
    const charId = String(row?.character_id ?? "").trim();
    if (!runId || !charId) continue;
    if (!charIdsByRun.has(runId)) charIdsByRun.set(runId, []);
    charIdsByRun.get(runId).push({
      sort_order: Number(row.sort_order) || 0,
      character_id: charId
    });
  }
  for (const list of charIdsByRun.values()) {
    list.sort((a, b) => a.sort_order - b.sort_order || a.character_id.localeCompare(b.character_id));
  }

  const recordsByRun = new Map();
  for (const row of sessionRows || []) {
    if (String(row?.status ?? "") !== "done") continue;
    const runId = String(row?.run_id ?? "").trim();
    if (!runId) continue;
    const rec = {
      id: row.id ?? null,
      title: row.title ?? null,
      start: row.start ?? null,
      status: "done"
    };
    if (!recordsByRun.has(runId)) recordsByRun.set(runId, []);
    recordsByRun.get(runId).push(rec);
  }
  for (const recs of recordsByRun.values()) {
    recs.sort((a, b) => String(a.start).localeCompare(String(b.start)));
  }

  const out = [];
  for (const run of runs || []) {
    if (String(run?.status ?? "") !== "done") continue;
    const runId = String(run?.id ?? "").trim();
    if (!runId) continue;
    const links = charIdsByRun.get(runId) || [];
    const character_names = [];
    const characters = [];
    const seenCharIds = new Set();
    const seenNames = new Set();
    for (const link of links) {
      const cref = characterById.get(link.character_id);
      const name = cref?.name;
      const label = name != null ? String(name).trim() : "";
      if (label && !seenNames.has(label)) {
        seenNames.add(label);
        character_names.push(label);
      }
      if (cref && !seenCharIds.has(link.character_id)) {
        seenCharIds.add(link.character_id);
        const picked = pickSessionCharacterLinkPublic({ id: link.character_id, name: cref.name });
        if (picked) characters.push(picked);
      }
    }
    const nameMap = playerNameById instanceof Map ? playerNameById : new Map();
    const runLinks = Array.isArray(runPlayerRows) ? runPlayerRows : [];
    const player_names = [];
    const seenPlayers = new Set();
    const gmId = String(run?.gm_id ?? "").trim();
    let gm_name = null;
    if (gmId && nameMap.has(gmId)) {
      gm_name = nameMap.get(gmId);
    }
    for (const link of runLinks) {
      if (String(link?.run_id ?? "") !== runId) continue;
      const pid = String(link?.player_id ?? "").trim();
      if (!pid || seenPlayers.has(pid)) continue;
      seenPlayers.add(pid);
      const pname = nameMap.get(pid);
      if (pname) player_names.push(pname);
    }
    const item = {
      id: run.id ?? null,
      title: run.title ?? null,
      scenario_id: run.scenario_id ?? null,
      gm_name: gm_name ?? null,
      player_names,
      character_names,
      characters,
      records: recordsByRun.get(runId) || []
    };
    if (Object.prototype.hasOwnProperty.call(run, "created_at")) {
      item.created_at = run.created_at ?? null;
    }
    if (Object.prototype.hasOwnProperty.call(run, "updated_at")) {
      item.updated_at = run.updated_at ?? null;
    }
    out.push(item);
  }
  out.sort((a, b) => String(b.updated_at ?? "").localeCompare(String(a.updated_at ?? "")));
  return out;
}

function normalizeParticipantRole(role) {
  const v = String(role ?? "").trim().toUpperCase();
  if (v === "GM" || v === "PL") return v;
  return null;
}

function recruitOwnerRole(recruit) {
  const direct = normalizeParticipantRole(recruit?.owner_role);
  if (direct) return direct;
  const legacy = String(recruit?.recruit_role ?? "").trim().toUpperCase();
  if (legacy === "PL") return "GM";
  if (legacy === "GM") return "PL";
  return "PL";
}

function applicantRoleForRow(applicant, recruit) {
  const direct = normalizeParticipantRole(applicant?.applicant_role);
  if (direct) return direct;
  const legacy = String(recruit?.recruit_role ?? "").trim().toUpperCase();
  if (legacy === "PL") return "PL";
  if (legacy === "GM") return "GM";
  return "PL";
}

function pickRecruitApplicantPublic(applicant, recruit, playerNameById) {
  if (!applicant || typeof applicant !== "object") return null;
  const pid = String(applicant.player_id ?? "").trim();
  const nameMap = playerNameById instanceof Map ? playerNameById : new Map();
  const name = pid ? nameMap.get(pid) || null : null;
  if (!name) return null;
  const role = applicantRoleForRow(applicant, recruit);
  const out = { name, role };
  if (applicant.is_selected === true) out.is_selected = true;
  else if (applicant.is_selected === false) out.is_selected = false;
  return out;
}

/**
 * 募集（応募者名・募集主名はプレイヤー名のみ）。
 */
function pickRecruitPublic(recruit, scenarioTitle, applicants, ownerName, playerNameById) {
  if (!recruit || typeof recruit !== "object") return null;
  const ownerRole = recruitOwnerRole(recruit);
  const plNeed = Math.max(1, Number(recruit?.target_count) || 1);
  const minRaw = Number(recruit?.min_count);
  const plMin = Number.isFinite(minRaw) && minRaw >= 1 ? Math.min(minRaw, plNeed) : plNeed;
  const list = Array.isArray(applicants) ? applicants : [];
  let gmFilledByApplicant = false;
  let plApplicantCount = 0;
  for (const row of list) {
    const role = applicantRoleForRow(row, recruit);
    if (role === "GM") gmFilledByApplicant = true;
    if (role === "PL") plApplicantCount += 1;
  }
  const gmOpen = ownerRole !== "GM" && !gmFilledByApplicant;
  const plFilled = ownerRole === "PL" ? plApplicantCount + 1 : plApplicantCount;

  let capacityLabel;
  if (plMin === plNeed) capacityLabel = `${plNeed}人`;
  else capacityLabel = `${plMin}-${plNeed}人`;

  const applicantRows = Array.isArray(applicants) ? applicants : [];
  const applicant_public = applicantRows
    .map((row) => pickRecruitApplicantPublic(row, recruit, playerNameById))
    .filter(Boolean);

  return {
    id: recruit.id ?? null,
    scenario_id: recruit.scenario_id ?? null,
    scenario_title: scenarioTitle ?? null,
    deadline: recruit.deadline ?? null,
    owner_role: ownerRole,
    owner_name: ownerName ?? null,
    status: recruit.status ?? null,
    selection_mode: recruit.selection_mode ?? null,
    memo: recruit.memo ?? null,
    capacity_label: capacityLabel,
    pl_filled: plFilled,
    pl_need: plNeed,
    gm_open: gmOpen,
    applicants: applicant_public
  };
}

/** 予定一覧（日時・シナリオ名・参加者名）。 */
function pickSchedulePublic(row, scenarioTitle, runTitle, gmName, playerNames) {
  if (!row || typeof row !== "object") return null;
  const names = Array.isArray(playerNames)
    ? playerNames.map((n) => String(n ?? "").trim()).filter(Boolean)
    : [];
  return {
    id: row.id ?? null,
    start: row.start ?? null,
    scenario_title: scenarioTitle ?? null,
    run_title: runTitle ?? null,
    gm_name: gmName ?? null,
    player_names: names
  };
}

function pickPlayerCharacterSummaryPublic(row) {
  if (!row || typeof row !== "object") return null;
  const id = String(row.id ?? "").trim();
  if (!id) return null;
  return {
    id,
    name: row.name ?? null,
    system: row.system ?? null,
    job: row.job ?? null,
    state: row.state ?? null
  };
}

/** プレイヤー名簿（名前・通過シナリオ・所持キャラ要約）。 */
function pickPlayerPublic(
  playerName,
  passedScenarioTitles,
  characterSummaries = [],
  gmScenarioTitles = []
) {
  const titles = Array.isArray(passedScenarioTitles)
    ? passedScenarioTitles.map((t) => String(t ?? "").trim()).filter(Boolean)
    : [];
  const unique = [];
  const seen = new Set();
  for (const t of titles) {
    if (seen.has(t)) continue;
    seen.add(t);
    unique.push(t);
  }
  const chars = Array.isArray(characterSummaries)
    ? characterSummaries.map(pickPlayerCharacterSummaryPublic).filter(Boolean)
    : [];
  const gmTitles = Array.isArray(gmScenarioTitles)
    ? gmScenarioTitles.map((t) => String(t ?? "").trim()).filter(Boolean)
    : [];
  const gmUnique = [];
  const gmSeen = new Set();
  for (const t of gmTitles) {
    if (gmSeen.has(t)) continue;
    gmSeen.add(t);
    gmUnique.push(t);
  }
  return {
    name: playerName ?? null,
    passed_scenarios: unique,
    characters: chars,
    gm_scenarios: gmUnique
  };
}

/**
 * キャラID → 通過済みシナリオ名（終了卓のみ）。
 */
function buildPassedScenarioIdsByCharacter(runCharacterRows, doneRuns) {
  const doneRunIds = new Set(
    (doneRuns || [])
      .filter((r) => String(r?.status ?? "") === "done")
      .map((r) => String(r.id))
      .filter(Boolean)
  );
  const scenarioByRun = new Map(
    (doneRuns || [])
      .filter((r) => doneRunIds.has(String(r.id)))
      .map((r) => [String(r.id), String(r.scenario_id ?? "").trim()])
  );
  const out = new Map();
  for (const row of runCharacterRows || []) {
    const runId = String(row?.run_id ?? "").trim();
    const charId = String(row?.character_id ?? "").trim();
    if (!runId || !charId || !doneRunIds.has(runId)) continue;
    const sid = String(scenarioByRun.get(runId) ?? "").trim();
    if (!sid) continue;
    if (!out.has(charId)) out.set(charId, []);
    const list = out.get(charId);
    if (!list.includes(sid)) list.push(sid);
  }
  return out;
}

function buildPassedScenarioNamesByCharacter(runCharacterRows, doneRuns, scenarioTitleById) {
  const doneRunIds = new Set(
    (doneRuns || [])
      .filter((r) => String(r?.status ?? "") === "done")
      .map((r) => String(r.id))
      .filter(Boolean)
  );
  const scenarioByRun = new Map(
    (doneRuns || [])
      .filter((r) => doneRunIds.has(String(r.id)))
      .map((r) => [String(r.id), scenarioTitleById.get(String(r.scenario_id)) || ""])
  );
  const out = new Map();
  for (const row of runCharacterRows || []) {
    const runId = String(row?.run_id ?? "").trim();
    const charId = String(row?.character_id ?? "").trim();
    if (!runId || !charId || !doneRunIds.has(runId)) continue;
    const title = String(scenarioByRun.get(runId) ?? "").trim();
    if (!title) continue;
    if (!out.has(charId)) out.set(charId, []);
    const list = out.get(charId);
    if (!list.includes(title)) list.push(title);
  }
  return out;
}

/**
 * 進行中卓（プレイヤー名なし・次回予定のみ）。
 */
function buildOngoingPublic(runs, scenarioTitleById, sessionRows) {
  const now = Date.now();
  const nextByRun = new Map();
  for (const row of sessionRows || []) {
    if (String(row?.status ?? "") !== "scheduled") continue;
    const runId = String(row?.run_id ?? "").trim();
    const start = row?.start ? new Date(row.start) : null;
    if (!runId || !start || Number.isNaN(start.getTime()) || start.getTime() <= now) continue;
    const prev = nextByRun.get(runId);
    if (!prev || start.getTime() < prev.getTime()) {
      nextByRun.set(runId, start);
    }
  }

  const out = [];
  for (const run of runs || []) {
    if (!run || String(run.status ?? "") === "done") continue;
    const runId = String(run.id ?? "").trim();
    if (!runId) continue;
    const next = nextByRun.get(runId);
    out.push({
      id: run.id ?? null,
      title: run.title ?? null,
      scenario_title: scenarioTitleById.get(String(run.scenario_id ?? "")) || null,
      next_start: next ? next.toISOString() : null
    });
  }
  out.sort((a, b) => String(a.title ?? "").localeCompare(String(b.title ?? ""), "ja"));
  return out;
}

function extractExternalPassedTitles(externalPassed) {
  const rows = Array.isArray(externalPassed) ? externalPassed : [];
  const titles = [];
  for (const item of rows) {
    if (!item || typeof item !== "object") continue;
    const t = String(item.title ?? "").trim();
    if (t) titles.push(t);
  }
  return titles;
}

function findForbiddenSnapshotSubstrings(jsonString, needles = FORBIDDEN_SNAPSHOT_SUBSTRINGS) {
  const hits = [];
  for (const needle of needles) {
    if (jsonString.includes(needle)) hits.push(needle);
  }
  return hits;
}

function assertSnapshotJsonSafe(jsonString, needles = FORBIDDEN_SNAPSHOT_SUBSTRINGS) {
  const hits = findForbiddenSnapshotSubstrings(jsonString, needles);
  return { ok: hits.length === 0, hits };
}

function groupRowsByCharacterId(rows, idField = "character_id") {
  const map = new Map();
  for (const row of rows || []) {
    const id = String(row?.[idField] ?? "").trim();
    if (!id) continue;
    if (!map.has(id)) map.set(id, []);
    map.get(id).push(row);
  }
  return map;
}

function countScenarioInterests(interestRows) {
  const counts = new Map();
  for (const row of interestRows || []) {
    const sid = String(row?.scenario_id ?? "").trim();
    if (!sid) continue;
    counts.set(sid, (counts.get(sid) || 0) + 1);
  }
  return counts;
}

function buildPassedCharactersByScenario(characterScenarioRows, characterById) {
  const map = new Map();
  const charMap = characterById instanceof Map ? characterById : new Map();
  for (const row of characterScenarioRows || []) {
    const sid = String(row?.scenario_id ?? "").trim();
    const cid = String(row?.character_id ?? "").trim();
    if (!sid || !cid) continue;
    if (!map.has(sid)) map.set(sid, []);
    const list = map.get(sid);
    if (list.some((c) => String(c.id) === cid)) continue;
    const cref = charMap.get(cid) || { id: cid, name: null };
    list.push({ id: cid, name: cref.name ?? null });
  }
  for (const list of map.values()) {
    list.sort((a, b) => String(a.name ?? a.id).localeCompare(String(b.name ?? b.id), "ja"));
  }
  return map;
}

module.exports = {
  FORBIDDEN_SNAPSHOT_SUBSTRINGS,
  SNAPSHOT_SYSTEM_LABELS,
  snapshotSystemDisplayName,
  normalizeSnapshotSearchKeyword,
  formatSnapshotListCount,
  filterSnapshotScenarios,
  filterSnapshotCharacters,
  normalizeExcludedScenarioIds,
  pickScenarioPublic,
  pickCharacterPublic,
  pickCharacterAttributePublic,
  pickCharacterStatusParamPublic,
  pickSystemAttributeDefPublic,
  pickCharacterSkillPublic,
  pickImpressionPublic,
  buildSessionsPublic,
  pickRecruitPublic,
  pickSchedulePublic,
  pickPlayerPublic,
  buildPassedScenarioNamesByCharacter,
  buildPassedScenarioIdsByCharacter,
  buildOngoingPublic,
  extractExternalPassedTitles,
  recruitOwnerRole,
  groupRowsByCharacterId,
  countScenarioInterests,
  buildPassedCharactersByScenario,
  findForbiddenSnapshotSubstrings,
  assertSnapshotJsonSafe
};