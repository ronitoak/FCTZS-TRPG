"use strict";

// 公開時刻は未定。VOTE_QUOTE_CANDIDATES_START を設定するまで閉じたまま。
const DEFAULT_VOTE_QUOTE_CANDIDATES_START = null;
const DEFAULT_VOTE_QUOTE_BALLOT_END = "2026-12-31T23:59:59+09:00";
const DEFAULT_VOTE_RESULTS_START = "2027-01-01T00:00:00+09:00";
const DEFAULT_VOTE_YEAR = 2026;
const RANK_POINTS = [3, 2, 1];

function resolveVoteYear(env) {
  return Number.parseInt(env?.VOTE_YEAR || String(DEFAULT_VOTE_YEAR), 10) || DEFAULT_VOTE_YEAR;
}

function resolveQuoteCandidatesGate(env, nowMs = Date.now()) {
  const startsAt = env?.VOTE_QUOTE_CANDIDATES_START || DEFAULT_VOTE_QUOTE_CANDIDATES_START;
  const startMs = Date.parse(startsAt);
  const open = Number.isFinite(startMs) && nowMs >= startMs;
  return { open, startsAt, year: resolveVoteYear(env) };
}

function resolveQuoteBallotWindow(env, nowMs = Date.now()) {
  const startsAt = env?.VOTE_QUOTE_CANDIDATES_START || DEFAULT_VOTE_QUOTE_CANDIDATES_START;
  const endsAt = env?.VOTE_QUOTE_BALLOT_END || DEFAULT_VOTE_QUOTE_BALLOT_END;
  const startMs = Date.parse(startsAt);
  const endMs = Date.parse(endsAt);
  const open = Number.isFinite(startMs)
    && Number.isFinite(endMs)
    && nowMs >= startMs
    && nowMs <= endMs;
  return { open, startsAt, endsAt, year: resolveVoteYear(env) };
}

function resolveVoteResultsGate(env, nowMs = Date.now()) {
  const startsAt = env?.VOTE_RESULTS_START || DEFAULT_VOTE_RESULTS_START;
  const startMs = Date.parse(startsAt);
  const open = Number.isFinite(startMs) && nowMs >= startMs;
  return { open, startsAt, year: resolveVoteYear(env) };
}

const KNOWN_LEGACY_CHARACTER_IDS = new Set(["default", "barry", "kuon_karin1", "kuon_karin2"]);

function resolveCharacterImageUrl({ characterId, imageUrlFromDb, defaultImageUrl, siteUrl }) {
  if (characterId && String(characterId).startsWith("http")) return String(characterId);
  if (imageUrlFromDb) return String(imageUrlFromDb);
  if (!characterId) return defaultImageUrl;
  const idStr = String(characterId);
  const numMatch = idStr.match(/\d+/);
  if (numMatch) {
    const num = Number.parseInt(numMatch[0], 10);
    if (num > 137) return defaultImageUrl;
  } else if (!KNOWN_LEGACY_CHARACTER_IDS.has(idStr)) {
    return defaultImageUrl;
  }
  const base = String(siteUrl || "").replace(/\/+$/, "");
  return `${base}/img/character/${encodeURIComponent(idStr)}.png`;
}

function aggregateRankedDepartment(ballots, fieldName) {
  const pointMap = new Map();
  const voteMap = new Map();
  for (const ballot of ballots) {
    const ids = ballot?.[fieldName];
    if (!Array.isArray(ids)) continue;
    const seen = new Set();
    ids.forEach((rawId, index) => {
      const id = String(rawId || "").trim();
      if (!id) return;
      const pts = RANK_POINTS[index] || 0;
      pointMap.set(id, (pointMap.get(id) || 0) + pts);
      seen.add(id);
    });
    seen.forEach(id => {
      voteMap.set(id, (voteMap.get(id) || 0) + 1);
    });
  }
  return { pointMap, voteMap };
}

function buildRankedResults(pointMap, voteMap, metaById) {
  const ids = new Set([...pointMap.keys(), ...voteMap.keys()]);
  const rows = [...ids].map(id => {
    const meta = metaById.get(id) || {};
    return {
      id,
      name: meta.name ?? id,
      image_url: meta.image_url ?? null,
      points: pointMap.get(id) || 0,
      votes: voteMap.get(id) || 0
    };
  });
  rows.sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (b.votes !== a.votes) return b.votes - a.votes;
    return String(a.name).localeCompare(String(b.name), "ja");
  });
  return rows.map((row, index) => ({ ...row, rank: index + 1 }));
}

function aggregateNpcResults(ballots) {
  const map = new Map();
  for (const ballot of ballots) {
    const npcScenario = String(ballot?.npc_scenario ?? "").trim();
    const npcName = String(ballot?.npc_name ?? "").trim();
    if (!npcScenario && !npcName) continue;
    const key = `${npcScenario}\u0000${npcName}`;
    map.set(key, (map.get(key) || 0) + 1);
  }
  return [...map.entries()]
    .map(([key, votes]) => {
      const sep = key.indexOf("\u0000");
      return {
        npc_scenario: key.slice(0, sep),
        npc_name: key.slice(sep + 1),
        votes
      };
    })
    .sort((a, b) => {
      if (b.votes !== a.votes) return b.votes - a.votes;
      const sc = a.npc_scenario.localeCompare(b.npc_scenario, "ja");
      if (sc !== 0) return sc;
      return a.npc_name.localeCompare(b.npc_name, "ja");
    });
}

function aggregateQuoteResults(quoteBallots, quoteMetaById) {
  const map = new Map();
  for (const row of quoteBallots) {
    const quoteId = String(row?.quote_id || "").trim();
    if (!quoteId) continue;
    map.set(quoteId, (map.get(quoteId) || 0) + 1);
  }
  const items = [...map.entries()].map(([id, votes]) => {
    const meta = quoteMetaById.get(id) || {};
    return {
      id,
      votes,
      body: meta.body ?? null,
      character_id: meta.character_id ?? null,
      character_name: meta.character_name ?? null,
      character_image_url: meta.character_image_url ?? null
    };
  });
  items.sort((a, b) => {
    if (b.votes !== a.votes) return b.votes - a.votes;
    return String(a.id).localeCompare(String(b.id));
  });
  return items.map((row, index) => ({ ...row, rank: index + 1 }));
}

function buildVoteResultsPayload({
  ballots,
  quoteBallots,
  charactersById,
  scenariosById,
  quoteMetaById
}) {
  const charAgg = aggregateRankedDepartment(ballots, "character_ids");
  const scAgg = aggregateRankedDepartment(ballots, "scenario_ids");
  const characterMeta = new Map(
    [...charactersById.entries()].map(([id, row]) => [
      id,
      {
        name: row?.name ?? id,
        image_url: row?.image_url ?? null
      }
    ])
  );
  const scenarioMeta = new Map(
    [...scenariosById.entries()].map(([id, row]) => [
      id,
      {
        name: row?.title ?? id,
        image_url: row?.image_url ?? null
      }
    ])
  );
  return {
    characters: buildRankedResults(charAgg.pointMap, charAgg.voteMap, characterMeta),
    scenarios: buildRankedResults(scAgg.pointMap, scAgg.voteMap, scenarioMeta),
    npc: aggregateNpcResults(ballots),
    quotes: aggregateQuoteResults(quoteBallots, quoteMetaById)
  };
}

function parseQuoteBallotBody(body) {
  const quoteId = body?.quote_id != null ? String(body.quote_id).trim() : "";
  if (!quoteId) return { error: "quote_id required" };
  return { quoteId };
}

module.exports = {
  DEFAULT_VOTE_QUOTE_CANDIDATES_START,
  DEFAULT_VOTE_QUOTE_BALLOT_END,
  DEFAULT_VOTE_RESULTS_START,
  RANK_POINTS,
  resolveVoteYear,
  resolveQuoteCandidatesGate,
  resolveQuoteBallotWindow,
  resolveVoteResultsGate,
  resolveCharacterImageUrl,
  aggregateRankedDepartment,
  buildRankedResults,
  aggregateNpcResults,
  aggregateQuoteResults,
  buildVoteResultsPayload,
  parseQuoteBallotBody
};