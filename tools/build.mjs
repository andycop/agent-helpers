#!/usr/bin/env node
// tools/build.mjs - inline _lib into each helper, lint, write dist, hash, and
// write manifest.json deterministically.
//
// Usage:
//   node tools/build.mjs                       build everything
//   node tools/build.mjs --mark-broken <domain>   also set that entry's status to "broken"
//   node tools/build.mjs --clear-broken <domain>  also set that entry's status back to "ok"
//   node tools/build.mjs --root <dir>          operate on another checkout (tests)
//
// Reproducibility: rebuilding with unchanged inputs leaves every file
// byte-identical. lastVerified is carried forward while an entry's sha256 is
// unchanged, generatedAt is carried forward while the rest of the manifest is
// unchanged, and an existing status "broken" is always preserved unless
// --clear-broken names that entry. SOURCE_DATE_EPOCH pins the clock.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BuildError,
  REPO_ROOT,
  buildDist,
  canonicalJSON,
  checkMetaAgainstDist,
  distRelPath,
  entryFromMeta,
  helperDomains,
  loadMeta,
  loadSchema,
  nowParts,
  validateSchema
} from "./lib.mjs";

function parseArgs(argv) {
  const out = { root: REPO_ROOT, markBroken: [], clearBroken: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new BuildError(`${a} needs a value`);
      return argv[++i];
    };
    if (a === "--root") out.root = resolve(next());
    else if (a === "--mark-broken") out.markBroken.push(next());
    else if (a === "--clear-broken") out.clearBroken.push(next());
    else throw new BuildError(`unknown argument ${a}`);
  }
  return out;
}

function writeIfChanged(path, text) {
  if (existsSync(path) && readFileSync(path, "utf8") === text) return false;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return true;
}

export function build(opts) {
  const { root, markBroken = [], clearBroken = [] } = opts;
  const domains = helperDomains(root);
  for (const d of [...markBroken, ...clearBroken]) {
    if (!domains.includes(d)) throw new BuildError(`no helper named ${d}`);
  }

  const manifestPath = join(root, "manifest.json");
  let existing = null;
  if (existsSync(manifestPath)) {
    try {
      existing = JSON.parse(readFileSync(manifestPath, "utf8"));
    } catch (e) {
      throw new BuildError(`manifest.json is not valid JSON (${e.message}). Restore it from git rather than deleting it, so broken statuses are not lost.`);
    }
  }
  const oldHelpers = (existing && existing.helpers) || {};
  const { dateTime, date } = nowParts();

  const helpers = {};
  const log = [];
  for (const domain of domains) {
    const meta = loadMeta(root, domain);
    const dist = buildDist(root, domain);
    checkMetaAgainstDist(root, domain, meta, dist);
    const distBytes = Buffer.from(dist, "utf8");
    const wrote = writeIfChanged(join(root, distRelPath(domain)), dist);

    const entry = entryFromMeta(meta, distBytes);
    const old = oldHelpers[domain];
    entry.lastVerified = old && old.sha256 === entry.sha256 && old.lastVerified ? old.lastVerified : date;
    entry.status = old && old.status === "broken" ? "broken" : "ok";
    if (markBroken.includes(domain)) entry.status = "broken";
    if (clearBroken.includes(domain)) entry.status = "ok";
    helpers[domain] = entry;
    log.push(`  ${domain}  ${entry.version}  sha256 ${entry.sha256}  ${distBytes.length} bytes  status ${entry.status}${wrote ? "  (dist written)" : ""}`);
  }

  const body = { schemaVersion: 1, helpers };
  let generatedAt = dateTime;
  if (existing && existing.generatedAt) {
    const { generatedAt: _ignored, ...oldBody } = existing;
    if (canonicalJSON(oldBody) === canonicalJSON(body)) generatedAt = existing.generatedAt;
  }
  const manifest = { ...body, generatedAt };

  const errors = validateSchema(manifest, loadSchema(root, "manifest.schema.json"));
  if (errors.length) throw new BuildError(`generated manifest fails manifest.schema.json:\n  ${errors.join("\n  ")}`);

  const wroteManifest = writeIfChanged(manifestPath, canonicalJSON(manifest));
  return { log, wroteManifest, manifest };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const res = build(args);
    console.log(`build: OK, ${Object.keys(res.manifest.helpers).length} helper(s)`);
    for (const l of res.log) console.log(l);
    console.log(`  manifest.json ${res.wroteManifest ? "written" : "unchanged"}`);
  } catch (e) {
    if (e instanceof BuildError) {
      console.error(`build: FAILED\n${e.message}`);
      process.exit(1);
    }
    throw e;
  }
}
