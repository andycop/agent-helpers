// The Companies House core and modules in a node:vm context: guard (R4) for
// every file, install contract, module loading (tools appear only once their
// module is loaded, no-core, core-version, replace on re-load), read-only
// shape, the per-file size budget, structured failures that need no network,
// the host re-check at call time, and the output-size cap. Page parsing runs
// against a real DOM in tests/browser (npm run test:fixture).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, makeContext, plain, readManifest, runDist } from "./_util.mjs";

const DOMAIN = "find-and-update.company-information.service.gov.uk";
const DIR = join(REPO_ROOT, "helpers", DOMAIN, "dist");
const CORE = readFileSync(join(DIR, "index.js"), "utf8");
const MOD = Object.fromEntries(["company", "people", "network"].map((m) => [m, readFileSync(join(DIR, "tools", m + ".js"), "utf8")]));
const META = JSON.parse(readFileSync(join(REPO_ROOT, "helpers", DOMAIN, "meta.json"), "utf8"));
// What the agent's browser tool shows without cutting: every return's JSON
// must be at most this long.
const CAP = 950;

function page(hostname, pathname = "/", extra = {}) {
  const ctx = makeContext({ hostname, pathname, extra });
  ctx.location.search = "";
  ctx.location.origin = "https://" + hostname;
  return ctx;
}

// The core plus the named modules (all by default), as an agent installs them.
function installOn(hostname, pathname = "/", extra = {}, modules = Object.keys(MOD)) {
  const ctx = page(hostname, pathname, extra);
  const res = plain(runDist(CORE, ctx));
  const loaded = modules.map((m) => plain(runDist(MOD[m], ctx)));
  const api = ctx.__agentHelpers ? ctx.__agentHelpers[DOMAIN] : undefined;
  return { ctx, res, loaded, api };
}

// Run a tool and return what the agent would see (its JSON), checking the cap.
async function see(api, name, ...args) {
  const json = JSON.stringify(await api[name](...args));
  assert.ok(json.length <= CAP, `${name}: ${json.length} chars`);
  return JSON.parse(json);
}

test("wrong host: the core and every module are inert everywhere but the service's own hostname (R4)", () => {
  for (const host of ["company-information.service.gov.uk", "www.gov.uk", "find-and-update.company-information.service.gov.uk.evil.example", "xfind-and-update.company-information.service.gov.uk", "beta.find-and-update.company-information.service.gov.uk", "example.com"]) {
    for (const [name, text] of [["core", CORE], ...Object.entries(MOD)]) {
      const ctx = page(host, "/company/00000006");
      assert.deepEqual(plain(runDist(text, ctx)), { ok: false, reason: "wrong-host" }, `${name} on ${host}`);
      assert.equal(ctx.__agentHelpers, undefined, `${name} on ${host}`);
    }
  }
});

test("the core installs on any path with only more(); tools appear in __meta only once their module loads", () => {
  const entry = readManifest().helpers[DOMAIN];
  assert.equal(entry.pathPrefix, undefined, "no path prefix: company, officer and search pages all count");
  assert.deepEqual(entry.coreReads, ["more"]);
  for (const path of ["/", "/company/00000006", "/officers/abc/appointments", "/search/officers"]) {
    const { res } = installOn(DOMAIN, path, {}, []);
    assert.deepEqual(res, { ok: true, domain: DOMAIN, version: entry.version, reads: ["more"], writes: [] }, path);
  }
  const ctx = page(DOMAIN);
  runDist(CORE, ctx);
  const api = ctx.__agentHelpers[DOMAIN];
  assert.deepEqual(Object.keys(api), ["__meta", "more"]);
  assert.deepEqual(plain(api.__meta.modules), []);
  let reads = ["more"];
  let help = api.__meta.help();
  for (const m of META.modules) {
    for (const r of m.reads) assert.equal(api[r], undefined, `${r} absent before ${m.name} loads`);
    const res = plain(runDist(MOD[m.name], ctx));
    assert.deepEqual(res, { ok: true, module: m.name, added: m.reads });
    reads = reads.concat(m.reads);
    assert.deepEqual(plain(api.__meta.reads), reads);
    assert.deepEqual(plain(api.__meta.writes), []);
    assert.deepEqual(Object.keys(api).filter((k) => k !== "__meta"), reads);
    const h = api.__meta.help();
    assert.ok(h.startsWith(help) && h.length > help.length, `help grows with ${m.name}`);
    for (const r of m.reads) assert.ok(h.includes(r), `help mentions ${r}`);
    help = h;
  }
  assert.deepEqual(plain(api.__meta.modules), ["company", "people", "network"]);
  assert.deepEqual(reads, entry.reads, "all modules loaded: the manifest's union");
  assert.equal("write" in api, false);
  assert.ok(help.includes("more("), "help explains paging");
  assert.ok(!Object.keys(api).includes("__core") && !Object.keys(api).includes("__register"), "the module interface is not enumerable");
});

test("re-evaluating a module replaces it; re-installing the core drops every module", () => {
  const { ctx, api } = installOn(DOMAIN);
  const before = { reads: plain(api.__meta.reads), help: api.__meta.help(), fn: api.getCompany };
  assert.deepEqual(plain(runDist(MOD.company, ctx)), { ok: true, module: "company", added: ["getCompany", "listFilings", "latestAccounts"] });
  assert.deepEqual(plain(api.__meta.reads), before.reads, "same tools, same order");
  assert.equal(api.__meta.help(), before.help);
  assert.notEqual(api.getCompany, before.fn, "the new copy's function");
  assert.deepEqual(plain(runDist(CORE, ctx)).reads, ["more"]);
  const fresh = ctx.__agentHelpers[DOMAIN];
  assert.notEqual(fresh, api);
  assert.deepEqual(Object.keys(fresh), ["__meta", "more"]);
});

test("a module without the core: no-core, and nothing is created", () => {
  for (const [name, text] of Object.entries(MOD)) {
    const ctx = page(DOMAIN, "/company/00000006");
    assert.deepEqual(plain(runDist(text, ctx)), { ok: false, reason: "no-core" }, name);
    assert.equal(ctx.__agentHelpers, undefined, name);
  }
});

test("a module with a core of another version: core-version, and the core is left as it was", () => {
  const ctx = page(DOMAIN);
  runDist(CORE.replace('var VERSION="' + META.version + '"', 'var VERSION="1.0.9"'), ctx);
  const api = ctx.__agentHelpers[DOMAIN];
  assert.equal(api.__meta.version, "1.0.9");
  for (const [name, text] of Object.entries(MOD)) {
    assert.deepEqual(plain(runDist(text, ctx)), { ok: false, reason: "core-version", core: "1.0.9", module: META.version }, name);
  }
  assert.deepEqual(Object.keys(api), ["__meta", "more"]);
});

test("__register refuses a tool name the core or another module has, and a non-function", () => {
  const { api } = installOn(DOMAIN, "/", {}, ["company"]);
  const reads = plain(api.__meta.reads);
  for (const [tools, bad] of [[{ more: () => 1 }, "more"], [{ getCompany: () => 1 }, "getCompany"], [{ toString: () => 1 }, "toString"], [{ __meta: () => 1 }, "__meta"], [{ x: 1 }, "x"]]) {
    assert.deepEqual(plain(api.__register("extra", tools, {}, "x")), { ok: false, reason: "bad-module", detail: bad });
  }
  assert.equal(plain(api.__register("Bad Name", {}, {}, "")).detail, "name");
  assert.deepEqual(plain(api.__meta.reads), reads, "nothing changed");
  // A well-formed extra module registers and can be replaced and removed by name.
  assert.equal(plain(api.__register("extra", { extraTool: async () => 1 }, {}, "extra help")).ok, true);
  assert.deepEqual(plain(api.__meta.reads), [...reads, "extraTool"]);
  assert.ok(api.__meta.help().endsWith("extra help"));
  assert.equal(plain(api.__register("extra", { otherTool: async () => 2 }, {}, "")).ok, true);
  assert.deepEqual(plain(api.__meta.reads), [...reads, "otherTool"]);
  assert.equal(api.extraTool, undefined, "the replaced module's tools are gone");
});

test("every dist file stays within meta.json maxDistBytes and the manifest records its size", () => {
  const entry = readManifest().helpers[DOMAIN];
  assert.equal(META.maxDistBytes, 9000);
  assert.equal(Buffer.byteLength(CORE), entry.bytes);
  assert.ok(entry.bytes <= META.maxDistBytes, `core ${entry.bytes}`);
  for (const [name, text] of Object.entries(MOD)) {
    const bytes = Buffer.byteLength(text);
    assert.equal(bytes, entry.modules[name].bytes);
    assert.ok(bytes <= META.maxDistBytes, `${name} ${bytes}`);
  }
});

test("no file holds a literal en or em dash, or a printable \\u escape; dashes are built from char codes", () => {
  for (const text of [CORE, ...Object.values(MOD)]) {
    assert.ok(!/[\u2013\u2014]/.test(text));
    assert.ok(!/\\u(?!00[01][0-9a-fA-F]|007[fF])[0-9a-fA-F]{4}/.test(text));
  }
  assert.ok(CORE.includes("String.fromCharCode(8211,8212)"), "dash normalisation is present");
});

test("no company in the tab and none given: no-company; a bad number: bad-input; nothing is requested", async () => {
  let fetched = 0;
  const { api } = installOn(DOMAIN, "/search/officers", { fetch: () => { fetched++; throw new Error("must not fetch"); } });
  for (const name of ["getCompany", "listOfficers", "listControllers", "listFilings", "latestAccounts", "mapNetwork"]) {
    assert.deepEqual(await see(api, name), { ok: false, reason: "no-company" }, name);
    assert.deepEqual(await see(api, name, "not a number"), { ok: false, reason: "bad-input" }, name);
    assert.deepEqual(await see(api, name, "123456789"), { ok: false, reason: "bad-input" }, name);
  }
  assert.equal((await see(api, "getOfficerAppointments", "../../company/1")).reason, "bad-input");
  assert.equal((await see(api, "getOfficerAppointments")).reason, "bad-input");
  assert.equal((await see(api, "findOfficerRecords", "")).reason, "bad-input");
  assert.equal((await see(api, "findOfficerRecords", "Ann Example", { dob: "1970" })).reason, "bad-input");
  assert.equal((await see(api, "listFilings", "00000006", { category: "toString" })).reason, "bad-input");
  assert.equal((await see(api, "more")).reason, "bad-input", "nothing paged yet");
  assert.equal(fetched, 0);
});

test("tools re-check the host at call time, the modules' tools included", async () => {
  const { ctx, api } = installOn(DOMAIN, "/company/00000006");
  ctx.location.hostname = "example.com";
  for (const name of ["getCompany", "listOfficers", "mapNetwork", "more"]) {
    assert.deepEqual(await see(api, name), { ok: false, reason: "wrong-host" }, name);
  }
});

// A stand-in for the officer search results page, enough for
// findOfficerRecords when the tab already shows that search (no request).
function fakeSearchDocument(n) {
  const el = (text, attrs = {}) => ({ textContent: text, getAttribute: (k) => attrs[k] ?? null });
  const items = [];
  for (let i = 0; i < n; i++) {
    const crumb = el(`Total number of appointments ${i} - Born May 1980`);
    const address = el(`${i} Long Fixture Avenue, Somewhere Quite Far Away, Testshire, TT9 9TT`);
    items.push({
      querySelector: (s) => (s === "a" ? el(`Testperson Number${i} EXAMPLE`, { href: `/officers/offBulk${String(i).padStart(6, "0")}/appointments` }) : s.startsWith(".crumbtrail") ? crumb : null),
      querySelectorAll: (s) => (s === "p" ? [crumb, address] : [])
    });
  }
  return { querySelector: () => null, querySelectorAll: (s) => (s === "#results>li" ? items : []) };
}

test("output cap: a long result is split into parts of at most 950 chars; more() returns them; a new call resets", async () => {
  const path = "/search/officers";
  const { ctx, api } = installOn(DOMAIN, path, { document: fakeSearchDocument(800), fetch: () => { throw new Error("must not fetch"); } });
  ctx.location.search = "?q=" + encodeURIComponent("Testperson");
  const first = await see(api, "findOfficerRecords", "Testperson");
  assert.equal(first.ok, true);
  assert.equal(first.part, 1);
  assert.ok(first.parts >= 100, `parts ${first.parts}: three-digit part numbers still fit`);
  let lines = [...first.lines];
  for (let p = 2; p <= first.parts; p++) {
    const m = await see(api, "more", p);
    assert.deepEqual([m.ok, m.part, m.parts], [true, p, first.parts]);
    assert.ok(m.lines.length > 0);
    lines = lines.concat(m.lines);
  }
  assert.equal(lines.length, 800);
  assert.equal(lines[0], "offBulk000000|Testperson Number0 EXAMPLE|1980-05|0|0 Long Fixture Avenue, Somewhere Quite Far Away, Testshire, ");
  assert.equal(new Set(lines).size, 800);
  assert.deepEqual(await see(api, "more", 2), await see(api, "more", 2), "more is repeatable");
  assert.equal((await see(api, "more", first.parts + 1)).reason, "bad-input");
  assert.equal((await see(api, "more", 1.5)).reason, "bad-input");
  // A short result is not paged, and it clears the stored parts.
  const small = installOn(DOMAIN, path, { document: fakeSearchDocument(2) });
  small.ctx.location.search = "?q=Testperson";
  const s = await see(small.api, "findOfficerRecords", "Testperson");
  assert.deepEqual([s.part, s.parts, s.lines.length], [undefined, undefined, 2]);
  await see(api, "getCompany", "bad number");
  assert.equal((await see(api, "more", 2)).reason, "bad-input", "any later call replaces the stored parts");
});

test("help documents the 950 character cap", () => {
  const { api } = installOn(DOMAIN);
  assert.match(api.__meta.help(), /950 chars/);
  assert.doesNotMatch(api.__meta.help(), /1200|1300/);
});
