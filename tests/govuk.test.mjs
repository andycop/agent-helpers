// The GOV.UK (www.gov.uk) helper in a node:vm context: guard (R4), install
// contract, the size budget, input checks that make no request, the host
// re-check at call time, and the Content API request path with a stubbed
// request (one GET per page to /api/content/<path>, credentials omitted,
// rate limiting and failures reported, redirect items reported as moved),
// and paging of a long result. Reading the HTML inside the JSON runs
// against a real DOM in tests/browser (npm run test:fixture).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, makeContext, plain, readManifest, runDist } from "./_util.mjs";

const DOMAIN = "www.gov.uk";
const DIR = join(REPO_ROOT, "helpers", DOMAIN, "dist");
const CORE = readFileSync(join(DIR, "index.js"), "utf8");
const META = JSON.parse(readFileSync(join(REPO_ROOT, "helpers", DOMAIN, "meta.json"), "utf8"));
const CAP = 950;
const TOOLS = ["getPage", "listSections", "getSection", "listRelated", "listUpdates", "more"];

function page(hostname, pathname = "/guidance/example", extra = {}) {
  const ctx = makeContext({ hostname, pathname, extra });
  ctx.location.search = "";
  ctx.location.origin = "https://" + hostname;
  return ctx;
}

function installOn(pathname = "/guidance/example", extra = {}) {
  const ctx = page(DOMAIN, pathname, extra);
  const res = plain(runDist(CORE, ctx));
  return { ctx, res, api: ctx.__agentHelpers ? ctx.__agentHelpers[DOMAIN] : undefined };
}

async function see(api, name, ...args) {
  const json = JSON.stringify(await api[name](...args));
  assert.ok(json.length <= CAP, `${name}: ${json.length} chars`);
  return JSON.parse(json);
}

// A stub Content API: answer(path) -> { status, body (object or string) }.
// Records every request.
function api(answer) {
  const calls = [];
  const extra = {
    URL,
    fetch: async (url, init) => {
      calls.push({ url, init: plain(init) });
      const a = answer(new URL(url).pathname);
      return { status: a.status || 200, url, json: async () => (typeof a.body == "string" ? JSON.parse(a.body) : a.body) };
    }
  };
  return { calls, extra };
}

// An invented content item with no HTML (so no DOM is needed here).
const ITEM = (path, extra = {}) => ({
  base_path: path, title: "Example page", description: "An invented page.", document_type: "detailed_guide", schema_name: "detailed_guide",
  first_published_at: "2019-04-02T00:00:00+01:00", public_updated_at: "2025-07-24T15:45:15+01:00", withdrawn_notice: {},
  details: { change_history: [{ public_timestamp: "2024-01-02T10:00:00Z", note: "Older note." }, { public_timestamp: "2025-07-24T14:45:15Z", note: "Newest note." }] },
  links: { organisations: [{ title: "Department for Examples", base_path: "/government/organisations/examples" }] },
  ...extra
});

test("wrong host: inert everywhere but www.gov.uk (R4)", () => {
  for (const host of ["gov.uk", "www.gov.uk.evil.example", "xwww.gov.uk", "assets.publishing.service.gov.uk", "content-api.publishing.service.gov.uk", "example.com"]) {
    const ctx = page(host);
    assert.deepEqual(plain(runDist(CORE, ctx)), { ok: false, reason: "wrong-host" }, host);
    assert.equal(ctx.__agentHelpers, undefined, host);
  }
});

test("one file: installs on any path with every tool, no modules; help names every tool", () => {
  const entry = readManifest().helpers[DOMAIN];
  assert.equal(entry.pathPrefix, undefined, "no path prefix: content lives under many paths");
  assert.deepEqual(entry.coreReads, TOOLS);
  assert.deepEqual(entry.reads, TOOLS);
  assert.deepEqual(entry.modules, {}, "a single install");
  for (const path of ["/", "/guidance/example", "/limited-company-formation/register-your-company"]) {
    const { res } = installOn(path);
    assert.deepEqual(res, { ok: true, domain: DOMAIN, version: entry.version, reads: TOOLS, writes: [] }, path);
  }
  const { api: a } = installOn();
  const help = a.__meta.help();
  for (const t of TOOLS) assert.ok(help.includes(t + "("), `help mentions ${t}`);
  assert.equal(entry.help, help, "the manifest records the help text");
  assert.equal("write" in a, false, "read-only");
});

test("the dist stays within meta.json maxDistBytes and the manifest records its size", () => {
  const entry = readManifest().helpers[DOMAIN];
  assert.equal(META.maxDistBytes, 9000);
  assert.equal(Buffer.byteLength(CORE), entry.bytes);
  assert.ok(entry.bytes <= META.maxDistBytes, `${entry.bytes}`);
});

test("no literal en or em dash or printable \\u escape; dashes are built from char codes; the API is named in src", () => {
  assert.ok(!RegExp("[" + String.fromCharCode(8211, 8212) + "]").test(CORE));
  assert.ok(!/\\u(?!00[01][0-9a-fA-F]|007[fF])[0-9a-fA-F]{4}/.test(CORE));
  assert.ok(CORE.includes("String.fromCharCode(8211,8212)"), "dash normalisation is present");
  const src = readFileSync(join(REPO_ROOT, "helpers", DOMAIN, "src", "index.js"), "utf8");
  assert.ok(src.includes("https://content-api.publishing.service.gov.uk/"), "the documentation URL is beside the call");
});

test("paths that could name another origin, and bad section keys, are refused without a request", async () => {
  let fetched = 0;
  const { api: a } = installOn("/guidance/example", { fetch: () => { fetched++; throw new Error("must not fetch"); } });
  for (const p of ["//evil.example/x", "http://evil.example/x", "https://www.gov.uk.evil.example/x", "https://evil.example/https://www.gov.uk/x", "/\\evil.example", "/a\tb", "javascript:alert(1)", "guidance/x"]) {
    for (const name of ["getPage", "listSections", "listRelated", "listUpdates"]) {
      assert.deepEqual(await see(a, name, p), { ok: false, reason: "bad-input" }, `${name} ${p}`);
    }
    assert.deepEqual(await see(a, "getSection", 1, { path: p }), { ok: false, reason: "bad-input" }, `getSection ${p}`);
  }
  for (const key of [undefined, null, "", "  ", NaN, Infinity, {}, []]) {
    assert.deepEqual(await see(a, "getSection", key), { ok: false, reason: "bad-input" }, `key ${String(key)}`);
  }
  assert.deepEqual(await see(a, "more"), { ok: false, reason: "bad-input" }, "nothing paged yet");
  assert.equal(fetched, 0);
});

test("tools re-check the host at call time", async () => {
  const { ctx, api: a } = installOn();
  ctx.location.hostname = "example.com";
  for (const name of TOOLS) assert.deepEqual(await see(a, name, 1), { ok: false, reason: "wrong-host" }, name);
});

test("the tab by default, another page by path: one GET to /api/content/<path>, credentials omitted, reused by later calls", async () => {
  const s = api((p) => ({ body: ITEM(p.replace("/api/content", "")) }));
  const { api: a } = installOn("/guidance/example", s.extra);
  const tab = await see(a, "getPage");
  assert.deepEqual(tab, {
    ok: true, path: "/guidance/example", title: "Example page", type: "detailed_guide", from: "Department for Examples",
    published: "2019-04-02", updated: "2025-07-24", lastChange: "Newest note.", changes: 2, description: "An invented page.", attachments: 0
  });
  assert.deepEqual(s.calls, [{ url: "https://www.gov.uk/api/content/guidance/example", init: { credentials: "omit", redirect: "follow" } }]);
  assert.deepEqual(await see(a, "listUpdates"), { ok: true, lines: ["2025-07-24|Newest note.", "2024-01-02|Older note."] }, "sorted newest first");
  assert.equal(s.calls.length, 1, "the tab's item is cached");
  const r = await see(a, "getPage", "https://www.gov.uk/guidance/other-page?x=1#part");
  assert.equal(r.path, "/guidance/other-page");
  assert.equal((await see(a, "listUpdates", { path: "/guidance/other-page" })).ok, true);
  assert.equal((await see(a, "listRelated", "/guidance/other-page")).ok, true);
  assert.deepEqual(s.calls.map((c) => c.url), ["https://www.gov.uk/api/content/guidance/example", "https://www.gov.uk/api/content/guidance/other-page"]);
});

test("a 429 or 403 is rate-limited, a 404 not-found, a body that is not JSON fetch-failed; nothing is retried", async () => {
  for (const [status, reason, body] of [[429, "rate-limited"], [403, "rate-limited"], [404, "not-found"], [410, "fetch-failed"], [500, "fetch-failed"], [200, "fetch-failed", "<html>not json</html>"]]) {
    const s = api(() => ({ status, body: body || "{}" }));
    const { api: a } = installOn("/guidance/example", s.extra);
    const r = await see(a, "getPage", "/guidance/other-page");
    assert.equal(r.ok, false);
    assert.equal(r.reason, reason, String(status));
    assert.equal(s.calls.length, 1, "one request, no retry");
  }
});

test("a redirect item is reported as moved, with its destination, and not followed", async () => {
  const s = api(() => ({ body: { base_path: "/old-name", schema_name: "redirect", document_type: "redirect", details: {}, links: {}, redirects: [{ path: "/old-name", destination: "/new-name", type: "prefix" }] } }));
  const { api: a } = installOn("/guidance/example", s.extra);
  assert.deepEqual(await see(a, "getPage", "/old-name"), { ok: false, reason: "moved", error: "/new-name" });
  assert.equal(s.calls.length, 1);
});

test("a long result is paged: every part fits, more(n) returns the rest, a later call clears it", async () => {
  const notes = Array.from({ length: 60 }, (_, i) => ({ public_timestamp: `20${String(10 + (i % 15)).padStart(2, "0")}-0${1 + (i % 9)}-1${i % 10}T09:00:00Z`, note: "An invented change note number " + i + " that is long enough to need paging." }));
  const s = api((p) => ({ body: ITEM(p.replace("/api/content", ""), { details: { change_history: notes } }) }));
  const { api: a } = installOn("/guidance/example", s.extra);
  const r = await see(a, "listUpdates");
  assert.ok(r.parts >= 3, `parts ${r.parts}`);
  let lines = r.lines;
  for (let p = 2; p <= r.parts; p++) {
    const m = await see(a, "more", p);
    assert.deepEqual([m.ok, m.part, m.parts], [true, p, r.parts]);
    lines = lines.concat(m.lines);
  }
  assert.equal(lines.length, 60);
  assert.deepEqual(lines.map((l) => l.slice(0, 10)), [...lines.map((l) => l.slice(0, 10))].sort().reverse(), "newest first");
  await see(a, "getPage");
  assert.deepEqual(await see(a, "more", 2), { ok: false, reason: "bad-input" });
});
