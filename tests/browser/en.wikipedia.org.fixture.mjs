// The built en.wikipedia.org core and modules against hand-written fixture pages, offline,
// in headless Chromium. Exercises the real extraction logic on a real DOM:
// both heading markups, mw.config and its DOM fallbacks, infobox, references,
// navbox, hatnote, short description, disambiguation and missing pages.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, dists, installAll, launch, openOffline, page } from "./_browser.mjs";

const DOMAIN = "en.wikipedia.org";
const FILES = dists(DOMAIN);
const DIST = FILES.core;
// Core then every module, as an agent that wants every tool installs them.
const inject = async (p) => {
  const all = await installAll(p, FILES);
  return all.every((r) => r.ok) ? all[0] : all.find((r) => !r.ok);
};
const ENTRY = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8")).helpers[DOMAIN];
const WIKI = "https://en.wikipedia.org/wiki/";

let browser;
before(async () => { browser = await launch(); });
after(async () => { if (browser) await browser.close(); });

async function open(path, html, extraRoutes = {}) {
  const url = WIKI + path;
  return openOffline(browser, url, { [url]: html, ...extraRoutes });
}

function caller(p) {
  return (name, ...args) => p.evaluate(({ d, name, args }) => window.__agentHelpers[d][name](...args), { d: DOMAIN, name, args });
}

test("installs on a /wiki/ page, read-only, and __meta matches the manifest", async () => {
  const { context, page: p } = await open("Synthetic_Article", page("modern.html"));
  try {
    const res = await p.evaluate(DIST);
    assert.deepEqual(res, { ok: true, domain: DOMAIN, version: ENTRY.version, reads: ENTRY.coreReads, writes: [] });
    for (const [name, text] of Object.entries(FILES.modules)) {
      assert.deepEqual(await p.evaluate(text), { ok: true, module: name, added: ENTRY.modules[name].reads });
    }
    const shape = await p.evaluate((d) => {
      const h = window.__agentHelpers[d];
      return { keys: Object.keys(h).sort(), hasWrite: "write" in h, help: h.__meta.help() };
    }, DOMAIN);
    assert.deepEqual(shape.keys, ["__meta", ...ENTRY.reads].sort());
    assert.equal(shape.hasWrite, false);
    for (const r of ENTRY.reads) assert.ok(shape.help.includes(r), `help documents ${r}`);
  } finally {
    await context.close();
  }
});

test("modern markup with mw.config: every read", async () => {
  const { context, page: p, blocked } = await open("Synthetic_Article", page("modern.html"));
  try {
    assert.equal((await inject(p)).ok, true);
    const blockedBefore = blocked.length;
    const call = caller(p);

    assert.deepEqual(await call("getPage"), {
      ok: true,
      title: "Synthetic Article",
      pageName: "Synthetic_Article",
      namespace: { id: 0, name: "" },
      articleId: 4242,
      revisionId: 123456,
      language: "en",
      url: "https://en.wikipedia.org/wiki/Synthetic_Article",
      shortDescription: "Fictional test subject (1900-1950)",
      lastModified: "This page was last edited on 1 December 2026, at 10:00 (UTC).",
      kind: "article",
      isArticle: true,
      isRedirect: false,
      isDisambiguation: false,
      isMissing: false,
      redirectedFrom: "Synthetic Subject",
      categories: ["Test subjects", "1900 births", "Articles with short description"],
      hiddenCategories: ["Articles with short description"]
    });

    const leadParas = [
      "Synthetic Article (1 January 1900 - 2 February 1950) is a fictional subject used to test the helper. It links to Mathematics, to a file, to a category and to a red link.[citation needed]",
      "Its formula is x^{2} and it has a self link."
    ];
    assert.deepEqual(await call("getSummary"), {
      ok: true,
      title: "Synthetic Article",
      paragraphs: leadParas,
      truncated: false,
      totalChars: leadParas.join("\n\n").length
    });
    const short = await call("getSummary", { maxChars: 80 });
    assert.equal(short.truncated, true);
    assert.equal(short.paragraphs.length, 1);
    assert.ok(short.paragraphs[0].length <= 80);
    assert.ok(short.paragraphs[0].startsWith("Synthetic Article (1 January 1900"));

    assert.deepEqual(await call("listSections"), {
      ok: true,
      sections: [
        { index: 1, level: 2, id: "Early_life", title: "Early life" },
        { index: 2, level: 3, id: "Childhood", title: "Childhood" },
        { index: 3, level: 3, id: "Education", title: "Education" },
        { index: 4, level: 2, id: "Later_life_and_death", title: "Later life and death" },
        { index: 5, level: 2, id: "Notes", title: "Notes" },
        { index: 6, level: 2, id: "References", title: "References" }
      ]
    });

    const early = await call("getSection", "Early life");
    assert.equal(early.ok, true);
    assert.deepEqual({ index: early.index, level: early.level, id: early.id, title: early.title }, { index: 1, level: 2, id: "Early_life", title: "Early life" });
    assert.deepEqual(early.subsections.map((s) => s.id), ["Childhood", "Education"]);
    assert.equal(
      early.text,
      [
        "Early paragraph about Exampletown.",
        "Childhood",
        "Childhood paragraph with a toy.",
        "- First item",
        "- Second item\n- Nested item",
        "Education",
        "Year | School",
        "1910 | Example School",
        "Hidden text check."
      ].join("\n\n")
    );
    assert.equal(early.truncated, false);
    assert.equal(early.totalChars, early.text.length);
    for (const junk of ["[2]", "[a]", "edit", "Figure caption", "HIDDEN-SPAN-TEXT", "NAVBOX-TEXT"]) assert.ok(!early.text.includes(junk), junk);

    const noSubs = await call("getSection", "Early_life", { includeSubsections: false });
    assert.equal(noSubs.text, "Early paragraph about Exampletown.");
    assert.deepEqual(noSubs.subsections, []);
    assert.equal((await call("getSection", 2)).text, "Childhood paragraph with a toy.\n\n- First item\n\n- Second item\n- Nested item");
    assert.equal((await call("getSection", "#Education")).id, "Education");
    assert.equal((await call("getSection", "LATER LIFE AND DEATH")).id, "Later_life_and_death");
    assert.equal((await call("getSection", "Later life and death")).text, "Later paragraph that mentions Mathematics again and an outside page.");
    const lead = await call("getSection", 0);
    assert.equal(lead.index, 0);
    assert.equal(lead.title, "Synthetic Article");
    assert.ok(lead.text.startsWith("Synthetic Article (1 January"));
    const cut = await call("getSection", "Early life", { maxChars: 60 });
    assert.equal(cut.truncated, true);
    assert.ok(cut.text.length <= 60);
    assert.equal(cut.totalChars, early.totalChars);
    assert.equal((await call("getSection", "References")).text, "", "reference lists are left to listReferences");
    assert.deepEqual(await call("getSection", "No such heading"), { ok: false, reason: "no-such-section", error: "no section \"No such heading\"; listSections() gives the ids and titles" });
    assert.equal((await call("getSection", 99)).reason, "no-such-section");
    assert.equal((await call("getSection", "")).reason, "bad-input");
    assert.equal((await call("getSection")).reason, "bad-input");

    assert.deepEqual(await call("getInfobox"), {
      ok: true,
      found: true,
      title: "Synthetic Article",
      rows: [
        { label: "Born", value: "Jane Example\n1 January 1900\nExampletown" },
        { label: "Known for", value: "Testing, fixtures" },
        { label: "Children", value: "- Alpha\n- Beta" }
      ]
    });

    const all = await call("listLinks");
    assert.deepEqual(all, {
      ok: true,
      links: [
        { title: "Synthetic (disambiguation)", href: WIKI + "Synthetic_(disambiguation)" },
        { title: "Exampletown", href: WIKI + "Exampletown" },
        { title: "Software testing", href: WIKI + "Software_testing" },
        { title: "Fictional character", href: WIKI + "Fictional_character" },
        { title: "Mathematics", href: WIKI + "Mathematics" },
        { title: "Toy", href: WIKI + "Toy" },
        { title: "Example School", href: WIKI + "Example_School" }
      ],
      total: 7,
      truncated: false
    });
    assert.deepEqual(await call("listLinks", { limit: 2 }), { ok: true, links: all.links.slice(0, 2), total: 7, truncated: true });
    assert.deepEqual((await call("listLinks", { section: "Early life" })).links.map((l) => l.title), ["Exampletown", "Toy", "Example School"]);
    assert.deepEqual((await call("listLinks", { section: 1, includeSubsections: false })).links.map((l) => l.title), ["Exampletown"]);
    assert.deepEqual((await call("listLinks", { section: 0 })).links.map((l) => l.title), ["Synthetic (disambiguation)", "Exampletown", "Software testing", "Fictional character", "Mathematics"]);
    assert.equal((await call("listLinks", { section: "Nowhere" })).reason, "no-such-section");
    assert.equal((await call("listLinks", { section: "" })).reason, "bad-input");

    assert.deepEqual(await call("listReferences"), {
      ok: true,
      references: [
        { label: "a", group: "lower-alpha", id: "cite_note-a", text: "A note about the subject.", urls: [] },
        { label: "1", group: "", id: "cite_note-1", text: "\"Source one\". Example Org. 2001.", urls: ["https://example.org/source-one"] },
        { label: "2", group: "", id: "cite_note-2", text: "Book, p. 7. See two and https://example.org/two.", urls: ["https://example.org/two"] }
      ],
      total: 3,
      truncated: false
    });
    const oneRef = await call("listReferences", { limit: 1 });
    assert.deepEqual([oneRef.references.length, oneRef.total, oneRef.truncated], [1, 3, true]);

    assert.deepEqual(await call("listLanguages"), {
      ok: true,
      languages: [
        { lang: "de", name: "German", title: "Synthetischer Artikel", href: "https://de.wikipedia.org/wiki/Synthetischer_Artikel" },
        { lang: "fr", name: "French", title: "Article synthétique", href: "https://fr.wikipedia.org/wiki/Article_synth%C3%A9tique" }
      ],
      total: 2,
      truncated: false
    });
    assert.deepEqual((await call("listLanguages", { lang: "fr" })).languages.map((l) => l.lang), ["fr"]);
    assert.deepEqual((await call("listLanguages", { lang: ["de", "xx"] })).languages.map((l) => l.lang), ["de"]);

    // Reads are idempotent and the page is left untouched.
    assert.deepEqual(await call("getSection", "Early life"), early);
    assert.equal(await p.evaluate(() => document.querySelectorAll("sup.reference").length), 3, "citation markers still in the page");
    assert.equal(blocked.length, blockedBefore, "the helper made no requests");
  } finally {
    await context.close();
  }
});

test("legacy markup without mw: DOM fallbacks and span.mw-headline headings", async () => {
  const { context, page: p } = await open("Legacy_Page", page("legacy.html"));
  try {
    assert.equal((await inject(p)).ok, true);
    const call = caller(p);
    assert.deepEqual(await call("getPage"), {
      ok: true,
      title: "Legacy Page",
      pageName: "Legacy_Page",
      namespace: { id: 0, name: "" },
      articleId: null,
      revisionId: 987654,
      language: "en-GB",
      url: "https://en.wikipedia.org/wiki/Legacy_Page",
      shortDescription: "Legacy markup fixture",
      lastModified: "This page was last edited on 2 January 2020, at 08:00.",
      kind: "article",
      isArticle: true,
      isRedirect: false,
      isDisambiguation: false,
      isMissing: false,
      redirectedFrom: "Old Legacy",
      categories: ["Legacy fixtures"],
      hiddenCategories: []
    });
    assert.deepEqual((await call("getSummary")).paragraphs, ["The legacy page uses the old parser markup. See markup, a template, help and an external site."]);
    assert.deepEqual((await call("listSections")).sections, [
      { index: 1, level: 2, id: "History", title: "History" },
      { index: 2, level: 3, id: "Origins", title: "Origins" },
      { index: 3, level: 2, id: "Notes", title: "Notes" },
      { index: 4, level: 2, id: "References", title: "References" }
    ]);
    const hist = await call("getSection", "history");
    assert.equal(hist.text, "History paragraph one.\n\nOrigins\n\nOrigins paragraph with an origin story.");
    assert.deepEqual(await call("getInfobox"), {
      ok: true,
      found: true,
      title: "Legacy Page",
      rows: [{ label: "Type", value: "Fixture" }, { label: "Status", value: "Old markup" }]
    });
    assert.deepEqual((await call("listLinks")).links.map((l) => l.title), ["Markup", "Origin story"]);
    assert.deepEqual((await call("listReferences")).references, [
      { label: "a", group: "", id: "cite_note-a", text: "Legacy note.", urls: [] },
      { label: "1", group: "", id: "cite_note-1", text: "Legacy source, online.", urls: ["https://example.org/legacy"] }
    ]);
    assert.deepEqual(await call("listLanguages"), { ok: true, languages: [], total: 0, truncated: false });
  } finally {
    await context.close();
  }
});

test("disambiguation page", async () => {
  const { context, page: p } = await open("Synthetic", page("disambiguation.html"));
  try {
    assert.equal((await inject(p)).ok, true);
    const call = caller(p);
    const pg = await call("getPage");
    assert.equal(pg.kind, "disambiguation");
    assert.equal(pg.isDisambiguation, true);
    assert.equal(pg.isArticle, true);
    assert.deepEqual((await call("getSummary")).paragraphs, ["Synthetic may refer to:", "- Synthetic Article, a test subject", "- Synthetic chemistry"]);
    assert.deepEqual(await call("getInfobox"), { ok: true, found: false, rows: [] });
    assert.equal((await call("getSection", "See also")).text, "- Artificial", "the disambiguation box is left out");
    assert.deepEqual((await call("listLinks", { section: "See also" })).links.map((l) => l.title), ["Artificial"]);
  } finally {
    await context.close();
  }
});

test("missing page: getPage describes it, content reads refuse with missing-page", async () => {
  const { context, page: p } = await open("No_Such_Page", page("missing.html"));
  try {
    assert.equal((await inject(p)).ok, true);
    const call = caller(p);
    const pg = await call("getPage");
    assert.deepEqual(
      { kind: pg.kind, isMissing: pg.isMissing, isArticle: pg.isArticle, articleId: pg.articleId, title: pg.title, categories: pg.categories },
      { kind: "missing", isMissing: true, isArticle: false, articleId: 0, title: "No Such Page", categories: [] }
    );
    for (const name of ["getSummary", "listSections", "getInfobox", "listLinks", "listReferences"]) {
      assert.deepEqual(await call(name), { ok: false, reason: "missing-page", error: "this title has no article; getPage() describes it" }, name);
    }
  } finally {
    await context.close();
  }
});

test("inert on another host and outside /wiki/, and refuses after the tab leaves /wiki/", async () => {
  const other = await openOffline(browser, "https://example.com/", { "https://example.com/": "<!DOCTYPE html><title>x</title><p>x</p>" });
  try {
    assert.deepEqual(await other.page.evaluate(DIST), { ok: false, reason: "wrong-host" });
    for (const text of Object.values(FILES.modules)) assert.deepEqual(await other.page.evaluate(text), { ok: false, reason: "wrong-host" });
    assert.equal(await other.page.evaluate(() => typeof window.__agentHelpers), "undefined");
  } finally {
    await other.context.close();
  }
  const versionUrl = "https://en.wikipedia.org/w/index.php?title=Special:Version";
  const w = await openOffline(browser, versionUrl, { [versionUrl]: "<!DOCTYPE html><title>Version</title><div id=\"mw-content-text\"></div>" });
  try {
    assert.deepEqual(await w.page.evaluate(DIST), { ok: false, reason: "wrong-host" });
    for (const text of Object.values(FILES.modules)) assert.deepEqual(await w.page.evaluate(text), { ok: false, reason: "wrong-host" });
    assert.equal(await w.page.evaluate(() => typeof window.__agentHelpers), "undefined");
  } finally {
    await w.context.close();
  }
  const { context, page: p } = await open("Synthetic_Article", page("modern.html"));
  try {
    assert.equal((await inject(p)).ok, true);
    await p.evaluate(() => history.pushState(null, "", "/w/index.php?title=Synthetic_Article&action=history"));
    assert.deepEqual(await caller(p)("getPage"), { ok: false, reason: "wrong-host" });
  } finally {
    await context.close();
  }
});

test("re-injecting replaces cleanly", async () => {
  const { context, page: p } = await open("Synthetic_Article", page("modern.html"));
  try {
    assert.equal((await inject(p)).ok, true);
    const first = await caller(p)("listSections");
    assert.equal((await inject(p)).ok, true);
    assert.deepEqual(await p.evaluate(() => Object.keys(window.__agentHelpers)), [DOMAIN]);
    assert.deepEqual(await caller(p)("listSections"), first);
  } finally {
    await context.close();
  }
});
