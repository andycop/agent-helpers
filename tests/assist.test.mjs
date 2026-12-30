// The generic helper _assist without a browser: its built dist in a vm
// context with a fake DOM (tests/_fakedom.mjs). Numbering, placement, the
// record of outcomes, redraws and teardown. What needs real layout is in
// tests/browser/_assist.fixture.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, plain, readManifest, runDist } from "./_util.mjs";
import { El, fakePage } from "./_fakedom.mjs";

const DIST = readFileSync(join(REPO_ROOT, "helpers", "_assist", "dist", "index.js"), "utf8");
const ENTRY = readManifest().helpers._assist;

function setup(hostname) {
  const p = fakePage(hostname);
  p.res = plain(runDist(DIST, p.ctx));
  p.api = p.ctx.__agentHelpers._assist;
  p.call = async (tool, ...a) => {
    const r = await p.api[tool](...a);
    assert.ok(JSON.stringify(r).length <= 950, `${tool}: over the output cap`);
    return plain(r);
  };
  p.press = (n, label) => p.host(n).shadowRoot.all().find((e) => e.tagName === "BUTTON" && e.textContent === label).click();
  p.box = (n) => p.host(n).shadowRoot.children[1];
  p.frame = (n) => p.host(n).shadowRoot.children[0];
  return p;
}
const button = (id, text = id, rect) => { const b = new El("button", { id }, text); if (rect) b.rect = rect; return b; };

test("installs on unrelated hosts with the tools the manifest declares, all reads", () => {
  for (const h of ["www.first-site.example", "intranet.other.test", "localhost"]) {
    const p = setup(h);
    assert.deepEqual(p.res, { ok: true, domain: "_assist", version: ENTRY.version, reads: ENTRY.coreReads, writes: [] });
    for (const t of ENTRY.coreReads) assert.ok(ENTRY.help.includes(t + "("), `help mentions ${t}`);
    assert.deepEqual(p.live(), [0, 0, 0], "nothing runs before the first pin");
  }
});

test("the bubble goes right of the target, else left, else below, else above; the frame surrounds it", async () => {
  const p = setup();
  const size = { width: 100, height: 40 };
  const cases = [
    [{ left: 100, top: 100, width: 100, height: 30 }, ["212px", "100px"]],
    [{ left: 850, top: 100, width: 100, height: 30 }, ["738px", "100px"]],
    [{ left: 5, top: 100, width: 990, height: 30 }, ["8px", "142px"]],
    [{ left: 5, top: 740, width: 990, height: 30 }, ["8px", "688px"]],
    [{ left: 100, top: 790, width: 100, height: 30 }, ["212px", "752px"]]
  ];
  for (const [rect, at] of cases) {
    const t = p.add(button("t", "T", rect));
    await p.call("pin", "#t", "x");
    p.box(1).rect = { left: 0, top: 0, ...size };
    p.fire("scroll");
    assert.deepEqual([p.box(1).style.left, p.box(1).style.top], at, JSON.stringify(rect));
    const f = p.frame(1).style;
    assert.deepEqual([f.left, f.top, f.width, f.height], [rect.left - 5 + "px", rect.top - 5 + "px", rect.width + 4 + "px", rect.height + 4 + "px"]);
    await p.call("clear");
    t.remove();
  }
});

test("every style is set by property and important; no style attribute, markup or handler attribute is written", async () => {
  const p = setup();
  p.add(button("t"));
  const evil = '<img src=x onerror="alert(1)">';
  await p.call("pin", "#t", evil, { from: "<b>M</b>" });
  const h = p.host(1);
  const els = [h, ...h.shadowRoot.all()];
  for (const e of els) {
    assert.ok(["DIV", "B", "BUTTON"].includes(e.tagName), e.tagName);
    assert.deepEqual(Object.keys(e.attrs).filter((k) => k !== "data-agent-pin"), []);
    for (const [k, v, prio] of e.declared) assert.ok(v !== undefined && prio === "important", k);
  }
  assert.equal(h.style.all, "initial");
  assert.ok(h.shadowRoot.textContent.includes(evil) && h.shadowRoot.textContent.includes("<b>M</b> 1"));
  assert.deepEqual([p.body.children[0].attrs, p.body.children[0].declared], [{ id: "t" }, []], "the target is untouched");
});

test("numbers: the lowest free one, six at most; outcomes are recorded once, five to a result", async () => {
  const p = setup();
  p.add(button("t", 'Say "hi" | \\ now'));
  const on = "button: Say 'hi' ' ' now";
  for (let i = 1; i <= 6; i++) assert.equal((await p.call("pin", "#t", "n" + i)).pin, i);
  assert.deepEqual(await p.call("pin", "#t", "n7"), { ok: false, reason: "busy", error: "6 pins at most" });
  p.press(3, "Close");
  await p.call("unpin", 5);
  assert.equal((await p.call("pin", "#t", "again")).pin, 3);
  assert.deepEqual((await p.call("list")).lines.map((l) => l[0]).sort().join(""), "12346");
  assert.deepEqual(await p.call("changes"), { ok: true, lines: [`3|closed|person|${on}`, `5|cleared|agent|${on}`], left: 0 });
  p.press(6, "Clear all");
  assert.deepEqual([p.hosts().length, p.live()], [0, [0, 0, 0]], "no listener or timer without a pin");
  assert.deepEqual([await p.call("changes"), await p.call("changes")].map((r) => [r.lines.length, r.left]), [[5, 0], [0, 0]]);
  for (let i = 0; i < 50; i++) { await p.call("pin", "#t", "x"); await p.call("clear"); }
  assert.equal((await p.call("changes")).left, 35, "the record keeps the last 40");
  assert.deepEqual(await p.call("unpin", 1), { ok: false, reason: "not-found" });
});

test("not shown while the target is off screen or hidden; the host is put back on top when it shows again", async () => {
  const p = setup();
  const t = p.add(button("t"));
  await p.call("pin", "#t", "x");
  assert.equal(p.host(1).popped, 1);
  const h = p.host(1);
  t.rect = { left: 100, top: -200, width: 100, height: 30 };
  p.fire("scroll");
  assert.deepEqual([p.hosts().length, (await p.call("list")).lines], [0, ["1|off screen|button: t"]]);
  t.rect = { left: 100, top: 200, width: 100, height: 30 };
  p.fire("scroll");
  assert.equal(p.host(1), h);
  assert.equal(h.popped, 2);
  t.shown = false;
  p.tick();
  assert.equal(p.hosts().length, 0);
  p.tick(60000);
  assert.equal((await p.call("list")).lines.length, 1, "hidden is not gone");
});

test("a redrawn target is found again; a neighbour is not taken for it; after 5 s without it the pin goes", async () => {
  const p = setup();
  const [a, b] = [new El("li", {}, "Order 1"), new El("li", {}, "Order 2")];
  p.add(a, b);
  const r = await p.call("pin", "li", "x");
  assert.equal(r.note, "2 matched: pinned number 1");
  a.remove();
  const again = new El("li", {}, "Order 1");
  again.rect = { left: 300, top: 300, width: 50, height: 20 };
  p.add(again);
  p.tick();
  assert.equal(p.frame(1).style.left, "295px");
  again.remove();
  p.tick();
  assert.equal(p.hosts().length, 0, "Order 2 is left alone");
  p.tick(4000);
  assert.deepEqual((await p.call("list")).lines, ["1|off screen|li: Order 1"]);
  p.tick(2000);
  assert.deepEqual((await p.call("changes")).lines, ["1|gone|page|li: Order 1"]);
  assert.deepEqual(p.live(), [0, 0, 0]);
  // The only match, redrawn with other words, is still the target.
  p.add(button("count", "Basket (1)"));
  await p.call("pin", "#count", "x");
  p.body.querySelectorAll("#count")[0].remove();
  p.add(button("count", "Basket (2)"));
  p.tick();
  assert.equal(p.hosts().length, 1);
});

test("in an open dialog the host is mounted in the dialog", async () => {
  const p = setup();
  const d = new El("dialog", { open: "" }, button("ok"));
  p.add(button("t"), d);
  await p.call("pin", "#ok", "x");
  await p.call("pin", "#t", "y");
  assert.equal(p.host(1).parentNode, d);
  assert.equal(p.host(2).parentNode, p.body);
});

test("a click in a bubble stops there", async () => {
  const p = setup();
  p.add(button("t"));
  await p.call("pin", "#t", "x");
  let heard = 0;
  p.body.addEventListener("click", () => heard++);
  for (const type of ["click", "mousedown", "pointerdown"]) {
    let stopped = false;
    p.host(1).dispatchEvent({ type, stopPropagation() { stopped = true; } });
    assert.ok(stopped, type);
  }
  assert.equal(heard, 0);
});

test("teardown on re-install: bubbles, listeners and timer go, and a waiting pin of the old copy is refused", async () => {
  const p = setup();
  p.add(button("t"));
  await p.call("pin", "#t", "x");
  assert.deepEqual(p.live(), [1, 1, 1]);
  const old = p.api.pin("#late", "y");
  assert.equal(runDist(DIST, p.ctx).ok, true);
  assert.deepEqual([p.hosts().length, p.live()], [0, [0, 0, 0]]);
  p.add(button("late"));
  assert.equal(plain(await old).reason, "replaced");
  assert.equal(p.hosts().length, 0);
});

test("bad input and page errors come back as results, never as a throw", async () => {
  const p = setup();
  p.add(button("t"));
  assert.equal((await p.call("pin", "[[", "x")).reason, "bad-input");
  assert.equal((await p.call("pin", { text: "" }, "x")).reason, "bad-input");
  assert.equal((await p.call("pin", "#t", "y".repeat(301))).reason, "bad-input");
  assert.deepEqual(await p.call("pin", "#nope", "x"), { ok: false, reason: "not-found", error: "0 visible matches" });
  p.body.children[0].scrollIntoView = () => { throw new Error("z".repeat(999)); };
  const r = await p.call("pin", "#t", "x");
  assert.deepEqual([r.reason, r.error.length], ["page-error", 200]);
});
