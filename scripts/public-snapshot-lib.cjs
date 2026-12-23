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
  const systemKey = String(character?.system ?? "").toLowerCase();
  const systemLabel = snapshotSystemDisplayName(character?.system).toLowerCase();
  return (
    name.includes(keywordLower) ||
    job.includes(keywordLower) ||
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

function pickScenarioPublic(row, excludedDescriptionIds) {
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
  return out;
}

function pickCharacterPublic(row, passedScenarioNames = []) {
  if (!row || typeof row !== "object") return null;
  const names = Array.isArray(passedScenarioNames)
    ? passedScenarioNames.map((t) => String(t ?? "").trim()).filter(Boolean)
    : [];
  return {
    id: row.id ?? null,
    name: row.name ?? null,
    system: row.system ?? null,
    job: row.job ?? null,
    state: row.state ?? null,
    passed_scenario_names: names
  };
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

function buildSessionsPublic(runs, runCharacterRows, characterById, sessionRows) {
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
    const seenNames = new Set();
    for (const link of links) {
      const name = characterById.get(link.character_id)?.name;
      const label = name != null ? String(name).trim() : "";
      if (!label || seenNames.has(label)) continue;
      seenNames.add(label);
      character_names.push(label);
    }
    const item = {
      id: run.id ?? null,
      title: run.title ?? null,
      scenario_id: run.scenario_id ?? null,
      character_names,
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

/**
 * 募集（応募者名なし・埋まり具合のみ）。
 */
function pickRecruitPublic(recruit, scenarioTitle, applicants) {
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

  return {
    id: recruit.id ?? null,
    scenario_title: scenarioTitle ?? null,
    deadline: recruit.deadline ?? null,
    owner_role: ownerRole,
    status: recruit.status ?? null,
    capacity_label: capacityLabel,
    pl_filled: plFilled,
    pl_need: plNeed,
    gm_open: gmOpen
  };
}

/** 予定一覧（日時・シナリオ名のみ）。 */
function pickSchedulePublic(row, scenarioTitle) {
  if (!row || typeof row !== "object") return null;
  return {
    id: row.id ?? null,
    start: row.start ?? null,
    scenario_title: scenarioTitle ?? null
  };
}

/** プレイヤー名簿（名前・通過シナリオ名のみ）。 */
function pickPlayerPublic(playerName, passedScenarioTitles) {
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
  return {
    name: playerName ?? null,
    passed_scenarios: unique
  };
}

/**
 * キャラID → 通過済みシナリオ名（終了卓のみ）。
 */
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
  pickImpressionPublic,
  buildSessionsPublic,
  pickRecruitPublic,
  pickSchedulePublic,
  pickPlayerPublic,
  buildPassedScenarioNamesByCharacter,
  buildOngoingPublic,
  extractExternalPassedTitles,
  recruitOwnerRole,
  findForbiddenSnapshotSubstrings,
  assertSnapshotJsonSafe
};