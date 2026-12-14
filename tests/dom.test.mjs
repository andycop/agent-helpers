// _lib/dom.js utilities, loaded on their own into a vm context. These cover
// the parts that do not need a real DOM; tests/browser/dom.fixture.mjs runs
// byRole, accName, waitFor and settle against a real page (npm run test:fixture).

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import vm from "node:vm";
import { REPO_ROOT, readText } from "../tools/lib.mjs";

function loadDom(extra = {}) {
  const ctx = vm.createContext({ setTimeout, clearTimeout, ...extra });
  vm.runInContext(readText(join(REPO_ROOT, "helpers", "_lib", "dom.js")) + "\nthis.__dom = __dom;", ctx);
  return ctx.__dom;
}

test("waitFor resolves with the predicate's value", async () => {
  const dom = loadDom();
  let n = 0;
  const v = await dom.waitFor(() => (++n >= 3 ? { found: n } : null), { interval: 10 });
  assert.equal(v.found, 3);
});

test("waitFor treats a throwing predicate as not yet, then times out with code timeout", async () => {
  const dom = loadDom();
  await assert.rejects(dom.waitFor(() => { throw new Error("x"); }, { timeout: 60, interval: 10 }), (e) => e.code === "timeout");
});

test("teardown cancels pending waits", async () => {
  const dom = loadDom();
  const p = dom.waitFor(() => false, { timeout: 5000, interval: 10 });
  dom.teardown();
  await assert.rejects(p, (e) => e.code === "torn-down");
});

test("fiberProps reads React props keys, or returns null", () => {
  const dom = loadDom();
  assert.deepEqual(dom.fiberProps({ "__reactProps$abc": { id: 7 } }), { id: 7 });
  assert.deepEqual(dom.fiberProps({ "__reactFiber$abc": { memoizedProps: { id: 8 } } }), { id: 8 });
  assert.equal(dom.fiberProps({}), null);
  assert.equal(dom.fiberProps(null), null);
});

test("scrollUntil scrolls until the predicate holds, and stops at the end", async () => {
  const dom = loadDom();
  const box = { scrollTop: 0, clientHeight: 100 };
  const hit = await dom.scrollUntil(box, () => (box.scrollTop >= 240 ? "seen" : null), { interval: 1 });
  assert.equal(hit, "seen");
  const stuck = { clientHeight: 100, get scrollTop() { return 0; }, set scrollTop(v) {} };
  assert.equal(await dom.scrollUntil(stuck, () => null, { interval: 1 }), null);
});

test("settle without MutationObserver waits quietMs and resolves settled", async () => {
  const dom = loadDom();
  const t0 = Date.now();
  assert.deepEqual({ ...(await dom.settle({ quietMs: 30 })) }, { settled: true });
  assert.ok(Date.now() - t0 >= 25);
});

test("roleOf and accName on minimal element stand-ins", () => {
  const dom = loadDom();
  const el = (tag, attrs = {}, text = "") => ({
    nodeType: 1,
    tagName: tag,
    textContent: text,
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    hasAttribute: (k) => k in attrs
  });
  assert.equal(dom.roleOf(el("BUTTON", {}, "Save")), "button");
  assert.equal(dom.roleOf(el("A", { href: "/x" })), "link");
  assert.equal(dom.roleOf(el("A")), null);
  assert.equal(dom.roleOf(el("DIV", { role: "tab selected" })), "tab");
  assert.equal(dom.roleOf(el("INPUT", { type: "search" })), "searchbox");
  assert.equal(dom.roleOf(el("INPUT", { type: "hidden" })), null);
  assert.equal(dom.accName(el("BUTTON", { "aria-label": "Close dialog" }, "X")), "Close dialog");
  assert.equal(dom.accName(el("BUTTON", {}, "  Save   now ")), "Save now");
  assert.equal(dom.accName(el("INPUT", { type: "text", placeholder: "Search" })), "Search");
});

test("allByRole name matching: a RegExp from another realm works, and a g flag does not skip matches", () => {
  const dom = loadDom();
  const el = (text) => ({ nodeType: 1, tagName: "BUTTON", textContent: text, getAttribute: () => null, hasAttribute: () => false, closest: () => null });
  const root = { querySelectorAll: () => [el("Save"), el("Save draft"), el("Cancel"), el("Save")] };
  // This regex is created in the test's realm, not the vm context's.
  assert.equal(dom.allByRole("button", /^save/i, { within: root, includeHidden: true }).length, 3);
  const g = /^save/gi;
  assert.equal(dom.allByRole("button", g, { within: root, includeHidden: true }).length, 3);
  assert.equal(dom.allByRole("button", g, { within: root, includeHidden: true }).length, 3, "same result on reuse");
  assert.equal(dom.allByRole("button", "save", { within: root, includeHidden: true }).length, 2);
});
