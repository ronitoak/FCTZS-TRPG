"use strict";

// Issue #81: 汎用 PATCH / DELETE がフィルタ無しのまま PostgREST へ届かないようにする。
// 演算子は Issue に列挙されたものだけ。ここに無い演算子はフィルタに数えない。

const FILTER_OPERATOR_TOKENS = Object.freeze([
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

const NEGATED_FILTER_OPERATOR_TOKENS = Object.freeze(
  FILTER_OPERATOR_TOKENS.map((token) => `not.${token}`)
);

const ALL_FILTER_OPERATOR_TOKENS = Object.freeze([
  ...FILTER_OPERATOR_TOKENS,
  ...NEGATED_FILTER_OPERATOR_TOKENS
]);

const FILTER_REQUIRED_ERROR = "Filter required";
const FILTER_REQUIRED_STATUS = 400;

// Issue が名前を挙げた予約パラメータ。値の形にかかわらずフィルタに数えない。
const RESERVED_QUERY_PARAMS = new Set(["select", "order", "limit", "offset"]);

// 論理結合。値の中に演算子を含むときだけフィルタに数える。
const LOGIC_QUERY_PARAMS = new Set(["or", "and"]);

function valueStartsWithFilterOperator(value) {
  return ALL_FILTER_OPERATOR_TOKENS.some((token) => value.startsWith(token));
}

function valueContainsFilterOperator(value) {
  return ALL_FILTER_OPERATOR_TOKENS.some((token) => value.includes(token));
}

function queryHasPostgrestFilter(search) {
  const raw = search == null ? "" : String(search);
  const query = raw.charAt(0) === "?" ? raw.slice(1) : raw;
  const params = new URLSearchParams(query);
  for (const [key, value] of params) {
    if (RESERVED_QUERY_PARAMS.has(key)) continue;
    if (LOGIC_QUERY_PARAMS.has(key)) {
      if (valueContainsFilterOperator(value)) return true;
      continue;
    }
    if (valueStartsWithFilterOperator(value)) return true;
  }
  return false;
}

/** フィルタが無ければ jsonErr に渡す status と error。あれば null（通過）。 */
function filterRequiredRejection(search) {
  if (queryHasPostgrestFilter(search)) return null;
  return { status: FILTER_REQUIRED_STATUS, error: FILTER_REQUIRED_ERROR };
}

module.exports = {
  FILTER_OPERATOR_TOKENS,
  FILTER_REQUIRED_ERROR,
  FILTER_REQUIRED_STATUS,
  queryHasPostgrestFilter,
  filterRequiredRejection
};
