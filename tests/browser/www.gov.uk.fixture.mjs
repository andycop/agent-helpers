// The built GOV.UK helper against synthetic Content API responses
// (tests/browser/govuk-pages.mjs), offline, in headless Chromium. The
// helper is injected the way an agent does it and reads the item for the
// tab's path, or another path, with same-origin requests to /api/content
// that the router answers from the fixtures. Any other request is aborted
// and recorded. Every result's JSON is checked against the 950 character
// cap and for typographic dashes.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, dists, installAll, launch, openOffline } from "./_browser.mjs";
import { HOST, LONG_PARA, site } from "./govuk-pages.mjs";

const DOMAIN = "www.gov.uk";
const FILES = dists(DOMAIN);
const CAP = 950;
const DASHES = RegExp("[" + String.fromCharCode(8211, 8212) + "]");
const API = HOST + "/api/content";

let browser;
before(async () => { browser = await launch(); });
after(async () => { if (browser) await browser.close(); });

async function open(path, routes = site()) {
  const o = await openOffline(browser, HOST + path, routes);
  for (const r of await installAll(o.page, FILES)) assert.equal(r.ok, true, JSON.stringify(r));
  o.call = async (name, ...args) => {
    const json = await o.page.evaluate(async ({ d, name, args }) => JSON.stringify(await window.__agentHelpers[d][name](...args)), { d: DOMAIN, name, args });
    assert.ok(json.length <= CAP, `${name} result is ${json.length} chars, over ${CAP}`);
    assert.ok(!DASHES.test(json), `${name}: typographic dashes are normalised`);
    return JSON.parse(json);
  };
  o.all = async (r) => {
    let lines = [...r.lines];
    for (let p = 2; p <= (r.parts || 1); p++) {
      const m = await o.call("more", p);
      assert.deepEqual([m.ok, m.part, m.parts], [true, p, r.parts]);
      lines = lines.concat(m.lines);
    }
    return lines;
  };
  // The helper's own requests: everything after the tab's page load.
  o.api = () => o.requests.slice(1).map((r) => r.url);
  return o;
}

test("detailed guide in the tab: what it is and when it was updated, from one API request", async () => {
  const o = await open("/guidance/example-guide");
  try {
    assert.deepEqual(await o.call("getPage"), {
      ok: true, path: "/guidance/example-guide", title: "Example guide", type: "detailed_guide", from: "Department for Examples",
      published: "2019-04-02", updated: "2025-07-24", lastChange: "Renamed a notice - see section 2.", changes: 3, appliesTo: "England",
      description: "How to follow the example rules - a short summary.", attachments: 1
    });
    assert.deepEqual(o.api(), [API + "/guidance/example-guide"]);
    assert.deepEqual(o.blocked, []);
  } finally {
    await o.context.close();
  }
});

test("detailed guide: sections, including a heading inside a call-out div, but not an embedded attachment's title", async () => {
  const o = await open("/guidance/example-guide");
  try {
    assert.deepEqual(await o.call("listSections"), { ok: true, total: 5, lead: true, lines: ["1|2|What you can do|2", "4|2|Long section|0", "5|2|Downloads|0"] });
    assert.deepEqual((await o.call("listSections", { all: true })).lines, ["1|2|What you can do|2", "2|3|Rates|0", "3|3|Exceptions|0", "4|2|Long section|0", "5|2|Downloads|0"]);
  } finally {
    await o.context.close();
  }
});

test("detailed guide: section text by index, id, title or part of it; subsections, lists, tables, details, links", async () => {
  const o = await open("/guidance/example-guide");
  try {
    const want = {
      ok: true, index: 1, title: "What you can do", level: 2, chars: 0,
      lines: ["You can do these things - within limits:", "- the first thing", "- the second thing, see second thing guidance", "- a thing with a list nested one",
        "## Rates", "Band | Rate", "Low | 5%", "High | 20%", "## Exceptions", "Some exceptions apply.", "If you are not sure Ask the example helpline."]
    };
    want.chars = want.lines.join(" ").length;
    for (const key of [1, "what-you-can-do", "#what-you-can-do", "What You Can Do", "you can"]) assert.deepEqual(await o.call("getSection", key), want, String(key));
    assert.deepEqual((await o.call("getSection", 1, { subs: false })).lines, want.lines.slice(0, 4));
    assert.deepEqual((await o.call("getSection", "exceptions")).lines, ["Some exceptions apply.", "If you are not sure Ask the example helpline."]);
    assert.equal((await o.call("getSection", 1, { links: true })).lines[2], "- the second thing, see second thing guidance </guidance/second-thing>");
    assert.deepEqual((await o.call("getSection", 0, { links: true })).lines, ["An introduction before the first heading, with a link to another guide </guidance/other-guide>."], "a relative link reads as a path too");
    assert.deepEqual(await o.call("getSection", 0), { ok: true, index: 0, title: "Example guide", level: 1, chars: 71, lines: ["An introduction before the first heading, with a link to another guide."] });
    assert.deepEqual((await o.call("getSection", "downloads")).lines, ["Download the PDF:", "Example guide (PDF) PDF, 1.2 MB, 30 pages", "An image that must never load, with a handler that must never run:"]);
    assert.deepEqual(await o.call("getSection", 6), { ok: false, reason: "no-such-section" });
    assert.deepEqual(await o.call("getSection", 1.5), { ok: false, reason: "no-such-section" });
    assert.deepEqual(await o.call("getSection", "nothing like this"), { ok: false, reason: "no-such-section" });
    assert.deepEqual(o.api(), [API + "/guidance/example-guide"], "every call used the cached item");
    // The body's HTML is parsed in an inert document: its image never
    // loaded and its handler never ran.
    assert.deepEqual(o.blocked, []);
    assert.equal(await o.page.evaluate(() => window.__ranFromBody), undefined);
  } finally {
    await o.context.close();
  }
});

test("a long section is paged with more(n); a long paragraph is cut into pieces that fit", async () => {
  const o = await open("/guidance/example-guide");
  try {
    const r = await o.call("getSection", "Long section");
    assert.ok(r.parts >= 3, `parts ${r.parts}`);
    const lines = await o.all(r);
    assert.equal(lines.length, 30 + Math.ceil(LONG_PARA.length / 600));
    assert.equal(lines[0], "Paragraph 1 of the long section, which keeps going so the section needs more than one part.");
    assert.ok(lines.every((l) => l.length <= 600));
    assert.equal(lines.slice(30).join(" "), LONG_PARA, "the pieces join back into the paragraph");
    assert.equal(r.chars, lines.join(" ").length);
    // A later call replaces the stored parts.
    await o.call("getPage");
    assert.deepEqual(await o.call("more", 2), { ok: false, reason: "bad-input" });
  } finally {
    await o.context.close();
  }
});

test("detailed guide: related links by API link type, translations, governments and organisations left out; updates newest first", async () => {
  const o = await open("/guidance/example-guide");
  try {
    assert.deepEqual(await o.call("listRelated"), {
      ok: true,
      lines: [
        "part_of_step_navs|Start an example business: step by step|/example-step-by-step",
        "document_collections|Example notices in numerical order|/government/collections/example-notices",
        "document_collections|Example notices A to Z|/government/collections/example-notices-a-z",
        "taxons|Example topic|/money/example-topic",
        "external|Elsewhere|https://www.legislation.gov.uk/example",
        "attachment|Example guide (PDF)|https://assets.publishing.service.gov.uk/media/abc/example.pdf|pdf"
      ]
    });
    assert.deepEqual(await o.call("listUpdates"), { ok: true, lines: ["2025-07-24|Renamed a notice - see section 2.", "2024-11-13|Removed old guidance.", "2019-04-02|First published."] });
  } finally {
    await o.context.close();
  }
});

test("manual section: partOf the manual, h3 and h4 subsections, an address in nested divs", async () => {
  const o = await open("/guidance/example-handbook/1-overview");
  try {
    const p = await o.call("getPage");
    assert.deepEqual([p.title, p.partOf, p.type, p.from, p.published, p.updated, p.changes, p.lastChange], ["1. Overview", "Example handbook", "manual_section", "Department for Examples", "2025-12-19", "2026-10-01", 2, "Updated the status section."]);
    assert.deepEqual(await o.call("listSections"), { ok: true, total: 6, lead: false, lines: ["1|2|1.1 What this handbook is about|0", "2|2|1.2 Status of this handbook|0", "3|2|1.3 More information|3"] });
    assert.deepEqual((await o.call("getSection", "status of")).lines, ["This handbook does not have the force of law."]);
    assert.deepEqual((await o.call("getSection", 1)).lines, ["This handbook explains the:", "- basic principles", "- procedures to follow"]);
    assert.deepEqual((await o.call("getSection", "More information")).lines, [
      "Contact the right team.", "## For individuals", "## Bankruptcies", "Example Team, Example Department, EX1 1XX", "Telephone: 0300 000 0000", "## For companies", "Write to the company team."
    ]);
    assert.deepEqual(await o.call("listRelated"), { ok: true, lines: ["manual|Example handbook|/guidance/example-handbook"] });
  } finally {
    await o.context.close();
  }
});

test("withdrawn publication by path: withdrawn date and note, applies to, body as lead text, attachments with their type", async () => {
  const o = await open("/guidance/example-guide");
  try {
    const path = "/government/publications/example-publication";
    const p = await o.call("getPage", path);
    assert.deepEqual(p.withdrawn, { on: "2022-02-24", note: "This guidance has been superseded by newer guidance." });
    assert.deepEqual([p.title, p.type, p.updated, p.attachments, p.appliesTo, p.description], ["Example publication", "guidance", "2022-02-15", 2, "England", "Guidance for example households."]);
    assert.deepEqual(await o.call("listSections", path), { ok: true, total: 0, lead: true, lines: [] });
    assert.deepEqual((await o.call("getSection", 0, { path })).lines, ["This guidance is for example households."]);
    assert.deepEqual((await o.call("listRelated", path)).lines, [
      "parent|Example browse page|/browse/example",
      "attachment|[Withdrawn] Stay at home: example guidance|/government/publications/example-publication/stay-at-home|html",
      "attachment|[Withdrawn] Example infographic|https://assets.publishing.service.gov.uk/media/def/infographic.pdf|pdf"
    ]);
  } finally {
    await o.context.close();
  }
});

test("guide with parts, the tab on one part: the guide's item; getPage names the part; parts are level-1 sections", async () => {
  const o = await open("/example-business-guide/register");
  try {
    const p = await o.call("getPage");
    assert.deepEqual([p.path, p.title, p.part, p.type, p.changes, p.lastChange], ["/example-business-guide", "Set up an example business", "Register your business", "guide", 0, undefined]);
    assert.deepEqual(await o.call("listSections"), { ok: true, total: 4, lead: false, lines: ["1|1|Overview|1", "3|1|Register your business|1"] });
    assert.deepEqual((await o.call("getSection", "register")).lines, ["Register online. It costs - at most - 100 pounds.", "## What you need", "- a name", "- an address"]);
    assert.deepEqual((await o.call("listRelated")).lines, ["ordered_related_items|Run an example business|/run-example-business", "part_of_step_navs|Set up an example business: step by step|/set-up-example-business"]);
    assert.deepEqual(o.api(), [API + "/example-business-guide/register"], "one request for every call");
    assert.deepEqual(o.blocked, []);
  } finally {
    await o.context.close();
  }
});

test("HMRC manual: a section's manual is its path; the manual's contents are section rows; a redirect item is reported as moved", async () => {
  const o = await open("/hmrc-internal-manuals/example-manual/exm1000");
  try {
    const p = await o.call("getPage");
    assert.deepEqual([p.partOf, p.type, p.changes, p.description], ["/hmrc-internal-manuals/example-manual", "hmrc_manual_section", 0, ""]);
    assert.deepEqual(await o.call("getSection", 0), { ok: true, index: 0, title: "About this manual", level: 1, chars: 56, lines: ["This manual is an invented guide.", "It has two paragraphs."] });
    assert.deepEqual((await o.call("listRelated", "/hmrc-internal-manuals/example-manual")).lines, [
      "section|EXM1000 About this manual|/hmrc-internal-manuals/example-manual/exm1000",
      "section|EXM2000 Example rules: contents|/hmrc-internal-manuals/example-manual/exm2000"
    ]);
    assert.deepEqual(await o.call("getPage", "/old-example"), { ok: false, reason: "moved", error: "/example-business-guide" });
  } finally {
    await o.context.close();
  }
});

test("by path: one same-origin GET without cookies per page, shared by later calls; a full URL is cut to its path", async () => {
  const o = await open("/guidance/example-guide");
  try {
    await o.context.addCookies([{ name: "session", value: "secret", domain: "www.gov.uk", path: "/" }]);
    const path = "/guidance/example-handbook/1-overview";
    assert.equal((await o.call("getPage", HOST + path + "?x=1#status")).title, "1. Overview");
    assert.equal((await o.call("listSections", path)).total, 6);
    assert.deepEqual((await o.call("getSection", "status", { path })).lines, ["This handbook does not have the force of law."]);
    const got = o.requests.filter((r) => r.url === API + path);
    assert.equal(got.length, 1, "one request for three calls");
    assert.equal(got[0].method, "GET");
    assert.equal(got[0].headers.cookie, undefined, "credentials omitted");
    assert.ok(o.api().every((u) => u.startsWith(API + "/")), "only the Content API is requested");
    assert.deepEqual(o.blocked, []);
  } finally {
    await o.context.close();
  }
});

test("by path: 404 not-found, 429 and 403 rate-limited, an HTML answer fetch-failed, each after one request", async () => {
  for (const [status, reason, body] of [[404, "not-found", "no"], [429, "rate-limited", "slow down"], [403, "rate-limited", "no"], [200, "fetch-failed", "<html>a page, not JSON</html>"]]) {
    const routes = { ...site(), [API + "/guidance/failing"]: { status, body } };
    const o = await open("/guidance/example-guide", routes);
    try {
      const r = await o.call("getPage", "/guidance/failing");
      assert.equal(r.ok, false);
      assert.equal(r.reason, reason, String(status));
      assert.equal(o.requests.filter((x) => x.url === API + "/guidance/failing").length, 1);
    } finally {
      await o.context.close();
    }
  }
});

test("under GOV.UK's Content Security Policy (no unsafe-eval) the install snippet still works when evaluated through the DevTools protocol", async () => {
  const csp = "default-src 'self'; script-src 'self' 'nonce-abc'; object-src 'none'";
  const routes = { ...site(), [HOST + "/guidance/example-guide"]: { status: 200, body: site()[HOST + "/guidance/example-guide"], headers: { "content-security-policy": csp } } };
  const o = await openOffline(browser, HOST + "/guidance/example-guide", routes);
  try {
    const template = readFileSync(join(ROOT, "skill", "agent-helpers", "snippets", "install.js"), "utf8");
    const sha = createHash("sha256").update(FILES.core).digest("hex");
    const snippet = template.replace('"<DOMAIN>"', JSON.stringify(DOMAIN)).replace('"<UNIT>"', '"core"').replace('"<SHA256>"', JSON.stringify(sha)).replace("<SOURCE>", () => FILES.core);
    const r = await o.page.evaluate(snippet);
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
    // The helper's request to the API is same-origin, so default-src 'self'
    // allows it.
    const p = await o.page.evaluate(async (d) => window.__agentHelpers[d].getPage(), DOMAIN);
    assert.equal(p.title, "Example guide");
  } finally {
    await o.context.close();
  }
});
