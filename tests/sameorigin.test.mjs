// _lib/sameorigin.js on its own in a vm context, with a stub network: path
// validation, the page budget, the pause between requests, credentials
// "omit", and how statuses and redirects are reported. The real network path
// runs in tests/browser (offline fixtures) and the live contract test.

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import vm from "node:vm";
import { REPO_ROOT, plain, readText } from "../tools/lib.mjs";

const ORIGIN = "https://find-and-update.company-information.service.gov.uk";

// answer(url, init) -> { status, url?, body? } or throws
function loadSo(answer = () => ({ status: 200 })) {
  const calls = [];
  const ctx = vm.createContext({
    setTimeout,
    URL,
    location: { origin: ORIGIN, hostname: new URL(ORIGIN).hostname },
    DOMParser: class {
      parseFromString(text, type) {
        return { parsed: text, type };
      }
    },
    fetch: async (url, init) => {
      calls.push({ url, init, at: Date.now() });
      const a = await answer(url, init);
      return { status: a.status, url: a.url || url, text: async () => a.body || "<p>ok</p>", json: async () => JSON.parse(a.body || "<p>ok</p>") };
    }
  });
  vm.runInContext(readText(join(REPO_ROOT, "helpers", "_lib", "sameorigin.js")) + "\nthis.__so = __so;", ctx);
  return { so: ctx.__so, calls };
}

test("badPath: only a string with exactly one leading slash and no backslash or control character", () => {
  const { so } = loadSo();
  for (const ok of ["/company/00000006", "/officers/abc_DEF-123/appointments", "/search/officers?q=Ann%20Example", "/company/X/filing-history?page=2", "/"]) {
    assert.equal(so.badPath(ok), false, ok);
  }
  const bad = [
    undefined, null, 42, {}, ["/company/1"], "",
    "company/00000006", "https://evil.example/", "//evil.example/x", "javascript:alert(1)", "http:/x",
    "/\\evil.example", "\\\\evil.example\\x", "/a\\b",
    "/\tevil", "/\nevil", "/\r//evil.example", "/x\u0000", "/x\u001f", "/x\u007f", " /company/1"
  ];
  for (const b of bad) assert.equal(so.badPath(b), true, JSON.stringify(b));
});

test("get refuses a bad path without a request", async () => {
  const { so, calls } = loadSo();
  const b = so.budget(5);
  for (const p of ["//evil.example/x", "https://evil.example/", "/\\evil"]) {
    assert.deepEqual(plain(await so.get(p, b)), { ok: false, reason: "bad-input" });
  }
  assert.equal(calls.length, 0);
  assert.equal(b.used, 0, "refused paths do not spend the budget");
});

test("get requests location.origin + path, GET with credentials omit, and parses text/html", async () => {
  const { so, calls } = loadSo(() => ({ status: 200, body: "<h1>x</h1>" }));
  const r = await so.get("/company/00000006", so.budget(1));
  assert.equal(r.ok, true);
  assert.equal(r.status, 200);
  assert.deepEqual(plain(r.doc), { parsed: "<h1>x</h1>", type: "text/html" });
  assert.equal(calls[0].url, ORIGIN + "/company/00000006");
  assert.equal(calls[0].init.credentials, "omit");
  assert.equal(calls[0].init.method, undefined, "GET");
  assert.equal(calls[0].init.body, undefined);
});

test("the budget: at most max requests, then budget-exhausted without a request", async () => {
  const { so, calls } = loadSo();
  const b = so.budget(2);
  assert.equal((await so.get("/a", b)).ok, true);
  assert.equal((await so.get("/b", b)).ok, true);
  assert.deepEqual(plain(await so.get("/c", b)), { ok: false, reason: "budget-exhausted" });
  assert.equal(calls.length, 2);
  assert.equal(b.used, 2);
});

test("requests are spaced by the fixed pause (about 400 ms)", async () => {
  const { so, calls } = loadSo();
  const b = so.budget(3);
  await so.get("/a", b);
  await so.get("/b", b);
  await so.get("/c", b);
  assert.ok(calls[1].at - calls[0].at >= 380, `gap ${calls[1].at - calls[0].at} ms`);
  assert.ok(calls[2].at - calls[1].at >= 380, `gap ${calls[2].at - calls[1].at} ms`);
});

test("statuses: 429 and 403 are rate-limited, 404 not-found, others fetch-failed", async () => {
  for (const [status, reason] of [[429, "rate-limited"], [403, "rate-limited"], [404, "not-found"], [500, "fetch-failed"], [503, "fetch-failed"], [204, "fetch-failed"]]) {
    const { so } = loadSo(() => ({ status }));
    assert.deepEqual(plain(await so.get("/x", so.budget(1))), { ok: false, reason, status }, String(status));
  }
});

test("a redirect that leaves the origin is never used", async () => {
  const { so } = loadSo(() => ({ status: 200, url: "https://elsewhere.example/landing" }));
  assert.deepEqual(plain(await so.get("/company/1", so.budget(1))), { ok: false, reason: "fetch-failed", error: "left origin" });
  const same = loadSo(() => ({ status: 200, url: ORIGIN + "/company/00000001" }));
  assert.equal((await same.so.get("/company/1", same.so.budget(1))).ok, true, "a same-origin redirect is fine");
});

test("a network error resolves to fetch-failed, never rejects", async () => {
  const { so } = loadSo(() => {
    throw new TypeError("Failed to fetch");
  });
  assert.deepEqual(plain(await so.get("/x", so.budget(1))), { ok: false, reason: "fetch-failed", error: "Failed to fetch" });
});

test("json mode: the body parsed as JSON instead of a document, same request, same checks", async () => {
  const { so, calls } = loadSo(() => ({ status: 200, body: '{"base_path":"/x","n":1}' }));
  const r = await so.get("/api/content/x", so.budget(1), true);
  assert.deepEqual(plain(r), { ok: true, status: 200, json: { base_path: "/x", n: 1 } });
  assert.equal(calls[0].url, ORIGIN + "/api/content/x");
  assert.deepEqual(plain(calls[0].init), { credentials: "omit", redirect: "follow" }, "the same request as for a page");
  // A body that is not JSON is fetch-failed, never a rejection.
  const html = loadSo(() => ({ status: 200, body: "<html>not json</html>" }));
  const bad = plain(await html.so.get("/api/content/x", html.so.budget(1), 1));
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, "fetch-failed");
  assert.match(bad.error, /JSON/);
  // Statuses, budget, path checks and the origin check apply unchanged.
  const lim = loadSo(() => ({ status: 429 }));
  assert.deepEqual(plain(await lim.so.get("/api/content/x", lim.so.budget(1), 1)), { ok: false, reason: "rate-limited", status: 429 });
  const nf = loadSo(() => ({ status: 404 }));
  assert.deepEqual(plain(await nf.so.get("/api/content/x", nf.so.budget(1), 1)), { ok: false, reason: "not-found", status: 404 });
  const away = loadSo(() => ({ status: 200, url: "https://elsewhere.example/api", body: "{}" }));
  assert.deepEqual(plain(await away.so.get("/api/content/x", away.so.budget(1), 1)), { ok: false, reason: "fetch-failed", error: "left origin" });
  const { so: s2, calls: c2 } = loadSo();
  assert.deepEqual(plain(await s2.get("//evil.example/x", s2.budget(1), 1)), { ok: false, reason: "bad-input" });
  const b = s2.budget(1);
  await s2.get("/a", b, 1);
  assert.deepEqual(plain(await s2.get("/b", b, 1)), { ok: false, reason: "budget-exhausted" });
  assert.equal(c2.length, 1);
  // Without the flag the result is a document, as before.
  const doc = loadSo(() => ({ status: 200, body: "<h1>x</h1>" }));
  assert.deepEqual(plain(await doc.so.get("/x", doc.so.budget(1))).doc, { parsed: "<h1>x</h1>", type: "text/html" });
});

test("the lint allowlist is unchanged by the JSON mode: one file, one rule", async () => {
  const { LINT_ALLOW } = await import("../tools/lib.mjs");
  assert.deepEqual(plain(LINT_ALLOW), { "helpers/_lib/sameorigin.js": ["fetch"] });
});
