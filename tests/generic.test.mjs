// Generic helpers: a helper that works on any website. Its id starts with an
// underscore, meta.json has anyHost and no matches, its source says ANY_HOST,
// and it may not make network requests. agent-fetch.test.mjs covers its lookup.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROBE_HOSTS, canonicalJSON, helperDomains, isGeneric, loadSchema, makeContext, plain, runDist, validateSchema } from "../tools/lib.mjs";
import { REPO_ROOT, addFixtureHelper, edit, readManifest, runTool, scratchRepo } from "./_util.mjs";

const ID = "_generic";
const at = (root, ...p) => join(root, "helpers", ID, ...p);
function withGeneric(t) {
  const root = scratchRepo(t);
  addFixtureHelper(root, "generic", ID);
  return root;
}

test("a generic helper builds and verifies; the manifest entry says anyHost and has no matches", (t) => {
  const root = withGeneric(t);
  const r = runTool("build.mjs", ["--root", root]);
  assert.equal(r.code, 0, r.stderr);
  const e = readManifest(root).helpers[ID];
  assert.equal(e.anyHost, true);
  assert.deepEqual(e.matches, []);
  assert.equal(e.path, "helpers/_generic/dist/index.js");
  assert.equal(e.modules.extra.path, "helpers/_generic/dist/tools/extra.js");
  assert.equal(e.help, "ping()");
  const v = runTool("verify.mjs", ["--root", root]);
  assert.equal(v.code, 0, v.stderr);
  // Site entries carry no anyHost at all.
  for (const [k, x] of Object.entries(readManifest(root).helpers)) if (!isGeneric(k)) assert.equal("anyHost" in x, false, k);
});

test("the built core and module install on unrelated hosts", (t) => {
  const root = withGeneric(t);
  assert.equal(runTool("build.mjs", ["--root", root]).code, 0);
  assert.ok(new Set(PROBE_HOSTS.map((h) => h.split(".").slice(-2).join("."))).size >= 2, "the build's probe hosts are unrelated");
  for (const hostname of [...PROBE_HOSTS, "www.gov.uk", "localhost"]) {
    const ctx = makeContext({ hostname });
    assert.equal(runDist(readFileSync(at(root, "dist", "index.js"), "utf8"), ctx).ok, true, hostname);
    assert.deepEqual(plain(runDist(readFileSync(at(root, "dist", "tools", "extra.js"), "utf8"), ctx)), { ok: true, module: "extra", added: ["pong", "write.poke"] }, hostname);
  }
});

test("the build refuses every disagreement between the id, anyHost, matches and the source", (t) => {
  const meta = (fn) => (root) => edit(at(root, "meta.json"), (s) => JSON.stringify(fn(JSON.parse(s)), null, 2));
  const cases = [
    ["no anyHost", meta(({ anyHost, ...m }) => m), /starts with an underscore, so it is a generic helper and needs "anyHost": true/],
    ["anyHost false", meta((m) => ({ ...m, anyHost: false })), /\$\.anyHost: must equal true/],
    ["a hostname in matches", meta((m) => ({ ...m, matches: ["www.example.com"] })), /matches must be \[\]/],
    ["a path prefix", meta((m) => ({ ...m, pathPrefix: "/x/" })), /cannot have a pathPrefix/],
    ["a core that does not say so", (root) => edit(at(root, "src", "index.js"), (s) => s.replace("var ANY_HOST = true;", "")), /src\/index\.js must declare var ANY_HOST = true/],
    ["a module that does not say so", (root) => edit(at(root, "src", "tools", "extra.js"), (s) => s.replace("var ANY_HOST = true;", "")), /src\/tools\/extra\.js must declare var ANY_HOST = true/],
    ["a core that works on one host only", (root) => edit(at(root, "src", "index.js"), (s) => s.replace("  var api = {", `  if (!__guard.hostOk(["${PROBE_HOSTS[0]}"])) return { ok: false, reason: "wrong-host" };\n  var api = {`)), /dist does not install on intranet\.other\.test/],
    ["a module that checks MATCHES", (root) => edit(at(root, "src", "tools", "extra.js"), (s) => s.replace("[location.hostname]", "MATCHES")), /module extra on www\.first-site\.example: expected/]
  ];
  for (const [what, change, why] of cases) {
    const root = withGeneric(t);
    change(root);
    const r = runTool("build.mjs", ["--root", root]);
    assert.equal(r.code, 1, what);
    assert.match(r.stderr, why, what);
  }
});

test("a site helper may not claim to be generic, in meta.json or in its source", (t) => {
  const site = (root, ...p) => join(root, "helpers", "guard-only.example", ...p);
  let root = scratchRepo(t);
  addFixtureHelper(root, "guard-only", "guard-only.example");
  edit(site(root, "meta.json"), (s) => s.replace('"version"', '"anyHost": true,\n  "version"'));
  let r = runTool("build.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /only a generic helper .* may set anyHost/);
  root = scratchRepo(t);
  addFixtureHelper(root, "guard-only", "guard-only.example");
  edit(site(root, "src", "index.js"), (s) => s.replace("var VERSION", "var ANY_HOST = true;\n  var VERSION"));
  r = runTool("build.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /declares var ANY_HOST but meta\.json has no anyHost/);
  // Nor may it have no hosts at all.
  root = scratchRepo(t);
  addFixtureHelper(root, "guard-only", "guard-only.example");
  edit(site(root, "meta.json"), (s) => s.replace(/"matches": \[[^\]]*\]/, '"matches": []'));
  r = runTool("build.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /matches must include the domain itself/);
});

test("no network: a generic core or module may not inline the same-origin wrapper, and the lints apply unchanged", (t) => {
  const cases = [
    ["core wrapper", "index.js", (s) => s.replace("_lib/guard.js and _lib/register.js are", "_lib/guard.js, _lib/register.js and _lib/sameorigin.js are"), /src\/index\.js: a generic helper must not inline _lib\/sameorigin\.js/],
    ["module wrapper", "tools/extra.js", (s) => s.replace("_lib/module.js is", "_lib/module.js and _lib/sameorigin.js are"), /src\/tools\/extra\.js: a generic helper must not inline _lib\/sameorigin\.js/],
    ["own request", "index.js", (s) => s.replace("var api = {", "fetch(\"/x\");\n  var api = {"), /\[R5\] fetch/],
    ["storage", "tools/extra.js", (s) => s.replace("var greeting", "sessionStorage.length;\n  var greeting"), /\[R6\] sessionStorage/]
  ];
  for (const [what, file, change, why] of cases) {
    const root = withGeneric(t);
    edit(at(root, "src", ...file.split("/")), change);
    const r = runTool("build.mjs", ["--root", root]);
    assert.equal(r.code, 1, what);
    assert.match(r.stderr, why, what);
  }
});

test("ids: the schemas take _name but not _lib, upper case or a dot; _lib is never listed as a helper", (t) => {
  const manifest = loadSchema(REPO_ROOT, "manifest.schema.json");
  const meta = loadSchema(REPO_ROOT, "helper-meta.schema.json");
  for (const [id, ok] of [["_assist", true], ["_a-2", true], ["www.gov.uk", true], ["_library", true], ["_lib", false], ["_Assist", false], ["_", false], ["_2", false], ["_a.b", false], ["assist", false], ["__proto__", false]]) {
    for (const schema of [manifest, meta]) assert.equal(validateSchema(id, schema.$defs.helperId, schema).length === 0, ok, id);
    assert.equal(validateSchema(id, manifest.$defs.hostname, manifest).length === 0, id === "www.gov.uk", id + " as a hostname");
  }
  assert.ok(!helperDomains(REPO_ROOT).includes("_lib"));
});

test("verify catches a manifest entry whose anyHost was removed", (t) => {
  const root = withGeneric(t);
  assert.equal(runTool("build.mjs", ["--root", root]).code, 0);
  const m = readManifest(root);
  delete m.helpers[ID].anyHost;
  writeFileSync(join(root, "manifest.json"), canonicalJSON(m));
  const r = runTool("verify.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /manifest _generic\.anyHost is undefined but meta\.json says true/);
});

test("contract tests: every site helper has one, a generic helper has none (no live site to test against)", () => {
  for (const d of readdirSync(join(REPO_ROOT, "helpers")).filter((x) => x !== "_lib")) {
    assert.equal(existsSync(join(REPO_ROOT, "helpers", d, "contract.test.mjs")), !isGeneric(d), d);
  }
});
