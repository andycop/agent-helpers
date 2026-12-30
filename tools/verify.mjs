#!/usr/bin/env node
// tools/verify.mjs - fail if any dist file (core or module) is stale relative
// to src + _lib, if any manifest sha256 or size does not match the dist
// bytes, or if manifest.json fails its schema or is not in the canonical form
// the build writes.
//
// Usage: node tools/verify.mjs [--root <dir>]
// Exit 0 when everything is consistent, 1 otherwise (each problem on a line).

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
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
  helpTexts,
  loadMeta,
  loadSchema,
  moduleFilesOnDisk,
  moduleNames,
  sha256,
  validateSchema
} from "./lib.mjs";

export function verify(root) {
  const problems = [];
  const manifestPath = join(root, "manifest.json");
  if (!existsSync(manifestPath)) return ["manifest.json is missing: run npm run build"];

  const raw = readFileSync(manifestPath, "utf8");
  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch (e) {
    return [`manifest.json is not valid JSON: ${e.message}`];
  }
  const schemaErrors = validateSchema(manifest, loadSchema(root, "manifest.schema.json"));
  for (const e of schemaErrors) problems.push(`manifest.json fails manifest.schema.json: ${e}`);
  if (canonicalJSON(manifest) !== raw) problems.push("manifest.json is not in canonical form (sorted keys, 2-space indent, trailing newline): it was hand-edited, run npm run build");

  const helpers = (manifest && typeof manifest.helpers === "object" && manifest.helpers) || {};
  const domains = helperDomains(root);
  for (const d of domains) if (!(d in helpers)) problems.push(`helpers/${d} has no manifest entry: manifest is stale, run npm run build`);
  for (const d of Object.keys(helpers)) if (!domains.includes(d)) problems.push(`manifest entry ${d} has no helpers/${d} directory: manifest is stale`);

  for (const domain of domains) {
    const entry = helpers[domain];
    let meta;
    try {
      meta = loadMeta(root, domain);
    } catch (e) {
      if (!(e instanceof BuildError)) throw e;
      problems.push(e.message);
      continue;
    }

    // Every dist file of the helper: present, equal to a fresh build, and
    // hashed in the manifest. Module files are held to the same checks as
    // the core, and a module dist that meta.json does not declare is stale.
    const files = { core: null, modules: {} };
    const units = [[undefined, entry], ...moduleNames(meta).map((n) => [n, entry && entry.modules ? entry.modules[n] : undefined])];
    for (const [name, e] of units) {
      const rel = distRelPath(domain, name);
      const distPath = join(root, rel);
      if (!existsSync(distPath)) {
        problems.push(`${rel} is missing: run npm run build`);
        continue;
      }
      const bytes = readFileSync(distPath);
      if (name) files.modules[name] = bytes.toString("utf8");
      else files.core = bytes.toString("utf8");
      let fresh;
      try {
        fresh = buildDist(root, domain, name);
      } catch (err) {
        if (!(err instanceof BuildError)) throw err;
        problems.push(`${rel} does not build: ${err.message}`);
        continue;
      }
      if (!Buffer.from(fresh, "utf8").equals(bytes)) problems.push(`${rel} is stale or was edited by hand: it differs from a fresh build of src + _lib, run npm run build`);
      if (!entry) continue;
      const what = name ? `${domain} module ${name}` : domain;
      if (!e) {
        problems.push(`manifest has no entry for ${what}: manifest is stale, run npm run build`);
        continue;
      }
      const actual = sha256(bytes);
      if (e.sha256 !== actual) problems.push(`sha256 mismatch for ${what}: manifest has ${e.sha256}, ${rel} hashes to ${actual}`);
      if (e.bytes !== bytes.length) problems.push(`bytes mismatch for ${what}: manifest has ${e.bytes}, ${rel} is ${bytes.length} bytes`);
      if (e.path !== rel) problems.push(`manifest path for ${what} is ${e.path}, expected ${rel}`);
    }
    for (const stale of moduleFilesOnDisk(root, domain, "dist")) {
      if (!moduleNames(meta).includes(stale)) problems.push(`${distRelPath(domain, stale)} is not a declared module: it is stale, run npm run build`);
    }
    if (entry && entry.modules) {
      for (const n of Object.keys(entry.modules)) if (!moduleNames(meta).includes(n)) problems.push(`manifest ${domain}.modules.${n} is not declared in meta.json: manifest is stale`);
    }

    if (entry && files.core !== null && Object.keys(files.modules).length === moduleNames(meta).length) {
      try {
        checkMetaAgainstDist(root, domain, meta, files);
        const want = entryFromMeta(meta, Buffer.from(files.core, "utf8"), Object.fromEntries(Object.entries(files.modules).map(([n, t]) => [n, Buffer.from(t, "utf8")])), helpTexts(domain, meta, files));
        for (const k of ["version", "matches", "anyHost", "local", "pathPrefix", "summary", "reads", "writes", "coreReads", "help", "requiresAuth"]) {
          if (JSON.stringify(want[k]) !== JSON.stringify(entry[k])) {
            problems.push(`manifest ${domain}.${k} is ${JSON.stringify(entry[k])} but meta.json says ${JSON.stringify(want[k])}: manifest is stale`);
          }
        }
        for (const [n, m] of Object.entries(want.modules)) {
          const got = (entry.modules || {})[n];
          if (!got) continue;
          for (const k of ["summary", "reads", "writes", "help"]) {
            if (JSON.stringify(m[k]) !== JSON.stringify(got[k])) problems.push(`manifest ${domain}.modules.${n}.${k} is ${JSON.stringify(got[k])} but meta.json says ${JSON.stringify(m[k])}: manifest is stale`);
          }
        }
      } catch (e) {
        if (!(e instanceof BuildError)) throw e;
        problems.push(e.message);
      }
    }
  }
  return problems;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2);
  let root = REPO_ROOT;
  if (argv[0] === "--root" && argv[1]) root = resolve(argv[1]);
  else if (argv.length) {
    console.error("usage: node tools/verify.mjs [--root <dir>]");
    process.exit(2);
  }
  const problems = verify(root);
  if (problems.length) {
    console.error(`verify: FAILED (${problems.length} problem(s))`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  const n = helperDomains(root).length;
  console.log(`verify: OK, ${n} helper(s), dist fresh, hashes match, manifest valid`);
}
