import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { canonicalJSON } from "../tools/lib.mjs";
import { join } from "node:path";
import { DOMAIN, edit, runTool, scratchRepo } from "./_util.mjs";

const dist = (root) => join(root, "helpers", DOMAIN, "dist", "index.js");
const manifest = (root) => join(root, "manifest.json");

test("verify passes on the committed artefacts", () => {
  const r = runTool("verify.mjs");
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /verify: OK/);
});

test("verify passes on a clean scratch copy", (t) => {
  const root = scratchRepo(t);
  const r = runTool("verify.mjs", ["--root", root]);
  assert.equal(r.code, 0, r.stderr);
});

test("verify fails on a tampered dist (stale and hash mismatch)", (t) => {
  const root = scratchRepo(t);
  appendFileSync(dist(root), "/* tampered */\n");
  const r = runTool("verify.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /verify: FAILED/);
  assert.match(r.stderr, /is stale or was edited by hand/);
  assert.match(r.stderr, /sha256 mismatch for cgamanagement\.co\.uk/);
});

test("verify fails on a manifest whose sha256 does not match the dist bytes", (t) => {
  const root = scratchRepo(t);
  edit(manifest(root), (s) => s.replace(/"sha256": "[0-9a-f]{64}"/, `"sha256": "${"0".repeat(64)}"`));
  const r = runTool("verify.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /sha256 mismatch/);
});

test("verify fails when src changed but dist was not rebuilt", (t) => {
  const root = scratchRepo(t);
  edit(join(root, "helpers", DOMAIN, "src", "index.js"), (s) => s.replace("var WAIT_MS = 2000;", "var WAIT_MS = 2500;"));
  const r = runTool("verify.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /stale/);
});

test("verify fails when _lib changed but dist was not rebuilt", (t) => {
  const root = scratchRepo(t);
  edit(join(root, "helpers", "_lib", "dom.js"), (s) => s + "\nvar __libChange = 1;\n");
  const r = runTool("verify.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /stale/);
});

test("verify fails on a manifest that breaks its schema", (t) => {
  const root = scratchRepo(t);
  const m = JSON.parse(readFileSync(manifest(root), "utf8"));
  m.helpers[DOMAIN].status = "maybe";
  writeFileSync(manifest(root), canonicalJSON(m));
  const r = runTool("verify.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /fails manifest\.schema\.json: \$\.helpers\.cgamanagement\.co\.uk\.status/);
});

test("verify fails on a hand-edited (non-canonical) manifest", (t) => {
  const root = scratchRepo(t);
  edit(manifest(root), (s) => s.replace(/\n$/, ""));
  const r = runTool("verify.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /not in canonical form/);
});

test("verify fails when the manifest is stale against meta.json", (t) => {
  const root = scratchRepo(t);
  edit(manifest(root), (s) => s.replace('"summary": "Read and edit an Ideas canvas as data"', '"summary": "Something else"'));
  const r = runTool("verify.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /summary .* manifest is stale/);
});

// ---- module files ----

const CH = "find-and-update.company-information.service.gov.uk";
const chModule = (root, m) => join(root, "helpers", CH, "dist", "tools", m + ".js");

test("verify fails on a tampered module file (stale and hash mismatch, naming the module)", (t) => {
  const root = scratchRepo(t);
  appendFileSync(chModule(root, "network"), "/* tampered */\n");
  const r = runTool("verify.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /dist\/tools\/network\.js is stale or was edited by hand/);
  assert.match(r.stderr, /sha256 mismatch for find-and-update\.company-information\.service\.gov\.uk module network/);
  assert.match(r.stderr, /bytes mismatch for find-and-update\.company-information\.service\.gov\.uk module network/);
});

test("verify fails when a module's manifest hash is wrong, or its entry is missing", (t) => {
  const root = scratchRepo(t);
  const m = JSON.parse(readFileSync(manifest(root), "utf8"));
  m.helpers[CH].modules.people.sha256 = "0".repeat(64);
  writeFileSync(manifest(root), canonicalJSON(m));
  let r = runTool("verify.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /sha256 mismatch for find-and-update\.company-information\.service\.gov\.uk module people/);

  delete m.helpers[CH].modules.people;
  writeFileSync(manifest(root), canonicalJSON(m));
  r = runTool("verify.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /manifest has no entry for find-and-update\.company-information\.service\.gov\.uk module people/);
});

test("verify fails on a module dist that meta.json does not declare, and on a missing one", (t) => {
  const root = scratchRepo(t);
  writeFileSync(chModule(root, "stray"), "(function () {})()\n");
  let r = runTool("verify.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /dist\/tools\/stray\.js is not a declared module: it is stale/);
  const root2 = scratchRepo(t);
  rmSync(chModule(root2, "company"));
  r = runTool("verify.mjs", ["--root", root2]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /dist\/tools\/company\.js is missing: run npm run build/);
});
