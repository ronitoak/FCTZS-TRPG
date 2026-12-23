"use strict";

/** 参加者募集（owner_role / applicant_role）の共通ロジック。 */

function normalizeParticipantRole(value) {
  const v = String(value ?? "").trim().toUpperCase();
  if (v === "GM" || v === "PL") return v;
  return null;
}

/** DB 行から募集主の役割を得る（owner_role 優先、旧 recruit_role から推定）。 */
function recruitOwnerRole(recruit) {
  const direct = normalizeParticipantRole(recruit?.owner_role);
  if (direct) return direct;
  const legacy = String(recruit?.recruit_role ?? "").trim().toUpperCase();
  if (legacy === "PL") return "GM";
  if (legacy === "GM") return "PL";
  return "PL";
}

/** 旧「PL募集」「GM募集」を owner_role へ変換する。 */
function legacyRecruitRoleToOwnerRole(recruitRole) {
  const legacy = String(recruitRole ?? "").trim().toUpperCase();
  if (legacy === "PL") return "GM";
  if (legacy === "GM") return "PL";
  return null;
}

/** 作成リクエストから owner_role を決定する。 */
function resolveOwnerRoleFromPayload(row) {
  const fromOwner = normalizeParticipantRole(row?.owner_role);
  if (fromOwner) return fromOwner;
  return legacyRecruitRoleToOwnerRole(row?.recruit_role);
}

/** 旧募集から応募者の役割を補完する（移行 SQL と同じ対応）。 */
function applicantRoleFromLegacyRecruitment(recruit) {
  const legacy = String(recruit?.recruit_role ?? "").trim().toUpperCase();
  if (legacy === "PL") return "PL";
  if (legacy === "GM") return "GM";
  return "PL";
}

function normalizeApplicantRole(applicant, recruit) {
  const direct = normalizeParticipantRole(applicant?.applicant_role);
  if (direct) return direct;
  return applicantRoleFromLegacyRecruitment(recruit);
}

/** PL 枠の上限（募集主が PL のときは本人を含めた合計人数＝target_count）。 */
function plPartyCapacity(recruit) {
  return Math.max(1, Number(recruit?.target_count) || 1);
}

/** 応募で埋められる PL 枠数（募集主 PL のときは本人分を除く）。 */
function plApplicantSlotCapacity(recruit) {
  const total = plPartyCapacity(recruit);
  return recruitOwnerRole(recruit) === "PL" ? Math.max(0, total - 1) : total;
}

function countApplicantsByRole(recruit, applicants) {
  const list = Array.isArray(applicants) ? applicants : [];
  let gm = 0;
  let pl = 0;
  for (const row of list) {
    const role = normalizeApplicantRole(row, recruit);
    if (role === "GM") gm += 1;
    else pl += 1;
  }
  return { gm, pl };
}

/** テーブル上の PL 人数（募集主 PL は +1）。 */
function countPlPartyFilled(recruit, applicants) {
  const { pl } = countApplicantsByRole(recruit, applicants);
  return recruitOwnerRole(recruit) === "PL" ? pl + 1 : pl;
}

function isGmSlotOpen(recruit, applicants) {
  if (recruitOwnerRole(recruit) !== "PL") return false;
  const { gm } = countApplicantsByRole(recruit, applicants);
  return gm < 1;
}

/** 応募受付可否（先着モードの定員チェック用）。 */
function canAcceptApplicant(recruit, applicants, applicantRoleRaw) {
  const ownerRole = recruitOwnerRole(recruit);
  const applicantRole = normalizeParticipantRole(applicantRoleRaw);

  if (ownerRole === "GM") {
    if (applicantRole && applicantRole !== "PL") {
      return { ok: false, status: 400, message: "applicant_role must be PL for this recruitment" };
    }
    const { pl } = countApplicantsByRole(recruit, applicants);
    const cap = plApplicantSlotCapacity(recruit);
    if (pl >= cap) {
      return { ok: false, status: 409, message: "Recruitment is full" };
    }
    return { ok: true, role: "PL" };
  }

  const role = applicantRole;
  if (!role) {
    return { ok: false, status: 400, message: "applicant_role must be GM or PL" };
  }

  const { gm, pl } = countApplicantsByRole(recruit, applicants);
  if (role === "GM") {
    if (gm >= 1) {
      return { ok: false, status: 409, message: "GM slot is already filled" };
    }
    return { ok: true, role: "GM" };
  }

  const plCap = plApplicantSlotCapacity(recruit);
  if (pl >= plCap) {
    return { ok: false, status: 409, message: "PL slots are full" };
  }
  return { ok: true, role: "PL" };
}

function resolveApplicantRoleForApply(recruit, requestedRole) {
  if (recruitOwnerRole(recruit) === "GM") {
    return { ok: true, role: "PL" };
  }
  const role = normalizeParticipantRole(requestedRole);
  if (!role) {
    return { ok: false, status: 400, message: "applicant_role must be GM or PL" };
  }
  return { ok: true, role };
}

/** 先着モードで満員とみなすか。 */
function isRecruitmentFulfilled(recruit, applicants) {
  const ownerRole = recruitOwnerRole(recruit);
  const { gm } = countApplicantsByRole(recruit, applicants);
  const plFilled = countPlPartyFilled(recruit, applicants);
  const plNeed = plPartyCapacity(recruit);

  if (ownerRole === "GM") {
    return plFilled >= plNeed;
  }
  return gm >= 1 && plFilled >= plNeed;
}

/** Discord の参加希望ボタン用。GM 枠が空なら GM、それ以外は PL。 */
function defaultApplicantRoleForDiscordJoin(recruit, applicants) {
  if (recruitOwnerRole(recruit) === "PL" && isGmSlotOpen(recruit, applicants)) {
    return "GM";
  }
  return "PL";
}

/** 抽選で当選させる PL 応募枠（募集主 PL は枠から除外済み）。 */
function lotteryPlWinnerCount(recruit) {
  return plApplicantSlotCapacity(recruit);
}

function filterPlApplicantsForLottery(recruit, applicants) {
  return (Array.isArray(applicants) ? applicants : []).filter(
    (row) => normalizeApplicantRole(row, recruit) === "PL"
  );
}

function formatRecruitCapacityText(minCount, targetCount) {
  const max = Math.max(1, Number(targetCount) || 1);
  const minRaw = Number(minCount);
  const min = Number.isFinite(minRaw) && minRaw >= 1 ? Math.min(minRaw, max) : max;
  if (min === max) return `${max}人`;
  return `${min}-${max}人`;
}

function buildDiscordRecruitLines(recruit, opts = {}) {
  const ownerRole = recruitOwnerRole(recruit);
  const ownerName = opts.ownerName || "募集主";
  const applicants = Array.isArray(opts.applicants) ? opts.applicants : [];
  const { gm, pl } = countApplicantsByRole(recruit, applicants);
  const plNeed = plPartyCapacity(recruit);
  const plFilled = countPlPartyFilled(recruit, applicants);

  let gmLine;
  if (ownerRole === "GM") {
    gmLine = `GM: ${ownerName}`;
  } else if (gm > 0 && opts.gmApplicantName) {
    gmLine = `GM: ${opts.gmApplicantName}`;
  } else {
    gmLine = "GM: 募集中";
  }

  const plLine = `PL: ${plFilled}/${plNeed}人`;
  const ownerRoleLabel = ownerRole === "GM" ? "ゲームマスターとして募集" : "プレイヤーとして募集";
  return { gmLine, plLine, ownerRoleLabel };
}

function buildDiscordRecruitTitle(scenarioTitle) {
  const title = scenarioTitle || "シナリオ未設定";
  return `【参加者募集】${title}`;
}

/** owner_role と旧 recruit_role を同期した PATCH  body。 */
function syncLegacyRecruitRoleOnWrite(ownerRole) {
  const normalized = normalizeParticipantRole(ownerRole);
  if (!normalized) return null;
  return {
    owner_role: normalized,
    recruit_role: normalized === "GM" ? "PL" : "GM"
  };
}

module.exports = {
  normalizeParticipantRole,
  recruitOwnerRole,
  legacyRecruitRoleToOwnerRole,
  resolveOwnerRoleFromPayload,
  applicantRoleFromLegacyRecruitment,
  normalizeApplicantRole,
  plPartyCapacity,
  plApplicantSlotCapacity,
  countApplicantsByRole,
  countPlPartyFilled,
  isGmSlotOpen,
  canAcceptApplicant,
  resolveApplicantRoleForApply,
  isRecruitmentFulfilled,
  defaultApplicantRoleForDiscordJoin,
  lotteryPlWinnerCount,
  filterPlApplicantsForLottery,
  formatRecruitCapacityText,
  buildDiscordRecruitLines,
  buildDiscordRecruitTitle,
  syncLegacyRecruitRoleOnWrite
};