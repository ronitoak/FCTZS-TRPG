const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const PublicScenarios = require("../worker/public-scenarios.cjs");

const workerSource = readFileSync(join(__dirname, "..", "worker", "index.js"), "utf8");

function fakeRequest(origin) {
  return {
    headers: {
      get(name) {
        if (name === "Origin") return origin ?? null;
        return null;
      }
    }
  };
}

test("select 文字列に禁止列が含まれない", () => {
  const select = PublicScenarios.publicScenarioSelectString();
  for (const forbidden of PublicScenarios.PUBLIC_SCENARIO_FORBIDDEN_FIELDS) {
    assert.doesNotMatch(select, new RegExp(`\\b${forbidden}\\b`));
  }
  assert.match(select, /\bid\b/);
  assert.match(select, /\bofficial_url\b/);
  assert.doesNotMatch(select, /\bog_image_url\b/);
});

test("pick はホワイトリスト外・禁止列を落とす", () => {
  const row = {
    id: "s-1",
    title: "T",
    author: "A",
    system: "coc7",
    description: "d",
    notes: null,
    official_url: "https://example.com",
    trend_story_chaos: 1,
    trend_avatar_clear: 2,
    trend_harmony_active: 3,
    min_players: 3,
    max_players: 4,
    play_time_minutes: 180,
    lost_rate: "low",
    genre_tags: ["ホラー"],
    stage: "現代",
    place_format_tags: ["クローズド"],
    motif_tags: ["呪い"],
    ho_format_tags: ["秘匿HO"],
    updated_at: "2026-01-01T00:00:00Z",
    caution_tags: ["秘匿"],
    discord_id: "123",
    user_id: "uuid",
    image_url: "https://r2.dev/secret",
    contact: "secret@example.com",
    extra_field: "x"
  };
  const picked = PublicScenarios.pickPublicScenarioRow(row);
  for (const forbidden of PublicScenarios.PUBLIC_SCENARIO_FORBIDDEN_FIELDS) {
    assert.equal(Object.prototype.hasOwnProperty.call(picked, forbidden), false);
  }
  assert.equal(Object.prototype.hasOwnProperty.call(picked, "extra_field"), false);
  assert.equal(picked.title, "T");
  assert.equal(picked.official_url, "https://example.com");
  assert.deepEqual(picked.genre_tags, ["ホラー"]);
  assert.equal(Object.prototype.hasOwnProperty.call(picked, "stage"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(picked, "caution_tags"), false);

  const detail = PublicScenarios.pickPublicScenarioDetail(row, "https://cdn.example/og.png");
  assert.equal(detail.og_image_url, "https://cdn.example/og.png");
  assert.equal(Object.prototype.hasOwnProperty.call(detail, "image_url"), false);
});

test("CORS: 許可オリジンのみ Access-Control-Allow-Origin、常に Vary: Origin", () => {
  const allowed = PublicScenarios.PUBLIC_ALLOWED_ORIGIN;
  const okReq = fakeRequest(allowed);
  const okHeaders = PublicScenarios.buildPublicCorsHeaders(okReq);
  assert.equal(okHeaders["Access-Control-Allow-Origin"], allowed);
  assert.equal(okHeaders.Vary, "Origin");

  const badReq = fakeRequest("https://evil.example");
  const badHeaders = PublicScenarios.buildPublicCorsHeaders(badReq);
  assert.equal(Object.prototype.hasOwnProperty.call(badHeaders, "Access-Control-Allow-Origin"), false);
  assert.equal(badHeaders.Vary, "Origin");

  const noOriginHeaders = PublicScenarios.buildPublicCorsHeaders(fakeRequest(null));
  assert.equal(Object.prototype.hasOwnProperty.call(noOriginHeaders, "Access-Control-Allow-Origin"), false);

  const preflight = PublicScenarios.buildPublicPreflightHeaders(okReq);
  assert.equal(preflight["Access-Control-Allow-Origin"], allowed);
  assert.equal(preflight["Access-Control-Allow-Methods"], "GET, OPTIONS");
  assert.equal(preflight["Access-Control-Allow-Headers"], "Content-Type");
});

test("OGP 抽出: 通常・属性順・相対URL・無し・data URL・エンティティ", () => {
  const base = "https://example.com/page";
  const normal = `<html><head><meta property="og:image" content="https://cdn.example/a.png" /></head></html>`;
  assert.equal(
    PublicScenarios.extractOgImageUrl(normal, base),
    "https://cdn.example/a.png"
  );

  const reordered = `<meta content="/img/b.jpg" property="og:image" />`;
  assert.equal(
    PublicScenarios.extractOgImageUrl(reordered, base),
    "https://example.com/img/b.jpg"
  );

  const none = `<html><title>x</title></html>`;
  assert.equal(PublicScenarios.extractOgImageUrl(none, base), null);

  const dataUrl = `<meta property="og:image" content="data:image/png;base64,abc" />`;
  assert.equal(PublicScenarios.extractOgImageUrl(dataUrl, base), null);

  const encoded = `<meta property="og:image" content="https://cdn.example/c.png?a=1&amp;b=2" />`;
  assert.equal(
    PublicScenarios.extractOgImageUrl(encoded, base),
    "https://cdn.example/c.png?a=1&b=2"
  );

  const twitterOnly = `<meta name="twitter:image" content="https://tw.example/t.png" />`;
  assert.equal(
    PublicScenarios.extractOgImageUrl(twitterOnly, base),
    "https://tw.example/t.png"
  );
});

test("official_url 検証: http/https 以外は拒否", () => {
  assert.equal(PublicScenarios.isFetchableOfficialUrl("https://a.example"), true);
  assert.equal(PublicScenarios.isFetchableOfficialUrl("http://a.example"), true);
  assert.equal(PublicScenarios.isFetchableOfficialUrl("javascript:alert(1)"), false);
  assert.equal(PublicScenarios.isFetchableOfficialUrl("data:text/html,x"), false);
  assert.equal(PublicScenarios.isFetchableOfficialUrl(""), false);
  assert.equal(PublicScenarios.isFetchableOfficialUrl(null), false);
  assert.equal(PublicScenarios.isFetchableOfficialUrl("   "), false);
});

test("isFetchableOfficialUrl: SSRF ブロック対象ホストは拒否", () => {
  const blocked = [
    "http://localhost/",
    "https://app.localhost/page",
    "http://10.0.0.1/",
    "http://10.255.255.255/",
    "http://172.16.0.1/",
    "http://172.31.255.255/",
    "http://192.168.1.1/",
    "http://127.0.0.1/",
    "http://169.254.169.254/",
    "http://[::1]/",
    "http://[fd00::1]/",
    "http://[fe80::1]/",
    "http://evil.local/og",
    "http://cdn.internal/x",
    "https://publisher.example.local./",
    "http://[::ffff:127.0.0.1]/",
    "http://[::]/",
    "http://0.0.0.0/",
    "http://0.255.255.255/",
    "http://[::127.0.0.1]/",
    "http://[::7f00:1]/",
    "http://[::10.0.0.1]/",
    "http://[::a00:1]/",
    "http://[::ffff:192.168.1.1]/",
    "http://local/",
    "http://internal/"
  ];
  for (const url of blocked) {
    assert.equal(PublicScenarios.isFetchableOfficialUrl(url), false, url);
  }
});

test("isFetchableOfficialUrl: 境界値・公開ホストは許可", () => {
  const allowed = [
    "https://publisher.example/scenario",
    "http://172.15.255.255/",
    "http://172.32.0.1/",
    "http://8.8.8.8/",
    "http://[2606:4700:4700::1111]/",
    "http://[::8.8.8.8]/",
    "http://[::808:808]/"
  ];
  for (const url of allowed) {
    assert.equal(PublicScenarios.isFetchableOfficialUrl(url), true, url);
  }
});

test("OGP 抽出: og:image がプライベート・local ホストなら null", () => {
  const base = "https://example.com/page";
  const privateIp = `<meta property="og:image" content="http://192.168.1.1/og.png" />`;
  assert.equal(PublicScenarios.extractOgImageUrl(privateIp, base), null);

  const localHost = `<meta property="og:image" content="http://assets.corp.local/logo.png" />`;
  assert.equal(PublicScenarios.extractOgImageUrl(localHost, base), null);

  const twitterPrivate = `<meta name="twitter:image" content="http://127.0.0.1/img.png" />`;
  assert.equal(PublicScenarios.extractOgImageUrl(twitterPrivate, base), null);
});

test("resolveOgImageUrl: ブロック official_url では fetch しない", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return {
      ok: true,
      url: "https://evil.example",
      headers: { get: () => "text/html" },
      body: null
    };
  };
  const result = await PublicScenarios.resolveOgImageUrl(
    "http://127.0.0.1/private",
    fetchImpl,
    null
  );
  assert.equal(result, null);
  assert.equal(calls, 0);
});

test("resolveOgImageUrl: リダイレクト先がブロックホストなら null", async () => {
  const official = "https://publisher.example/redirect";
  const fetchImpl = async () => ({
    ok: true,
    url: "https://127.0.0.1/after-redirect",
    headers: { get: () => "text/html; charset=utf-8" },
    body: {
      async getReader() {
        const html = "<html></html>";
        const bytes = new TextEncoder().encode(html);
        let done = false;
        return {
          async read() {
            if (done) return { done: true, value: undefined };
            done = true;
            return { done: false, value: bytes };
          },
          async cancel() {}
        };
      }
    }
  });
  const result = await PublicScenarios.resolveOgImageUrl(official, fetchImpl, null);
  assert.equal(result, null);
});

test("公開ルートは汎用 OPTIONS より前に分岐する", () => {
  const fetchStart = workerSource.indexOf("async function handleFetch");
  const optionsBranch = workerSource.indexOf('if (request.method === "OPTIONS")', fetchStart);
  const publicBranch = workerSource.indexOf("handlePublicScenariosRequest", fetchStart);
  assert.ok(fetchStart >= 0 && optionsBranch > fetchStart && publicBranch > fetchStart);
  assert.ok(publicBranch < optionsBranch);
});

test("OGP キャッシュキー: 自オリジン /_og-image-cache、origin なしは null", () => {
  const official = "https://publisher.example/scenario/1";
  const key = PublicScenarios.ogCacheKeyForOfficialUrl(
    official,
    "https://api.fctzs.example"
  );
  assert.equal(
    key,
    `https://api.fctzs.example/_og-image-cache?url=${encodeURIComponent(official)}`
  );
  assert.equal(PublicScenarios.ogCacheKeyForOfficialUrl(official, null), null);
  assert.equal(PublicScenarios.ogCacheKeyForOfficialUrl(official, ""), null);
});

test("id: パーセントデコード後に validate（不正 %・デコード後の / は 400）", () => {
  const spaced = PublicScenarios.resolvePublicScenarioIdFromRaw("hello%20world");
  assert.equal(spaced.ok, true);
  assert.equal(spaced.value, "hello world");

  const badPct = PublicScenarios.resolvePublicScenarioIdFromRaw("bad%");
  assert.equal(badPct.ok, false);
  assert.equal(badPct.error, "invalid id");

  const slash = PublicScenarios.resolvePublicScenarioIdFromRaw("a%2Fb");
  assert.equal(slash.ok, false);
  assert.equal(slash.error, "invalid id");
});

test("sbServiceFetch 例外時は CORS 付き 500（内部詳細を出さない）", async () => {
  const origin = PublicScenarios.PUBLIC_ALLOWED_ORIGIN;
  const req = {
    method: "GET",
    headers: {
      get(name) {
        if (name === "Origin") return origin;
        return null;
      }
    }
  };
  const url = new URL("https://worker.example/api/public/scenarios");
  const res = await PublicScenarios.handlePublicScenariosRequest(req, {}, url, {
    sbServiceFetch() {
      throw new Error("SUPABASE_SERVICE_ROLE_KEY missing");
    }
  });
  assert.equal(res.status, 500);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), origin);
  assert.equal(res.headers.get("Vary"), "Origin");
  const body = await res.json();
  assert.equal(body.error, "Internal server error");
  assert.equal(Object.keys(body).length, 1);
});