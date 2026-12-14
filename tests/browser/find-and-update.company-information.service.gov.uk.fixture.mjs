// The built Companies House core and modules against synthetic pages
// (tests/browser/ch-pages.mjs), offline, in headless Chromium. The helper is
// injected once (core, then modules) into the start company's overview and
// reads every other page with same-origin requests, which the router answers
// from the fixtures. Any request to anything else is aborted and recorded.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, dists, installAll, launch, openOffline } from "./_browser.mjs";
import { CO, HOST, bigSearch, officersPage, pscPage, site } from "./ch-pages.mjs";

const DOMAIN = "find-and-update.company-information.service.gov.uk";
const FILES = dists(DOMAIN);
const DIST = FILES.core;
const ENTRY = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8")).helpers[DOMAIN];
// The agent's browser tool cuts results nearer 1,000 characters than 1,300.
const CAP = 950;

let browser;
before(async () => { browser = await launch(); });
after(async () => { if (browser) await browser.close(); });

async function open(path, routes = site(), modules = Object.keys(FILES.modules)) {
  const o = await openOffline(browser, HOST + path, routes);
  for (const r of await installAll(o.page, FILES, modules)) assert.equal(r.ok, true, JSON.stringify(r));
  o.call = async (name, ...args) => {
    // What the agent sees: the JSON of the result (undefined fields drop out).
    const json = await o.page.evaluate(async ({ d, name, args }) => JSON.stringify(await window.__agentHelpers[d][name](...args)), { d: DOMAIN, name, args });
    assert.ok(json.length <= CAP, `${name} result is ${json.length} chars, over ${CAP}`);
    return JSON.parse(json);
  };
  // Every part of a paged result, joined back into one list of lines.
  o.all = async (r) => {
    let lines = [...r.lines];
    for (let p = 2; p <= (r.parts || 1); p++) {
      const m = await o.call("more", p);
      assert.deepEqual([m.ok, m.part, m.parts], [true, p, r.parts]);
      lines = lines.concat(m.lines);
    }
    return lines;
  };
  o.fetched = () => o.requests.slice(1).map((x) => x.url);
  return o;
}

function noneLeftOrigin(o) {
  assert.deepEqual(o.blocked, [], "nothing outside the fixtures was requested");
  for (const r of o.requests) {
    assert.ok(r.url.startsWith(HOST + "/"), `request stayed on the origin: ${r.url}`);
    assert.equal(r.method, "GET");
    assert.equal(r.headers.cookie, undefined, "no session sent");
  }
}

test("core, then modules: tools appear in __meta only as their module loads", async () => {
  const o = await open("/company/TT000001", site(), []);
  try {
    const state = () => o.page.evaluate((d) => { const h = window.__agentHelpers[d]; return { keys: Object.keys(h), reads: h.__meta.reads, modules: h.__meta.modules }; }, DOMAIN);
    assert.deepEqual(await state(), { keys: ["__meta", "more"], reads: ["more"], modules: [] });
    assert.deepEqual(await o.page.evaluate(FILES.modules.network), { ok: true, module: "network", added: ["mapNetwork"] });
    assert.deepEqual(await state(), { keys: ["__meta", "more", "mapNetwork"], reads: ["more", "mapNetwork"], modules: ["network"] });
    assert.equal((await o.call("mapNetwork", { maxPages: 2 })).ok, true, "a module's tool works");
    assert.equal(await o.page.evaluate((d) => typeof window.__agentHelpers[d].getCompany, DOMAIN), "undefined");
    assert.deepEqual(await o.page.evaluate(FILES.modules.company), { ok: true, module: "company", added: ["getCompany", "listFilings", "latestAccounts"] });
    assert.equal((await o.call("getCompany")).name, "FIXTURE WIDGETS LIMITED");
  } finally {
    await o.context.close();
  }
});

test("a module without the core: no-core, and nothing is installed", async () => {
  const o = await openOffline(browser, HOST + "/company/TT000001", site());
  try {
    for (const [name, text] of Object.entries(FILES.modules)) assert.deepEqual(await o.page.evaluate(text), { ok: false, reason: "no-core" }, name);
    assert.equal(await o.page.evaluate(() => typeof window.__agentHelpers), "undefined");
  } finally {
    await o.context.close();
  }
});

test("installs on any page of the site, read-only, and __meta matches the manifest", async () => {
  const o = await open("/search/officers?q=Alma%20Jane%20Parker");
  try {
    const shape = await o.page.evaluate((d) => {
      const h = window.__agentHelpers[d];
      return { keys: Object.keys(h).sort(), write: "write" in h, help: h.__meta.help(), version: h.__meta.version };
    }, DOMAIN);
    assert.deepEqual(shape.keys, ["__meta", ...ENTRY.reads].sort(), "core and all modules");
    assert.equal(shape.write, false);
    assert.equal(shape.version, ENTRY.version);
    for (const r of ENTRY.reads) assert.ok(shape.help.includes(r), `help documents ${r}`);
    assert.deepEqual(await o.call("getCompany"), { ok: false, reason: "no-company" }, "no company in this tab and none given");
  } finally {
    await o.context.close();
  }
});

test("getCompany reads the tab in place, and fetches another company", async () => {
  const routes = site();
  routes[HOST + "/company/TT000404"] = { status: 404, body: "Not found" };
  const o = await open("/company/TT000001", routes);
  try {
    assert.deepEqual(await o.call("getCompany"), {
      ok: true,
      name: "FIXTURE WIDGETS LIMITED",
      number: "TT000001",
      status: "Active",
      type: "Private limited Company",
      incorporated: "1990-04-01",
      dissolved: "",
      address: "1 Fixture Street, Testtown, TT1 1TT",
      sic: ["62020 - Information technology consultancy activities", "62090 - Other information technology service activities"],
      accounts: { lastMadeUpTo: "2026-03-31", nextMadeUpTo: "2027-03-31", nextDue: "2027-12-31" },
      confirmation: { last: "2026-05-01", next: "2027-05-01", nextDue: "2027-05-15" }
    });
    assert.deepEqual(o.fetched(), [], "the page in the tab is read, not fetched");
    const side = await o.call("getCompany", "tt000009");
    assert.deepEqual([side.name, side.status, side.dissolved], ["SIDE PROJECTS LIMITED", "Dissolved", "2020-10-10"]);
    assert.deepEqual(o.fetched(), [HOST + "/company/TT000009"]);
    assert.equal((await o.call("getCompany", "NOPE")).reason, "bad-input");
    assert.equal((await o.call("getCompany", "TT000404")).reason, "not-found");
    assert.equal((await o.call("getCompany", "TT000405")).reason, "fetch-failed", "a network failure (here: an aborted request) is structured");
  } finally {
    await o.context.close();
  }
});

test("listOfficers follows pagination; activeOnly stops at the first resigned officer", async () => {
  const o = await open("/company/TT000001");
  try {
    const all = await o.call("listOfficers");
    assert.equal(all.counts, "4 officers / 1 resignations");
    assert.deepEqual(all.lines, [
      "PARKER, Alma Jane|offAlmaParker01|director|A|2015-04-01||1970-03",
      "OKAFOR, Ben|offBenOkafor001|director|A|2016-09-13||1982-07",
      "QUILL NOMINEES LIMITED|offQuillNomin01|secretary|A|2018-01-01||",
      "BRAND, Ivo|offIvoBrand0001|director|R|1990-04-01|2001-06-29|1960-05"
    ]);
    assert.equal(all.truncated, undefined);
    const active = await o.call("listOfficers", { activeOnly: true });
    assert.equal(active.lines.length, 3);
    const one = await o.call("listOfficers", "TT000001", { maxPages: 1 });
    assert.deepEqual([one.lines.length, one.truncated], [2, "budget-exhausted"]);
  } finally {
    await o.context.close();
  }
});

test("listControllers: kinds, active and ceased, shortened natures, registration numbers", async () => {
  const o = await open("/company/TT000001");
  try {
    const r = await o.call("listControllers");
    assert.equal(r.counts, "1 active person with significant control / 0 active statements");
    assert.deepEqual(r.lines, [
      "Fixture Holdings Limited|company|A|2016-04-06||TT000002|shares 75%+, votes 75%+, appoint dirs",
      "Ivo Brand|person|C|2016-04-06|2019-05-01||shares 25-50%"
    ]);
    const two = await o.call("listControllers", "TT000002");
    assert.deepEqual(two.lines[1], "Fernwald Beteiligungen GmbH|company|A|2016-04-06||TT000009|influence");
    const three = await o.call("listControllers", "TT000003");
    assert.deepEqual(three.lines, ["Fixture Holdings Limited|company|A|2016-04-06||TT000002|influence trust"]);
    const ex = await o.call("listControllers", "TT000009");
    assert.deepEqual([ex.exempt, ex.lines], ["Exempt for a test reason", []]);
    assert.ok(!JSON.stringify([r, two, three]).includes("\u2013"), "dashes in the site's text are normalised");
  } finally {
    await o.context.close();
  }
});

test("listControllers: a Statement block without a name is skipped, the rows around it are read", async () => {
  const routes = site();
  const page = pscPage(CO.TT000001, [
    { name: "Fixture Holdings Limited", kind: "company", reg: "TT000002", natures: [["ownership-of-shares-75-to-100-percent", "Ownership of shares - 75% or more"]] },
    { statement: "The company knows or has reasonable cause to believe that there is no registrable person", withdrawn: "1 May 2020" },
    { name: "Ivo Brand", kind: "person", ceased: "1 May 2019", natures: [["ownership-of-shares-25-to-50-percent", "Ownership of shares - More than 25% but not more than 50%"]] }
  ]);
  assert.match(page, /id="psc-statement-label-2"/);
  assert.match(page, /id="statement-status-tag-2"/);
  routes[HOST + "/company/TT000001/persons-with-significant-control"] = page;
  const o = await open("/company/TT000001", routes);
  try {
    const r = await o.call("listControllers");
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.lines, ["Fixture Holdings Limited|company|A|2016-04-06||TT000002|shares 75%+", "Ivo Brand|person|C|2016-04-06|2019-05-01||shares 25-50%"]);
    const net = await o.call("mapNetwork", { maxPages: 3 });
    assert.equal(net.ok, true, "mapNetwork reads the same page without failing");
  } finally {
    await o.context.close();
  }
});

test("getOfficerAppointments: summary, rows across pages, activeOnly", async () => {
  const o = await open("/company/TT000001");
  try {
    const r = await o.call("getOfficerAppointments", "offBenOkafor001");
    assert.deepEqual(r, {
      ok: true,
      officerId: "offBenOkafor001",
      lines: ["FIXTURE WIDGETS LIMITED|TT000001|active|director|2016-09-13|", "SIDE PROJECTS LIMITED|TT000009|dissolved|director|2009-09-09|2020-10-10", "FIXTURE GROUP PLC|TT000003|active|secretary|2022-01-01|"],
      name: "Ben OKAFOR",
      dob: "1982-07",
      total: 3
    });
    const act = await o.call("getOfficerAppointments", "offBenOkafor001", { activeOnly: true });
    assert.equal(act.lines.length, 2);
    for (const bad of ["", "short", "../../x/appointments", "a/b/c/d/e/f/g", 42, null]) {
      assert.equal((await o.call("getOfficerAppointments", bad)).reason, "bad-input", String(bad));
    }
  } finally {
    await o.context.close();
  }
});

test("listFilings: limit, category filter across pages, document paths; latestAccounts", async () => {
  const o = await open("/company/TT000001");
  try {
    const r = await o.call("listFilings", { limit: 2 });
    assert.deepEqual(r.lines, [
      "2026-11-24|CS01|Confirmation statement made on 1 May 2026 with no updates|/company/TT000001/filing-history/ZmlsMDAwMQ/document?format=pdf&download=0",
      "2026-11-09|AP01|Appointment of Ben Okafor as a director on 1 November 2026|/company/TT000001/filing-history/ZmlsMDAwMg/document?format=pdf&download=0"
    ]);
    const acc = await o.call("listFilings", "TT000001", { category: "accounts" });
    assert.deepEqual(acc.lines.map((l) => l.split("|")[1]), ["AA", "AA", "AA01"]);
    assert.equal((await o.call("listFilings", { category: "nonsense" })).reason, "bad-input");
    const res = await o.call("listFilings", { category: "resolution" });
    assert.deepEqual(res.lines, ["2026-08-01|RESOLUTIONS|Resolutions Resolution of allotment|"]);

    const la = await o.call("latestAccounts");
    assert.deepEqual(la, {
      ok: true,
      number: "TT000001",
      lastMadeUpTo: "2026-03-31",
      nextMadeUpTo: "2027-03-31",
      nextDue: "2027-12-31",
      filing: { filed: "2026-07-25", type: "AA", madeUpTo: "2026-03-31", description: "Full accounts made up to 31 March 2026", doc: "/company/TT000001/filing-history/ZmlsMDAwNA/document?format=pdf&download=0" }
    });
  } finally {
    await o.context.close();
  }
});

test("findOfficerRecords: several records for one person, dob filter", async () => {
  const o = await open("/company/TT000001");
  try {
    const r = await o.call("findOfficerRecords", "Alma Jane Parker");
    assert.deepEqual(r.lines, [
      "offAlmaParker01|Alma Jane PARKER|1970-03|2|1 Fixture Street, Testtown, TT1 1TT",
      "offAlmaParker02|Alma Jane PARKER|1970-03|1|2 Fixture Street, Testtown, TT1 1TT",
      "offAlmaParker77|Alma PARKER|1988-10|4|77 Other Road, Elsewhere"
    ]);
    const f = await o.call("findOfficerRecords", "Alma Jane Parker", { dob: "1970-03" });
    assert.equal(f.lines.length, 2);
    assert.equal((await o.call("findOfficerRecords", "x")).reason, "bad-input");
    assert.equal((await o.call("findOfficerRecords", "Alma", { dob: "March 1970" })).reason, "bad-input");
  } finally {
    await o.context.close();
  }
});

test("mapNetwork end to end: chain with a loop, same-person flag, appointments, notFollowed", async () => {
  const o = await open("/company/TT000001");
  try {
    const r = await o.call("mapNetwork");
    const lines = await o.all(r);
    assert.equal(r.ok, true);
    assert.equal(r.number, "TT000001");
    assert.equal(r.truncated, true, "Ben's second appointments page was not read");
    assert.equal(r.reason, undefined);
    const has = (l) => assert.ok(lines.includes(l), `has ${l}\n${lines.join("\n")}`);
    // The chain: TT000001 <- TT000002 <- TT000003 <- TT000002 (loop, not walked twice).
    has("K|TT000002|TT000001|shares 75%+, votes 75%+, appoint dirs");
    has("K|TT000003|TT000002|shares 75%+, votes 75%+");
    has("K|TT000002|TT000003|influence trust");
    // A foreign corporate controller is an edge, never followed by number.
    has("K|Fernwald Beteiligungen GmbH|TT000002|influence");
    // A ceased controller is left out.
    assert.ok(!lines.some((l) => l.startsWith("K|Ivo Brand")));
    // Companies: names from the controllers pages, status from appointments.
    has("C|TT000001|FIXTURE WIDGETS LIMITED|active");
    has("C|TT000002|Fixture Holdings Limited|active");
    has("C|TT000003|Fixture Group Plc|active");
    assert.ok(!lines.some((l) => l.startsWith("C|TT000009")), "reached only through ended appointments");
    has("P|offAlmaParker01|PARKER, Alma Jane|1970-03");
    has("P|offAlmaParker02|PARKER, Alma Jane|1970-03");
    // The officers walk reads page 2 because page 1 was all current officers.
    has("O|offQuillNomin01|TT000001|secretary|2018-01-01|");
    assert.ok(!lines.some((l) => l.startsWith("P|offQuillNomin01")), "a corporate officer is not a person");
    assert.ok(!lines.some((l) => l.includes("offIvoBrand0001")), "resigned officers are left out");
    has("O|offAlmaParker01|TT000001|director|2015-04-01|");
    has("O|offCaraVance001|TT000003|director|2001-06-03|");
    has("O|offBenOkafor001|TT000001|director|2016-09-13|");
    assert.ok(!lines.some((l) => l.startsWith("O|offAlmaParker01|TT000009")), "resigned appointments are left out by default");
    has("S|offAlmaParker01 offAlmaParker02|PARKER, Alma Jane|1970-03");
    assert.equal(r.possibleSamePerson, 1);
    has("N|more|appointments|offBenOkafor001");
    // Each officer id's appointments read once, sibling officers not read at depth 1.
    const urls = o.fetched();
    assert.equal(new Set(urls).size, urls.length, "no page read twice");
    assert.ok(!urls.includes(HOST + "/company/TT000009/officers"));
    assert.ok(!urls.includes(HOST + "/company/TT000001"), "the start overview came from the tab");
    assert.equal(r.pagesFetched, urls.length);
    noneLeftOrigin(o);

    const deep = await o.call("mapNetwork", { depth: 2, resigned: true });
    const dl = await o.all(deep);
    assert.ok(dl.includes("O|offAlmaParker01|TT000009|director|2009-09-09|2020-10-10"), "resigned: true keeps ended appointments");
    assert.ok(o.fetched().includes(HOST + "/company/TT000009/officers"), "depth 2 reads sibling officers");
  } finally {
    await o.context.close();
  }
});

// mapNetwork relies on the register listing every current officer before
// any resigned one (checked on the live site on 2026-12-11 for 00000006 and
// 00445790, pages 1 to 3; see src/tools/network.js). This test pins that
// dependency: an officer listed after the first resigned one is not read,
// and no later page is requested. If the live register ever interleaves
// current and resigned officers, this is the behaviour to change.
test("mapNetwork: officers after the first resigned one are not read, and no later page is", async () => {
  const routes = site();
  routes[HOST + "/company/TT000003/officers"] = officersPage(
    CO.TT000003,
    [
      { id: "offCaraVance001", name: "VANCE, Cara", role: "Director", dob: "January 1975", appointed: "3 June 2001" },
      { id: "offDanRowe00001", name: "ROWE, Dan", role: "Director", dob: "May 1961", appointed: "1 May 1999", resigned: "2 June 2003" },
      { id: "offEdaLaneLate1", name: "LANE, Eda", role: "Director", dob: "June 1980", appointed: "4 April 2024" }
    ],
    "3 officers / 1 resignations",
    "/company/TT000003/officers?page=2"
  );
  routes[HOST + "/company/TT000003/officers?page=2"] = officersPage(CO.TT000003, [{ id: "offFayeMoss0001", name: "MOSS, Faye", role: "Secretary", appointed: "1 January 2020" }], "3 officers / 1 resignations");
  const o = await open("/company/TT000003", routes);
  try {
    const r = await o.call("mapNetwork");
    const lines = await o.all(r);
    assert.equal(r.ok, true);
    assert.ok(lines.includes("O|offCaraVance001|TT000003|director|2001-06-03|"), lines.join("\n"));
    assert.ok(!lines.some((l) => l.includes("offDanRowe00001")), "the resigned officer is left out");
    assert.ok(!lines.some((l) => l.includes("offEdaLaneLate1")), "a current officer after a resigned one is not read");
    assert.ok(!o.fetched().includes(HOST + "/company/TT000003/officers?page=2"), "no later page once a resigned officer is seen");
    noneLeftOrigin(o);
  } finally {
    await o.context.close();
  }
});

test("mapNetwork: a small budget stops with notFollowed, and never exceeds maxPages", async () => {
  const o = await open("/company/TT000001");
  try {
    const r = await o.call("mapNetwork", { maxPages: 3 });
    const lines = await o.all(r);
    assert.equal(r.pagesFetched, 3);
    assert.equal(o.fetched().length, 3);
    assert.equal(r.truncated, true);
    assert.ok(r.notFollowed > 0);
    assert.ok(lines.some((l) => l.startsWith("N|budget-exhausted|")), lines.join("\n"));
    const capped = await o.call("mapNetwork", { maxPages: 500 });
    assert.ok(capped.pagesFetched <= 60);
    noneLeftOrigin(o);
  } finally {
    await o.context.close();
  }
});

test("mapNetwork: a 429 stops the walk at once and returns what was gathered", async () => {
  const routes = site();
  routes[HOST + "/company/TT000002/officers"] = { status: 429, body: "Too Many Requests" };
  const o = await open("/company/TT000001", routes);
  try {
    const r = await o.call("mapNetwork");
    const lines = await o.all(r);
    assert.deepEqual([r.truncated, r.reason], [true, "rate-limited"]);
    const urls = o.fetched();
    assert.equal(urls.at(-1), HOST + "/company/TT000002/officers", "nothing was requested after the 429");
    assert.ok(lines.includes("K|TT000002|TT000001|shares 75%+, votes 75%+, appoint dirs"), "what came before is kept");
    assert.ok(lines.some((l) => l.startsWith("N|rate-limited|")));
    const single = await o.call("listOfficers", "TT000002");
    assert.equal(single.reason, "rate-limited", "a single tool reports it too");
  } finally {
    await o.context.close();
  }
});

test("output cap: a long result is paged, every part fits, more() returns the rest", async () => {
  const routes = site();
  routes[HOST + "/search/officers?q=Testperson"] = bigSearch(60);
  const o = await open("/company/TT000001", routes);
  try {
    const r = await o.call("findOfficerRecords", "Testperson");
    assert.ok(r.parts > 3, `parts: ${r.parts}`);
    assert.equal(r.part, 1);
    const lines = await o.all(r);
    assert.equal(lines.length, 60);
    assert.equal(new Set(lines).size, 60);
    assert.equal((await o.call("more", r.parts + 1)).reason, "bad-input");
    assert.equal((await o.call("more", 0)).reason, "bad-input");
    await o.call("getCompany");
    assert.equal((await o.call("more", 2)).reason, "bad-input", "a later call replaces the stored parts");
  } finally {
    await o.context.close();
  }
});

test("wrong host: the same files install nothing elsewhere, the modules included", async () => {
  const o = await openOffline(browser, "https://example.com/company/TT000001", { "https://example.com/company/TT000001": "<!DOCTYPE html><title>x</title>" });
  try {
    assert.deepEqual(await o.page.evaluate(DIST), { ok: false, reason: "wrong-host" });
    for (const [name, text] of Object.entries(FILES.modules)) assert.deepEqual(await o.page.evaluate(text), { ok: false, reason: "wrong-host" }, name);
    assert.equal(await o.page.evaluate(() => typeof window.__agentHelpers), "undefined");
  } finally {
    await o.context.close();
  }
});
