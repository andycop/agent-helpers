// Contract test for the en.wikipedia.org helper, run against the LIVE site in
// a real browser (spec section 7). The helper is read-only, so every tool is
// exercised.
//
// The core and then each module are injected the way an agent does it: each
// file is read as text and the source string is evaluated in the page. No
// script tag, no URL.
//
// Load on the site: five page loads per run, one after another, with the
// browser's default user agent: three long-stable articles, then example.com
// and one en.wikipedia.org page outside /wiki/ for the inertness checks.
// Assertions are shapes and loose invariants, never exact article text.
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
const DOMAIN = "en.wikipedia.org";
const WIKI = "https://en.wikipedia.org/wiki/";
const DIST = readFileSync(join(HERE, "dist", "index.js"), "utf8");
const MODULES = ["infobox", "links", "refs-langs"];
const MOD = Object.fromEntries(MODULES.map((m) => [m, readFileSync(join(HERE, "dist", "tools", m + ".js"), "utf8")]));
const ENTRY = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8")).helpers[DOMAIN];

let browser;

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

async function freshPage(url) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(url, { waitUntil: "load", timeout: 30000 });
  return { context, page };
}

// Core, then every module; the core's result, or the first failure.
async function inject(page) {
  const core = await page.evaluate(DIST);
  for (const m of MODULES) {
    const r = await page.evaluate(MOD[m]);
    if (!r.ok && core.ok) return r;
  }
  return core;
}

function caller(page) {
  return (name, ...args) => page.evaluate(({ d, name, args }) => window.__agentHelpers[d][name](...args), { d: DOMAIN, name, args });
}

before(async () => {
  assert.equal(createHash("sha256").update(readFileSync(join(HERE, "dist", "index.js"))).digest("hex"), ENTRY.sha256, "dist matches the manifest hash");
  for (const m of MODULES) assert.equal(createHash("sha256").update(MOD[m]).digest("hex"), ENTRY.modules[m].sha256, m + " matches the manifest hash");
  browser = await launch();
});

after(async () => {
  if (browser) await browser.close();
});

const nonEmpty = (s) => typeof s === "string" && s.trim().length > 0;
const noMarkers = (s) => !/\[\d+\]|\[edit\]/.test(s);

test("Ada Lovelace: install, __meta, and every read on a long article with an infobox", async () => {
  const { context, page } = await freshPage(WIKI + "Ada_Lovelace");
  try {
    assert.deepEqual(await page.evaluate(DIST), { ok: true, domain: DOMAIN, version: ENTRY.version, reads: ENTRY.coreReads, writes: [] });
    for (const m of MODULES) assert.deepEqual(await page.evaluate(MOD[m]), { ok: true, module: m, added: ENTRY.modules[m].reads }, m);
    const meta = await page.evaluate((d) => {
      const h = window.__agentHelpers[d];
      return { keys: Object.keys(h).sort(), write: "write" in h, help: h.__meta.help(), version: h.__meta.version };
    }, DOMAIN);
    assert.deepEqual(meta.keys, ["__meta", ...ENTRY.reads].sort());
    assert.equal(meta.write, false);
    assert.equal(meta.version, ENTRY.version);
    for (const r of ENTRY.reads) assert.ok(meta.help.includes(r), `help() documents ${r}`);

    const call = caller(page);

    const p = await call("getPage");
    assert.equal(p.ok, true, JSON.stringify(p));
    assert.equal(p.title, "Ada Lovelace");
    assert.equal(p.pageName, "Ada_Lovelace");
    assert.deepEqual(p.namespace, { id: 0, name: "" });
    assert.ok(Number.isInteger(p.articleId) && p.articleId > 0);
    assert.ok(Number.isInteger(p.revisionId) && p.revisionId > 0);
    assert.equal(p.language, "en");
    assert.equal(p.url, WIKI + "Ada_Lovelace");
    assert.ok(nonEmpty(p.shortDescription));
    assert.match(p.lastModified, /last edited/i);
    assert.deepEqual([p.kind, p.isArticle, p.isRedirect, p.isDisambiguation, p.isMissing], ["article", true, false, false, false]);
    assert.equal(p.redirectedFrom, null);
    assert.ok(p.categories.length > 5 && p.categories.every(nonEmpty));
    assert.ok(p.categories.includes("1815 births"));
    assert.ok(Array.isArray(p.hiddenCategories) && p.hiddenCategories.every((c) => p.categories.includes(c)));

    const s = await call("getSummary");
    assert.equal(s.ok, true);
    assert.equal(s.title, "Ada Lovelace");
    assert.ok(s.paragraphs.length >= 2, "lead has paragraphs");
    assert.ok(s.paragraphs.every((x) => nonEmpty(x) && noMarkers(x)));
    assert.match(s.paragraphs[0], /Lovelace/);
    assert.ok(s.totalChars > 500);

    const ls = await call("listSections");
    assert.equal(ls.ok, true);
    assert.ok(ls.sections.length > 8, `sections: ${ls.sections.length}`);
    assert.deepEqual(ls.sections.map((x) => x.index), ls.sections.map((_, i) => i + 1));
    assert.ok(ls.sections.every((x) => nonEmpty(x.id) && nonEmpty(x.title) && x.level >= 2 && x.level <= 6 && noMarkers(x.title)));
    assert.equal(new Set(ls.sections.map((x) => x.id)).size, ls.sections.length, "ids are unique");
    assert.equal(ls.sections[0].level, 2);

    const first = ls.sections[0];
    const sec = await call("getSection", first.id);
    assert.equal(sec.ok, true);
    assert.deepEqual([sec.index, sec.id, sec.title], [1, first.id, first.title]);
    assert.ok(sec.totalChars > 200 && nonEmpty(sec.text) && noMarkers(sec.text));
    assert.deepEqual(await call("getSection", first.title), sec, "by title equals by id");
    const short = await call("getSection", 1, { maxChars: 300, includeSubsections: false });
    assert.ok(short.text.length <= 300);
    assert.equal(typeof short.truncated, "boolean");
    assert.deepEqual(short.subsections, []);
    assert.equal((await call("getSection", "There is no section with this title")).reason, "no-such-section");

    const ib = await call("getInfobox");
    assert.equal(ib.ok, true);
    assert.equal(ib.found, true);
    assert.ok(ib.rows.length >= 3);
    assert.ok(ib.rows.every((r) => nonEmpty(r.label) && nonEmpty(r.value)));
    assert.ok(ib.rows.some((r) => r.label === "Born"), "has a Born row");

    const links = await call("listLinks", { limit: 50 });
    assert.equal(links.ok, true);
    assert.equal(links.links.length, 50);
    assert.ok(links.total > 100 && links.truncated === true);
    assert.ok(links.links.every((l) => nonEmpty(l.title) && l.href.startsWith(WIKI) && !/^(File|Category|Help|Special|Template|Wikipedia|Portal):/.test(l.title)));
    assert.equal(new Set(links.links.map((l) => l.title)).size, 50, "deduplicated");
    const secLinks = await call("listLinks", { section: first.id });
    assert.ok(secLinks.ok && secLinks.total > 0 && secLinks.total < links.total);

    const refs = await call("listReferences", { limit: 500 });
    assert.equal(refs.ok, true);
    assert.ok(refs.total > 50, `references: ${refs.total}`);
    assert.ok(refs.references.every((r) => nonEmpty(r.label) && typeof r.group === "string" && nonEmpty(r.id) && nonEmpty(r.text) && Array.isArray(r.urls)));
    assert.ok(refs.references.some((r) => r.urls.length && r.urls.every((u) => /^https?:\/\//.test(u))), "some references carry URLs");

    const langs = await call("listLanguages");
    assert.equal(langs.ok, true);
    assert.ok(langs.total > 50, `languages: ${langs.total}`);
    const fr = await call("listLanguages", { lang: "fr" });
    assert.equal(fr.languages.length, 1);
    assert.match(fr.languages[0].href, /^https:\/\/fr\.wikipedia\.org\/wiki\//);
    assert.ok(nonEmpty(fr.languages[0].title) && nonEmpty(fr.languages[0].name));

    // Idempotent reads, and re-injecting replaces cleanly.
    assert.deepEqual(await call("getSummary"), s);
    assert.equal((await inject(page)).ok, true);
    assert.deepEqual(await page.evaluate(() => Object.keys(window.__agentHelpers)), [DOMAIN]);
    assert.deepEqual(await call("listSections"), ls);
  } finally {
    await context.close();
  }
});

test("Philosophy: an article with no infobox", async () => {
  const { context, page } = await freshPage(WIKI + "Philosophy");
  try {
    assert.equal((await inject(page)).ok, true);
    const call = caller(page);
    const p = await call("getPage");
    assert.deepEqual([p.ok, p.kind, p.title], [true, "article", "Philosophy"]);
    assert.deepEqual(await call("getInfobox"), { ok: true, found: false, rows: [] });
    const s = await call("getSummary");
    assert.ok(s.paragraphs.length >= 2 && s.paragraphs.every(noMarkers));
    const ls = await call("listSections");
    assert.ok(ls.sections.length > 5);
    const second = await call("getSection", ls.sections[1].id, { maxChars: 2000 });
    assert.equal(second.ok, true);
    assert.ok(nonEmpty(second.text) && second.text.length <= 2000);
  } finally {
    await context.close();
  }
});

test("Mercury: a disambiguation page", async () => {
  const { context, page } = await freshPage(WIKI + "Mercury");
  try {
    assert.equal((await inject(page)).ok, true);
    const call = caller(page);
    const p = await call("getPage");
    assert.deepEqual([p.ok, p.kind, p.isDisambiguation, p.isMissing], [true, "disambiguation", true, false]);
    const s = await call("getSummary");
    assert.ok(s.paragraphs.length >= 1 && s.paragraphs.every(nonEmpty));
    const links = await call("listLinks");
    assert.ok(links.total > 20, `links: ${links.total}`);
    assert.ok((await call("listSections")).sections.length > 3);
  } finally {
    await context.close();
  }
});

test("the same dist installs nothing on a wrong hostname (R4)", async () => {
  const { context, page } = await freshPage("https://example.com/");
  try {
    assert.deepEqual(await inject(page), { ok: false, reason: "wrong-host" });
    for (const m of MODULES) assert.deepEqual(await page.evaluate(MOD[m]), { ok: false, reason: "wrong-host" }, m);
    assert.equal(await page.evaluate(() => typeof window.__agentHelpers), "undefined");
  } finally {
    await context.close();
  }
});

test("the same dist installs nothing on en.wikipedia.org outside /wiki/", async () => {
  const { context, page } = await freshPage("https://en.wikipedia.org/w/index.php?title=Special:Version");
  try {
    assert.deepEqual(await inject(page), { ok: false, reason: "wrong-host" });
    for (const m of MODULES) assert.deepEqual(await page.evaluate(MOD[m]), { ok: false, reason: "wrong-host" }, m);
    assert.equal(await page.evaluate(() => typeof window.__agentHelpers), "undefined");
  } finally {
    await context.close();
  }
});
