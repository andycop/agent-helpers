import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { BuildError, LINT_ALLOW, LINT_RULES, canonicalJSON, checkDistSize, checkPrintableEscapes, checkShape, helperDomains, hostsFor, lint, lintDist, makeContext, readText, runDist, stripJs } from "../tools/lib.mjs";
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
  for (const d of helperDomains(REPO_ROOT)) {
    const src = `helpers/${d}/src/index.js`;
    assert.deepEqual(lint(readText(join(REPO_ROOT, src)), src), []);
  }
  // Words that merely contain a banned token are not flagged.
  assert.deepEqual(lint("scrollTop = 1; fetched; prefetching; srcObject == x", "ok"), []);
});

test("shape: only a single IIFE expression is accepted", () => {
  assert.doesNotThrow(() => checkShape("(function () {\n  return 1;\n})()\n", "a"));
  assert.doesNotThrow(() => checkShape("/* header line */\n(function () {\n  return 1;\n})()\n", "with header"));
  assert.throws(() => checkShape("/* header */\nvar x = 1;\n(function () {})()\n", "header then prefix"), /must start with/);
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
  edit(join(root, "helpers", DOMAIN, "src", "index.js"), (s) => s.replace("var WAIT_MS = 2000;", "var WAIT_MS = 2000; var CHANGED = 1;"));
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

const WIKI = "en.wikipedia.org";
const CH = "find-and-update.company-information.service.gov.uk";
const wikiSrc = (root) => join(root, "helpers", WIKI, "src", "index.js");
const distOf = (root, d) => join(root, "helpers", d, "dist", "index.js");

test("dist: one header line, then no comments, no indentation and no blank lines (core and module files)", () => {
  const files = [];
  for (const d of [DOMAIN, WIKI, CH]) {
    files.push([d, undefined, distOf(REPO_ROOT, d)]);
    const tools = join(REPO_ROOT, "helpers", d, "dist", "tools");
    if (existsSync(tools)) for (const f of readdirSync(tools)) files.push([d, f.slice(0, -3), join(tools, f)]);
  }
  assert.ok(files.length >= 9, "three helpers, six modules");
  for (const [d, m, file] of files) {
    const dist = readFileSync(file, "utf8");
    const lines = dist.split("\n");
    const what = d.replace(/\./g, "\\.") + " \\d+\\.\\d+\\.\\d+" + (m ? " module " + m : "");
    assert.match(lines[0], new RegExp(`^/\\* agent-helpers ${what}: generated by tools/build\\.mjs from src and _lib, do not edit \\*/$`));
    assert.ok(lines[1].startsWith("(function(){"), lines[1].slice(0, 40));
    assert.equal(lines.at(-1), "", "ends with a newline");
    for (const [i, l] of lines.slice(1, -1).entries()) {
      assert.ok(l.length > 0, `${d}: blank line ${i + 2}`);
      assert.ok(!/^\s/.test(l), `${d}: indented line ${i + 2}`);
      assert.ok(!/^\s*(\/\/|\/\*)/.test(l), `${d}: comment line ${i + 2}`);
    }
    assert.ok(!dist.includes("`") && !dist.includes("${"), `${d}: template-safe`);
  }
});

test("a comment-only change to src leaves the dist and its hash unchanged", (t) => {
  const root = scratchRepo(t);
  const before = readManifest(root).helpers[WIKI].sha256;
  edit(wikiSrc(root), (s) => s.replace("var READY_MS = 5000;", "/* a new comment */\n  var READY_MS = 5000; // and another"));
  const r = runTool("build.mjs", ["--root", root]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(readManifest(root).helpers[WIKI].sha256, before);
  assert.match(r.stdout, /manifest\.json unchanged/);
});

test("the lint still reads comments in src, even though the dist drops them", (t) => {
  const root = scratchRepo(t);
  edit(wikiSrc(root), (s) => s.replace("var READY_MS = 5000;", "/* we never call fetch here */\n  var READY_MS = 5000;"));
  const r = runTool("build.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /\[R5\] fetch/);
  assert.match(r.stderr, /helpers\/en\.wikipedia\.org\/src\/index\.js:\d+/);
});

test("a backtick or ${ in code or strings fails the build with a clear message (String.raw safety)", (t) => {
  for (const [what, code] of [["backtick", "var TICK = \"a`b\";"], ["template", "var TPL = `x`;"], ["dollar-brace", "var DB = \"a${b\";"]]) {
    const root = scratchRepo(t);
    edit(wikiSrc(root), (s) => s.replace("var READY_MS = 5000;", "var READY_MS = 5000;\n  " + code));
    const r = runTool("build.mjs", ["--root", root]);
    assert.equal(r.code, 1, what);
    assert.match(r.stderr, /dist contains a backtick or "\$\{"/, what);
    assert.match(r.stderr, /String\.raw/, what);
  }
  // In a comment it is harmless: comments are stripped before the check.
  const root = scratchRepo(t);
  edit(wikiSrc(root), (s) => s.replace("var READY_MS = 5000;", "/* `quoted` and ${x} in a comment */\n  var READY_MS = 5000;"));
  assert.equal(runTool("build.mjs", ["--root", root]).code, 0);
});

test("marker: a helper can inline only _lib/guard.js; unknown, duplicate or guard-less markers fail", (t) => {
  const root = scratchRepo(t);
  addFixtureHelper(root, "guard-only", "guard-only.example");
  let r = runTool("build.mjs", ["--root", root]);
  assert.equal(r.code, 0, r.stderr);
  const dist = readFileSync(distOf(root, "guard-only.example"), "utf8");
  assert.ok(dist.includes("var __guard"));
  assert.ok(!dist.includes("__dom"), "dom.js not inlined");
  assert.ok(dist.length < readFileSync(distOf(root, DOMAIN), "utf8").length);

  const src = join(root, "helpers", "guard-only.example", "src", "index.js");
  const cases = [
    ["/* _lib/guard.js and _lib/net.js are inlined here by the build */", /names _lib\/net\.js/],
    ["/* _lib/dom.js is inlined here by the build */", /must include _lib\/guard\.js/],
    ["/* _lib/guard.js and _lib/guard.js are inlined here by the build */", /names a _lib file twice/],
    ["/* _lib/guard.js is inlined here by the build */\n/* _lib/guard.js is inlined here by the build */", /exactly once \(found 2\)/]
  ];
  for (const [marker, why] of cases) {
    edit(src, (s) => s.replace(/\/\* _lib\/[^\n]*inlined here by the build \*\/(\n\/\* _lib\/[^\n]*inlined here by the build \*\/)?/, marker));
    r = runTool("build.mjs", ["--root", root]);
    assert.equal(r.code, 1, marker);
    assert.match(r.stderr, why, marker);
  }
});

// ---- the R5 allowlist for the same-origin wrapper ----

test("lint allowlist: the network identifier is allowed in helpers/_lib/sameorigin.js and nowhere else", () => {
  assert.deepEqual(Object.keys(LINT_ALLOW), ["helpers/_lib/sameorigin.js"]);
  assert.ok(Object.isFrozen(LINT_ALLOW) && Object.isFrozen(LINT_ALLOW["helpers/_lib/sameorigin.js"]));
  const call = "return fetch(location.origin + path, { credentials: \"omit\" });";
  assert.deepEqual(lint(call, "helpers/_lib/sameorigin.js"), []);
  for (const file of ["helpers/some.example/src/index.js", "helpers/_lib/dom.js", "helpers/_lib/guard.js", "helpers/_lib/sameorigin.js.bak", "tests/fixtures/x/helpers/_lib/sameorigin.js", "sameorigin.js"]) {
    const f = lint(call, file);
    assert.equal(f.length, 1, file);
    assert.equal(f[0].rule, "R5");
  }
  // Only that one rule is lifted, even for the wrapper.
  for (const other of ["new XMLHttpRequest()", "navigator.sendBeacon(u)", "localStorage.getItem(k)", "document.cookie", "eval(s)"]) {
    assert.ok(lint(other, "helpers/_lib/sameorigin.js").length > 0, other);
  }
  // The result reason "fetch-failed" is not a use of the identifier.
  assert.deepEqual(lint("return { reason: \"fetch-failed\" };", "helpers/x/src/index.js"), []);
});

test("lint allowlist: a helper that inlines the wrapper but makes its own request fails the build", (t) => {
  const root = scratchRepo(t);
  addFixtureHelper(root, "bad-sameorigin", "bad-sameorigin.example");
  const r = runTool("build.mjs", ["--root", root]);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /helpers\/bad-sameorigin\.example\/src\/index\.js:\d+ {2}\[R5\] fetch/);
  assert.doesNotMatch(r.stderr, /helpers\/_lib\/sameorigin\.js/, "the wrapper itself is not reported");
});

test("lint allowlist: in the dist, the allowance covers only the wrapper's own uses", () => {
  const lib = readText(join(REPO_ROOT, "helpers", "_lib", "sameorigin.js"));
  const libs = [{ file: "helpers/_lib/sameorigin.js", text: lib }];
  const dist = "(function () {\n" + stripJs(lib) + "return 1;\n})()\n";
  assert.deepEqual(lintDist(dist, "dist", libs), []);
  const extra = dist.replace("return 1;", "return fetch(\"/x\");");
  assert.equal(lintDist(extra, "dist", libs).length > 0, true, "one more use than the wrapper has is reported");
  assert.ok(lintDist(dist, "dist", []).length > 0, "without the wrapper among the inlined libs nothing is excused");
});

// ---- maxDistBytes ----

test("maxDistBytes: a dist over its budget fails build and verify with a clear message", (t) => {
  const root = scratchRepo(t);
  edit(join(root, "helpers", WIKI, "meta.json"), (s) => s.replace('"requiresAuth": false', '"requiresAuth": false,\n  "maxDistBytes": 1000'));
  const v = runTool("verify.mjs", ["--root", root]);
  assert.equal(v.code, 1);
  assert.match(v.stderr, /helpers\/en\.wikipedia\.org\/dist\/index\.js is \d+ bytes, over the maxDistBytes budget of 1000/);
  const r = runTool("build.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /over the maxDistBytes budget of 1000 in helpers\/en\.wikipedia\.org\/meta\.json \(\d+ bytes too many; the budget applies to each dist file\)/);
});

test("maxDistBytes: within budget builds; not copied to the manifest; schema needs a positive integer", (t) => {
  const root = scratchRepo(t);
  edit(join(root, "helpers", WIKI, "meta.json"), (s) => s.replace('"requiresAuth": false', '"requiresAuth": false,\n  "maxDistBytes": 1000000'));
  assert.equal(runTool("build.mjs", ["--root", root]).code, 0);
  assert.equal("maxDistBytes" in readManifest(root).helpers[WIKI], false);
  for (const bad of ["0", "1.5", "\"9000\""]) {
    edit(join(root, "helpers", WIKI, "meta.json"), (s) => s.replace(/"maxDistBytes": [^\n]+/, `"maxDistBytes": ${bad}`));
    const r = runTool("build.mjs", ["--root", root]);
    assert.equal(r.code, 1, bad);
    assert.match(r.stderr, /fails helper-meta\.schema\.json:\n {2}\$\.maxDistBytes/, bad);
  }
});

// ---- printable escapes ----

test("printable escapes: \\uXXXX for a printable character is refused with the file and the escape; control characters pass", () => {
  for (const ok of ["var a = \"\\u0000\\u001f\\u007f\\n\";", "var re = /[\\u0000-\\u001f\\u007f]/;", "var x = \"\\x0a\\x1F\";", "var s = \"u2013 is not an escape\";"]) {
    assert.doesNotThrow(() => checkPrintableEscapes(ok, "f.js"), ok);
  }
  for (const [bad, esc] of [["var a = \"\\u2013\";", "\\u2013"], ["var b = \"x\\u0020y\";", "\\u0020"], ["var c = /[\\u200b]/;", "\\u200b"], ["var d = \"\\u00e9\";", "\\u00e9"], ["var e = \"\\u{1F600}\";", "\\u{1F600}"], ["var f = \"\\x41\";", "\\x41"], ["var g = \"\\u0080\";", "\\u0080"]]) {
    assert.throws(
      () => checkPrintableEscapes("(function () {\n" + bad + "\n})()\n", "helpers/x/dist/index.js"),
      (e) => e instanceof BuildError && e.message.includes("helpers/x/dist/index.js:2:") && e.message.includes(esc) && /printable character/.test(e.message),
      bad
    );
  }
});

test("printable escapes: a src that writes one fails the build, in a core and in a module", (t) => {
  const root = scratchRepo(t);
  edit(wikiSrc(root), (s) => s.replace("var READY_MS = 5000;", "var READY_MS = 5000;\n  var DASHES = \"\\u2013\";"));
  let r = runTool("build.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /helpers\/en\.wikipedia\.org\/dist\/index\.js:\d+: the dist contains the escape \\u2013 for a printable character/);
  const root2 = scratchRepo(t);
  edit(join(root2, "helpers", WIKI, "src", "tools", "links.js"), (s) => s.replace("var LIMIT =", "var E = \"\\u00e9\";\n  var LIMIT ="));
  r = runTool("build.mjs", ["--root", root2]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /helpers\/en\.wikipedia\.org\/dist\/tools\/links\.js:\d+: the dist contains the escape \\u00e9/);
});

// ---- modules ----

const MOD = "modular.example";
const modSrc = (root) => join(root, "helpers", MOD, "src", "tools", "extra.js");
const modMeta = (root) => join(root, "helpers", MOD, "meta.json");

test("modules: a core and a module build to dist/index.js and dist/tools/<name>.js; the manifest has both", (t) => {
  const root = scratchRepo(t);
  addFixtureHelper(root, "modular", MOD);
  const r = runTool("build.mjs", ["--root", root]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /module extra {2}sha256 [0-9a-f]{64} {2}\d+ bytes/);
  const e = readManifest(root).helpers[MOD];
  const core = readFileSync(join(root, "helpers", MOD, "dist", "index.js"));
  const mod = readFileSync(join(root, "helpers", MOD, "dist", "tools", "extra.js"));
  assert.equal(e.path, `helpers/${MOD}/dist/index.js`);
  assert.equal(e.bytes, core.length);
  assert.deepEqual(e.coreReads, ["ping"]);
  assert.deepEqual(e.reads, ["ping", "pong"], "the union");
  assert.deepEqual(e.writes, ["write.poke"]);
  assert.deepEqual(e.modules, {
    extra: { path: `helpers/${MOD}/dist/tools/extra.js`, sha256: createHash("sha256").update(mod).digest("hex"), bytes: mod.length, summary: "Fixture module", reads: ["pong"], writes: ["write.poke"], help: "extra: pong() write.poke()" }
  });
  assert.equal(e.help, "ping()", "the core's own help, without the module's lines");
  assert.match(mod.toString(), /^\/\* agent-helpers modular\.example 1\.0\.0 module extra: generated/);
  // A single-file helper has an empty module list and coreReads equal to reads.
  const single = readManifest(root).helpers[DOMAIN];
  assert.deepEqual([single.modules, single.coreReads], [{}, single.reads]);
  assert.equal(runTool("verify.mjs", ["--root", root]).code, 0);
});

test("modules: maxDistBytes applies to each file, so a module over it fails even when the core fits", (t) => {
  const root = scratchRepo(t);
  addFixtureHelper(root, "modular", MOD);
  edit(modSrc(root), (s) => s.replace("var greeting =", "var PAD = \"" + "p".repeat(7000) + "\";\n  var greeting ="));
  edit(modMeta(root), (s) => s.replace('"requiresAuth": false', '"requiresAuth": false,\n  "maxDistBytes": 6000'));
  const r = runTool("build.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /helpers\/modular\.example\/dist\/tools\/extra\.js is \d+ bytes, over the maxDistBytes budget of 6000/);
  assert.doesNotMatch(r.stderr, /dist\/index\.js is/, "the core is within the budget");
  assert.throws(() => checkDistSize("d.example", { maxDistBytes: 10 }, "x".repeat(11), "m"), /helpers\/d\.example\/dist\/tools\/m\.js is 11 bytes/);
});

test("modules: lint (R5/R6), template safety and the IIFE shape apply to every module", (t) => {
  for (const [code, why] of [
    ["fetch(\"/x\");", /helpers\/modular\.example\/src\/tools\/extra\.js:\d+ {2}\[R5\] fetch/],
    ["sessionStorage.getItem(\"k\");", /helpers\/modular\.example\/src\/tools\/extra\.js:\d+ {2}\[R6\] sessionStorage/],
    ["var T = \"a`b\";", /dist\/tools\/extra\.js:\d+: the dist contains a backtick/]
  ]) {
    const root = scratchRepo(t);
    addFixtureHelper(root, "modular", MOD);
    edit(modSrc(root), (s) => s.replace("var greeting =", code + "\n  var greeting ="));
    const r = runTool("build.mjs", ["--root", root]);
    assert.equal(r.code, 1, code);
    assert.match(r.stderr, why, code);
  }
  const root = scratchRepo(t);
  addFixtureHelper(root, "modular", MOD);
  edit(modSrc(root), (s) => s + ";\n(function () {})()\n");
  let r = runTool("build.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /dist\/tools\/extra\.js: is not a single self-contained expression/);
  // A module that throws while it is evaluated is a build failure, not a crash.
  const root2 = scratchRepo(t);
  addFixtureHelper(root2, "modular", MOD);
  edit(modSrc(root2), (s) => s.replace("var greeting =", "if (core.ok) throw new Error(\"boom\");\n  var greeting ="));
  r = runTool("build.mjs", ["--root", root2]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /build: FAILED/);
  assert.match(r.stderr, /module extra on modular\.example: expected .* got \{"threw":"boom"\}/);
});

test("modules: meta.json and src must agree (files, names, tools, constants, markers)", (t) => {
  const cases = [
    ["an undeclared module file", (root) => writeFileSync(join(root, "helpers", MOD, "src", "tools", "stray.js"), "(function () {})()\n"), /src\/tools\/stray\.js: not declared in helpers\/modular\.example\/meta\.json modules/],
    ["a declared module without a file", (root) => rmSync(modSrc(root)), /module extra has no helpers\/modular\.example\/src\/tools\/extra\.js/],
    ["the reserved name core", (root) => edit(modMeta(root), (s) => s.replace('"name": "extra"', '"name": "core"')), /"core" is reserved for the core/],
    ["a tool the core already has", (root) => edit(modMeta(root), (s) => s.replace('"reads": ["pong"]', '"reads": ["ping"]')), /module extra declares ping, which the core already declares/],
    ["MODULE disagrees", (root) => edit(modSrc(root), (s) => s.replace('var MODULE = "extra";', 'var MODULE = "other";')), /src\/tools\/extra\.js var MODULE = "other" but meta\.json has "extra"/],
    ["READS disagrees", (root) => edit(modSrc(root), (s) => s.replace('var READS = ["pong"];', 'var READS = ["pong", "pang"];')), /src\/tools\/extra\.js var READS/],
    ["a module that inlines the guard", (root) => edit(modSrc(root), (s) => s.replace("/* _lib/module.js is inlined", "/* _lib/guard.js and _lib/module.js are inlined")), /a module must not inline _lib\/guard\.js/],
    ["a module without _lib/module.js", (root) => edit(modSrc(root), (s) => s.replace("/* _lib/module.js is inlined", "/* _lib/dom.js is inlined")), /a module's marker must include _lib\/module\.js/],
    ["a core without _lib/register.js", (root) => edit(join(root, "helpers", MOD, "src", "index.js"), (s) => s.replace(" and _lib/register.js are", " is").replace("__reg(api, { greeting: \"hello\" })", "api")), /a helper with modules must expose __register and __core/]
  ];
  for (const [what, change, why] of cases) {
    const root = scratchRepo(t);
    addFixtureHelper(root, "modular", MOD);
    change(root);
    const r = runTool("build.mjs", ["--root", root]);
    assert.equal(r.code, 1, what);
    assert.match(r.stderr, why, what);
  }
});

test("modules: a module whose core check fails is reported by the build (no-core, core-version are exercised)", (t) => {
  const root = scratchRepo(t);
  addFixtureHelper(root, "modular", MOD);
  // A module built for another version than the core: the build's own
  // core-version and loading checks catch it.
  edit(modSrc(root), (s) => s.replace('var VERSION = "1.0.0";', 'var VERSION = "1.0.1";'));
  const r = runTool("build.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /var VERSION = "1\.0\.1" but meta\.json has "1\.0\.0"/);
  assert.match(r.stderr, /module extra on modular\.example: expected \{ ok: true, module: "extra"/);
});

test("modules: the build removes the dist of a module that is no longer declared", (t) => {
  const root = scratchRepo(t);
  addFixtureHelper(root, "modular", MOD);
  assert.equal(runTool("build.mjs", ["--root", root]).code, 0);
  const stale = join(root, "helpers", MOD, "dist", "tools", "extra.js");
  assert.ok(existsSync(stale));
  rmSync(modSrc(root));
  edit(modMeta(root), (s) => s.replace(/,\n {2}"modules": \[[\s\S]*?\n {2}\]/, ""));
  const r = runTool("build.mjs", ["--root", root]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(existsSync(stale), false);
  assert.deepEqual(readManifest(root).helpers[MOD].modules, {});
  assert.equal(runTool("verify.mjs", ["--root", root]).code, 0);
});

// ---- help in the manifest ----

test("help: the manifest records each unit's help() from the built files, and verify catches a stale one", (t) => {
  const root = scratchRepo(t);
  addFixtureHelper(root, "modular", MOD);
  assert.equal(runTool("build.mjs", ["--root", root]).code, 0);
  const m = readManifest(root);
  // Every shipped helper: the core's help is what the installed core alone
  // returns, and each module's is what it adds after the core's.
  for (const [domain, e] of Object.entries(m.helpers)) {
    const meta = JSON.parse(readFileSync(join(root, "helpers", domain, "meta.json"), "utf8"));
    const ctx = makeContext({ hostname: hostsFor(meta)[0], pathname: meta.pathPrefix || "/" });
    runDist(readFileSync(join(root, e.path), "utf8"), ctx);
    const api = ctx.__agentHelpers[domain];
    assert.equal(e.help, api.__meta.help(), domain);
    let help = e.help;
    for (const [name, x] of Object.entries(e.modules)) {
      runDist(readFileSync(join(root, x.path), "utf8"), ctx);
      assert.ok(x.help.length > 0, `${domain} ${name}`);
      assert.equal(api.__meta.help(), help + "\n" + x.help, `${domain} ${name}`);
      help = api.__meta.help();
    }
  }
  // A hand-edited help value is stale: verify fails and names the field.
  const e = m.helpers[MOD];
  e.help = "something else";
  writeFileSync(join(root, "manifest.json"), canonicalJSON(m));
  const r = runTool("verify.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /manifest modular\.example\.help is "something else" but meta\.json says "ping\(\)"/);
  // The schema requires it on the entry and on each module.
  delete e.modules.extra.help;
  writeFileSync(join(root, "manifest.json"), canonicalJSON(m));
  assert.match(runTool("verify.mjs", ["--root", root]).stderr, /fails manifest\.schema\.json: \$\.helpers\.modular\.example\.modules\.extra/);
});
