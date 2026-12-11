// Runs the built dist in a node:vm context with a faked window, location and
// document, as an agent's evaluation would, and checks the guard (R4, R10)
// and the install contract (spec section 5 items 1-3).

import { test } from "node:test";
import assert from "node:assert/strict";
import { DOMAIN, PREFIX, installOn, plain, readDist, readManifest, runDist, stubIdeas } from "./_util.mjs";

test("wrong hostname: returns wrong-host and installs nothing (R4)", () => {
  for (const hostname of ["example.com", "cgamanagement.co.uk.evil.example", "evilcgamanagement.co.uk", "sub.cgamanagement.co.uk"]) {
    const { ctx, res } = installOn({ hostname, pathname: PREFIX });
    assert.deepEqual(res, { ok: false, reason: "wrong-host" }, hostname);
    assert.equal(ctx.__agentHelpers, undefined, `nothing installed on ${hostname}`);
  }
});

test("right host, wrong path: also inert", () => {
  for (const pathname of ["/", "/tools/", "/tools/idea-canvas", "/about/tools/idea-canvas/"]) {
    const { ctx, res } = installOn({ pathname });
    assert.deepEqual(res, { ok: false, reason: "wrong-host" }, pathname);
    assert.equal(ctx.__agentHelpers, undefined);
  }
});

test("right host and path installs at window.__agentHelpers[domain], for both listed hosts", () => {
  for (const hostname of ["cgamanagement.co.uk", "www.cgamanagement.co.uk"]) {
    const { ctx, res, api } = installOn({ hostname, pathname: PREFIX + "?canvas=x" });
    assert.equal(res.ok, true, hostname);
    assert.equal(res.domain, DOMAIN);
    assert.equal(typeof api, "object");
    assert.deepEqual(Object.keys(ctx.__agentHelpers), [DOMAIN]);
  }
});

test("install result and __meta match the manifest entry", () => {
  const entry = readManifest().helpers[DOMAIN];
  const { res, api } = installOn();
  assert.deepEqual(res, { ok: true, domain: DOMAIN, version: entry.version, reads: entry.reads, writes: entry.writes });
  assert.equal(api.__meta.domain, DOMAIN);
  assert.equal(api.__meta.version, entry.version);
  assert.deepEqual(plain(api.__meta.reads), entry.reads);
  assert.deepEqual(plain(api.__meta.writes), entry.writes);
  for (const r of entry.reads) assert.equal(typeof api[r], "function", r);
  for (const w of entry.writes) assert.equal(typeof api.write[w.slice(6)], "function", w);
  // Nothing exposed beyond what is declared (no delete, newCanvas, openCanvas).
  assert.deepEqual(Object.keys(api).filter((k) => k !== "__meta" && k !== "write").sort(), [...entry.reads].sort());
  assert.deepEqual(Object.keys(api.write).map((k) => "write." + k).sort(), [...entry.writes].sort());
  const help = api.__meta.help();
  assert.equal(typeof help, "string");
  for (const name of [...entry.reads, ...entry.writes]) assert.ok(help.includes(name), `help mentions ${name}`);
});

test("re-running replaces cleanly and cancels pending waits of the old copy", async () => {
  const dist = readDist();
  const { ctx, api: first } = installOn();
  // window.ideas is absent, so this read is waiting (up to 2 s) inside the old copy.
  const started = Date.now();
  const pending = first.getCanvas();
  const res2 = plain(runDist(dist, ctx));
  assert.equal(res2.ok, true);
  const second = ctx.__agentHelpers[DOMAIN];
  assert.notEqual(second, first, "a fresh api object");
  assert.deepEqual(Object.keys(ctx.__agentHelpers), [DOMAIN], "no duplicate entries");
  const r = plain(await pending);
  assert.equal(r.ok, false);
  assert.equal(r.reason, "no-ideas-api");
  assert.ok(Date.now() - started < 1000, "the old wait was torn down rather than timing out");
  // __teardown is internal and not enumerable, so it never shows up as a tool.
  assert.equal(Object.keys(second).includes("__teardown"), false);
});

test("an inconsistent API installs nothing and removes the previous copy (R10)", () => {
  const dist = readDist();
  const { ctx } = installOn();
  assert.ok(ctx.__agentHelpers[DOMAIN]);
  const tampered = dist.replace("    getChanges: getChanges,\n", "    getChanges: getChanges,\n    undeclared: function () {},\n");
  assert.notEqual(tampered, dist);
  const res = plain(runDist(tampered, ctx));
  assert.equal(res.ok, false);
  assert.equal(res.reason, "bad-helper");
  assert.match(res.detail, /undeclared/);
  assert.equal(ctx.__agentHelpers[DOMAIN], undefined);
});

test("a tool called after the page leaves the canvas path refuses with wrong-host", async () => {
  const { ideas } = stubIdeas();
  const { ctx, api } = installOn({ ideas });
  ctx.location.pathname = "/somewhere-else/";
  assert.deepEqual(plain(await api.listNodes()), { ok: false, reason: "wrong-host" });
});
