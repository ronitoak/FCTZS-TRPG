"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  decide,
  deployWorkflowsForFiles,
  hasHoldLabel,
  isWorkersBuildsNoise,
  looksLikeProtectionBlock,
  closingIssueNumbers,
} = require("./auto-merge-decision");

function gg(overrides = {}) {
  return {
    name: "GitGuardian Security Checks",
    status: "completed",
    conclusion: "success",
    started_at: "2026-12-08T11:58:11Z",
    completed_at: "2026-12-08T11:58:12Z",
    output: { text: "Commit scanned: 1", annotations_count: 0 },
    ...overrides,
  };
}

function noise(overrides = {}) {
  return {
    name: "Workers Builds: fctzs",
    status: "completed",
    conclusion: "failure",
    started_at: "2026-12-08T11:58:15Z",
    completed_at: "2026-12-08T11:58:15Z",
    output: {
      title: "Workers Builds: fctzs",
      summary: "\nBuild ID: example\n",
      text: null,
      annotations_count: 0,
    },
    ...overrides,
  };
}

test("GitGuardian 成功と fctzs の 0 秒失敗ならマージする", () => {
  const result = decide([noise(), gg()], []);
  assert.equal(result.merge, true);
  assert.deepEqual(result.blockers, []);
});

test("成功とスキップの他チェックは通す", () => {
  const result = decide(
    [
      gg(),
      noise(),
      { name: "lint", status: "completed", conclusion: "success" },
      { name: "optional", status: "completed", conclusion: "skipped" },
    ],
    [{ context: "ci/extra", state: "success" }]
  );
  assert.equal(result.merge, true);
});

test("GitGuardian が無い、失敗、未完了ならマージしない", () => {
  assert.equal(decide([noise()], []).merge, false);
  assert.equal(decide([gg({ conclusion: "failure" })], []).merge, false);
  assert.equal(
    decide([gg({ status: "in_progress", conclusion: null })], []).merge,
    false
  );
});

test("GitGuardian が成功でも他に失敗や未完了があればマージしない", () => {
  assert.equal(
    decide(
      [gg(), { name: "unit", status: "completed", conclusion: "failure" }],
      []
    ).merge,
    false
  );
  assert.equal(
    decide([gg(), { name: "unit", status: "queued", conclusion: null }], [])
      .merge,
    false
  );
  assert.equal(
    decide([gg(), { name: "unit", status: "completed", conclusion: "cancelled" }], [])
      .merge,
    false
  );
  assert.equal(
    decide([gg(), { name: "unit", status: "completed", conclusion: "neutral" }], [])
      .merge,
    false
  );
  assert.equal(
    decide([gg()], [{ context: "ci/legacy", state: "pending" }]).merge,
    false
  );
  assert.equal(
    decide([gg()], [{ context: "ci/legacy", state: "failure" }]).merge,
    false
  );
});

test("ログがある fctzs の失敗は無視しない。時間がかかってもログが無ければノイズ", () => {
  assert.equal(isWorkersBuildsNoise(noise()), true);
  assert.equal(
    decide(
      [gg(), noise({ output: { text: "error log", annotations_count: 0 } })],
      []
    ).merge,
    false
  );
  assert.equal(
    decide(
      [gg(), noise({ output: { text: null, annotations_count: 2 } })],
      []
    ).merge,
    false
  );
  assert.equal(
    decide(
      [
        gg(),
        noise({
          started_at: "2026-12-08T11:58:15Z",
          completed_at: "2026-12-08T11:58:38Z",
        }),
      ],
      []
    ).merge,
    true
  );
});

test("fctzs-trpg の 0 秒失敗はノイズにしない", () => {
  const other = noise({ name: "Workers Builds: fctzs-trpg" });
  assert.equal(isWorkersBuildsNoise(other), false);
  assert.equal(decide([gg(), other], []).merge, false);
});

test("名前が Workers Builds / fctzs でも同じノイズとして扱う", () => {
  assert.equal(decide([gg(), noise({ name: "Workers Builds / fctzs" })], []).merge, true);
});

test("hold ラベルがある PR は対象外で、ラベルが無ければ従来どおりマージする", () => {
  assert.equal(hasHoldLabel([{ name: "hold" }]), true);
  assert.equal(hasHoldLabel([{ name: "HOLD" }]), true);
  assert.equal(hasHoldLabel([{ name: "  hold  " }]), true);
  assert.equal(hasHoldLabel(["hold"]), true);
  assert.equal(hasHoldLabel([{ name: "bug" }, { name: "hold" }]), true);
  assert.equal(hasHoldLabel([{ name: "holding" }]), false);
  assert.equal(hasHoldLabel([{ name: "threshold" }]), false);
  assert.equal(hasHoldLabel([{ name: "enhancement" }]), false);
  assert.equal(hasHoldLabel([]), false);
  assert.equal(hasHoldLabel(undefined), false);
  assert.equal(hasHoldLabel(null), false);

  const unlabeled = decide([gg(), noise()], []);
  assert.equal(unlabeled.merge, true);
  assert.deepEqual(unlabeled.blockers, []);
  const slash = decide([gg(), noise({ name: "Workers Builds / fctzs" })], []);
  assert.equal(slash.merge, true);
  assert.equal(
    decide([gg(), noise({ name: "Workers Builds: fctzs-trpg" })], []).merge,
    false
  );
  assert.equal(
    decide([gg(), noise({ name: "Workers Builds: fctzs-flutter" })], []).merge,
    false
  );
});

test("マージ後の workflow_dispatch はフロントを常に、API と Flutter は差分だけ", () => {
  assert.deepEqual(deployWorkflowsForFiles([{ filename: "docs/cloudflare-pages.md" }]), [
    "cloudflare-pages.yml",
  ]);
  assert.deepEqual(deployWorkflowsForFiles([{ filename: "worker/src/index.js" }]), [
    "cloudflare-pages.yml",
    "cloudflare-worker.yml",
  ]);
  assert.deepEqual(
    deployWorkflowsForFiles([
      { filename: "README.md", previous_filename: "worker/old.js" },
    ]),
    ["cloudflare-pages.yml", "cloudflare-worker.yml"]
  );
  assert.deepEqual(
    deployWorkflowsForFiles([{ filename: ".github/workflows/cloudflare-worker.yml" }]),
    ["cloudflare-pages.yml", "cloudflare-worker.yml"]
  );
  assert.deepEqual(deployWorkflowsForFiles([{ filename: "flutter/lib/main.dart" }]), [
    "cloudflare-pages.yml",
    "flutter-web.yml",
  ]);
  assert.deepEqual(deployWorkflowsForFiles([{ filename: "wrangler.flutter.toml" }]), [
    "cloudflare-pages.yml",
    "flutter-web.yml",
  ]);
  assert.deepEqual(
    deployWorkflowsForFiles([{ filename: "scripts/build-flutter-web.mjs" }]),
    ["cloudflare-pages.yml", "flutter-web.yml"]
  );
  assert.deepEqual(
    deployWorkflowsForFiles([{ filename: ".github/workflows/flutter-web.yml" }]),
    ["cloudflare-pages.yml", "flutter-web.yml"]
  );
  assert.deepEqual(deployWorkflowsForFiles([{ filename: "worker-notes.txt" }]), [
    "cloudflare-pages.yml",
  ]);
  assert.deepEqual(
    deployWorkflowsForFiles([
      { filename: "worker/src/index.js" },
      { filename: "flutter/lib/main.dart" },
    ]),
    ["cloudflare-pages.yml", "cloudflare-worker.yml", "flutter-web.yml"]
  );
});

test("本文の Fixes / Closes / Resolves はこのリポジトリの issue だけを返す", () => {
  const owner = "ronitoak";
  const repo = "FCTZS-TRPG";
  const found = closingIssueNumbers(
    [
      "足します。Fixes #54",
      "CLOSES: #10",
      "fixed #11",
      "resolve #12",
      "Resolves #10, resolves #13, resolves octo-org/octo-repo#100",
      "Fixes ronitoak/FCTZS-TRPG#14",
      "Closes Ronitoak/fctzs-trpg#15",
      "Resolves https://github.com/ronitoak/FCTZS-TRPG/issues/16",
      "Fixes https://github.com/other/repo/issues/17",
      "Fixes #18, #19",
      "see #20",
      "prefix #21",
      "This fixes a leak",
      "`Fixes #22`",
      "```",
      "Closes #23",
      "```",
      "Closed #24",
    ].join("\n"),
    owner,
    repo
  );
  assert.deepEqual(found.numbers, [54, 10, 11, 12, 13, 14, 15, 16, 18, 24]);
  assert.deepEqual(found.otherRepos, ["octo-org/octo-repo#100", "other/repo#17"]);
});

test("キーワードが無い本文は issue を返さない", () => {
  const found = closingIssueNumbers("", "ronitoak", "FCTZS-TRPG");
  assert.deepEqual(found.numbers, []);
  assert.deepEqual(found.otherRepos, []);
  assert.deepEqual(
    closingIssueNumbers("関連: #54", "ronitoak", "FCTZS-TRPG").numbers,
    []
  );
});

test("保護で拒否された応答だけを保護ブロックとみなす", () => {
  assert.equal(
    looksLikeProtectionBlock(405, 'Required status check "ci" is expected.'),
    true
  );
  assert.equal(
    looksLikeProtectionBlock(405, "At least 1 approving review is required by code owners"),
    true
  );
  assert.equal(
    looksLikeProtectionBlock(405, "Pull Request is not mergeable"),
    false
  );
  assert.equal(
    looksLikeProtectionBlock(409, "Head branch was modified"),
    false
  );
});
