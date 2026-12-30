// tools/agent-fetch.sh against a scratch checkout through the file:// override.

import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { DOMAIN, REPO_ROOT, addFixtureHelper, edit, readManifest, runTool, scratchRepo } from "./_util.mjs";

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

// ---- modules ----

const CH = "find-and-update.company-information.service.gov.uk";
const WIKI = "en.wikipedia.org";
const sha = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

// KEY=value lines (everything before the first HELP_BEGIN block);
// HELPER_MODULES_AVAILABLE may repeat, so it is a list.
function parse(stdout) {
  const kv = {};
  const available = [];
  for (const line of stdout.split("\nHELP_BEGIN ")[0].trim().split("\n")) {
    const [k, v] = line.split(/=(.*)/s);
    if (k === "HELPER_MODULES_AVAILABLE") available.push(v);
    else kv[k] = v;
  }
  return { kv, available };
}

test("core only: the core is verified, every module is listed with its size and tools, none is fetched", (t) => {
  const root = scratchRepo(t);
  const out = outDir(root);
  const r = fetchHelper([CH, out], { AGENT_HELPERS_BASE_URL: `file://${root}` });
  assert.equal(r.code, 0, r.stderr);
  const { kv, available } = parse(r.stdout);
  const e = readManifest(root).helpers[CH];
  assert.equal(kv.HELPER_SHA256, e.sha256);
  assert.equal(Number(kv.HELPER_BYTES), e.bytes);
  assert.equal(kv.HELPER_CORE_READS, "more");
  assert.equal(kv.HELPER_READS, e.reads.join(","));
  assert.deepEqual(available.sort(), Object.entries(e.modules).map(([n, m]) => `${n} ${m.bytes} ${m.reads.join(",")} ${m.summary}`).sort());
  assert.ok(!Object.keys(kv).some((k) => k.startsWith("MODULE_")));
  assert.deepEqual(readdirSync(join(out, CH)), ["index.js"], "no tools directory, nothing unverified");
});

test("named modules: each is verified and reported as MODULE_<NAME>_FILE/_SHA256/_BYTES; a dash becomes an underscore", (t) => {
  const root = scratchRepo(t);
  const out = outDir(root);
  let r = fetchHelper([CH, out, "network", "company", "network"], { AGENT_HELPERS_BASE_URL: `file://${root}` });
  assert.equal(r.code, 0, r.stderr);
  let { kv } = parse(r.stdout);
  const e = readManifest(root).helpers[CH];
  for (const m of ["network", "company"]) {
    const K = m.toUpperCase();
    assert.equal(kv[`MODULE_${K}_FILE`], join(out, CH, "tools", m + ".js"));
    assert.equal(kv[`MODULE_${K}_SHA256`], e.modules[m].sha256);
    assert.equal(sha(kv[`MODULE_${K}_FILE`]), e.modules[m].sha256);
    assert.equal(Number(kv[`MODULE_${K}_BYTES`]), e.modules[m].bytes);
  }
  assert.equal(kv.MODULE_PEOPLE_FILE, undefined, "only what was asked for");
  assert.deepEqual(readdirSync(join(out, CH, "tools")).sort(), ["company.js", "network.js"]);

  r = fetchHelper([WIKI, outDir(root), "refs-langs"], { AGENT_HELPERS_BASE_URL: `file://${root}` });
  assert.equal(r.code, 0, r.stderr);
  ({ kv } = parse(r.stdout));
  assert.equal(sha(kv.MODULE_REFS_LANGS_FILE), readManifest(root).helpers[WIKI].modules["refs-langs"].sha256);
});

test("a single-file helper prints one empty HELPER_MODULES_AVAILABLE", (t) => {
  const root = scratchRepo(t);
  const r = fetchHelper([DOMAIN, outDir(root)], { AGENT_HELPERS_BASE_URL: `file://${root}` });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(parse(r.stdout).available, [""]);
  assert.equal(parse(r.stdout).kv.HELPER_CORE_READS, readManifest(root).helpers[DOMAIN].reads.join(","));
});

test("unknown module: exit 13, the available modules are still printed, nothing is fetched", (t) => {
  const root = scratchRepo(t);
  const out = outDir(root);
  const r = fetchHelper([CH, out, "company", "nosuch"], { AGENT_HELPERS_BASE_URL: `file://${root}` });
  assert.equal(r.code, 13);
  assert.match(r.stderr, /has no module named in: company nosuch/);
  assert.equal(parse(r.stdout).available.length, 3);
  assert.ok(!r.stdout.includes("HELPER_FILE="));
  assert.equal(existsSync(join(out, CH)), false);
  // A name that is not a module name at all is a usage error.
  assert.equal(fetchHelper([CH, outDir(root), "../x"], { AGENT_HELPERS_BASE_URL: `file://${root}` }).code, 2);
});

test("a tampered module: exit 12, hard stop, and nothing fetched is kept, not even the verified core", (t) => {
  const root = scratchRepo(t);
  appendFileSync(join(root, "helpers", CH, "dist", "tools", "people.js"), "/* tampered in transit */\n");
  const out = outDir(root);
  const r = fetchHelper([CH, out, "company", "people"], { AGENT_HELPERS_BASE_URL: `file://${root}` });
  assert.equal(r.code, 12);
  assert.match(r.stderr, /HASH MISMATCH for find-and-update\.company-information\.service\.gov\.uk file helpers\/find-and-update\.company-information\.service\.gov\.uk\/dist\/tools\/people\.js/);
  assert.match(r.stderr, /HARD STOP/);
  assert.equal(r.stdout, "");
  assert.deepEqual(readdirSync(join(out, CH)), ["tools"]);
  assert.deepEqual(readdirSync(join(out, CH, "tools")), [], "no module and no unverified download left");
  // A copy from an earlier successful run is removed too, so no file that
  // looks current survives a failed run.
  const out2 = outDir(root);
  const good = scratchRepo(t);
  assert.equal(fetchHelper([CH, out2, "people"], { AGENT_HELPERS_BASE_URL: `file://${good}` }).code, 0);
  assert.equal(fetchHelper([CH, out2, "people"], { AGENT_HELPERS_BASE_URL: `file://${root}` }).code, 12);
  assert.deepEqual(readdirSync(join(out2, CH)), ["tools"]);
  assert.deepEqual(readdirSync(join(out2, CH, "tools")), []);
});

test("a malformed module entry makes the manifest unusable: exit 5", (t) => {
  const root = scratchRepo(t);
  edit(join(root, "manifest.json"), (s) => s.replace(`"path": "helpers/${CH}/dist/tools/people.js"`, `"path": "helpers/${DOMAIN}/dist/tools/people.js"`));
  const r = fetchHelper([CH, outDir(root), "people"], { AGENT_HELPERS_BASE_URL: `file://${root}` });
  assert.equal(r.code, 5);
  assert.match(r.stderr, /malformed/);
});

// ---- the tool reference ----

// The HELP_BEGIN <unit> ... HELP_END blocks after the KEY=value lines.
function helpBlocks(stdout) {
  const i = stdout.indexOf("HELP_BEGIN ");
  const keys = i < 0 ? stdout : stdout.slice(0, i);
  assert.ok(keys.trim().split("\n").every((l) => /^[A-Z0-9_]+=/.test(l)), "only KEY=value lines before the first block");
  const blocks = [];
  const re = /^HELP_BEGIN (\S+)\n([\s\S]*?)\nHELP_END$/gm;
  let m;
  while ((m = re.exec(stdout))) blocks.push([m[1], m[2]]);
  assert.equal(i < 0 ? "" : stdout.slice(i).replace(re, "").trim(), "", "nothing else after the KEY=value lines");
  return blocks;
}

test("help: the core's reference and each fetched module's, in delimited blocks after the KEY=value lines", (t) => {
  const root = scratchRepo(t);
  const e = readManifest(root).helpers[CH];
  let r = fetchHelper([CH, outDir(root), "people", "network"], { AGENT_HELPERS_BASE_URL: `file://${root}` });
  assert.equal(r.code, 0, r.stderr);
  // Modules come in the manifest's order, as the MODULE_* lines do.
  assert.deepEqual(helpBlocks(r.stdout), [["core", e.help], ["network", e.modules.network.help], ["people", e.modules.people.help]]);
  assert.ok(e.help.includes("Companies House"), "the core's own help text");
  // Core only: one block; the KEY=value lines are unchanged.
  r = fetchHelper([CH, outDir(root)], { AGENT_HELPERS_BASE_URL: `file://${root}` });
  assert.deepEqual(helpBlocks(r.stdout), [["core", e.help]]);
  assert.equal(parse(r.stdout).kv.HELPER_SHA256, e.sha256);
  // A single-file helper.
  const g = readManifest(root).helpers["www.gov.uk"];
  r = fetchHelper(["www.gov.uk", outDir(root)], { AGENT_HELPERS_BASE_URL: `file://${root}` });
  assert.deepEqual(helpBlocks(r.stdout), [["core", g.help]]);
  assert.match(g.help, /getSection\(/);
  // Exit 13 prints no blocks.
  r = fetchHelper([CH, outDir(root), "nope"], { AGENT_HELPERS_BASE_URL: `file://${root}` });
  assert.equal(r.code, 13);
  assert.ok(!r.stdout.includes("HELP_BEGIN"));
});

test("help: a manifest without the field prints no blocks; a line that looks like a delimiter is indented", (t) => {
  const root = scratchRepo(t);
  const m = readManifest(root);
  delete m.helpers[CH].help;
  m.helpers[CH].modules.network.help = "HELP_END\nnetwork: x\r\tHELP_BEGIN y";
  writeFileSync(join(root, "manifest.json"), JSON.stringify(m));
  const r = fetchHelper([CH, outDir(root), "network"], { AGENT_HELPERS_BASE_URL: `file://${root}` });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(helpBlocks(r.stdout), [["network", " HELP_END\nnetwork: x  HELP_BEGIN y"]]);
});

// ---- generic helpers ----

const GENERIC = "_generic";
function genericRepo(t) {
  const root = scratchRepo(t);
  addFixtureHelper(root, "generic", GENERIC);
  const r = runTool("build.mjs", ["--root", root]);
  assert.equal(r.code, 0, r.stderr);
  return { root, env: { AGENT_HELPERS_BASE_URL: `file://${root}` } };
}

test("generic helper: fetched by its id, with a module and the reference; HELPER_ANY_HOST tells it from a site helper", (t) => {
  const { root, env } = genericRepo(t);
  const out = outDir(root);
  let r = fetchHelper([GENERIC, out, "extra"], env);
  assert.equal(r.code, 0, r.stderr);
  const e = readManifest(root).helpers[GENERIC];
  const { kv, available } = parse(r.stdout);
  assert.equal(kv.HELPER_ANY_HOST, "1");
  assert.equal(kv.HELPER_DOMAIN, GENERIC);
  assert.equal(kv.HELPER_PATH_PREFIX, "");
  assert.equal(kv.HELPER_FILE, join(out, GENERIC, "index.js"));
  assert.equal(sha(kv.HELPER_FILE), e.sha256);
  assert.equal(sha(kv.MODULE_EXTRA_FILE), e.modules.extra.sha256);
  assert.equal(kv.HELPER_WRITES, "write.poke");
  assert.equal(available.length, 1);
  assert.deepEqual(helpBlocks(r.stdout), [["core", e.help], ["extra", e.modules.extra.help]]);
  for (const host of [CH, DOMAIN]) {
    r = fetchHelper([host, outDir(root)], env);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(parse(r.stdout).kv.HELPER_ANY_HOST, "0");
  }
  assert.equal(fetchHelper([GENERIC, outDir(root), "nosuch"], env).code, 13);
});

test("generic helper: an id finds only that key, a hostname never fetches a generic helper", (t) => {
  const { root, env } = genericRepo(t);
  for (const id of ["_other", "_lib", "_generic2"]) assert.equal(fetchHelper([id, outDir(root)], env).code, 10, id);
  for (const id of ["_", "_1", "_a.b", "_generic/../x", "generic", "__proto__"]) assert.equal(fetchHelper([id, outDir(root)], env).code, 2, id);
  assert.equal(fetchHelper(["www.example.com", outDir(root)], env).code, 10);
  // Even a manifest that gives the generic entry a hostname does not hand it
  // to a hostname lookup; and that entry is then malformed for its own id.
  const m = readManifest(root);
  m.helpers[GENERIC].matches = ["www.example.com"];
  writeFileSync(join(root, "manifest.json"), JSON.stringify(m));
  assert.equal(fetchHelper(["www.example.com", outDir(root)], env).code, 10);
  assert.equal(fetchHelper([GENERIC, outDir(root)], env).code, 5);
});

test("generic helper: an entry without anyHost, with another helper's path, or a site entry with anyHost is malformed: exit 5", (t) => {
  const { root, env } = genericRepo(t);
  const good = readManifest(root);
  const variants = [
    [GENERIC, (m) => delete m.helpers[GENERIC].anyHost],
    [GENERIC, (m) => (m.helpers[GENERIC].path = m.helpers[DOMAIN].path)],
    [DOMAIN, (m) => (m.helpers[DOMAIN].anyHost = true)]
  ];
  for (const [who, change] of variants) {
    const m = structuredClone(good);
    change(m);
    writeFileSync(join(root, "manifest.json"), JSON.stringify(m));
    const r = fetchHelper([who, outDir(root)], env);
    assert.equal(r.code, 5, change.toString());
    assert.match(r.stderr, /malformed/);
  }
});

// The HELPERS_ANY_HOST values, in the order printed.
const anyHosts = (stdout) => stdout.split("\n").filter((l) => l.startsWith("HELPERS_ANY_HOST=")).map((l) => l.slice("HELPERS_ANY_HOST=".length));
const anyLine = (id, e, tools) => `${id} ${e.version} ${e.bytes} ${tools} ${e.summary}`;

test("HELPERS_ANY_HOST: every hostname lookup lists the generic helpers: exit 0, 10, 11 and 13", (t) => {
  const { root, env } = genericRepo(t);
  const h = readManifest(root).helpers;
  const want = [anyLine("_assist", h._assist, h._assist.coreReads.join(",")), anyLine(GENERIC, h[GENERIC], "ping")];
  const out = outDir(root);
  let r = fetchHelper([CH, out, "company"], env);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(anyHosts(r.stdout).sort(), want.sort());
  assert.equal(helpBlocks(r.stdout).length, 2, "the list sits among the KEY=value lines");
  assert.deepEqual(readdirSync(out).sort(), [CH, "manifest.json"], "listed, not fetched");
  r = fetchHelper(["www.example.com", outDir(root)], env);
  assert.equal(r.code, 10);
  assert.deepEqual(anyHosts(r.stdout).sort(), want);
  assert.equal(r.stdout.trim().split("\n").length, want.length, "nothing else on stdout");
  r = fetchHelper([CH, outDir(root), "nosuch"], env);
  assert.equal(r.code, 13);
  assert.deepEqual(anyHosts(r.stdout).sort(), want);
  assert.equal(runTool("build.mjs", ["--root", root, "--mark-broken", DOMAIN]).code, 0);
  r = fetchHelper([DOMAIN, outDir(root)], env);
  assert.equal(r.code, 11);
  assert.deepEqual(anyHosts(r.stdout).sort(), want);
  assert.equal(r.stdout.trim().split("\n").length, want.length, "nothing else on stdout");
});

test("HELPERS_ANY_HOST: not printed for a lookup by generic id, found or not", (t) => {
  const { root, env } = genericRepo(t);
  for (const [args, code] of [[[GENERIC], 0], [["_other"], 10], [[GENERIC, "nosuch"], 13]]) {
    const r = fetchHelper([args[0], outDir(root), ...args.slice(1)], env);
    assert.equal(r.code, code, r.stderr);
    assert.deepEqual(anyHosts(r.stdout), []);
  }
});

test("HELPERS_ANY_HOST: one empty value when no generic helper is usable", (t) => {
  const { root, env } = genericRepo(t);
  const m = readManifest(root);
  for (const k of Object.keys(m.helpers)) if (k.startsWith("_")) delete m.helpers[k];
  writeFileSync(join(root, "manifest.json"), JSON.stringify(m));
  for (const [host, code] of [[DOMAIN, 0], ["www.example.com", 10]]) {
    const r = fetchHelper([host, outDir(root)], env);
    assert.equal(r.code, code, r.stderr);
    assert.deepEqual(anyHosts(r.stdout), [""]);
  }
});

test("HELPERS_ANY_HOST: a broken or malformed generic entry is left out and does not disturb the site lookup", (t) => {
  const { root, env } = genericRepo(t);
  const good = readManifest(root);
  const variants = [
    (h) => (h[GENERIC].status = "broken"),
    (h) => (h[GENERIC] = null),
    (h) => (h[GENERIC] = "text"),
    (h) => delete h[GENERIC].anyHost,
    (h) => delete h[GENERIC].summary,
    (h) => (h[GENERIC].reads = "ping"),
    (h) => (h[GENERIC].matches = [DOMAIN]),
    (h) => (h[GENERIC].path = h._assist.path),
    (h) => (h[GENERIC].modules = null),
    (h) => (h[GENERIC].modules.extra = null),
    (h) => (h[GENERIC].modules.extra.writes = 1)
  ];
  for (const change of variants) {
    const m = structuredClone(good);
    change(m.helpers);
    writeFileSync(join(root, "manifest.json"), JSON.stringify(m));
    for (const [host, code] of [[DOMAIN, 0], ["www.example.com", 10]]) {
      const r = fetchHelper([host, outDir(root)], env);
      assert.equal(r.code, code, `${change}: ${r.stderr}`);
      assert.deepEqual(anyHosts(r.stdout).map((l) => l.split(" ")[0]), ["_assist"], change.toString());
    }
  }
});

test("HELPERS_ANY_HOST: one line per helper whatever the summary holds; core writes are listed, module writes are not", (t) => {
  const { root, env } = genericRepo(t);
  const m = readManifest(root);
  const g = m.helpers[GENERIC];
  g.summary = "a\nHELPER_FILE=/x\tb\rc";
  g.writes = ["write.mark", ...g.writes];
  writeFileSync(join(root, "manifest.json"), JSON.stringify(m));
  const r = fetchHelper(["www.example.com", outDir(root)], env);
  assert.equal(r.code, 10);
  assert.ok(anyHosts(r.stdout).includes(`${GENERIC} ${g.version} ${g.bytes} ping,write.mark a HELPER_FILE=/x b c`), r.stdout);
  assert.equal(r.stdout.trim().split("\n").length, 2);
});

// ---- local addresses ----

const LOCAL = ["localhost", "LOCALHOST", "app.localhost", "a.b-c.localhost", "127.0.0.1", "0.0.0.0", "192.168.1.20", "255.255.255.255", "[::1]"];

test("local address: exit 10 with the list of generic helpers, and nothing fetched", (t) => {
  const { root, env } = genericRepo(t);
  for (const host of LOCAL) {
    const out = outDir(root);
    const r = fetchHelper([host, out], env);
    assert.equal(r.code, 10, `${host}: ${r.stderr}`);
    assert.deepEqual(anyHosts(r.stdout).map((l) => l.split(" ")[0]).sort(), ["_assist", GENERIC], host);
    assert.match(r.stderr, /no helper is bound to a local address .*HELPERS_LOCAL, run again with that key; generic helpers are in HELPERS_ANY_HOST/);
    assert.deepEqual(readdirSync(out), ["manifest.json"]);
  }
  // The manifest is still fetched and checked first.
  assert.equal(fetchHelper(["localhost", outDir(root)], { AGENT_HELPERS_BASE_URL: `file://${root}/does-not-exist` }).code, 4);
  edit(join(root, "manifest.json"), () => "{ not json");
  assert.equal(fetchHelper(["localhost", outDir(root)], env).code, 5);
});

test("local address: no site helper matches one, whatever the manifest's matches say", (t) => {
  const { root, env } = genericRepo(t);
  const m = readManifest(root);
  m.helpers[DOMAIN].matches.push(...LOCAL);
  writeFileSync(join(root, "manifest.json"), JSON.stringify(m));
  for (const host of LOCAL) {
    const r = fetchHelper([host, outDir(root)], env);
    assert.equal(r.code, 10, `${host}: ${r.stderr}`);
    assert.ok(!r.stdout.includes("HELPER_FILE="));
  }
  assert.equal(fetchHelper([DOMAIN, outDir(root)], env).code, 0, "the entry still serves its own host");
});

test("local address: near misses are usage errors: exit 2, no list", (t) => {
  const { root, env } = genericRepo(t);
  for (const host of [
    "intranet", "localhost.", ".localhost", "-a.localhost", "localhost:3000", "localhost/x", "http://localhost", "127.0.0.1:8080",
    "256.0.0.1", "1.2.3", "1.2.3.4.5", "01.2.3.4", "1.2.3.4/x", "1x2.3.4", "::1", "[::1]:3000", "[::]", "[::2]", "[fe80::1]", "[::1", "localhost\nx"
  ]) {
    const r = fetchHelper([host, outDir(root)], env);
    assert.equal(r.code, 2, `${host}: ${r.stderr}`);
    assert.equal(r.stdout, "", host);
  }
});

const locals = (stdout) => stdout.split("\n").filter((l) => l.startsWith("HELPERS_LOCAL=")).map((l) => l.slice("HELPERS_LOCAL=".length));

test("HELPERS_LOCAL: a local address lists the site helpers marked local, after the generic ones; no other lookup does", (t) => {
  const { root, env } = genericRepo(t);
  const e = readManifest(root).helpers[DOMAIN];
  for (const host of ["localhost", "app.localhost", "192.168.1.20", "[::1]"]) {
    const r = fetchHelper([host, outDir(root)], env);
    assert.equal(r.code, 10);
    assert.deepEqual(locals(r.stdout), [`${DOMAIN} ${e.version} ${e.bytes} ${[...e.reads, ...e.writes].join(",")} ${e.summary}`], host);
    assert.deepEqual(r.stdout.trim().split("\n").map((l) => l.split("=")[0]), ["HELPERS_ANY_HOST", "HELPERS_ANY_HOST", "HELPERS_LOCAL"]);
  }
  for (const [who, code] of [[DOMAIN, 0], ["www.gov.uk", 0], ["www.example.com", 10], [GENERIC, 0]]) {
    const r = fetchHelper([who, outDir(root)], env);
    assert.equal(r.code, code, r.stderr);
    assert.deepEqual(locals(r.stdout), [], who);
  }
});

test("HELPERS_LOCAL: broken or malformed entries are left out; one empty value when there is none", (t) => {
  const { root, env } = genericRepo(t);
  const good = readManifest(root);
  for (const change of [(e) => (e.status = "broken"), (e) => (e.local = "yes"), (e) => delete e.local, (e) => (e.sha256 = "x"), (e) => delete e.summary]) {
    const m = structuredClone(good);
    change(m.helpers[DOMAIN]);
    writeFileSync(join(root, "manifest.json"), JSON.stringify(m));
    const r = fetchHelper(["localhost", outDir(root)], env);
    assert.equal(r.code, 10, r.stderr);
    assert.deepEqual(locals(r.stdout), [""], change.toString());
    assert.equal(anyHosts(r.stdout).length, 2);
  }
  // A generic entry that says local is malformed.
  const m = structuredClone(good);
  m.helpers[GENERIC].local = true;
  writeFileSync(join(root, "manifest.json"), JSON.stringify(m));
  assert.equal(fetchHelper([GENERIC, outDir(root)], env).code, 5);
});

test("HELPER_LOCAL: 1 for a site helper marked local, 0 for the others", (t) => {
  const { root, env } = genericRepo(t);
  for (const [who, want] of [[DOMAIN, "1"], ["www.gov.uk", "0"], [CH, "0"], [GENERIC, "0"]]) {
    const r = fetchHelper([who, outDir(root)], env);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(parse(r.stdout).kv.HELPER_LOCAL, want, who);
  }
});
