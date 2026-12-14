// The agent-side snippets (skill/agent-helpers/snippets/) end to end, offline,
// in headless Chromium, against the synthetic Companies House site. The
// tested text is the shipped text: each template file is read and only its
// placeholders are filled in here, the way an agent fills them.
//
// What is checked: install hashes the typed copy in the page, refuses a
// mismatch without evaluating anything, evaluates and stores on success; a
// same-origin navigation drops the installed helper but not the stored
// copies; restore re-checks each stored copy against the hash the agent
// supplies and evaluates core then modules; tampered and missing units are
// reported; clear removes the keys; a page whose CSP forbids eval is
// reported as eval-blocked.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, dists, launch, openOffline } from "./_browser.mjs";
import { HOST, site } from "./ch-pages.mjs";

const DOMAIN = "find-and-update.company-information.service.gov.uk";
const FILES = dists(DOMAIN);
const ENTRY = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8")).helpers[DOMAIN];
const SNIPPETS = join(ROOT, "skill", "agent-helpers", "snippets");
const template = (name) => readFileSync(join(SNIPPETS, name + ".js"), "utf8");
const KEY = (unit) => "__agentHelpers:" + DOMAIN + ":" + unit;
const shaOf = (unit) => (unit === "core" ? ENTRY.sha256 : ENTRY.modules[unit].sha256);
const textOf = (unit) => (unit === "core" ? FILES.core : FILES.modules[unit]);

// Replace each placeholder, which must appear exactly once. Function
// replacements, so "$" in a helper's source is never special.
function fill(text, pairs) {
  for (const [from, to] of pairs) {
    assert.equal(text.split(from).length, 2, `${from} appears exactly once`);
    text = text.replace(from, () => to);
  }
  return text;
}

const install = (unit, source = textOf(unit), sha = shaOf(unit)) =>
  fill(template("install"), [['"<DOMAIN>"', JSON.stringify(DOMAIN)], ['"<UNIT>"', JSON.stringify(unit)], ['"<SHA256>"', JSON.stringify(sha)], ["<SOURCE>", source]]);

// The template lists core plus two module slots; the agent writes the list it needs.
const RESTORE_LIST = /\[\["core", "<SHA256>"\](?:, \["<MODULE>", "<SHA256>"\])*\]/;
function restore(units) {
  const t = template("restore");
  assert.match(t, RESTORE_LIST);
  return fill(t, [['"<DOMAIN>"', JSON.stringify(DOMAIN)]]).replace(RESTORE_LIST, () => JSON.stringify(units.map((u) => [u, shaOf(u)])));
}

const clear = () => fill(template("clear"), [['"<DOMAIN>"', JSON.stringify(DOMAIN)]]);

let browser;
before(async () => { browser = await launch(); });
after(async () => { if (browser) await browser.close(); });

async function open(path = "/company/TT000001", routes = site()) {
  const o = await openOffline(browser, HOST + path, routes);
  o.call = async (name, ...args) => JSON.parse(await o.page.evaluate(async ({ d, name, args }) => JSON.stringify(await window.__agentHelpers[d][name](...args)), { d: DOMAIN, name, args }));
  o.stored = () => o.page.evaluate(() => Object.fromEntries(Object.keys(sessionStorage).map((k) => [k, sessionStorage.getItem(k)])));
  o.installed = () => o.page.evaluate((d) => (window.__agentHelpers && window.__agentHelpers[d] ? window.__agentHelpers[d].__meta.reads : null), DOMAIN);
  return o;
}

test("the templates carry no backtick other than the String.raw wrapper, no \"${\", and their placeholders", () => {
  const i = template("install");
  assert.equal(i.split("`").length - 1, 2, "install: the one String.raw wrapper");
  assert.ok(i.includes("String.raw`<SOURCE>`"));
  for (const name of ["restore", "clear"]) assert.ok(!template(name).includes("`"), name);
  for (const name of ["install", "restore", "clear"]) {
    assert.ok(!template(name).includes("${"), name);
    assert.ok(template(name).includes('"<DOMAIN>"'), name);
  }
  assert.ok(template("restore").replace(/\n$/, "").length < 700, "restore for a core and two modules stays under 700 characters");
});

test("install stores; a same-origin navigation loses the helper; restore brings back core and modules; a tool works", async () => {
  const o = await open();
  try {
    const core = await o.page.evaluate(install("core"));
    assert.deepEqual(core, { ok: true, unit: "core", stored: true, result: { ok: true, domain: DOMAIN, version: ENTRY.version, reads: ["more"], writes: [] } });
    // The trailing newline is normalised: typed with none, or with extra ones, the hash still matches.
    const net = await o.page.evaluate(install("network", textOf("network").replace(/\n$/, "")));
    assert.deepEqual([net.ok, net.stored, net.result], [true, true, { ok: true, module: "network", added: ["mapNetwork"] }]);
    const co = await o.page.evaluate(install("company", textOf("company") + "\n\n"));
    assert.equal(co.ok, true);
    const stored = await o.stored();
    assert.equal(stored[KEY("core")], FILES.core, "stored exactly as verified, one final newline");
    assert.equal(stored[KEY("network")], FILES.modules.network);
    assert.equal(stored[KEY("company")], FILES.modules.company);
    assert.deepEqual(await o.installed(), ["more", "mapNetwork", "getCompany", "listFilings", "latestAccounts"]);

    await o.page.goto(HOST + "/company/TT000002", { waitUntil: "load" });
    assert.equal(await o.installed(), null, "injected globals do not survive navigation");
    assert.deepEqual(Object.keys(await o.stored()).sort(), [KEY("company"), KEY("core"), KEY("network")], "session storage does");

    const r = await o.page.evaluate(restore(["core", "network", "company"]));
    assert.deepEqual(r, { ok: true, restored: ["core", "network", "company"], missing: [], mismatched: [], failed: [] });
    assert.deepEqual(await o.installed(), ["more", "mapNetwork", "getCompany", "listFilings", "latestAccounts"]);
    const c = await o.call("getCompany");
    assert.deepEqual([c.ok, c.number, c.name], [true, "TT000002", "FIXTURE HOLDINGS LIMITED"], "the restored tool reads the new tab");
    assert.equal((await o.call("mapNetwork", { maxPages: 2 })).ok, true);
  } finally {
    await o.context.close();
  }
});

test("restore refuses tampered stored text and reports it in mismatched; nothing of it is evaluated", async () => {
  const o = await open();
  try {
    for (const u of ["core", "network"]) assert.equal((await o.page.evaluate(install(u))).stored, true);
    await o.page.goto(HOST + "/company/TT000002", { waitUntil: "load" });
    // A module altered in storage: the core comes back, the module does not.
    await o.page.evaluate((k) => sessionStorage.setItem(k, sessionStorage.getItem(k).replace("mapNetwork", "mapNetwerk")), KEY("network"));
    let r = await o.page.evaluate(restore(["core", "network"]));
    assert.deepEqual(r, { ok: false, restored: ["core"], missing: [], mismatched: ["network"], failed: [] });
    assert.deepEqual(await o.installed(), ["more"]);
    // The core altered (here: an extra statement that would leave a mark):
    // refused, never run; the module then has no core and is reported failed.
    await o.page.goto(HOST + "/company/TT000001", { waitUntil: "load" });
    await o.page.evaluate(({ k, v }) => sessionStorage.setItem(k, v), { k: KEY("network"), v: FILES.modules.network });
    await o.page.evaluate((k) => sessionStorage.setItem(k, "window.__tampered = 1;\n" + sessionStorage.getItem(k)), KEY("core"));
    r = await o.page.evaluate(restore(["core", "network"]));
    assert.deepEqual(r, { ok: false, restored: [], missing: [], mismatched: ["core"], failed: ["network"] });
    assert.equal(await o.page.evaluate(() => window.__tampered), undefined, "the tampered text was not evaluated");
    assert.equal(await o.installed(), null);
  } finally {
    await o.context.close();
  }
});

test("restore reports a unit that was never stored as missing", async () => {
  const o = await open();
  try {
    await o.page.evaluate(install("core"));
    await o.page.goto(HOST + "/company/TT000002", { waitUntil: "load" });
    const r = await o.page.evaluate(restore(["core", "people"]));
    assert.deepEqual(r, { ok: false, restored: ["core"], missing: ["people"], mismatched: [], failed: [] });
    // The agent then installs the missing unit from its verified copy.
    assert.equal((await o.page.evaluate(install("people"))).ok, true);
    assert.equal((await o.call("listControllers")).ok, true);
  } finally {
    await o.context.close();
  }
});

test("clear removes this helper's keys and nothing else", async () => {
  const o = await open();
  try {
    await o.page.evaluate(install("core"));
    await o.page.evaluate(install("people"));
    await o.page.evaluate(() => {
      sessionStorage.setItem("unrelated", "x");
      sessionStorage.setItem("__agentHelpers:other.example:core", "y");
    });
    const r = await o.page.evaluate(clear());
    assert.deepEqual({ ...r, removed: [...r.removed].sort() }, { ok: true, removed: ["core", "people"] });
    assert.deepEqual(Object.keys(await o.stored()).sort(), ["__agentHelpers:other.example:core", "unrelated"]);
    await o.page.goto(HOST + "/company/TT000002", { waitUntil: "load" });
    assert.deepEqual(await o.page.evaluate(restore(["core", "people"])), { ok: false, restored: [], missing: ["core", "people"], mismatched: [], failed: [] });
  } finally {
    await o.context.close();
  }
});

test("a typed copy that does not hash to the verified file is refused: nothing is evaluated or stored", async () => {
  const o = await open();
  try {
    // The measured failure: a character changed on the way to the page.
    const altered = FILES.core.replace("Companies House", "Companies H0use");
    const r = await o.page.evaluate(install("core", altered));
    assert.equal(r.ok, false);
    assert.equal(r.reason, "typed-copy-mismatch");
    assert.equal(r.bytes, Buffer.byteLength(altered));
    assert.match(r.got, /^[0-9a-f]{64}$/);
    assert.notEqual(r.got, ENTRY.sha256);
    assert.equal(await o.installed(), null);
    assert.deepEqual(await o.stored(), {});
  } finally {
    await o.context.close();
  }
});

test("on the wrong site the install result says so and nothing is stored", async () => {
  const o = await openOffline(browser, "https://example.com/x", { "https://example.com/x": "<!DOCTYPE html><title>x</title>" });
  try {
    const r = await o.page.evaluate(install("core"));
    assert.deepEqual(r, { ok: false, unit: "core", stored: false, result: { ok: false, reason: "wrong-host" } });
    assert.equal(await o.page.evaluate(() => sessionStorage.length), 0);
  } finally {
    await o.context.close();
  }
});

// Whether the agent's JavaScript tool is itself bound by the page's CSP
// depends on how the tool evaluates. Measured here: code that Playwright
// evaluates through the DevTools protocol may call eval even under
// script-src 'self' (the protocol lets evaluated code bypass the eval
// restriction). So the snippet is run the other way too, from a same-origin
// script file the CSP allows, where eval is blocked, to show what the agent
// gets when its tool is bound by the CSP.
test("a page whose CSP forbids eval: install reports eval-blocked and stores nothing; typing the source directly still works", async () => {
  const routes = site();
  const url = HOST + "/company/TT000001";
  const csp = { "content-security-policy": "script-src 'self'" };
  routes[url] = { status: 200, body: routes[url], headers: csp };
  routes[HOST + "/snippet-under-test.js"] = {
    status: 200,
    contentType: "text/javascript",
    headers: csp,
    body: "(" + install("core").replace(/\n$/, "") + ").then((r) => { window.__snippetResult = r; });\n"
  };
  const o = await open("/company/TT000001", routes);
  try {
    await o.page.addScriptTag({ url: HOST + "/snippet-under-test.js" });
    await o.page.waitForFunction(() => window.__snippetResult !== undefined);
    const r = await o.page.evaluate(() => window.__snippetResult);
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.reason, "eval-blocked");
    assert.match(r.error, /EvalError/);
    assert.deepEqual(await o.stored(), {});
    assert.equal(await o.installed(), null);
    // The fallback: the verified source as the tool's own input.
    assert.equal((await o.page.evaluate(FILES.core)).ok, true);
    assert.deepEqual(await o.installed(), ["more"]);
  } finally {
    await o.context.close();
  }
});
