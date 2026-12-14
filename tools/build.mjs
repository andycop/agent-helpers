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
// byte-identical. lastVerified is carried forward while an entry's hashes
// (core and modules) are unchanged, generatedAt is carried forward while the
// rest of the manifest is unchanged, and an existing status "broken" is always preserved unless
// --clear-broken names that entry. SOURCE_DATE_EPOCH pins the clock.

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BuildError,
  REPO_ROOT,
  buildHelper,
  canonicalJSON,
  checkMetaAgainstDist,
  distRelPath,
  entryFromMeta,
  helperDomains,
  helpTexts,
  loadMeta,
  loadSchema,
  moduleFilesOnDisk,
  moduleNames,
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
    const files = buildHelper(root, domain, meta);
    checkMetaAgainstDist(root, domain, meta, files);
    const distBytes = Buffer.from(files.core, "utf8");
    let wrote = writeIfChanged(join(root, distRelPath(domain)), files.core);
    const moduleBytes = {};
    for (const [name, text] of Object.entries(files.modules)) {
      moduleBytes[name] = Buffer.from(text, "utf8");
      wrote = writeIfChanged(join(root, distRelPath(domain, name)), text) || wrote;
    }
    // A module dist whose module is no longer declared is removed, so the
    // dist directory never holds a file the manifest does not vouch for.
    for (const stale of moduleFilesOnDisk(root, domain, "dist")) {
      if (!moduleNames(meta).includes(stale)) {
        rmSync(join(root, distRelPath(domain, stale)));
        wrote = true;
      }
    }
    const toolsDir = join(root, "helpers", domain, "dist", "tools");
    if (existsSync(toolsDir) && !readdirSync(toolsDir).length) rmdirSync(toolsDir);

    const entry = entryFromMeta(meta, distBytes, moduleBytes, helpTexts(domain, meta, files));
    const old = oldHelpers[domain];
    // Carried forward while no file of the helper (core or module) changed.
    const hashes = (e) => JSON.stringify([e.sha256, Object.entries(e.modules || {}).map(([n, m]) => [n, m.sha256]).sort()]);
    entry.lastVerified = old && hashes(old) === hashes(entry) && old.lastVerified ? old.lastVerified : date;
    entry.status = old && old.status === "broken" ? "broken" : "ok";
    if (markBroken.includes(domain)) entry.status = "broken";
    if (clearBroken.includes(domain)) entry.status = "ok";
    helpers[domain] = entry;
    log.push(`  ${domain}  ${entry.version}  sha256 ${entry.sha256}  ${distBytes.length} bytes  status ${entry.status}${wrote ? "  (dist written)" : ""}`);
    for (const [name, m] of Object.entries(entry.modules)) log.push(`    module ${name}  sha256 ${m.sha256}  ${m.bytes} bytes`);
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
