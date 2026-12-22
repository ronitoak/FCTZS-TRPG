"use strict";

const FEEDBACK_KINDS = Object.freeze(["bug", "request", "other", "rights"]);
const CONTACT_MAX = 200;
const FEEDBACK_STATUSES = Object.freeze(["open", "in_progress", "done", "wontfix"]);
const TITLE_MIN = 1;
const TITLE_MAX = 100;
const BODY_MIN = 1;
const BODY_MAX = 4000;
const RATE_LIMIT_MAX = 3;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const ADMIN_LIST_DEFAULT_LIMIT = 50;
const ADMIN_LIST_MAX_LIMIT = 200;
const FEEDBACK_UNAVAILABLE_MESSAGE = "現在、バグ報告・要望の受付を一時停止しています。しばらくしてから再度お試しください。";

const KIND_LABELS = Object.freeze({
  bug: "バグ報告",
  request: "要望",
  other: "その他",
  rights: "権利・削除依頼"
});

function constantTimeEqual(expected, got) {
  const a = String(expected || "");
  const b = String(got || "");
  if (!a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function feedbackKindLabel(kind) {
  return KIND_LABELS[kind] || kind;
}

function validateFeedbackPayload(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Invalid JSON body" };
  }
  const kind = raw.kind != null ? String(raw.kind).trim() : "";
  if (!FEEDBACK_KINDS.includes(kind)) {
    return { ok: false, error: "invalid kind" };
  }
  const title = raw.title != null ? String(raw.title).trim() : "";
  if (title.length < TITLE_MIN || title.length > TITLE_MAX) {
    return { ok: false, error: "invalid title" };
  }
  const body = raw.body != null ? String(raw.body).trim() : "";
  if (body.length < BODY_MIN || body.length > BODY_MAX) {
    return { ok: false, error: "invalid body" };
  }
  const contact = raw.contact != null ? String(raw.contact).trim() : "";
  if (contact.length > CONTACT_MAX) {
    return { ok: false, error: "invalid contact" };
  }
  return { ok: true, value: { kind, title, body, contact: contact || null } };
}

function validateFeedbackStatus(statusRaw) {
  const status = statusRaw != null ? String(statusRaw).trim() : "";
  if (!FEEDBACK_STATUSES.includes(status)) {
    return { ok: false, error: "invalid status" };
  }
  return { ok: true, value: status };
}

function validateAdminPatchBody(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Invalid JSON body" };
  }
  const idRaw = raw.id;
  if (idRaw == null || String(idRaw).trim() === "") {
    return { ok: false, error: "id required" };
  }
  const id = Number(idRaw);
  if (!Number.isInteger(id) || id < 1) {
    return { ok: false, error: "invalid id" };
  }
  const statusCheck = validateFeedbackStatus(raw.status);
  if (!statusCheck.ok) {
    return { ok: false, error: statusCheck.error };
  }
  return { ok: true, value: { id, status: statusCheck.value } };
}

function parseAdminListQuery(searchParams) {
  const statusRaw = searchParams.get("status");
  let status = "open";
  if (statusRaw != null && String(statusRaw).trim() !== "") {
    const statusCheck = validateFeedbackStatus(statusRaw);
    if (!statusCheck.ok) {
      return { ok: false, error: statusCheck.error };
    }
    status = statusCheck.value;
  }
  let limit = ADMIN_LIST_DEFAULT_LIMIT;
  const limitRaw = searchParams.get("limit");
  if (limitRaw != null && String(limitRaw).trim() !== "") {
    const parsed = Number(limitRaw);
    if (!Number.isInteger(parsed) || parsed < 1) {
      return { ok: false, error: "invalid limit" };
    }
    limit = Math.min(parsed, ADMIN_LIST_MAX_LIMIT);
  }
  return { ok: true, value: { status, limit } };
}

function isFeedbackRateLimited(recentCount) {
  const n = Number(recentCount);
  if (!Number.isFinite(n) || n < 0) return false;
  return n >= RATE_LIMIT_MAX;
}

function assertFeedbackAdminAuth(request, env) {
  const expected = env?.FEEDBACK_ADMIN_TOKEN;
  if (!expected) {
    return { ok: false, status: 503, error: FEEDBACK_UNAVAILABLE_MESSAGE };
  }
  const got = request.headers.get("X-Feedback-Admin-Token") || "";
  if (!constantTimeEqual(expected, got)) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }
  return { ok: true };
}

function isFeedbackTableMissing(status, text) {
  const body = text != null ? String(text) : "";
  if (/PGRST204|PGRST205|42P01|42703/.test(body)) return true;
  if (/schema cache|does not exist|Could not find the /i.test(body)) return true;
  if (Number(status) === 404 && /feedback_reports/.test(body)) return true;
  return false;
}

module.exports = {
  FEEDBACK_KINDS,
  FEEDBACK_STATUSES,
  TITLE_MIN,
  TITLE_MAX,
  BODY_MIN,
  BODY_MAX,
  RATE_LIMIT_MAX,
  RATE_LIMIT_WINDOW_MS,
  ADMIN_LIST_DEFAULT_LIMIT,
  ADMIN_LIST_MAX_LIMIT,
  FEEDBACK_UNAVAILABLE_MESSAGE,
  feedbackKindLabel,
  validateFeedbackPayload,
  validateFeedbackStatus,
  validateAdminPatchBody,
  parseAdminListQuery,
  isFeedbackRateLimited,
  assertFeedbackAdminAuth,
  isFeedbackTableMissing,
  constantTimeEqual
};