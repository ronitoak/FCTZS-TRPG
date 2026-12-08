"use strict";

// 自動マージしてよいかを、チェックランとコミットステータスだけで判定する。
// レビューは見ない。呼び出し側が最新のチェックだけを渡す。

const NOISE_MAX_SECONDS = 2;

function isGitGuardianName(name) {
  return /^gitguardian security checks\b/i.test(String(name || "").trim());
}

// 「Workers Builds: fctzs」のように、Worker 名が fctzs そのもの。
// fctzs-trpg や fctzs-flutter は含めない。
function isFctzsWorkersBuildsName(name) {
  const text = String(name || "").trim();
  if (!/workers\s*builds/i.test(text)) return false;
  return /(^|[^a-z0-9])fctzs($|[^a-z0-9-])/i.test(text);
}

function hasNoLogs(run) {
  const output = run && run.output ? run.output : {};
  const text = output.text == null ? "" : String(output.text);
  if (text.trim() !== "") return false;
  const annotations = Number(output.annotations_count || 0);
  return annotations === 0;
}

function isWorkersBuildsNoise(run) {
  if (!run || !isFctzsWorkersBuildsName(run.name)) return false;
  if (run.status !== "completed" || run.conclusion !== "failure") return false;
  const start = Date.parse(run.started_at || "");
  const end = Date.parse(run.completed_at || "");
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  const seconds = Math.abs(end - start) / 1000;
  if (seconds > NOISE_MAX_SECONDS) return false;
  return hasNoLogs(run);
}

const PASS_CONCLUSIONS = new Set(["success", "skipped"]);

function decide(checkRuns, statuses) {
  const runs = Array.isArray(checkRuns) ? checkRuns : [];
  const stats = Array.isArray(statuses) ? statuses : [];
  const blockers = [];
  let gitGuardianSuccess = false;
  let sawGitGuardian = false;

  for (const run of runs) {
    if (isGitGuardianName(run.name)) {
      sawGitGuardian = true;
      if (run.status === "completed" && run.conclusion === "success") {
        gitGuardianSuccess = true;
        continue;
      }
      blockers.push(
        `GitGuardian Security Checks が成功していない (${run.status || "unknown"}/${run.conclusion || "none"})`
      );
      continue;
    }

    if (isWorkersBuildsNoise(run)) continue;

    const label = String(run.name || "(無名のチェック)").trim();
    if (run.status !== "completed") {
      blockers.push(`${label} が未完了 (${run.status || "unknown"})`);
      continue;
    }
    if (!PASS_CONCLUSIONS.has(run.conclusion)) {
      blockers.push(`${label} が ${run.conclusion || "unknown"}`);
    }
  }

  if (!sawGitGuardian) {
    blockers.push("GitGuardian Security Checks が無い");
  }

  for (const status of stats) {
    if (!status || status.state === "success") continue;
    const context = status.context || "(無名の status)";
    blockers.push(`status ${context} が ${status.state || "unknown"}`);
  }

  return {
    merge: blockers.length === 0 && gitGuardianSuccess,
    blockers,
  };
}

function looksLikeProtectionBlock(statusCode, message) {
  if (statusCode !== 403 && statusCode !== 405 && statusCode !== 422) return false;
  const text = String(message || "");
  return /required status check|approving review|code owner|branch protection|ruleset|rule violations|merging is blocked|review policy|protected branch|repository rule|changes have been requested/i.test(
    text
  );
}

module.exports = {
  NOISE_MAX_SECONDS,
  decide,
  isFctzsWorkersBuildsName,
  isGitGuardianName,
  isWorkersBuildsNoise,
  looksLikeProtectionBlock,
};
