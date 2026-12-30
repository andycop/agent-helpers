// The generic helper _assist in a real browser, offline, on synthetic pages:
// a plain page, one whose CSS restyles everything, one with a strict Content
// Security Policy, one with a modal dialog. The bubbles are in open shadow
// roots, which Playwright's locators see through, so the person's clicks here
// are real mouse clicks at real positions.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, dists, launch, openOffline, page as fixture } from "./_browser.mjs";

const ID = "_assist";
const FILES = dists(ID);
const ENTRY = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8")).helpers[ID];
const URL_ = "https://shop.fixture.example/orders";
const CSP = { "content-security-policy": "default-src 'none'; style-src 'self'" };
const CAP = 950;

let browser;
before(async () => { browser = await launch(); });
after(async () => { if (browser) await browser.close(); });

// Open one page with the core installed. call() goes through JSON, as an
// agent's does, and holds every result to the output cap.
async function open(name = "assist-plain.html", { headers, url = URL_, install = true } = {}) {
  const o = await openOffline(browser, url, { [url]: { body: fixture(name), headers } });
  o.errors = [];
  o.page.on("pageerror", (e) => o.errors.push(String(e)));
  if (install) assert.equal((await o.page.evaluate(FILES.core)).ok, true);
  o.call = async (tool, ...args) => {
    const s = await o.page.evaluate(async ({ id, tool, args }) => {
      const f = tool.split(".").reduce((x, k) => x[k], window.__agentHelpers[id]);
      return JSON.stringify(await f(...args));
    }, { id: ID, tool, args });
    assert.ok(s.length <= CAP, `${tool}: ${s.length} characters`);
    return JSON.parse(s);
  };
  o.host = (n) => o.page.locator(`[data-agent-pin="${n}"]`);
  o.text = (n) => o.host(n).evaluate((h) => h.shadowRoot.textContent);
  o.press = (n, label) => o.host(n).getByRole("button", { name: label }).click();
  // What the overlay looks like: rectangles of the frame and the bubble.
  o.rects = (n) => o.host(n).evaluate((h) => {
    const r = (e) => { const b = e.getBoundingClientRect(); return { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height }; };
    const [frame, box] = h.shadowRoot.children;
    return { frame: r(frame), box: r(box) };
  });
  o.rect = (sel) => o.page.locator(sel).evaluate((e) => { const b = e.getBoundingClientRect(); return { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height }; });
  o.hosts = () => o.page.evaluate(() => document.querySelectorAll("[data-agent-pin]").length);
  o.close = () => o.context.close();
  return o;
}
const near = (a, b, what, by = 1.5) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a} is not near ${b}`);
// The frame surrounds the target, and the bubble does not cover it.
function around(t, r) {
  near(r.frame.left, t.left - 5, "frame left");
  near(r.frame.top, t.top - 5, "frame top");
  near(r.frame.right, t.right + 5, "frame right");
  near(r.frame.bottom, t.bottom + 5, "frame bottom");
  const apart = r.box.left >= t.right || r.box.right <= t.left || r.box.top >= t.bottom || r.box.bottom <= t.top;
  assert.ok(apart, `the bubble covers its target: ${JSON.stringify([t, r.box])}`);
}
async function until(fn, ms = 3000) {
  for (const end = Date.now() + ms; ; ) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await new Promise((f) => setTimeout(f, 50));
  }
}

test("installs on unrelated sites and a pin works on each", async () => {
  for (const url of [URL_, "https://intranet.other.test/a/b", "http://localhost.fixture.invalid/"]) {
    const o = await open("assist-plain.html", { url });
    try {
      assert.deepEqual(await o.call("pin", "#save", "Press this when you are done"), { ok: true, pin: 1, on: "button: Save changes" }, url);
      assert.equal(await o.hosts(), 1);
      assert.deepEqual(o.blocked.filter((u) => !u.endsWith("/favicon.ico")), [], "no request");
    } finally {
      await o.close();
    }
  }
});

test("a pin: a frame round the target, a bubble beside it with the number, the name and the text; the target itself is untouched", async () => {
  const o = await open();
  try {
    const before = await o.page.locator("#save").evaluate((e) => e.outerHTML);
    await o.call("pin", "#save", "Press this\n  when done", { from: "Claude" });
    assert.equal(await o.text(1), "Claude 1ClosePress this when done");
    around(await o.rect("#save"), await o.rects(1));
    assert.equal(await o.page.locator("#save").evaluate((e) => e.outerHTML), before);
    assert.equal(await o.page.locator("#save").evaluate((e) => getComputedStyle(e).outline), "1px dotted rgb(0, 0, 255)", "its own outline shows as before");
    assert.deepEqual(await o.call("unpin", 1), { ok: true });
    assert.equal(await o.hosts(), 0);
    assert.equal(await o.page.locator("#save").evaluate((e) => e.outerHTML), before);
  } finally {
    await o.close();
  }
});

test("text arrives as text: markup in the comment, the name and the target is inert", async () => {
  const o = await open();
  try {
    const evil = '<img src=x onerror="window.pwned=1"><script>window.pwned=2</script><style>*{display:none}</style>';
    await o.call("pin", "#save", evil, { from: "<b onclick=alert(1)>x</b>" });
    assert.ok((await o.text(1)).includes(evil));
    const tags = await o.host(1).evaluate((h) => [...new Set([...h.shadowRoot.querySelectorAll("*")].map((e) => e.tagName))].sort());
    assert.deepEqual(tags, ["B", "BUTTON", "DIV"]);
    await new Promise((f) => setTimeout(f, 200));
    assert.equal(await o.page.evaluate(() => window.pwned), undefined);
    assert.deepEqual(o.blocked.filter((u) => !u.endsWith("/favicon.ico")), [], "no image was requested");
  } finally {
    await o.close();
  }
});

test("targets: by text, by label, within a selector, the nth; how many matched; hidden ones do not count; a field's contents never match", async () => {
  const o = await open();
  try {
    const on = async (t) => { const r = await o.call("pin", t, "x"); await o.call("clear"); return r.ok ? [r.on, r.note] : r; };
    assert.deepEqual(await on({ text: "save CHANGES" }), ["button: Save changes", undefined], "the innermost element that shows the whole text");
    assert.deepEqual(await on({ text: "main menu" }), ["nav: Main menu", undefined], "an aria-label");
    assert.deepEqual(await on({ text: "email", selector: "input" }), ["input: Email address", undefined], "a label element");
    assert.deepEqual(await on({ text: "Delete" }), ["button: Delete", "3 matched: pinned number 1"]);
    assert.deepEqual(await on({ text: "Delete", nth: 3 }), ["button: Delete", "3 matched: pinned number 3"]);
    assert.deepEqual(await on({ selector: "li", text: "order 2" }), ["li: Order 2 Delete", undefined]);
    assert.deepEqual(await on({ selector: "#rows li" }), ["li: Order 1 Delete", "3 matched: pinned number 1"]);
    for (const t of [{ text: "Archive" }, { text: "Export all" }, "#tucked", { text: "typed@secret" }]) {
      const r = await on(t);
      assert.deepEqual([r.reason, r.error], ["not-found", "0 visible matches"], JSON.stringify(t));
    }
    // A long phrase is matched whole, not by a cut version of it.
    await o.page.evaluate(() => { document.getElementById("app").textContent = "word ".repeat(40) + "end"; });
    assert.equal((await on({ text: "word ".repeat(40) + "END" }))[1], undefined);
    assert.equal((await on({ text: "word ".repeat(41) + "end" })).reason, "not-found");
    assert.deepEqual(await on({ text: "Delete", nth: 4 }), { ok: false, reason: "not-found", error: "3 visible matches" });
  } finally {
    await o.close();
  }
});

test("bad input is refused at once; a target that is still loading is waited for", async () => {
  const o = await open();
  try {
    const t0 = Date.now();
    for (const [t, text] of [[null, "x"], [{}, "x"], [{ text: " " }, "x"], [["#save"], "x"], ["#save", ""], ["#save", null], ["#save", "y".repeat(301)], ["#save", { a: 1 }], ["##", "x"], [7, "x"]]) {
      assert.equal((await o.call("pin", t, text)).reason, "bad-input", JSON.stringify([t, String(text).slice(0, 9)]));
    }
    assert.ok(Date.now() - t0 < 1500, "no wait");
    assert.equal((await o.call("unpin", 3)).reason, "not-found");
    await o.page.evaluate(() => { setTimeout(() => { document.getElementById("app").innerHTML = "<button id=late>Late</button>"; }, 700); });
    assert.equal((await o.call("pin", "#late", "x")).on, "button: Late");
  } finally {
    await o.close();
  }
});

test("a target scrolled off is scrolled to; the pin follows on scroll and resize, and is not shown off screen", async () => {
  const o = await open();
  try {
    await o.page.evaluate(() => { document.documentElement.style.scrollBehavior = "smooth"; });
    await o.call("pin", "#far", "Down here");
    const t = await o.rect("#far");
    assert.ok(t.top > 0 && t.bottom < 720, "scrolled into view at once");
    around(t, await o.rects(1));
    await o.page.evaluate(() => window.scrollBy({ top: 120, behavior: "instant" }));
    assert.ok(await until(async () => Math.abs((await o.rects(1)).frame.top - ((await o.rect("#far")).top - 5)) < 1.5, 300), "follows a scroll within a few frames");
    await o.page.setViewportSize({ width: 500, height: 400 });
    await until(async () => Math.abs((await o.rects(1)).frame.width - (await o.rect("#far")).width - 10) < 1.5);
    around(await o.rect("#far"), await o.rects(1));
    await o.page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    assert.ok(await until(async () => (await o.hosts()) === 0), "out of the page while its target is off screen");
    assert.deepEqual((await o.call("list")).lines, ["1|off screen|p: Far down the page"]);
  } finally {
    await o.close();
  }
});

test("a page whose CSS restyles everything changes nothing in the bubble; the same bubble under a strict Content-Security-Policy", async () => {
  const look = (o) => o.host(1).evaluate((h) => {
    const pick = (e) => { const c = getComputedStyle(e); return [e.tagName, c.display, c.visibility, c.opacity, c.fontSize, c.fontFamily, c.color, c.backgroundColor, c.position, c.transform, c.letterSpacing, c.textTransform, c.border, e.offsetWidth, e.offsetHeight].join(" / "); };
    return [...h.shadowRoot.querySelectorAll("*")].slice(1).map(pick);
  });
  const looks = [];
  for (const [name, headers] of [["assist-plain.html"], ["assist-hostile.html"], ["assist-plain.html", CSP]]) {
    const o = await open(name, { headers });
    try {
      assert.equal((await o.call("pin", "#save", "Looks the same everywhere")).ok, true, name);
      around(await o.rect("#save"), await o.rects(1));
      looks.push(await look(o));
      if (headers) {
        assert.equal(await o.page.evaluate(() => { const e = document.createElement("p"); e.setAttribute("style", "color: red"); return e.style.color; }), "", "the policy really refuses style attributes");
      }
      assert.deepEqual(await o.host(1).evaluate((h) => [getComputedStyle(h).opacity, h.matches(":popover-open")]), ["1", true]);
      await o.press(1, "Close");
      assert.equal(await o.hosts(), 0);
    } finally {
      await o.close();
    }
  }
  assert.deepEqual(looks[1], looks[0], "hostile CSS");
  assert.deepEqual(looks[2], looks[0], "strict CSP");
});

test("a modal dialog: the pin lives in it, the person can use it, and the dialog's transform and overflow do not move or clip it", async () => {
  const o = await open("assist-dialog.html");
  try {
    await o.call("pin", "#behind", "Not in the dialog");
    await o.page.evaluate(() => document.getElementById("d").showModal());
    const r = await o.call("pin", { text: "Agree to this" }, "Read it first");
    assert.deepEqual([r.ok, r.pin], [true, 2]);
    assert.equal(await o.host(2).evaluate((h) => h.parentNode.id), "d");
    around(await o.rect("#ok"), await o.rects(2));
    await o.press(2, "Close");
    assert.deepEqual((await o.call("changes")).lines, ["2|closed|person|button: Agree to this"]);
    assert.equal(await o.page.evaluate(() => document.getElementById("d").open), true, "the dialog stays open");
    // Closed and opened again, the dialog does not cover its pin.
    await o.call("clear");
    await o.call("pin", "#ok", "x");
    await o.page.evaluate(() => document.getElementById("d").close());
    assert.ok(await until(async () => (await o.hosts()) === 0));
    assert.match((await o.call("list")).lines[0], /^1\|off screen/);
    await o.page.evaluate(() => document.getElementById("d").showModal());
    assert.ok(await until(async () => (await o.hosts()) === 1));
    await o.press(1, "Close");
    assert.equal(await o.hosts(), 0);
  } finally {
    await o.close();
  }
});

test("a redrawn target is found again without a scroll; a pin does not jump to a neighbour; a target that stays gone drops its pin", async () => {
  const o = await open();
  try {
    await o.call("pin", "#save", "Still here");
    await o.call("pin", { selector: "#rows li" }, "This order");
    await o.page.evaluate(() => {
      document.getElementById("save").outerHTML = "<p style='height:200px'>moved</p><button id=save>Save changes</button>";
      document.querySelector("#rows li").remove();
    });
    assert.ok(await until(async () => Math.abs((await o.rects(1)).frame.top - ((await o.rect("#save")).top - 5)) < 1.5), "follows the new element");
    assert.deepEqual((await o.call("list")).lines[1], "2|off screen|li: Order 1 Delete", "order 2 is not order 1");
    // The page throws the overlay away with everything else: it comes back.
    await o.page.evaluate(() => document.querySelector("[data-agent-pin='1']").remove());
    assert.ok(await until(async () => (await o.hosts()) === 1));
    assert.ok(await until(async () => (await o.call("list")).lines.length === 1, 8000), "gone after a while");
    assert.deepEqual(await o.call("changes"), { ok: true, lines: ["2|gone|page|li: Order 1 Delete"], left: 0 });
    assert.deepEqual((await o.call("list")).lines, ["1|shown|button: Save changes"]);
  } finally {
    await o.close();
  }
});

test("six pins at most, the lowest free number first; Close and Clear all are heard in changes(), once", async () => {
  const o = await open();
  try {
    for (let i = 1; i <= 6; i++) assert.equal((await o.call("pin", "h1", "pin " + i)).pin, i);
    assert.equal((await o.call("pin", "h1", "one more")).reason, "busy");
    await o.press(6, "Close");
    await o.call("unpin", 2);
    assert.equal((await o.call("pin", "#cancel", "again")).pin, 2);
    assert.deepEqual((await o.call("changes")).lines, ["6|closed|person|h1: Orders", "2|cleared|agent|h1: Orders"]);
    assert.deepEqual((await o.call("changes")).lines, []);
    await o.press(5, "Clear all");
    assert.equal(await o.hosts(), 0);
    const { lines } = await o.call("changes");
    assert.equal(lines.length, 5);
    assert.ok(lines.every((l) => l.includes("|closed|person|")));
  } finally {
    await o.close();
  }
});

test("a click in a bubble is not a click on the page, and an idle page sees no mutations from a pin", async () => {
  const o = await open();
  try {
    await o.page.evaluate(() => {
      window.heard = [];
      for (const t of ["click", "mousedown", "pointerdown"]) document.addEventListener(t, () => window.heard.push(t));
    });
    await o.call("pin", "#save", "x");
    await o.page.evaluate(() => {
      window.muts = 0;
      new MutationObserver((l) => { window.muts += l.length; }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    });
    await new Promise((f) => setTimeout(f, 1300));
    assert.equal(await o.page.evaluate(() => window.muts), 0);
    await o.press(1, "Close");
    assert.deepEqual(await o.page.evaluate(() => window.heard), []);
  } finally {
    await o.close();
  }
});

test("teardown: installing again leaves no bubble, listener or timer of the old copy, and a pin still waiting is refused", async () => {
  const o = await open("assist-plain.html", { install: false });
  try {
    await o.page.evaluate(() => {
      window.live = new Map();
      const { addEventListener: a, removeEventListener: r, setInterval: s, clearInterval: c } = window;
      window.addEventListener = (t, f, o) => { live.set(t, (live.get(t) || 0) + 1); a.call(window, t, f, o); };
      window.removeEventListener = (t, f, o) => { live.set(t, live.get(t) - 1); r.call(window, t, f, o); };
      window.setInterval = (...x) => { live.set("timer", (live.get("timer") || 0) + 1); return s(...x); };
      window.clearInterval = (...x) => { live.set("timer", live.get("timer") - 1); return c(...x); };
    });
    const html = await o.page.evaluate(() => document.documentElement.outerHTML);
    const counts = () => o.page.evaluate(() => Object.fromEntries(window.live));
    await o.page.evaluate(FILES.core);
    assert.deepEqual(await counts(), {}, "nothing runs before the first pin");
    await o.call("pin", "#save", "x");
    await o.call("pin", "#cancel", "y");
    assert.deepEqual(await counts(), { scroll: 1, resize: 1, timer: 1 });
    await o.page.evaluate(() => { window.waiting = window.__agentHelpers._assist.pin("#never", "z"); });
    await o.page.evaluate(FILES.core);
    assert.deepEqual(await counts(), { scroll: 0, resize: 0, timer: 0 });
    assert.equal(await o.page.evaluate(() => document.documentElement.outerHTML), html, "the page is as it was");
    assert.equal((await o.page.evaluate(() => window.waiting)).reason, "replaced");
    assert.equal(await o.hosts(), 0);
    assert.deepEqual((await o.call("list")).lines, []);
    assert.deepEqual((await o.call("changes")).lines, []);
  } finally {
    await o.close();
  }
});

test("results stay within the cap with long, awkward names: list whole, changes in parts", async () => {
  const o = await open();
  try {
    await o.page.evaluate(() => {
      document.getElementById("app").innerHTML = "<button id=ugly></button>";
      document.getElementById("ugly").textContent = '"\\|\u0001'.repeat(60) + "z";
    });
    for (let i = 0; i < 6; i++) assert.equal((await o.call("pin", "#ugly", '"'.repeat(300), { from: '"'.repeat(99) })).ok, true);
    assert.equal((await o.call("list")).lines.length, 6);
    await o.call("clear");
    let n = 0, r;
    do { r = await o.call("changes"); n += r.lines.length; assert.ok(r.lines.length > 0); } while (r.left);
    assert.equal(n, 6);
  } finally {
    await o.close();
  }
});

test("the snippets take the id as their domain; a stored copy is per origin", async () => {
  const snip = (name, pairs) => pairs.reduce((s, [a, b]) => s.replace(a, () => b), readFileSync(join(ROOT, "skill", "agent-helpers", "snippets", name + ".js"), "utf8"));
  const D = ['"<DOMAIN>"', JSON.stringify(ID)];
  const install = snip("install", [D, ['"<UNIT>"', '"core"'], ['"<SHA256>"', JSON.stringify(ENTRY.sha256)], ["<SOURCE>", FILES.core]]);
  const restore = snip("restore", [D, [/\[\["core", "<SHA256>"\].*\]\]/, JSON.stringify([["core", ENTRY.sha256]])]]);
  const other = "https://intranet.other.test/";
  const next = "https://shop.fixture.example/next";
  const html = fixture("assist-plain.html");
  const o = await openOffline(browser, URL_, { [URL_]: html, [next]: html, [other]: html });
  try {
    const r = await o.page.evaluate(install);
    assert.deepEqual([r.ok, r.stored, r.result.domain], [true, true, ID]);
    await o.page.evaluate(() => window.__agentHelpers._assist.pin("#save", "x"));
    await o.page.goto(next);
    assert.equal(await o.page.evaluate(() => document.querySelectorAll("[data-agent-pin]").length), 0, "pins do not survive navigation");
    assert.deepEqual((await o.page.evaluate(restore)).restored, ["core"]);
    assert.equal((await o.page.evaluate(() => window.__agentHelpers._assist.pin("#save", "x"))).ok, true);
    await o.page.goto(other);
    assert.deepEqual((await o.page.evaluate(restore)).missing, ["core"], "another site has no stored copy");
    assert.equal((await o.page.evaluate(install)).ok, true);
    assert.deepEqual(await o.page.evaluate(snip("clear", [D])), { ok: true, removed: ["core"] });
  } finally {
    await o.context.close();
  }
});
