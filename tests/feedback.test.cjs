const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const Feedback = require("../worker/feedback.cjs");
const workerSource = readFileSync(join(__dirname, "..", "worker", "index.js"), "utf8");

test("種別は bug / request / other / rights のみ", () => {
  assert.equal(Feedback.validateFeedbackPayload({ kind: "bug", title: "a", body: "b" }).ok, true);
  assert.equal(Feedback.validateFeedbackPayload({ kind: "request", title: "a", body: "b" }).ok, true);
  assert.equal(Feedback.validateFeedbackPayload({ kind: "other", title: "a", body: "b" }).ok, true);
  assert.equal(Feedback.validateFeedbackPayload({ kind: "rights", title: "a", body: "b" }).ok, true);
  assert.equal(Feedback.validateFeedbackPayload({ kind: "spam", title: "a", body: "b" }).ok, false);
  assert.equal(Feedback.validateFeedbackPayload({ kind: "", title: "a", body: "b" }).ok, false);
});

test("タイトルは trim 後 1〜100 字（超過は拒否）", () => {
  assert.equal(Feedback.validateFeedbackPayload({ kind: "bug", title: "", body: "x" }).ok, false);
  assert.equal(Feedback.validateFeedbackPayload({ kind: "bug", title: "   ", body: "x" }).ok, false);
  assert.equal(Feedback.validateFeedbackPayload({ kind: "bug", title: "a", body: "x" }).ok, true);
  const hundred = "あ".repeat(100);
  assert.equal(Feedback.validateFeedbackPayload({ kind: "bug", title: hundred, body: "x" }).ok, true);
  assert.equal(Feedback.validateFeedbackPayload({ kind: "bug", title: hundred + "x", body: "x" }).ok, false);
});

test("本文は trim 後 1〜4000 字（超過は拒否）", () => {
  assert.equal(Feedback.validateFeedbackPayload({ kind: "bug", title: "t", body: "" }).ok, false);
  assert.equal(Feedback.validateFeedbackPayload({ kind: "bug", title: "t", body: " " }).ok, false);
  const fourK = "b".repeat(4000);
  assert.equal(Feedback.validateFeedbackPayload({ kind: "bug", title: "t", body: fourK }).ok, true);
  assert.equal(Feedback.validateFeedbackPayload({ kind: "bug", title: "t", body: fourK + "c" }).ok, false);
});

test("連投制限は 10 分以内 3 件で発動（4 件目相当）", () => {
  assert.equal(Feedback.isFeedbackRateLimited(0), false);
  assert.equal(Feedback.isFeedbackRateLimited(2), false);
  assert.equal(Feedback.isFeedbackRateLimited(3), true);
  assert.equal(Feedback.isFeedbackRateLimited(10), true);
});

test("管理トークン: 未設定は 503、不一致は 401、一致は通過", () => {
  const env = { FEEDBACK_ADMIN_TOKEN: "secret-token-value" };
  const missing = Feedback.assertFeedbackAdminAuth(
    { headers: { get: () => "secret-token-value" } },
    {}
  );
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 503);

  const bad = Feedback.assertFeedbackAdminAuth(
    { headers: { get: () => "wrong" } },
    env
  );
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 401);

  const good = Feedback.assertFeedbackAdminAuth(
    { headers: { get: () => "secret-token-value" } },
    env
  );
  assert.equal(good.ok, true);
});

test("管理 PATCH の status 検証", () => {
  assert.equal(Feedback.validateAdminPatchBody({ id: 1, status: "done" }).ok, true);
  assert.equal(Feedback.validateAdminPatchBody({ id: 1, status: "bogus" }).ok, false);
  assert.equal(Feedback.validateAdminPatchBody({ status: "open" }).ok, false);
});

test("feedback_reports は汎用 PATCH ホワイトリストに含めない", () => {
  assert.doesNotMatch(workerSource, /PATCH_ALLOWED_RESOURCES[\s\S]*feedback_reports/);
});

test("管理一覧クエリ: 既定 status=open、limit 上限", () => {
  const d = new URL("https://example.test/api/feedback/admin");
  const defaultQ = Feedback.parseAdminListQuery(d.searchParams);
  assert.equal(defaultQ.ok, true);
  assert.equal(defaultQ.value.status, "open");
  assert.equal(defaultQ.value.limit, Feedback.ADMIN_LIST_DEFAULT_LIMIT);

  d.searchParams.set("status", "in_progress");
  d.searchParams.set("limit", "999");
  const capped = Feedback.parseAdminListQuery(d.searchParams);
  assert.equal(capped.value.limit, Feedback.ADMIN_LIST_MAX_LIMIT);
});
test("contact は任意で最大200字", () => {
  assert.equal(Feedback.validateFeedbackPayload({ kind: "rights", title: "a", body: "b" }).value.contact, null);
  assert.equal(Feedback.validateFeedbackPayload({ kind: "rights", title: "a", body: "b", contact: " x@example.com " }).value.contact, "x@example.com");
  assert.equal(Feedback.validateFeedbackPayload({ kind: "rights", title: "a", body: "b", contact: "x".repeat(201) }).ok, false);
});

test("POST /api/feedback は未ログイン投稿可（Bearer検証の例外）", () => {
  assert.match(workerSource, /request\.method === "POST" && url\.pathname === "\/api\/feedback"/);
  assert.doesNotMatch(workerSource, /handleFeedbackPost[\s\S]{0,200}Player mapping required/);
});
