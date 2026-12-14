// Contract test for the Companies House helper, run against the LIVE service
// in a real browser (spec section 7). The helper is read-only, so every tool
// is exercised.
//
// The core and its three modules are injected the way an agent does it: each
// file is read as text and filled into the shipped install snippet
// (skill/agent-helpers/snippets/install.js), which hashes the copy in the page,
// evaluates it and keeps it in sessionStorage. The helper then reads other
// pages itself with same-origin requests. At the end the tab navigates, the
// installed helper is gone, and the restore snippet brings it back from
// storage. No script tag, no URL.
//
// Load on the site, all sequential, with the browser's default user agent:
// three page loads (a company overview, a second overview after navigation,
// then example.com for the inertness check) plus at most 21 same-origin
// requests made by the helper, counted below and asserted. Companies: large, long-lived public companies and their
// group (Tesco PLC 00445790, Tesco Stores Limited 00519500, and 00000006,
// which has more than 35 officers and so a second officers page). The only
// officer search is for a corporate officer name, so no personal name is put
// into a request by the test itself. Assertions are shapes and loose
// invariants, never exact names or dates.
//
// Browser: playwright-core's cached Chromium by default. Set
// CONTRACT_CHROME=/path/to/chrome to use another binary; if the bundled one
// fails to launch, /usr/bin/google-chrome-stable is tried.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { chromium } from "playwright-core";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const DOMAIN = "find-and-update.company-information.service.gov.uk";
const HOST = "https://" + DOMAIN;
const DIST = readFileSync(join(HERE, "dist", "index.js"), "utf8");
const MODULES = ["company", "people", "network"];
const MOD = Object.fromEntries(MODULES.map((m) => [m, readFileSync(join(HERE, "dist", "tools", m + ".js"), "utf8")]));
const ENTRY = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8")).helpers[DOMAIN];
const CAP = 950;
const MAX_REQUESTS = 21;

// The shipped snippets, with their placeholders filled as an agent fills them.
const SNIPPETS = join(ROOT, "skill", "agent-helpers", "snippets");
const template = (name) => readFileSync(join(SNIPPETS, name + ".js"), "utf8");
const shaOf = (u) => (u === "core" ? ENTRY.sha256 : ENTRY.modules[u].sha256);
const installSnippet = (u, text) =>
  template("install").replace('"<DOMAIN>"', () => JSON.stringify(DOMAIN)).replace('"<UNIT>"', () => JSON.stringify(u)).replace('"<SHA256>"', () => JSON.stringify(shaOf(u))).replace("<SOURCE>", () => text);
const restoreSnippet = (units) =>
  template("restore").replace('"<DOMAIN>"', () => JSON.stringify(DOMAIN)).replace(/\[\["core", "<SHA256>"\](?:, \["<MODULE>", "<SHA256>"\])*\]/, () => JSON.stringify(units.map((u) => [u, shaOf(u)])));

let browser, context, page;
const requests = [];

async function launch() {
  const fallbacks = [process.env.CONTRACT_CHROME, undefined, "/usr/bin/google-chrome-stable"];
  let lastErr;
  for (const executablePath of fallbacks) {
    if (executablePath && !existsSync(executablePath)) continue;
    try {
      return await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

// Call a tool and return what the agent sees: its JSON, checked against the cap.
async function call(name, ...args) {
  const json = await page.evaluate(async ({ d, name, args }) => JSON.stringify(await window.__agentHelpers[d][name](...args)), { d: DOMAIN, name, args });
  assert.ok(json.length <= CAP, `${name}: ${json.length} chars`);
  return JSON.parse(json);
}

async function allLines(r) {
  let lines = [...r.lines];
  for (let p = 2; p <= (r.parts || 1); p++) lines = lines.concat((await call("more", p)).lines);
  return lines;
}

const nonEmpty = (s) => typeof s === "string" && s.trim().length > 0;
const isoDay = /^\d{4}-\d{2}-\d{2}$/;
const isoMonth = /^\d{4}-\d{2}$/;
const dayOrEmpty = (s) => s === "" || isoDay.test(s);
const monthOrEmpty = (s) => s === "" || isoMonth.test(s);

before(async () => {
  assert.equal(createHash("sha256").update(readFileSync(join(HERE, "dist", "index.js"))).digest("hex"), ENTRY.sha256, "dist matches the manifest hash");
  for (const m of MODULES) assert.equal(createHash("sha256").update(MOD[m]).digest("hex"), ENTRY.modules[m].sha256, m + " matches the manifest hash");
  browser = await launch();
  context = await browser.newContext();
  page = await context.newPage();
  page.on("request", (r) => {
    if (r.resourceType() === "fetch" || r.resourceType() === "xhr") requests.push({ url: r.url(), method: r.method(), headers: r.headers() });
  });
  await page.goto(HOST + "/company/00519500", { waitUntil: "load", timeout: 30000 });
});

after(async () => {
  if (browser) await browser.close();
});

// The tests below share the one tab and run in order.
const helperRequests = () => requests.filter((r) => r.url.startsWith(HOST + "/") && !/\/(javascripts|stylesheets|images)\//.test(r.url));

test("install once with the install snippet, core then modules: results and __meta match the manifest", async () => {
  const core = await page.evaluate(installSnippet("core", DIST));
  assert.deepEqual(core, { ok: true, unit: "core", stored: true, result: { ok: true, domain: DOMAIN, version: ENTRY.version, reads: ENTRY.coreReads, writes: [] } });
  for (const m of MODULES) {
    const r = await page.evaluate(installSnippet(m, MOD[m]));
    assert.deepEqual(r, { ok: true, unit: m, stored: true, result: { ok: true, module: m, added: ENTRY.modules[m].reads } }, m);
  }
  const meta = await page.evaluate((d) => {
    const h = window.__agentHelpers[d];
    return { keys: Object.keys(h).sort(), write: "write" in h, help: h.__meta.help() };
  }, DOMAIN);
  assert.deepEqual(meta.keys, ["__meta", ...ENTRY.reads].sort());
  assert.equal(meta.write, false);
  for (const r of ENTRY.reads) assert.ok(meta.help.includes(r), `help() documents ${r}`);
  requests.length = 0; // count only what the helper requests from here on
});

test("getCompany reads the tab; another company by number", async () => {
  const c = await call("getCompany");
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.equal(c.number, "00519500");
  assert.ok(nonEmpty(c.name) && nonEmpty(c.status) && nonEmpty(c.type) && nonEmpty(c.address));
  assert.match(c.incorporated, isoDay);
  assert.ok(c.sic.length >= 1 && c.sic.every((s) => /^\d{5} - /.test(s)));
  for (const v of Object.values(c.accounts)) assert.match(v, isoDay);
  for (const v of Object.values(c.confirmation)) assert.match(v, isoDay);
  assert.equal(helperRequests().length, 0, "the page in the tab is read, not fetched");
  const plc = await call("getCompany", "445790");
  assert.deepEqual([plc.ok, plc.number], [true, "00445790"]);
  assert.ok(plc.name.length > 3 && plc.status.length > 0);
});

test("listControllers: a corporate controller with a registration number", async () => {
  const r = await call("listControllers");
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(nonEmpty(r.counts));
  assert.ok(r.lines.length >= 1);
  const rows = r.lines.map((l) => l.split("|"));
  assert.ok(rows.every((x) => x.length === 7 && ["person", "company", "other"].includes(x[1]) && ["A", "C"].includes(x[2]) && dayOrEmpty(x[3]) && dayOrEmpty(x[4])));
  const corp = rows.find((x) => x[1] === "company" && x[2] === "A");
  assert.ok(corp, "an active corporate controller");
  assert.match(corp[5], /^[A-Z0-9]{8}$/);
  assert.match(corp[6], /shares|votes|appoint|influence/);
  assert.ok(!r.lines.join("").includes("\u2013"), "dashes normalised");
});

test("listOfficers: activeOnly on one page; a second page for a large company", async () => {
  const act = await call("listOfficers", { activeOnly: true });
  assert.equal(act.ok, true, JSON.stringify(act));
  assert.match(act.counts, /^\d+ officers \/ \d+ resignations$/);
  const rows = act.lines.map((l) => l.split("|"));
  assert.ok(rows.length >= 1 && rows.every((x) => x.length === 7 && x[3] === "A" && x[5] === "" && isoDay.test(x[4]) && monthOrEmpty(x[6])));
  const big = await call("listOfficers", "00000006", { maxPages: 2 });
  const lines = await allLines(big);
  assert.ok(lines.length > 35, `officers across two pages: ${lines.length}`);
  assert.ok(big.parts > 1, "a long list is paged");
  // One officer id can hold two roles (director and secretary), so rows,
  // not ids, are unique: page 2 must not repeat page 1.
  assert.equal(new Set(lines).size, lines.length, "no row twice");
  assert.ok(lines.some((l) => l.split("|")[3] === "R"), "resigned officers are listed without activeOnly");
});

test("getOfficerAppointments: summary and rows", async () => {
  const act = await call("listOfficers", { activeOnly: true });
  const id = act.lines.map((l) => l.split("|")).find((x) => x[6])[1];
  const r = await call("getOfficerAppointments", id, { maxPages: 1 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.officerId, id);
  assert.ok(nonEmpty(r.name));
  assert.match(r.dob, isoMonth);
  assert.ok(r.total >= 1);
  const first = r.lines[0].split("|");
  assert.equal(first.length, 6);
  assert.match(first[1], /^[A-Z0-9]{8}$/);
  assert.ok(isoDay.test(first[4]) || first[4] === "");
});

test("listFilings and latestAccounts", async () => {
  const f = await call("listFilings", "00445790", { limit: 5, maxPages: 1 });
  assert.equal(f.ok, true, JSON.stringify(f));
  const rows = (await allLines(f)).map((l) => l.split("|"));
  assert.equal(rows.length, 5);
  assert.ok(rows.every((x) => x.length === 4 && isoDay.test(x[0]) && /^[A-Z0-9]+$/.test(x[1]) && nonEmpty(x[2])));
  assert.ok(rows.some((x) => x[3].startsWith("/company/00445790/filing-history/")));
  const a = await call("latestAccounts", "00445790", { maxPages: 2 });
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.match(a.lastMadeUpTo, isoDay);
  assert.ok(a.filing, "an accounts filing within two pages");
  assert.match(a.filing.type, /^AA/);
  assert.equal(a.filing.madeUpTo, a.lastMadeUpTo, "the newest accounts filing is the last made-up-to date");
});

test("findOfficerRecords: shape, on a corporate officer name", async () => {
  const r = await call("findOfficerRecords", "Tesco Secretaries");
  assert.equal(r.ok, true, JSON.stringify(r));
  const rows = (await allLines(r)).map((l) => l.split("|"));
  assert.ok(rows.length >= 1);
  assert.ok(rows.every((x) => x.length === 5 && /^[\w-]{8,40}$/.test(x[0]) && nonEmpty(x[1]) && monthOrEmpty(x[2]) && /^\d+$/.test(x[3])));
  assert.deepEqual((await call("findOfficerRecords", "Tesco Secretaries", { dob: "1900-01" })).lines, []);
});

test("mapNetwork with a small budget: the controller chain, people, edges, truncation", async () => {
  const t0 = Date.now();
  const r = await call("mapNetwork", { maxPages: 8 });
  const ms = Date.now() - t0;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.pagesFetched, 8);
  assert.equal(r.truncated, true);
  assert.ok(r.notFollowed > 0);
  const lines = await allLines(r);
  const kinds = new Set(lines.map((l) => l[0]));
  for (const k of ["C", "P", "O", "K", "N"]) assert.ok(kinds.has(k), `has ${k} lines`);
  assert.ok(lines.some((l) => /^K\|[A-Z0-9]{8}\|00519500\|/.test(l)), "the start company's corporate controller, by number");
  assert.ok(lines.some((l) => /^N\|budget-exhausted\|/.test(l)));
  assert.ok(lines.filter((l) => l[0] === "O").every((l) => l.split("|").length === 6));
  assert.ok(ms > 7 * 350, "requests are spaced out");
});

test("every helper request stayed on the origin, was a GET without the session, and the total is bounded", () => {
  const rs = helperRequests();
  for (const r of requests) assert.ok(r.url.startsWith(HOST + "/"), `on the origin: ${r.url}`);
  for (const r of rs) {
    assert.equal(r.method, "GET");
    assert.equal(r.headers.cookie, undefined);
  }
  assert.ok(rs.length <= MAX_REQUESTS, `helper requests: ${rs.length}`);
});

test("after navigation the helper is gone; the restore snippet brings back core and modules from storage; a tool works", async () => {
  await page.goto(HOST + "/company/00445790", { waitUntil: "load", timeout: 30000 });
  assert.equal(await page.evaluate(() => typeof window.__agentHelpers), "undefined", "injected globals do not survive navigation");
  const r = await page.evaluate(restoreSnippet(["core", "company", "network"]));
  assert.deepEqual(r, { ok: true, restored: ["core", "company", "network"], missing: [], mismatched: [], failed: [] });
  const c = await call("getCompany");
  assert.deepEqual([c.ok, c.number], [true, "00445790"], "the restored tool reads the new page in the tab");
  const reads = await page.evaluate((d) => window.__agentHelpers[d].__meta.reads, DOMAIN);
  assert.deepEqual(reads, ["more", ...ENTRY.modules.company.reads, ...ENTRY.modules.network.reads], "only the restored modules");
});

test("the same files install nothing on a wrong hostname (R4)", async () => {
  const other = await context.newPage();
  try {
    await other.goto("https://example.com/", { waitUntil: "load", timeout: 30000 });
    assert.deepEqual(await other.evaluate(DIST), { ok: false, reason: "wrong-host" });
    for (const m of MODULES) assert.deepEqual(await other.evaluate(MOD[m]), { ok: false, reason: "wrong-host" }, m);
    assert.equal(await other.evaluate(() => typeof window.__agentHelpers), "undefined");
  } finally {
    await other.close();
  }
});
