"use strict";

const PUBLIC_ALLOWED_ORIGIN = "https://fctzs-static.daruji.workers.dev";

const PUBLIC_SCENARIO_FIELDS = Object.freeze([
  "id",
  "title",
  "author",
  "system",
  "description",
  "notes",
  "official_url",
  "trend_story_chaos",
  "trend_avatar_clear",
  "trend_harmony_active",
  "min_players",
  "max_players",
  "play_time_minutes",
  "lost_rate",
  "genre_tags",
  "updated_at"
]);

/** 返却・select に含めてはいけない列（テスト・レビュー用の明示リスト） */
const PUBLIC_SCENARIO_FORBIDDEN_FIELDS = Object.freeze([
  "stage",
  "place_format_tags",
  "motif_tags",
  "ho_format_tags",
  "caution_tags",
  "discord_id",
  "user_id",
  "image_url",
  "contact"
]);

const PUBLIC_SCENARIO_SELECT = PUBLIC_SCENARIO_FIELDS.join(",");

const PUBLIC_SCENARIO_ID_MAX_LEN = 128;

const OGP_FETCH_TIMEOUT_MS = 3000;
const OGP_MAX_BODY_BYTES = 512 * 1024;
const OGP_CACHE_TTL_OK_SEC = 7 * 24 * 60 * 60;
const OGP_CACHE_TTL_MISS_SEC = 60 * 60;

function publicScenarioSelectString() {
  return PUBLIC_SCENARIO_SELECT;
}

function pickPublicScenarioRow(row) {
  if (!row || typeof row !== "object") return null;
  const out = {};
  for (const key of PUBLIC_SCENARIO_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(row, key)) {
      out[key] = row[key] ?? null;
    } else {
      out[key] = null;
    }
  }
  return out;
}

function pickPublicScenarioDetail(row, ogImageUrl) {
  const base = pickPublicScenarioRow(row);
  if (!base) return null;
  return {
    ...base,
    og_image_url: ogImageUrl != null ? ogImageUrl : null
  };
}

function pickPublicScenarioCover(id, ogImageUrl) {
  return {
    id,
    og_image_url: ogImageUrl != null ? ogImageUrl : null
  };
}

function getRequestOrigin(request) {
  try {
    return request?.headers?.get?.("Origin") ?? null;
  } catch {
    return null;
  }
}

function isAllowedPublicOrigin(origin) {
  return origin === PUBLIC_ALLOWED_ORIGIN;
}

/** 許可オリジンのときだけ CORS を付与する（常に Vary: Origin） */
function buildPublicCorsHeaders(request, extra = {}) {
  const headers = {
    "Content-Type": "application/json",
    Vary: "Origin",
    ...extra
  };
  const origin = getRequestOrigin(request);
  if (isAllowedPublicOrigin(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function buildPublicPreflightHeaders(request) {
  const headers = { Vary: "Origin" };
  const origin = getRequestOrigin(request);
  if (isAllowedPublicOrigin(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Methods"] = "GET, OPTIONS";
    headers["Access-Control-Allow-Headers"] = "Content-Type";
  }
  return headers;
}

function publicJsonResponse(request, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: buildPublicCorsHeaders(request)
  });
}

function publicJsonError(request, message, status, extra = null) {
  const body = extra && typeof extra === "object"
    ? { error: message, ...extra }
    : { error: message };
  return publicJsonResponse(request, body, status);
}

function publicOptionsResponse(request) {
  return new Response(null, {
    status: 204,
    headers: buildPublicPreflightHeaders(request)
  });
}

function validatePublicScenarioId(raw) {
  if (raw == null) {
    return { ok: false, error: "invalid id" };
  }
  const id = String(raw).trim();
  if (!id || id.length > PUBLIC_SCENARIO_ID_MAX_LEN) {
    return { ok: false, error: "invalid id" };
  }
  if (/[\0\r\n]/.test(id) || id.includes("/")) {
    return { ok: false, error: "invalid id" };
  }
  return { ok: true, value: id };
}

/** pathname セグメントの id をパーセントデコードしてから validate する */
function resolvePublicScenarioIdFromRaw(idRaw) {
  if (idRaw == null) {
    return validatePublicScenarioId(null);
  }
  let decoded;
  try {
    decoded = decodeURIComponent(String(idRaw));
  } catch {
    return { ok: false, error: "invalid id" };
  }
  return validatePublicScenarioId(decoded);
}

function isHttpHttpsUrlString(value) {
  if (value == null) return false;
  const text = String(value).trim();
  if (!text) return false;
  try {
    const parsed = new URL(text);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** 検査用にホスト名を正規化（末尾ドット除去・小文字） */
function normalizeFetchHostname(hostname) {
  if (hostname == null) return "";
  let host = String(hostname).trim().toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }
  if (host.endsWith(".")) {
    host = host.slice(0, -1);
  }
  return host;
}

function isIpv4OctetsPrivateOrReserved(a, b, c, d) {
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

/** ドット区切り IPv4 文字列がブロック範囲か */
function isBlockedIpv4Dotted(ipv4) {
  const parts = String(ipv4).split(".");
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  return isIpv4OctetsPrivateOrReserved(nums[0], nums[1], nums[2], nums[3]);
}

/**
 * IPv4射影 IPv6（::ffff:…）の埋め込み IPv4 をドット区切りに戻す。
 * URL パーサが正規化した 16 ビット区切り形式も扱う。
 */
function ipv4FromIpv4MappedIpv6(host) {
  const lower = String(host).toLowerCase();
  if (!lower.startsWith("::ffff:")) return null;
  const tail = lower.slice("::ffff:".length);
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(tail)) {
    return tail;
  }
  const hextets = tail.split(":");
  if (hextets.length === 2 && hextets[0] && hextets[1]) {
    const hi = parseInt(hextets[0], 16);
    const lo = parseInt(hextets[1], 16);
    if (!Number.isFinite(hi) || !Number.isFinite(lo)) return null;
    if (hi < 0 || hi > 0xffff || lo < 0 || lo > 0xffff) return null;
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
}

/**
 * IPv4互換 IPv6（::127.0.0.1 / ::7f00:1 等）。::ffff 射影は別関数。
 * :: ・ ::1 はここでは扱わない。
 */
function ipv4FromIpv4CompatibleIpv6(host) {
  const lower = String(host).toLowerCase();
  if (lower === "::" || lower === "::1") return null;
  if (!lower.startsWith("::") || lower.startsWith("::ffff:")) return null;
  const tail = lower.slice(2);
  if (!tail) return null;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(tail)) {
    return tail;
  }
  const hextets = tail.split(":");
  if (hextets.length === 2 && hextets[0] && hextets[1]) {
    const hi = parseInt(hextets[0], 16);
    const lo = parseInt(hextets[1], 16);
    if (!Number.isFinite(hi) || !Number.isFinite(lo)) return null;
    if (hi < 0 || hi > 0xffff || lo < 0 || lo > 0xffff) return null;
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
}

function isBlockedIpv6Hostname(host) {
  const h = String(host).toLowerCase();
  if (h === "::") return true;
  if (h === "::1") return true;
  const embeddedMapped = ipv4FromIpv4MappedIpv6(h);
  if (embeddedMapped) return isBlockedIpv4Dotted(embeddedMapped);
  const embeddedCompat = ipv4FromIpv4CompatibleIpv6(h);
  if (embeddedCompat) return isBlockedIpv4Dotted(embeddedCompat);
  const firstSep = h.indexOf(":");
  if (firstSep < 0) return false;
  const firstHextet = h.slice(0, firstSep) || "0";
  const firstNum = parseInt(firstHextet, 16);
  if (!Number.isFinite(firstNum)) return false;
  if ((firstNum & 0xfe00) === 0xfc00) return true;
  if (firstNum >= 0xfe80 && firstNum <= 0xfebf) return true;
  return false;
}

/** OGP 取得先としてブロックするホスト名（SSRF 対策） */
function isBlockedFetchHostname(hostname) {
  const host = normalizeFetchHostname(hostname);
  if (!host) return true;

  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "local" || host === "internal") return true;
  if (host.endsWith(".local") || host.endsWith(".internal")) return true;

  if (host.includes(":")) {
    return isBlockedIpv6Hostname(host);
  }

  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    return isBlockedIpv4Dotted(host);
  }

  return false;
}

/** http/https かつ取得先ホストが許可されているか */
function isAllowedPublicFetchUrl(value) {
  if (!isHttpHttpsUrlString(value)) return false;
  try {
    const parsed = new URL(String(value).trim());
    return !isBlockedFetchHostname(parsed.hostname);
  } catch {
    return false;
  }
}

/** official_url が OGP 取得対象として安全か（http/https かつ SSRF ブロック以外） */
function isFetchableOfficialUrl(value) {
  return isAllowedPublicFetchUrl(value);
}

function decodeHtmlEntities(text) {
  if (text == null) return "";
  return String(text)
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)));
}

function resolveAbsoluteMediaUrl(rawUrl, baseUrl) {
  const trimmed = decodeHtmlEntities(String(rawUrl ?? "").trim());
  if (!trimmed) return null;
  try {
    const absolute = new URL(trimmed, baseUrl).href;
    if (!isAllowedPublicFetchUrl(absolute)) return null;
    return absolute;
  } catch {
    return null;
  }
}

const META_TAG_RE = /<meta\s+[^>]*>/gi;

function metaAttrFromTag(tag, attrName) {
  const re = new RegExp(
    `${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    "i"
  );
  const m = tag.match(re);
  if (!m) return null;
  return m[1] ?? m[2] ?? m[3] ?? null;
}

/**
 * HTML から og:image（twitter:image フォールバック）を抽出し絶対 URL 化する。
 */
function extractOgImageUrl(html, pageUrl) {
  if (!html || !isFetchableOfficialUrl(pageUrl)) return null;
  let baseHref = pageUrl;
  try {
    baseHref = new URL(pageUrl).href;
  } catch {
    return null;
  }

  const tags = String(html).match(META_TAG_RE) || [];
  let twitterCandidate = null;
  for (const tag of tags) {
    const property = (metaAttrFromTag(tag, "property") || "").toLowerCase();
    const name = (metaAttrFromTag(tag, "name") || "").toLowerCase();
    const content = metaAttrFromTag(tag, "content");
    if (content == null) continue;
    if (property === "og:image" || property === "og:image:url") {
      return resolveAbsoluteMediaUrl(content, baseHref);
    }
    if (name === "twitter:image" && twitterCandidate == null) {
      twitterCandidate = content;
    }
  }
  if (twitterCandidate != null) {
    return resolveAbsoluteMediaUrl(twitterCandidate, baseHref);
  }
  return null;
}

function ogCacheKeyForOfficialUrl(officialUrl, cacheOrigin) {
  if (cacheOrigin == null || String(cacheOrigin).trim() === "") {
    return null;
  }
  const origin = String(cacheOrigin).replace(/\/$/, "");
  return `${origin}/_og-image-cache?url=${encodeURIComponent(officialUrl)}`;
}

async function readHtmlWithLimit(response, maxBytes) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const nextTotal = total + value.byteLength;
    if (nextTotal > maxBytes) {
      const allowed = maxBytes - total;
      if (allowed > 0) {
        chunks.push(value.subarray(0, allowed));
        total = maxBytes;
      }
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
      break;
    }
    chunks.push(value);
    total = nextTotal;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

async function fetchOgImageUrlFromNetwork(officialUrl, fetchImpl) {
  const fetchFn = fetchImpl || globalThis.fetch;
  if (!fetchFn || !isFetchableOfficialUrl(officialUrl)) return null;

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => controller.abort(), OGP_FETCH_TIMEOUT_MS)
    : null;
  try {
    const res = await fetchFn(officialUrl, {
      method: "GET",
      redirect: "follow",
      signal: controller?.signal,
      headers: {
        Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
        "User-Agent": "FCTZS-TRPG/1.0 (public scenario OGP)"
      }
    });
    if (!res.ok) return null;
    if (!isAllowedPublicFetchUrl(res.url)) return null;

    const contentType = (res.headers.get("Content-Type") || "").toLowerCase();
    if (
      !contentType.includes("text/html") &&
      !contentType.includes("application/xhtml+xml")
    ) {
      return null;
    }

    const html = await readHtmlWithLimit(res, OGP_MAX_BODY_BYTES);
    return extractOgImageUrl(html, res.url || officialUrl);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function resolveOgImageUrl(officialUrl, fetchImpl, cacheOrigin) {
  if (!isFetchableOfficialUrl(officialUrl)) return null;

  const cacheApi = globalThis.caches;
  const cache = cacheApi?.default;
  const cacheRequestUrl = ogCacheKeyForOfficialUrl(officialUrl, cacheOrigin);

  if (cache && cacheRequestUrl) {
    try {
      const hit = await cache.match(cacheRequestUrl);
      if (hit) {
        const data = await hit.json();
        if (data && Object.prototype.hasOwnProperty.call(data, "og_image_url")) {
          const cached = data.og_image_url ?? null;
          if (cached != null) {
            if (isAllowedPublicFetchUrl(cached)) return cached;
            /* ブロック対象のキャッシュは無視してネットワークへ */
          } else {
            return null;
          }
        }
      }
    } catch {
      /* cache read failure → network */
    }
  }

  const ogImageUrl = await fetchOgImageUrlFromNetwork(officialUrl, fetchImpl);
  const payload = { og_image_url: ogImageUrl ?? null };
  const ttl = ogImageUrl ? OGP_CACHE_TTL_OK_SEC : OGP_CACHE_TTL_MISS_SEC;

  if (cache && cacheRequestUrl) {
    try {
      const cacheResponse = new Response(JSON.stringify(payload), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": `max-age=${ttl}`
        }
      });
      await cache.put(cacheRequestUrl, cacheResponse);
    } catch {
      /* ignore cache write */
    }
  }

  return ogImageUrl ?? null;
}

function parsePublicScenariosPath(pathname) {
  const base = "/api/public/scenarios";
  if (pathname === base) {
    return { kind: "list" };
  }
  if (!pathname.startsWith(`${base}/`)) {
    return { kind: "none" };
  }
  const rest = pathname.slice(base.length + 1);
  if (!rest) {
    return { kind: "invalid" };
  }
  if (rest.endsWith("/cover")) {
    const idPart = rest.slice(0, -"/cover".length);
    if (!idPart || idPart.includes("/")) {
      return { kind: "invalid" };
    }
    return { kind: "cover", idRaw: idPart };
  }
  if (rest.includes("/")) {
    return { kind: "invalid" };
  }
  return { kind: "detail", idRaw: rest };
}

async function handlePublicScenariosRequest(request, env, url, deps) {
  const route = parsePublicScenariosPath(url.pathname);
  if (route.kind === "none") {
    return null;
  }

  const sbServiceFetch = deps?.sbServiceFetch;
  const scenariosTable = deps?.scenariosTable || "scenarios";
  const fetchImpl = deps?.fetchImpl;

  if (request.method === "OPTIONS") {
    return publicOptionsResponse(request);
  }

  if (request.method !== "GET") {
    return publicJsonError(request, "Method not allowed", 405);
  }

  if (route.kind === "invalid") {
    return publicJsonError(request, "Not found", 404);
  }

  const cacheOrigin = url?.origin ?? null;

  try {
    if (route.kind === "list") {
      const path = `/rest/v1/${scenariosTable}?select=${PUBLIC_SCENARIO_SELECT}&order=updated_at.desc`;
      const { res, text } = await sbServiceFetch(env, path);
      if (!res.ok) {
        return publicJsonError(request, "Failed to load scenarios", res.status >= 400 && res.status < 600 ? res.status : 502);
      }
      let rows;
      try {
        rows = JSON.parse(text);
      } catch {
        return publicJsonError(request, "Failed to parse scenarios", 502);
      }
      if (!Array.isArray(rows)) {
        return publicJsonError(request, "Failed to parse scenarios", 502);
      }
      const data = rows.map((row) => pickPublicScenarioRow(row)).filter(Boolean);
      return publicJsonResponse(request, data);
    }

    const idCheck = resolvePublicScenarioIdFromRaw(route.idRaw);
    if (!idCheck.ok) {
      return publicJsonError(request, idCheck.error, 400);
    }
    const scenarioId = idCheck.value;
    const encodedId = encodeURIComponent(scenarioId);

    if (route.kind === "cover") {
      const path = `/rest/v1/${scenariosTable}?select=id,official_url&id=eq.${encodedId}&limit=1`;
      const { res, text } = await sbServiceFetch(env, path);
      if (!res.ok) {
        return publicJsonError(request, "Failed to load scenario", res.status >= 400 && res.status < 600 ? res.status : 502);
      }
      let rows;
      try {
        rows = JSON.parse(text);
      } catch {
        return publicJsonError(request, "Failed to parse scenario", 502);
      }
      if (!Array.isArray(rows) || rows.length === 0) {
        return publicJsonError(request, "Not found", 404);
      }
      const row = rows[0];
      const officialUrl = row?.official_url;
      const ogImageUrl = await resolveOgImageUrl(officialUrl, fetchImpl, cacheOrigin);
      return publicJsonResponse(request, pickPublicScenarioCover(scenarioId, ogImageUrl));
    }

    if (route.kind === "detail") {
      const path = `/rest/v1/${scenariosTable}?select=${PUBLIC_SCENARIO_SELECT}&id=eq.${encodedId}&limit=1`;
      const { res, text } = await sbServiceFetch(env, path);
      if (!res.ok) {
        return publicJsonError(request, "Failed to load scenario", res.status >= 400 && res.status < 600 ? res.status : 502);
      }
      let rows;
      try {
        rows = JSON.parse(text);
      } catch {
        return publicJsonError(request, "Failed to parse scenario", 502);
      }
      if (!Array.isArray(rows) || rows.length === 0) {
        return publicJsonError(request, "Not found", 404);
      }
      const row = rows[0];
      const officialUrl = row?.official_url;
      const ogImageUrl = await resolveOgImageUrl(officialUrl, fetchImpl, cacheOrigin);
      return publicJsonResponse(request, pickPublicScenarioDetail(row, ogImageUrl));
    }

    return publicJsonError(request, "Not found", 404);
  } catch {
    return publicJsonError(request, "Internal server error", 500);
  }
}

module.exports = {
  PUBLIC_ALLOWED_ORIGIN,
  PUBLIC_SCENARIO_FIELDS,
  PUBLIC_SCENARIO_FORBIDDEN_FIELDS,
  PUBLIC_SCENARIO_SELECT,
  publicScenarioSelectString,
  pickPublicScenarioRow,
  pickPublicScenarioDetail,
  pickPublicScenarioCover,
  buildPublicCorsHeaders,
  buildPublicPreflightHeaders,
  publicOptionsResponse,
  validatePublicScenarioId,
  resolvePublicScenarioIdFromRaw,
  isFetchableOfficialUrl,
  isAllowedPublicFetchUrl,
  isBlockedFetchHostname,
  isHttpHttpsUrlString,
  decodeHtmlEntities,
  extractOgImageUrl,
  resolveOgImageUrl,
  ogCacheKeyForOfficialUrl,
  parsePublicScenariosPath,
  handlePublicScenariosRequest
};