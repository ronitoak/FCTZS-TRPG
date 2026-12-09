"use strict";

// check_suite / status の完了を受けて、main 向けのオープンな PR をマージコミットで取り込む。
// hold ラベルが付いている PR はマージしない。ラベルが無ければ作る。
// マージ後は workflow_dispatch でデプロイし、本文の Fixes / Closes / Resolves が指す
// このリポジトリの issue を同じトークンで閉じる。他リポジトリは閉じない。
// トークンはログに出さない。ブランチ保護は変更しない。

const fs = require("node:fs");
const {
  HOLD_LABEL,
  decide,
  deployWorkflowsForFiles,
  hasHoldLabel,
  looksLikeProtectionBlock,
  closingIssueNumbers,
} = require("./auto-merge-decision");

const HOLD_LABEL_COLOR = "b60205";
const HOLD_LABEL_DESCRIPTION = "自動マージしない。外すと通常の条件でマージする";

const PROTECTION_MARKER = "<!-- fctzs-auto-merge:token-blocked -->";
const PROTECTION_NOTE = [
  PROTECTION_MARKER,
  "",
  "> **自動マージできません。** ブランチ保護または ruleset が `GITHUB_TOKEN` によるマージを拒否しました。保護設定は変えていません。人がマージしてください。",
  "",
].join("\n");

function info(message) {
  console.log(message);
}

function repository() {
  const full = process.env.GITHUB_REPOSITORY || "";
  const slash = full.indexOf("/");
  if (slash <= 0) throw new Error("GITHUB_REPOSITORY がありません");
  return { owner: full.slice(0, slash), repo: full.slice(slash + 1) };
}

function eventSha(eventName, payload) {
  if (eventName === "check_suite") {
    return payload.check_suite && payload.check_suite.head_sha;
  }
  if (eventName === "status") return payload.sha;
  return "";
}

function isOwnActionsSuite(eventName, payload) {
  if (eventName !== "check_suite") return false;
  const app = payload.check_suite && payload.check_suite.app;
  return Boolean(app && app.slug === "github-actions");
}

async function gh(path, { method = "GET", body } = {}) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error("GITHUB_TOKEN がありません");
  const response = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "fctzs-auto-merge",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text.slice(0, 300) };
    }
  }
  if (!response.ok) {
    const message = data && data.message ? data.message : response.statusText;
    const error = new Error(`GitHub API ${method} ${path} が ${response.status}: ${message}`);
    error.status = response.status;
    error.apiMessage = message;
    throw error;
  }
  return { data, headers: response.headers };
}

async function ghPaged(path) {
  const items = [];
  let url = path.includes("?") ? `${path}&per_page=100` : `${path}?per_page=100`;
  while (url) {
    const { data, headers } = await gh(url);
    if (Array.isArray(data)) items.push(...data);
    else if (data && Array.isArray(data.check_runs)) items.push(...data.check_runs);
    const link = headers.get("link") || "";
    const next = link
      .split(",")
      .map((part) => part.trim())
      .find((part) => part.endsWith('rel="next"'));
    if (!next) break;
    const match = next.match(/<([^>]+)>/);
    url = match ? match[1].replace("https://api.github.com", "") : "";
  }
  return items;
}

function mergeFrom(pr) {
  const head = pr.head || {};
  if (head.repo && head.repo.owner && head.repo.owner.login && head.ref) {
    return `${head.repo.owner.login}/${head.ref}`;
  }
  const label = String(head.label || "");
  const idx = label.indexOf(":");
  if (idx === -1) return label;
  return `${label.slice(0, idx)}/${label.slice(idx + 1)}`;
}

function latestStatuses(statuses) {
  const seen = new Set();
  const latest = [];
  for (const status of statuses) {
    const key = status && status.context ? status.context : "";
    if (seen.has(key)) continue;
    seen.add(key);
    latest.push(status);
  }
  return latest;
}

async function ensureHoldLabel(owner, repo) {
  const path = `/repos/${owner}/${repo}/labels/${encodeURIComponent(HOLD_LABEL)}`;
  try {
    await gh(path);
    return;
  } catch (error) {
    if (error.status !== 404) {
      info(`hold ラベルの確認に失敗した (${error.status || "error"})`);
      return;
    }
  }
  try {
    await gh(`/repos/${owner}/${repo}/labels`, {
      method: "POST",
      body: {
        name: HOLD_LABEL,
        color: HOLD_LABEL_COLOR,
        description: HOLD_LABEL_DESCRIPTION,
      },
    });
    info("hold ラベルを作成した");
  } catch (error) {
    if (error.status === 422) {
      info("hold ラベルは既にある");
      return;
    }
    info(`hold ラベルを作成できなかった (${error.status || "error"})`);
  }
}

async function noteProtection(owner, repo, pr) {
  const body = pr.body || "";
  if (body.includes(PROTECTION_MARKER)) {
    info(`#${pr.number} には保護で拒否された旨が既にある`);
    return;
  }
  const next = body.trim() ? `${body.replace(/\s+$/, "")}\n\n${PROTECTION_NOTE}` : PROTECTION_NOTE;
  await gh(`/repos/${owner}/${repo}/pulls/${pr.number}`, {
    method: "PATCH",
    body: { body: next },
  });
  info(`#${pr.number} の本文に、トークンが保護で拒否された旨を追記した`);
}

async function waitUntilMainAt(owner, repo, sha) {
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const { data } = await gh(`/repos/${owner}/${repo}/git/ref/heads/main`);
    if (data && data.object && data.object.sha === sha) return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error("main がマージコミットに進まないためデプロイを起動しなかった");
}

async function dispatchDeploys(owner, repo, pr, sha) {
  await waitUntilMainAt(owner, repo, sha);
  const files = await ghPaged(`/repos/${owner}/${repo}/pulls/${pr.number}/files`);
  const workflows = deployWorkflowsForFiles(files);
  for (const workflow of workflows) {
    await gh(`/repos/${owner}/${repo}/actions/workflows/${workflow}/dispatches`, {
      method: "POST",
      body: { ref: "main" },
    });
    info(`#${pr.number} のあと ${workflow} を main で workflow_dispatch した`);
  }
}

async function closeLinkedIssues(owner, repo, pr) {
  const found = closingIssueNumbers(pr.body, owner, repo);
  for (const ref of found.otherRepos) {
    info(`他リポジトリの ${ref} は閉じない`);
  }
  for (const number of found.numbers) {
    let issue;
    try {
      const response = await gh(`/repos/${owner}/${repo}/issues/${number}`);
      issue = response.data;
    } catch (error) {
      if (error.status === 404) {
        info(`#${number} は無いので閉じない`);
        continue;
      }
      throw error;
    }
    if (issue && issue.pull_request) {
      info(`#${number} はプルリクエストなので閉じない`);
      continue;
    }
    if (issue && issue.state === "closed") {
      info(`#${number} は既に閉じているのでスキップする`);
      continue;
    }
    await gh(`/repos/${owner}/${repo}/issues/${number}`, {
      method: "PATCH",
      body: { state: "closed", state_reason: "completed" },
    });
    info(`#${pr.number} の本文に従い #${number} を閉じた`);
  }
}

async function mergePullRequest(owner, repo, pr) {
  const from = mergeFrom(pr);
  let merged;
  try {
    const response = await gh(`/repos/${owner}/${repo}/pulls/${pr.number}/merge`, {
      method: "PUT",
      body: {
        merge_method: "merge",
        commit_title: `Merge pull request #${pr.number} from ${from}`,
        commit_message: pr.title || "",
      },
    });
    merged = response.data;
  } catch (error) {
    const message = error.apiMessage || error.message;
    info(`#${pr.number} のマージは見送った (${error.status || "error"}): ${message}`);
    if (looksLikeProtectionBlock(error.status, message) || pr.mergeable_state === "blocked") {
      await noteProtection(owner, repo, pr);
    }
    return;
  }
  if (!merged || !merged.sha) {
    throw new Error(`#${pr.number} のマージ応答に sha が無い`);
  }
  info(`#${pr.number} をマージコミットでマージした`);
  const failures = [];
  try {
    await dispatchDeploys(owner, repo, pr, merged.sha);
  } catch (error) {
    failures.push(error && error.message ? error.message : "デプロイの起動に失敗した");
  }
  try {
    await closeLinkedIssues(owner, repo, pr);
  } catch (error) {
    failures.push(error && error.message ? error.message : "issue を閉じられなかった");
  }
  if (failures.length > 0) throw new Error(failures.join(" / "));
}

async function main() {
  const eventName = process.env.GITHUB_EVENT_NAME || "";
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath) throw new Error("GITHUB_EVENT_PATH がありません");
  const payload = JSON.parse(fs.readFileSync(eventPath, "utf8"));
  if (isOwnActionsSuite(eventName, payload)) {
    info("GitHub Actions 自身の check suite なので何もしない");
    return;
  }

  const sha = eventSha(eventName, payload);
  if (!sha) {
    info("対象コミットが無いので終了する");
    return;
  }

  const { owner, repo } = repository();
  await ensureHoldLabel(owner, repo);
  const associated = await ghPaged(`/repos/${owner}/${repo}/commits/${sha}/pulls`);
  const candidates = associated.filter((pr) => {
    if (!pr || pr.state !== "open" || pr.draft) return false;
    if (!pr.base || pr.base.ref !== "main") return false;
    if (!pr.head || pr.head.sha !== sha) return false;
    return true;
  });
  if (candidates.length === 0) {
    info(`${sha.slice(0, 7)} にマージ対象の PR は無い`);
    return;
  }

  const checkRuns = await ghPaged(
    `/repos/${owner}/${repo}/commits/${sha}/check-runs?filter=latest`
  );
  const statuses = latestStatuses(
    await ghPaged(`/repos/${owner}/${repo}/commits/${sha}/statuses`)
  );
  const decision = decide(checkRuns, statuses);
  if (!decision.merge) {
    info(`マージしない: ${decision.blockers.join(" / ")}`);
    return;
  }

  for (const brief of candidates) {
    const { data: pr } = await gh(`/repos/${owner}/${repo}/pulls/${brief.number}`);
    if (pr.state !== "open" || pr.draft || !pr.base || pr.base.ref !== "main") {
      info(`#${brief.number} は対象外になった`);
      continue;
    }
    if (!pr.head || pr.head.sha !== sha) {
      info(`#${brief.number} の head が変わったので見送る`);
      continue;
    }
    if (pr.mergeable_state === "dirty") {
      info(`#${brief.number} は衝突しているのでマージしない`);
      continue;
    }
    if (hasHoldLabel(pr.labels)) {
      info(`#${brief.number} は hold ラベルがあるのでマージしない`);
      continue;
    }
    await mergePullRequest(owner, repo, pr);
  }
}

main().catch((error) => {
  console.error(error && error.message ? error.message : "自動マージに失敗した");
  process.exitCode = 1;
});
