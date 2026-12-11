#!/usr/bin/env node
// tools/verify.mjs - fail if any dist is stale relative to src + _lib, if any
// manifest sha256 does not match the dist bytes, or if manifest.json fails its
// schema or is not in the canonical form the build writes.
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
  loadMeta,
  loadSchema,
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
    const rel = distRelPath(domain);
    const distPath = join(root, rel);
    if (!existsSync(distPath)) {
      problems.push(`${rel} is missing: run npm run build`);
      continue;
    }
    const bytes = readFileSync(distPath);

    let fresh;
    try {
      fresh = buildDist(root, domain);
    } catch (e) {
      if (!(e instanceof BuildError)) throw e;
      problems.push(`helpers/${domain} does not build: ${e.message}`);
      continue;
    }
    if (!Buffer.from(fresh, "utf8").equals(bytes)) problems.push(`${rel} is stale or was edited by hand: it differs from a fresh build of src + _lib, run npm run build`);

    if (entry) {
      const actual = sha256(bytes);
      if (entry.sha256 !== actual) problems.push(`sha256 mismatch for ${domain}: manifest has ${entry.sha256}, ${rel} hashes to ${actual}`);
      if (entry.path !== rel) problems.push(`manifest path for ${domain} is ${entry.path}, expected ${rel}`);
      try {
        const meta = loadMeta(root, domain);
        checkMetaAgainstDist(root, domain, meta, bytes.toString("utf8"));
        const want = entryFromMeta(meta, bytes);
        for (const k of ["version", "matches", "pathPrefix", "summary", "reads", "writes", "requiresAuth"]) {
          if (JSON.stringify(want[k]) !== JSON.stringify(entry[k])) {
            problems.push(`manifest ${domain}.${k} is ${JSON.stringify(entry[k])} but meta.json says ${JSON.stringify(want[k])}: manifest is stale`);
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
