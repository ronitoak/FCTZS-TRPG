"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync, readdirSync, statSync, existsSync } = require("node:fs");
const { join, relative } = require("node:path");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");

const repoRoot = join(__dirname, "..");
const publicSiteRoot = join(repoRoot, "public-site");

function listSourceFiles(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    if (name === "dist" || name === "node_modules") continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      listSourceFiles(full, acc);
    } else if (/\.(html|js|mjs|md|svg)$/i.test(name)) {
      acc.push(full);
    }
  }
  return acc;
}

function readPublicSiteSources() {
  const files = listSourceFiles(publicSiteRoot);
  const chunks = files.map((file) => ({
    file: relative(publicSiteRoot, file),
    text: readFileSync(file, "utf8")
  }));
  return chunks;
}

test("public-site 自前ソースに禁止要素がない", () => {
  const sources = readPublicSiteSources();
  const combined = sources.map((s) => s.text).join("\n");

  const forbiddenPatterns = [
    { label: "exclude_caution", re: /exclude_caution/i },
    { label: "caution_tags", re: /\bcaution_tags\b/ },
    { label: "CAUTION_", re: /CAUTION_/ },
    { label: "注意要素 UI", re: /注意要素/ },
    { label: "facet-exclude-caution", re: /facet-exclude-caution/ },
    { label: "sessions 導線", re: /sessions\//i },
    { label: "character 導線", re: /character\//i },
    { label: "create.html", re: /create\.html/i },
    { label: "新規追加", re: /新規追加/ },
    { label: "削除依頼", re: /削除依頼/ },
    { label: "権利", re: /権利/ },
    {
      label: "utils.js 読み込み",
      re: /(?:src|from)=["'](?:\.\.\/)*(?:js\/)?utils\.js["']/i
    },
    { label: "init-supabase", re: /init-supabase/i },
    { label: "supabase", re: /supabase/i }
  ];

  for (const { label, re } of forbiddenPatterns) {
    assert.equal(
      re.test(combined),
      false,
      `禁止パターン「${label}」が public-site ソースに含まれています`
    );
  }

  // 本サイトへのページリンク（API ベース URL 定数は除く）
  const pageLinkRe = /fctzs\.daruji\.workers\.dev(?!\/api)/gi;
  const linkHits = [];
  for (const { file, text } of sources) {
    if (file === "js/public-config.js") continue;
    let m;
    while ((m = pageLinkRe.exec(text)) !== null) {
      linkHits.push(`${file}: ${m[0]}`);
    }
  }
  assert.equal(
    linkHits.length,
    0,
    `本サイトドメインへのリンク: ${linkHits.join(", ")}`
  );
});

test("build.mjs が共有ファイルを dist へコピーする", () => {
  const outDir = mkdtempSync(join(tmpdir(), "public-site-dist-"));
  try {
    execFileSync("node", [join(publicSiteRoot, "build.mjs")], {
      cwd: repoRoot,
      env: { ...process.env, PUBLIC_SITE_OUT_DIR: outDir },
      stdio: "pipe"
    });

    const sharedPairs = [
      ["js/scenario-tags.js", join(repoRoot, "js/scenario-tags.js")],
      ["js/scenario-filter.js", join(repoRoot, "js/scenario-filter.js")],
      ["css/style.css", join(repoRoot, "css/style.css")]
    ];

    for (const [rel, src] of sharedPairs) {
      const dest = join(outDir, rel);
      assert.ok(existsSync(dest), `${rel} が dist に無い`);
      assert.equal(readFileSync(dest, "utf8"), readFileSync(src, "utf8"));
    }

    assert.ok(existsSync(join(outDir, "index.html")));
    assert.ok(existsSync(join(outDir, "detail.html")));
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("public-config.js は API Worker（fctzs-trpg）を指す", () => {
  const text = readFileSync(join(publicSiteRoot, "js", "public-config.js"), "utf8");
  assert.match(text, /PUBLIC_API_BASE_URL\s*=\s*"https:\/\/fctzs-trpg\.daruji\.workers\.dev"/);
  assert.doesNotMatch(text, /fctzs\.daruji\.workers\.dev/);
});

test("公開 API 参照と excludeCaution 空固定", () => {
  const jsDir = join(publicSiteRoot, "js");
  const files = ["public-api.js", "index.js", "detail.js", "public-config.js"];
  const combined = files.map((f) => readFileSync(join(jsDir, f), "utf8")).join("\n");

  assert.match(combined, /\/api\/public\/scenarios/);
  assert.match(combined, /\/api\/public\/scenarios\/\$\{/);
  assert.match(combined, /\/cover/);

  const indexJs = readFileSync(join(jsDir, "index.js"), "utf8");
  assert.match(indexJs, /excludeCaution:\s*\[\]/);
  assert.match(indexJs, /forceEmptyExcludeCaution/);
});