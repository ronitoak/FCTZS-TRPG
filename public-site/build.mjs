#!/usr/bin/env node
"use strict";

import { cpSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const outDir = process.env.PUBLIC_SITE_OUT_DIR
  ? resolve(process.env.PUBLIC_SITE_OUT_DIR)
  : join(here, "dist");

const sharedFromRoot = [
  ["js/scenario-tags.js", "js/scenario-tags.js"],
  ["js/scenario-filter.js", "js/scenario-filter.js"],
  ["css/style.css", "css/style.css"]
];

function copySharedFiles() {
  for (const [srcRel, destRel] of sharedFromRoot) {
    const src = join(repoRoot, srcRel);
    const dest = join(outDir, destRel);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(src, dest);
  }
}

function copyPublicSiteSources() {
  const copies = [
    ["index.html", "index.html"],
    ["detail.html", "detail.html"],
    ["js", "js"],
    ["assets", "assets"]
  ];
  for (const [srcRel, destRel] of copies) {
    const src = join(here, srcRel);
    if (!existsSync(src)) continue;
    const dest = join(outDir, destRel);
    cpSync(src, dest, { recursive: true });
  }
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
copySharedFiles();
copyPublicSiteSources();

console.log(`public-site build: wrote ${outDir}`);