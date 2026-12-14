// The en.wikipedia.org core and modules in a node:vm context: guard (R4) for
// every file, install contract, read-only shape, and structured failures
// without a real DOM.
// Extraction logic runs against real DOM fixtures in tests/browser
// (npm run test:fixture), because stand-in DOM objects are too weak for it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, makeContext, plain, readManifest, runDist } from "./_util.mjs";

const DOMAIN = "en.wikipedia.org";
const DIR = join(REPO_ROOT, "helpers", DOMAIN, "dist");
const DIST = readFileSync(join(DIR, "index.js"), "utf8");
const MODULES = ["infobox", "links", "refs-langs"];
const MOD = Object.fromEntries(MODULES.map((m) => [m, readFileSync(join(DIR, "tools", m + ".js"), "utf8")]));
const ALL = [DIST, ...Object.values(MOD)].join("\n");

// A minimal page: ready, with #mw-content-text but no parser output.
function bareDocument() {
  const holder = { querySelector: () => null, getAttribute: () => null };
  return {
    readyState: "complete",
    documentElement: { getAttribute: () => null },
    getElementById: (id) => (id === "mw-content-text" ? holder : null),
    querySelector: () => null,
    querySelectorAll: () => []
  };
}

// The core, then every module (as an agent that wants every tool would).
function installOn(hostname, pathname, document, modules = MODULES) {
  const ctx = makeContext({ hostname, pathname, extra: document ? { document } : {} });
  const res = plain(runDist(DIST, ctx));
  const loaded = modules.map((m) => plain(runDist(MOD[m], ctx)));
  const api = ctx.__agentHelpers ? ctx.__agentHelpers[DOMAIN] : undefined;
  return { ctx, res, loaded, api };
}

test("wrong host: inert everywhere but en.wikipedia.org, including the mobile site (R4)", () => {
  for (const host of ["en.m.wikipedia.org", "fr.wikipedia.org", "wikipedia.org", "www.wikipedia.org", "en.wikipedia.org.evil.example", "xen.wikipedia.org", "example.com"]) {
    const { ctx, res, loaded } = installOn(host, "/wiki/Ada_Lovelace");
    assert.deepEqual(res, { ok: false, reason: "wrong-host" }, host);
    for (const l of loaded) assert.deepEqual(l, { ok: false, reason: "wrong-host" }, host);
    assert.equal(ctx.__agentHelpers, undefined, host);
  }
});

test("right host, wrong path: inert outside /wiki/", () => {
  for (const path of ["/", "/w/index.php", "/wiki", "/wikipedia/Ada", "/w/api.php", "/static/x"]) {
    const { ctx, res, loaded } = installOn(DOMAIN, path);
    assert.deepEqual(res, { ok: false, reason: "wrong-host" }, path);
    for (const l of loaded) assert.deepEqual(l, { ok: false, reason: "wrong-host" }, path);
    assert.equal(ctx.__agentHelpers, undefined, path);
  }
});

test("install result and __meta match the manifest; read-only, with no write object", () => {
  const entry = readManifest().helpers[DOMAIN];
  assert.deepEqual(entry.writes, []);
  assert.deepEqual(entry.coreReads, ["getPage", "getSummary", "listSections", "getSection"]);
  assert.deepEqual(Object.keys(entry.modules).sort(), [...MODULES].sort());
  const { res, loaded, api } = installOn(DOMAIN, "/wiki/Ada_Lovelace");
  assert.deepEqual(res, { ok: true, domain: DOMAIN, version: entry.version, reads: entry.coreReads, writes: [] });
  for (const [i, m] of MODULES.entries()) assert.deepEqual(loaded[i], { ok: true, module: m, added: entry.modules[m].reads });
  assert.deepEqual(plain(api.__meta.modules), MODULES);
  assert.equal(api.__meta.domain, DOMAIN);
  assert.equal(api.__meta.version, entry.version);
  assert.deepEqual(plain(api.__meta.reads), entry.reads);
  assert.deepEqual(plain(api.__meta.writes), []);
  assert.equal("write" in api, false);
  assert.deepEqual(Object.keys(api).filter((k) => k !== "__meta").sort(), [...entry.reads].sort());
  for (const r of entry.reads) assert.equal(typeof api[r], "function", r);
  const help = api.__meta.help();
  for (const r of entry.reads) assert.ok(help.includes(r), `help mentions ${r}`);
  assert.match(help, /Read-only/);
  assert.match(help, /CC BY-SA 4\.0/);
});

test("the core alone installs its four reads; a module adds only its own", () => {
  const { api } = installOn(DOMAIN, "/wiki/Ada_Lovelace", undefined, []);
  assert.deepEqual(Object.keys(api), ["__meta", "getPage", "getSummary", "listSections", "getSection"]);
  const ctx = makeContext({ hostname: DOMAIN, pathname: "/wiki/Ada_Lovelace" });
  assert.deepEqual(plain(runDist(MOD.links, ctx)), { ok: false, reason: "no-core" }, "a module without the core");
  assert.equal(ctx.__agentHelpers, undefined);
  runDist(DIST, ctx);
  assert.deepEqual(plain(runDist(MOD.links, ctx)), { ok: true, module: "links", added: ["listLinks"] });
  assert.deepEqual(plain(ctx.__agentHelpers[DOMAIN].__meta.reads), ["getPage", "getSummary", "listSections", "getSection", "listLinks"]);
});

test("the dist files name no MediaWiki API endpoint and have no write path (R5, R8)", () => {
  for (const banned of ["api.php", "rest.php", "rest_v1", "action=", "XMLHttpRequest", "location.href =", "location.assign", "location.replace"]) {
    assert.ok(!ALL.includes(banned), banned);
  }
  assert.ok(!/\bwrite\s*:/.test(ALL), "no api.write object");
  assert.ok(!ALL.includes("__dom"), "_lib/dom.js is no longer inlined");
});

test("reads re-check the host and path at call time", async () => {
  const { ctx, api } = installOn(DOMAIN, "/wiki/Ada_Lovelace", bareDocument());
  ctx.location.pathname = "/w/index.php";
  for (const name of ["getPage", "getSummary", "listSections", "getInfobox", "listLinks", "listReferences", "listLanguages"]) {
    assert.deepEqual(plain(await api[name]()), { ok: false, reason: "wrong-host" }, name);
  }
  ctx.location.hostname = "en.m.wikipedia.org";
  ctx.location.pathname = "/wiki/Ada_Lovelace";
  assert.deepEqual(plain(await api.getSection("History")), { ok: false, reason: "wrong-host" });
});

test("bad input is refused before touching the page", async () => {
  const { api } = installOn(DOMAIN, "/wiki/Ada_Lovelace");
  for (const bad of [undefined, null, "", "   ", {}, [], Number.NaN, Infinity]) {
    assert.equal(plain(await api.getSection(bad)).reason, "bad-input", String(bad));
  }
  assert.equal(plain(await api.listLinks({ section: "" })).reason, "bad-input");
  assert.equal(plain(await api.listLinks({ section: {} })).reason, "bad-input");
});

test("a page without article content gives structured failures, never a throw", async () => {
  const { api } = installOn(DOMAIN, "/wiki/Special:Version", bareDocument());
  for (const name of ["getSummary", "listSections", "getInfobox", "listLinks", "listReferences"]) {
    assert.equal(plain(await api[name]()).reason, "no-content", name);
  }
  assert.equal(plain(await api.getSection(1)).reason, "no-content");
  const page = plain(await api.getPage());
  assert.equal(page.ok, true);
  assert.equal(page.pageName, "Special:Version");
  assert.deepEqual(page.namespace, { id: -1, name: "Special" });
  assert.equal(page.kind, "special");
  assert.equal(page.isArticle, false);
  assert.deepEqual(plain(await api.listLanguages()), { ok: true, languages: [], total: 0, truncated: false });
});

test("a broken DOM becomes read-error, not an exception", async () => {
  const doc = bareDocument();
  doc.getElementById = (id) => {
    if (id === "mw-content-text") return { querySelector: () => { throw new Error("boom"); }, getAttribute: () => null };
    return null;
  };
  const { api } = installOn(DOMAIN, "/wiki/Ada_Lovelace", doc);
  assert.deepEqual(plain(await api.listSections()), { ok: false, reason: "read-error", error: "boom" });
});
