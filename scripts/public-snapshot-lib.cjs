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

function pickCharacterPublic(row) {
  if (!row || typeof row !== "object") return null;
  return {
    id: row.id ?? null,
    name: row.name ?? null,
    system: row.system ?? null,
    job: row.job ?? null,
    state: row.state ?? null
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
  normalizeExcludedScenarioIds,
  pickScenarioPublic,
  pickCharacterPublic,
  pickImpressionPublic,
  buildSessionsPublic,
  findForbiddenSnapshotSubstrings,
  assertSnapshotJsonSafe
};