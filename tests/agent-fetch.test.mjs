// tools/agent-fetch.sh against a scratch checkout through the file:// override.

import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { DOMAIN, REPO_ROOT, edit, readManifest, runTool, scratchRepo } from "./_util.mjs";

const SCRIPT = join(REPO_ROOT, "tools", "agent-fetch.sh");

function fetchHelper(args, env) {
  const clean = { ...process.env };
  delete clean.AGENT_HELPERS_BASE_URL;
  delete clean.AGENT_HELPERS_REPO;
  delete clean.AGENT_HELPERS_SHA;
  const r = spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8", env: { ...clean, ...env } });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

function outDir(root) {
  return mkdtempSync(join(root, "out-"));
}

test("success: verified file, version and pathPrefix, with a loud pin-bypass warning", (t) => {
  const root = scratchRepo(t);
  const out = outDir(root);
  const r = fetchHelper(["www.cgamanagement.co.uk", out], { AGENT_HELPERS_BASE_URL: `file://${root}` });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /WARNING: AGENT_HELPERS_BASE_URL is set/);
  assert.match(r.stderr, /pin \(R2\) is BYPASSED/);
  const kv = Object.fromEntries(r.stdout.trim().split("\n").map((l) => l.split(/=(.*)/s).slice(0, 2)));
  const entry = readManifest(root).helpers[DOMAIN];
  assert.equal(kv.HELPER_DOMAIN, DOMAIN);
  assert.equal(kv.HELPER_VERSION, entry.version);
  assert.equal(kv.HELPER_PATH_PREFIX, entry.pathPrefix);
  assert.equal(kv.HELPER_SHA256, entry.sha256);
  assert.equal(kv.HELPER_READS, entry.reads.join(","));
  assert.equal(kv.HELPER_WRITES, entry.writes.join(","));
  assert.equal(createHash("sha256").update(readFileSync(kv.HELPER_FILE)).digest("hex"), entry.sha256);
});

test("hash mismatch: exit 12, hard-stop message, no file left to evaluate (R3)", (t) => {
  const root = scratchRepo(t);
  appendFileSync(join(root, "helpers", DOMAIN, "dist", "index.js"), "/* tampered in transit */\n");
  const out = outDir(root);
  const r = fetchHelper([DOMAIN, out], { AGENT_HELPERS_BASE_URL: `file://${root}` });
  assert.equal(r.code, 12);
  assert.match(r.stderr, /HASH MISMATCH/);
  assert.match(r.stderr, /HARD STOP/);
  assert.equal(r.stdout, "");
  assert.equal(existsSync(join(out, DOMAIN, "index.js")), false);
  assert.deepEqual(readdirSync(join(out, DOMAIN)), [], "the unverified download was removed");
});

test("status broken: exit 11", (t) => {
  const root = scratchRepo(t);
  assert.equal(runTool("build.mjs", ["--root", root, "--mark-broken", DOMAIN]).code, 0);
  const r = fetchHelper([DOMAIN, outDir(root)], { AGENT_HELPERS_BASE_URL: `file://${root}` });
  assert.equal(r.code, 11);
  assert.match(r.stderr, /marked broken/);
});

test("no entry: exit 10 (exact match only, no subdomain or suffix matching)", (t) => {
  const root = scratchRepo(t);
  for (const host of ["example.com", "sub.cgamanagement.co.uk", "co.uk"]) {
    const r = fetchHelper([host, outDir(root)], { AGENT_HELPERS_BASE_URL: `file://${root}` });
    assert.equal(r.code, 10, host);
    assert.match(r.stderr, /no helper for/);
  }
});

test("pin refused unless the SHA is a full 40-hex commit (R2): exit 3", (t) => {
  const root = scratchRepo(t);
  for (const sha of ["main", "v1.0.0", "abc123", "A".repeat(40), "0".repeat(39)]) {
    const r = fetchHelper([DOMAIN, outDir(root)], { AGENT_HELPERS_REPO: "owner/agent-helpers", AGENT_HELPERS_SHA: sha });
    assert.equal(r.code, 3, sha);
    assert.match(r.stderr, /refusing AGENT_HELPERS_SHA/);
  }
  const r = fetchHelper([DOMAIN, outDir(root)], { AGENT_HELPERS_REPO: "owner/agent-helpers" });
  assert.equal(r.code, 3);
});

test("usage and config errors: exit 2", (t) => {
  const root = scratchRepo(t);
  assert.equal(fetchHelper([DOMAIN]).code, 2);
  assert.equal(fetchHelper(["not a host", outDir(root)], { AGENT_HELPERS_BASE_URL: `file://${root}` }).code, 2);
  assert.equal(fetchHelper([DOMAIN, outDir(root)], { AGENT_HELPERS_SHA: "0".repeat(40) }).code, 2, "repo missing");
});

test("download failure: exit 4", (t) => {
  const root = scratchRepo(t);
  const r = fetchHelper([DOMAIN, outDir(root)], { AGENT_HELPERS_BASE_URL: `file://${root}/does-not-exist` });
  assert.equal(r.code, 4);
});

test("unusable manifest: exit 5", (t) => {
  const root = scratchRepo(t);
  edit(join(root, "manifest.json"), () => "{ not json");
  const r = fetchHelper([DOMAIN, outDir(root)], { AGENT_HELPERS_BASE_URL: `file://${root}` });
  assert.equal(r.code, 5);
});
