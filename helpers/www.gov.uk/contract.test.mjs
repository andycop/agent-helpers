// Contract test for the www.gov.uk helper, run against the LIVE site in a
// real browser. The helper is read-only, so every tool is exercised.
//
// The helper is injected the way an agent does it: the file is read as
// text and the source string is evaluated in the page.
//
// Load on the site: one page load on www.gov.uk (a long-lived HMRC guide,
// whose path the tab-default tools read), then five Content API requests
// by the helper itself (the tab's item, VAT Notice 700, a manual section,
// one part of a mainstream guide, which the API answers with a 303 to the
// guide, and a withdrawn publication), one after another, with the
// browser's default user agent; plus one page load of example.com for the
// inertness check. Assertions are shapes and loose invariants, never exact
// page text.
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
const DOMAIN = "www.gov.uk";
const CORE = readFileSync(join(HERE, "dist", "index.js"), "utf8");
const ENTRY = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8")).helpers[DOMAIN];
const CAP = 950;
const ROW = /^[^|]*(\|[^|]*)+$/;
const ISO = /^\d{4}-\d\d-\d\d$/;

const TAB = "/guidance/how-to-use-your-duty-deferment-account";
const BIG = "/guidance/vat-guide-notice-700";
const MANUAL = "/guidance/insolvency-practitioner-s-handbook/1-overview";
const PART = "/limited-company-formation/register-your-company";
const WITHDRAWN = "/government/publications/covid-19-stay-at-home-guidance";

let browser;
let context;
let page;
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

// What the agent sees: the JSON of the result, at most CAP characters.
async function call(name, ...args) {
  const json = await page.evaluate(async ({ d, name, args }) => JSON.stringify(await window.__agentHelpers[d][name](...args)), { d: DOMAIN, name, args });
  assert.ok(json.length <= CAP, `${name} result is ${json.length} chars`);
  assert.ok(!RegExp("[" + String.fromCharCode(8211, 8212) + "]").test(json), `${name}: dashes normalised`);
  return JSON.parse(json);
}

async function all(r) {
  let lines = [...r.lines];
  for (let p = 2; p <= (r.parts || 1); p++) lines = lines.concat((await call("more", p)).lines);
  return lines;
}

before(async () => {
  assert.equal(createHash("sha256").update(CORE).digest("hex"), ENTRY.sha256, "core matches the manifest hash");
  browser = await launch();
  context = await browser.newContext();
  page = await context.newPage();
  await page.goto("https://www.gov.uk" + TAB, { waitUntil: "load", timeout: 30000 });
  const r = await page.evaluate(CORE);
  assert.equal(r.ok, true, JSON.stringify(r));
  page.on("request", (q) => q.resourceType() == "fetch" && requests.push(q.url()));
});

after(async () => {
  if (browser) await browser.close();
});

test("the tab: getPage describes a dated HMRC guide, from the Content API", async () => {
  const p = await call("getPage");
  assert.equal(p.ok, true);
  assert.equal(p.path, TAB);
  assert.equal(p.type, "detailed_guide");
  assert.match(p.from, /HM Revenue/);
  assert.match(p.published, ISO);
  assert.match(p.updated, ISO);
  assert.ok(p.updated >= p.published);
  assert.ok(p.changes >= 1 && typeof p.lastChange === "string" && p.lastChange.length > 0);
  assert.ok(p.title.length > 5 && p.description.length > 5);
  assert.deepEqual(requests, ["https://www.gov.uk/api/content" + TAB], "one request, to the Content API");
});

test("the tab: sections, a section's text, related links and updates, from the same cached item", async () => {
  const s = await call("listSections");
  assert.ok(s.lines.length >= 3, "several top-level sections");
  for (const l of s.lines) assert.match(l, /^\d+\|2\|[^|]+\|\d+$/);
  const n = Number(s.lines[1].split("|")[0]);
  const g = await call("getSection", n);
  assert.equal(g.ok, true);
  assert.equal(g.index, n);
  assert.ok((await all(g)).length >= 1, "the section has text");
  const byTitle = await call("getSection", g.title);
  assert.equal(byTitle.index, n, "a title finds the same section");
  const rel = await call("listRelated");
  assert.ok(rel.lines.length >= 1);
  for (const l of rel.lines) assert.match(l, ROW);
  const up = await call("listUpdates");
  assert.ok(up.lines.length >= 1);
  assert.match(up.lines[0].split("|")[0], ISO);
  const dates = up.lines.map((l) => l.split("|")[0]);
  assert.deepEqual(dates, [...dates].sort().reverse(), "newest first");
  assert.equal(requests.length, 1, "still one request");
});

test("by path, a large guide: top-level sections are paged; a long section pages through more(n); collections are related", async () => {
  const p = await call("getPage", BIG);
  assert.equal(p.ok, true);
  assert.equal(p.path, BIG);
  const s = await call("listSections", BIG);
  assert.ok(s.total > 100, `total ${s.total}`);
  const top = await all(s);
  assert.ok(top.length >= 20, `top-level ${top.length}`);
  const inv = top.find((l) => /\|\d+\. VAT invoices\|/i.test(l) || /\|VAT invoices\|/i.test(l));
  assert.ok(inv, "a top-level section about VAT invoices");
  const g = await call("getSection", Number(inv.split("|")[0]), { path: BIG });
  assert.ok(g.parts >= 2, `parts ${g.parts}`);
  const lines = await all(g);
  assert.ok(lines.some((l) => l.startsWith("## ")), "subsections are marked");
  assert.ok(lines.every((l) => l.length <= 600));
  const rel = await call("listRelated", BIG);
  assert.ok(rel.lines.some((l) => l.startsWith("document_collections|")), "collections are listed");
});

test("by path, a manual section: its manual, sections with text", async () => {
  const p = await call("getPage", MANUAL);
  assert.equal(p.type, "manual_section");
  assert.ok(p.partOf && p.partOf.length > 3, "the manual title");
  const s = await call("listSections", MANUAL);
  assert.ok(s.lines.length >= 2);
  for (const l of s.lines) assert.ok(l.split("|")[2].length > 3, l);
  const g = await call("getSection", 1, { path: MANUAL });
  assert.ok(g.lines.length >= 1 && g.chars > 20, "section text");
  assert.ok((await call("listRelated", MANUAL)).lines.some((l) => l.startsWith("manual|")));
});

test("by path, one part of a mainstream guide: the API's 303 is followed on the origin; the part is named; it is part of a step-by-step", async () => {
  const p = await call("getPage", PART);
  assert.equal(p.ok, true, JSON.stringify(p));
  assert.equal(p.path, "/limited-company-formation");
  assert.equal(p.type, "guide");
  assert.ok(p.part && p.part.length > 3, "the part's title");
  const s = await call("listSections", PART);
  assert.ok(s.lines.length >= 3 && s.lines.every((l) => /^\d+\|1\|/.test(l)), "parts are the top level");
  const g = await call("getSection", PART.split("/").pop(), { path: PART });
  assert.equal(g.title, p.part, "a part's slug finds it");
  assert.ok((await call("listRelated", PART)).lines.some((l) => l.startsWith("part_of_step_navs|")), "step-by-step membership");
});

test("by path, a withdrawn publication: withdrawn date and note, attachments", async () => {
  const p = await call("getPage", WITHDRAWN);
  assert.ok(p.withdrawn && ISO.test(p.withdrawn.on) && p.withdrawn.note.length > 10);
  assert.ok(p.attachments >= 1);
  const rel = await all(await call("listRelated", WITHDRAWN));
  assert.ok(rel.some((l) => /^attachment\|.+\|.+\|\w+$/.test(l)), "attachments with their type");
  assert.ok(requests.every((u) => u.startsWith("https://www.gov.uk/api/content/")), "only the Content API was requested");
});

test("inert elsewhere: every file returns wrong-host on example.com and installs nothing", async () => {
  const other = await browser.newContext();
  try {
    const p = await other.newPage();
    await p.goto("https://example.com/", { waitUntil: "load", timeout: 30000 });
    assert.deepEqual(await p.evaluate(CORE), { ok: false, reason: "wrong-host" });
    assert.equal(await p.evaluate(() => typeof window.__agentHelpers), "undefined");
  } finally {
    await other.close();
  }
});
