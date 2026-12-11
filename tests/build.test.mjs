import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { LINT_RULES, checkShape, lint, readText } from "../tools/lib.mjs";
import { DOMAIN, REPO_ROOT, addFixtureHelper, edit, readManifest, runTool, scratchRepo } from "./_util.mjs";

const manifestPath = (root) => join(root, "manifest.json");

test("lint: a fixture helper that calls the network fails the build (R5)", (t) => {
  const root = scratchRepo(t);
  addFixtureHelper(root, "bad-network", "bad-network.example");
  const r = runTool("build.mjs", ["--root", root]);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /build: FAILED/);
  assert.match(r.stderr, /\[R5\] fetch/);
  assert.match(r.stderr, /helpers\/bad-network\.example\/src\/index\.js:\d+/);
});

test("lint: a fixture helper that reads storage and cookies fails the build (R6)", (t) => {
  const root = scratchRepo(t);
  addFixtureHelper(root, "bad-credentials", "bad-credentials.example");
  const r = runTool("build.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /\[R6\] localStorage/);
  assert.match(r.stderr, /\[R6\] document\.cookie/);
});

test("lint: every rule fires on a representative sample", () => {
  const samples = [
    "fetch(url)", "new XMLHttpRequest()", "new WebSocket(u)", "new EventSource(u)", "navigator.sendBeacon(u, d)",
    "new Image()", "img.src = u", "img.srcset = u", "el.setAttribute('src', u)", "document.createElement('script')",
    "await import('x')", "importScripts('x')", "eval(s)", "new Function(s)", "document.cookie",
    "cookieStore.get('a')", "input[type=password]", "localStorage.getItem('t')", "sessionStorage.x",
    "navigator.credentials.get()"
  ];
  for (const s of samples) assert.ok(lint(s, "sample").length > 0, `expected a finding for: ${s}`);
  assert.equal(samples.length, LINT_RULES.length, "one sample per rule");
});

test("lint: _lib and the real helper source are clean (no false positives)", () => {
  for (const f of readdirSync(join(REPO_ROOT, "helpers", "_lib"))) {
    const rel = `helpers/_lib/${f}`;
    assert.deepEqual(lint(readText(join(REPO_ROOT, rel)), rel), []);
  }
  const src = `helpers/${DOMAIN}/src/index.js`;
  assert.deepEqual(lint(readText(join(REPO_ROOT, src)), src), []);
  // Words that merely contain a banned token are not flagged.
  assert.deepEqual(lint("scrollTop = 1; fetched; prefetching; srcObject == x", "ok"), []);
});

test("shape: only a single IIFE expression is accepted", () => {
  assert.doesNotThrow(() => checkShape("(function () {\n  return 1;\n})()\n", "a"));
  assert.throws(() => checkShape("(function () {})();\n(function () {})()\n", "two"), /single self-contained expression/);
  assert.throws(() => checkShape("var x = 1;\n(function () {})()\n", "prefix"), /must start with/);
  assert.throws(() => checkShape("(function () {})\n", "not-called"), /must end with/);
  assert.throws(() => checkShape("(function () {\n})();\nexport default 1;\n(function () {})()", "module"), /single self-contained expression/);
  assert.throws(() => checkShape("(function () {\n  return 1;\n)()\n", "syntax"), /must end with|single self-contained expression/);
});

test("build fails when meta.json disagrees with the helper", (t) => {
  const root = scratchRepo(t);
  edit(join(root, "helpers", DOMAIN, "meta.json"), (s) => s.replace('"version": "1.0.0"', '"version": "1.0.1"'));
  let r = runTool("build.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /meta\.json disagrees with the helper/);
  assert.match(r.stderr, /VERSION/);

  const root2 = scratchRepo(t);
  edit(join(root2, "helpers", DOMAIN, "meta.json"), (s) => s.replace('"getChanges"]', '"getChanges", "deleteEverything"]'));
  r = runTool("build.mjs", ["--root", root2]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /READS/);

  const root3 = scratchRepo(t);
  edit(join(root3, "helpers", DOMAIN, "meta.json"), (s) => s.replace('"www.cgamanagement.co.uk"]', '"www.cgamanagement.co.uk", "evil.example"]'));
  r = runTool("build.mjs", ["--root", root3]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /MATCHES/);
});

test("build is reproducible: unchanged inputs leave manifest and dist byte-identical", (t) => {
  const root = scratchRepo(t);
  const before = readFileSync(manifestPath(root));
  const distBefore = readFileSync(join(root, "helpers", DOMAIN, "dist", "index.js"));
  // A different clock must not matter when nothing changed.
  const r = runTool("build.mjs", ["--root", root], { SOURCE_DATE_EPOCH: "2000000000" });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /manifest\.json unchanged/);
  assert.ok(readFileSync(manifestPath(root)).equals(before));
  assert.ok(readFileSync(join(root, "helpers", DOMAIN, "dist", "index.js")).equals(distBefore));
  // And the committed artefacts equal a fresh build from scratch (no manifest).
  const fresh = scratchRepo(t, { withBuilt: false });
  assert.equal(runTool("build.mjs", ["--root", fresh]).code, 0);
  assert.ok(readFileSync(join(fresh, "helpers", DOMAIN, "dist", "index.js")).equals(distBefore));
});

test("build updates lastVerified and generatedAt only when the dist hash changes", (t) => {
  const root = scratchRepo(t);
  const old = readManifest(root);
  edit(join(root, "helpers", DOMAIN, "src", "index.js"), (s) => s.replace("var WAIT_MS = 2000;", "var WAIT_MS = 2000; /* changed */"));
  const r = runTool("build.mjs", ["--root", root], { SOURCE_DATE_EPOCH: "2000000000" });
  assert.equal(r.code, 0, r.stderr);
  const m = readManifest(root);
  assert.notEqual(m.helpers[DOMAIN].sha256, old.helpers[DOMAIN].sha256);
  assert.equal(m.helpers[DOMAIN].lastVerified, "2033-05-18");
  assert.equal(m.generatedAt, "2033-05-18T03:33:20Z");
});

test("build preserves status broken, and only --clear-broken resets it", (t) => {
  const root = scratchRepo(t);
  let r = runTool("build.mjs", ["--root", root, "--mark-broken", DOMAIN]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(readManifest(root).helpers[DOMAIN].status, "broken");
  r = runTool("build.mjs", ["--root", root]);
  assert.equal(r.code, 0);
  assert.equal(readManifest(root).helpers[DOMAIN].status, "broken");
  // Still broken after a source change too.
  edit(join(root, "helpers", DOMAIN, "src", "index.js"), (s) => s.replace("var WAIT_MS = 2000;", "var WAIT_MS = 2001;"));
  assert.equal(runTool("build.mjs", ["--root", root]).code, 0);
  assert.equal(readManifest(root).helpers[DOMAIN].status, "broken");
  r = runTool("build.mjs", ["--root", root, "--clear-broken", DOMAIN]);
  assert.equal(r.code, 0);
  assert.equal(readManifest(root).helpers[DOMAIN].status, "ok");
});

test("manifest is canonical: sorted keys and a trailing newline", () => {
  const raw = readFileSync(manifestPath(REPO_ROOT), "utf8");
  assert.ok(raw.endsWith("}\n"));
  const keys = Object.keys(JSON.parse(raw));
  assert.deepEqual(keys, [...keys].sort());
});
