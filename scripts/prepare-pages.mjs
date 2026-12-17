/**
 * Workers Static Assets（フロント Worker fctzs）向けに静的フロントだけを dist/ へコピーする。
 * worker/ tests/ public/ などは公開成果物に含めない。
 *
 * 環境変数（任意）:
 *   FCTZS_SITE_URL          例: https://fctzs.daruji.workers.dev
 *   FCTZS_AUTH_REDIRECT_URL 例: https://fctzs.daruji.workers.dev/
 *   FCTZS_API_BASE          例: https://fctzs-trpg.daruji.workers.dev
 *   GITHUB_SHA / FCTZS_ASSET_VERSION  ローカル JS/CSS の ?v= キャッシュバスト用
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");

const COPY_DIRS = [
  "bbs",
  "character",
  "css",
  "games",
  "img",
  "js",
  "patch-notes",
  "player",
  "recruit",
  "scenarios",
  "schedule",
  "sessions",
  "impressions",
  "tools",
  "vote",
  "feedback"
];

const COPY_FILES = [
  "index.html",
  "404.html",
  "docs.html",
  ".nojekyll"
];

function walkHtml(directory, results = []) {
  if (!existsSync(directory)) return results;
  for (const name of readdirSync(directory)) {
    const full = join(directory, name);
    const st = statSync(full);
    if (st.isDirectory()) walkHtml(full, results);
    else if (name.endsWith(".html")) results.push(full);
  }
  return results;
}

function siteConfigSrcForRel(rel) {
  const depth = rel.split("/").length - 1;
  if (depth <= 0) return "js/site-config.js";
  return `${"../".repeat(depth)}js/site-config.js`;
}

function ensureSiteConfigScript(html, rel) {
  const configSrc = siteConfigSrcForRel(rel);
  if (html.includes("site-config.js")) return html;
  return html.replace(
    /(<script[^>]+src=["'][^"']*utils\.js["'][^>]*>\s*<\/script>)/i,
    `<script src="${configSrc}"></script>\n    $1`
  );
}

/** デプロイごとにローカル JS/CSS の URL を変え、CDN/ブラウザの古い資産参照を避ける。 */
function appendAssetVersion(html, version) {
  if (!version) return html;
  const v = encodeURIComponent(String(version).slice(0, 32));
  return html.replace(
    /\b(src|href)=(["'])([^"']+\.(?:js|css))(?:\?[^"']*)?\2/gi,
    (match, attr, quote, url) => {
      // 外部 CDN はそのまま
      if (/^https?:\/\//i.test(url) || url.startsWith("//")) return match;
      return `${attr}=${quote}${url}?v=${v}${quote}`;
    }
  );
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

for (const dir of COPY_DIRS) {
  const from = join(root, dir);
  if (!existsSync(from)) continue;
  cpSync(from, join(dist, dir), { recursive: true });
}

for (const file of COPY_FILES) {
  const from = join(root, file);
  if (!existsSync(from)) continue;
  cpSync(from, join(dist, file));
}

const siteUrl = (process.env.FCTZS_SITE_URL || "https://fctzs.daruji.workers.dev").replace(/\/+$/, "");
const authRedirect = process.env.FCTZS_AUTH_REDIRECT_URL || `${siteUrl}/`;
const apiBase = process.env.FCTZS_API_BASE || "https://fctzs-trpg.daruji.workers.dev";
const projectId = process.env.FCTZS_SUPABASE_PROJECT_ID || "bcmxaqrjpelpfxafrtqu";
const r2Public = process.env.FCTZS_R2_PUBLIC_URL
  || "https://pub-b7f067c04745438680b7ed7adebbba6b.r2.dev";
const assetVersion = (
  process.env.GITHUB_SHA
  || process.env.FCTZS_ASSET_VERSION
  || `local-${Date.now()}`
).replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 32);

const siteConfig = `"use strict";

window.FCTZS_CONFIG = Object.freeze({
  API_BASE: ${JSON.stringify(apiBase)},
  SITE_URL: ${JSON.stringify(siteUrl)},
  AUTH_REDIRECT_URL: ${JSON.stringify(authRedirect)},
  SUPABASE_PROJECT_ID: ${JSON.stringify(projectId)},
  R2_PUBLIC_URL: ${JSON.stringify(r2Public)},
  ASSET_VERSION: ${JSON.stringify(assetVersion)}
});
`;

writeFileSync(join(dist, "js", "site-config.js"), siteConfig, "utf8");

for (const htmlPath of walkHtml(dist)) {
  const rel = relative(dist, htmlPath).replace(/\\/g, "/");
  const original = readFileSync(htmlPath, "utf8");
  let updated = ensureSiteConfigScript(original, rel);
  updated = appendAssetVersion(updated, assetVersion);
  if (updated !== original) writeFileSync(htmlPath, updated, "utf8");
}

// Pages / Workers Static Assets 向けヘッダ（対応するランタイムのみ効く）
writeFileSync(
  join(dist, "_headers"),
  `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin

/js/*
  Cache-Control: public, max-age=0, must-revalidate

/*.html
  Cache-Control: public, max-age=0, must-revalidate
`,
  "utf8"
);

console.log(`Pages成果物を作成しました: ${dist}`);
console.log(`SITE_URL=${siteUrl}`);
console.log(`API_BASE=${apiBase}`);
console.log(`ASSET_VERSION=${assetVersion}`);
