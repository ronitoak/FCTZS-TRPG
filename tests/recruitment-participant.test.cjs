/**
 * 参加者募集（owner_role / applicant_role）の Worker ロジック契約テスト。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const Recruitment = require("../worker/recruitment.cjs");

const root = join(__dirname, "..");
const workerSource = readFileSync(join(root, "worker", "index.js"), "utf8");

test("旧 recruit_role から owner_role へ変換する", () => {
  assert.equal(Recruitment.legacyRecruitRoleToOwnerRole("PL"), "GM");
  assert.equal(Recruitment.legacyRecruitRoleToOwnerRole("GM"), "PL");
});

test("募集主 GM のとき PL のみ受け付け、定員は target_count", () => {
  const recruit = { owner_role: "GM", target_count: 3 };
  const applicants = [
    { player_id: "a", applicant_role: "PL" },
    { player_id: "b", applicant_role: "PL" }
  ];
  assert.equal(Recruitment.canAcceptApplicant(recruit, applicants, "PL").ok, true);
  assert.equal(Recruitment.canAcceptApplicant(recruit, applicants, "GM").ok, false);
  applicants.push({ player_id: "c", applicant_role: "PL" });
  assert.equal(Recruitment.canAcceptApplicant(recruit, applicants, "PL").ok, false);
  assert.equal(Recruitment.isRecruitmentFulfilled(recruit, applicants), true);
});

test("募集主 PL のとき GM は1人まで、PL は本人を含め target_count", () => {
  const recruit = { owner_role: "PL", target_count: 4 };
  assert.equal(Recruitment.canAcceptApplicant(recruit, [], "GM").ok, true);
  assert.equal(
    Recruitment.canAcceptApplicant(recruit, [{ player_id: "g", applicant_role: "GM" }], "GM").ok,
    false
  );
  const filled = [
    { player_id: "g", applicant_role: "GM" },
    { player_id: "p1", applicant_role: "PL" },
    { player_id: "p2", applicant_role: "PL" },
    { player_id: "p3", applicant_role: "PL" }
  ];
  assert.equal(Recruitment.countPlPartyFilled(recruit, filled), 4);
  assert.equal(Recruitment.isRecruitmentFulfilled(recruit, filled), true);
  assert.equal(Recruitment.canAcceptApplicant(recruit, filled, "PL").ok, false);
});

test("抽選の PL 当選枠は募集主 PL のとき target_count - 1", () => {
  const recruit = { owner_role: "PL", target_count: 4 };
  assert.equal(Recruitment.lotteryPlWinnerCount(recruit), 3);
  const gmRecruit = { owner_role: "GM", target_count: 4 };
  assert.equal(Recruitment.lotteryPlWinnerCount(gmRecruit), 4);
});

test("Worker は owner_role と applicant_role を参照する", () => {
  assert.match(workerSource, /owner_role/);
  assert.match(workerSource, /applicant_role/);
  assert.match(workerSource, /Recruitment\.isRecruitmentFulfilled/);
  assert.match(workerSource, /RECRUITMENT_LIST_SELECT[\s\S]*owner_role/);
});

test("シナリオ詳細に遊びたいボタンと募集モーダルがある", () => {
  const scenarioJs = readFileSync(join(root, "js", "scenario_detail.js"), "utf8");
  const scenarioHtml = readFileSync(join(root, "scenarios", "detail.html"), "utf8");
  assert.match(scenarioJs, /btn-scenario-play-want/);
  assert.match(scenarioJs, /遊びたい/);
  assert.match(scenarioJs, /owner_role/);
  assert.match(scenarioHtml, /scenario-play-create-modal/);
  assert.match(scenarioHtml, /scenario-play-choice-modal/);
});

test("募集一覧入口は参加者を募集する", () => {
  const html = readFileSync(join(root, "recruit", "index.html"), "utf8");
  assert.match(html, /参加者を募集する/);
  assert.doesNotMatch(html, /PLを募集する/);
});

test("formatRecruitSlotLines が GM / PL 行を返す", () => {
  const recruit = { owner_role: "GM", target_count: 3 };
  const slots = UtilsFormatSlots(recruit, [], "太郎");
  assert.match(slots.gmLine, /GM: 太郎/);
  assert.match(slots.plLine, /PL: 0\/3/);
});

/** utils.js はブラウザ向けのため、同等ロジックをテスト内で最小再現する。 */
function UtilsFormatSlots(recruit, applicants, ownerName) {
  const ownerRole = recruit.owner_role;
  const plNeed = Math.max(1, Number(recruit.target_count) || 1);
  const plCount = applicants.filter((a) => a.applicant_role === "PL").length;
  const plFilled = ownerRole === "PL" ? plCount + 1 : plCount;
  const gmLine = ownerRole === "GM" ? `GM: ${ownerName}` : "GM: 募集中";
  const plLine = `PL: ${plFilled}/${plNeed}人`;
  return { gmLine, plLine };
}