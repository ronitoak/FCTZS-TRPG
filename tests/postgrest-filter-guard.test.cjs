/**
 * Issue #81: 汎用 PATCH / DELETE のフィルタ無し拒否。
 * PostgREST には接続しない。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const {
  filterRequiredRejection
} = require("../worker/postgrest-filter-guard.cjs");

const FILTER_REQUIRED = { status: 400, error: "Filter required" };

const ISSUE_OPERATORS = Object.freeze([
  "eq.",
  "neq.",
  "gt.",
  "gte.",
  "lt.",
  "lte.",
  "like.",
  "ilike.",
  "is.",
  "in.",
  "cs.",
  "cd.",
  "ov.",
  "fts.",
  "plfts.",
  "phfts.",
  "wfts."
]);

test("フィルタなしは 400", () => {
  assert.deepEqual(filterRequiredRejection(""), FILTER_REQUIRED);
  assert.deepEqual(filterRequiredRejection("?"), FILTER_REQUIRED);
});

test("予約パラメータだけは 400", () => {
  assert.deepEqual(filterRequiredRejection("?limit=10"), FILTER_REQUIRED);
  assert.deepEqual(filterRequiredRejection("?select=id"), FILTER_REQUIRED);
  assert.deepEqual(filterRequiredRejection("?order=id.desc"), FILTER_REQUIRED);
  assert.deepEqual(filterRequiredRejection("?offset=0"), FILTER_REQUIRED);
  assert.deepEqual(
    filterRequiredRejection("?select=id,name&order=updated_at.desc&limit=20&offset=0"),
    FILTER_REQUIRED
  );
  assert.deepEqual(
    filterRequiredRejection("?select=eq.1&order=eq.2&limit=eq.3&offset=eq.4"),
    FILTER_REQUIRED
  );
});

test("id=eq. は通過する", () => {
  assert.equal(filterRequiredRejection("?id=eq."), null);
  assert.equal(filterRequiredRejection("?id=eq.123"), null);
  assert.equal(filterRequiredRejection("?character_id=eq."), null);
});

test("or= を含むクエリは通過する", () => {
  assert.equal(filterRequiredRejection("?or=(id.eq.1)"), null);
  assert.equal(filterRequiredRejection("?select=id&limit=10&or=(name.ilike.*a*)"), null);
});

test("Issue の演算子で始まる値と not. 否定は通過する", () => {
  for (const token of ISSUE_OPERATORS) {
    assert.equal(filterRequiredRejection(`?id=${token}`), null, token);
    assert.equal(filterRequiredRejection(`?id=not.${token}1`), null, `not.${token}`);
  }
  assert.equal(filterRequiredRejection("?id=gte.1"), null);
  assert.equal(filterRequiredRejection("?id=gt.1"), null);
});

test("and= の値に演算子があれば通過し、演算子の無い or= は 400", () => {
  assert.equal(filterRequiredRejection("?and=(id.eq.1,name.neq.x)"), null);
  assert.deepEqual(filterRequiredRejection("?or=(not-a-filter)"), FILTER_REQUIRED);
  assert.deepEqual(filterRequiredRejection("?and=()"), FILTER_REQUIRED);
});

test("予約パラメータとフィルタが同居するリクエストは通過する", () => {
  assert.equal(filterRequiredRejection("?limit=10&id=eq.1"), null);
  assert.equal(
    filterRequiredRejection("?character_id=eq.abc&key=eq.HP"),
    null
  );
});

test("汎用 PATCH と DELETE だけが、PostgREST 呼び出しより前に拒否する", () => {
  const source = readFileSync(join(__dirname, "..", "worker", "index.js"), "utf8");
  const patchAt = source.indexOf("if (PATCH_ALLOWED_RESOURCES.includes(resource))");
  const runsAt = source.indexOf('if (url.pathname === "/api/runs")', patchAt);
  const deleteAt = source.indexOf("if (DELETE_ALLOWED_RESOURCES.includes(resource))");
  const afterDelete = source.indexOf("// character_scenarios を同期する共通関数");
  assert.ok(patchAt > 0 && runsAt > patchAt);
  assert.ok(deleteAt > 0 && afterDelete > deleteAt);

  for (const block of [source.slice(patchAt, runsAt), source.slice(deleteAt, afterDelete)]) {
    const guardAt = block.indexOf("filterRequiredRejection(");
    const fetchAt = block.indexOf("sbFetch(");
    assert.ok(guardAt >= 0);
    assert.ok(fetchAt > guardAt);
    assert.match(block, /jsonErr\(rejection\.error, rejection\.status\)/);
  }

  assert.equal((source.match(/filterRequiredRejection\(/g) || []).length, 2);
});
