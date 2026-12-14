// _lib/dom.js in a real browser DOM: roles, accessible names, hidden-element
// handling, waitFor and settle. The vm-based tests/dom.test.mjs can only use
// stand-in objects; this covers what needs layout, CSS and MutationObserver.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, launch, openOffline } from "./_browser.mjs";

const DOM_JS = readFileSync(join(ROOT, "helpers", "_lib", "dom.js"), "utf8");
const URL_ = "https://fixture.invalid/dom";
const HTML = [
  "<!DOCTYPE html><html lang=\"en\"><head><title>dom fixture</title>",
  "<style>.gone { display: none; } .ghost { visibility: hidden; }</style></head><body>",
  "<header><h1>Main title</h1></header>",
  "<nav aria-labelledby=\"nav-title\"><h2 id=\"nav-title\">Site <em>navigation</em></h2><a href=\"/a\">Alpha link</a> <a>No href</a></nav>",
  "<main>",
  "<div class=\"mw-heading\"><h2 id=\"Early_life\">Early life</h2><span class=\"edit\"><a href=\"/edit\">edit</a></span></div>",
  "<h3>Child <span>heading</span></h3>",
  "<div role=\"heading\" aria-level=\"4\">Div heading</div>",
  "<button aria-label=\"Close dialog\">X</button>",
  "<button>  Save   now </button>",
  "<button class=\"gone\">Hidden by CSS</button>",
  "<button hidden>Hidden attribute</button>",
  "<div aria-hidden=\"true\"><button>Inside aria-hidden</button></div>",
  "<button class=\"ghost\">Invisible</button>",
  "<label for=\"q\">Search the site</label><input id=\"q\" type=\"search\">",
  "<label>Your name <input id=\"name\" type=\"text\"></label>",
  "<input id=\"pw\" type=\"password\" aria-label=\"Secret\">",
  "<input type=\"submit\" value=\"Send form\">",
  "<input type=\"text\" placeholder=\"Placeholder only\">",
  "<img alt=\"A diagram\"><img alt=\"\">",
  "<table><tr><th scope=\"row\">Born</th><td>1815</td></tr><tr><th>Col</th></tr></table>",
  "<section aria-label=\"Named region\"><p>x</p></section><section><p>unnamed</p></section>",
  "</main></body></html>"
].join("\n");

let browser;
let ctx;
let page;

before(async () => {
  browser = await launch();
  ({ context: ctx, page } = await openOffline(browser, URL_, { [URL_]: HTML }));
  await page.evaluate("(function () {\n" + DOM_JS + "\nwindow.__domUnderTest = __dom;\nreturn true;\n})()");
});

after(async () => {
  if (ctx) await ctx.close();
  if (browser) await browser.close();
});

// Describe matched elements as "TAG#id:text" so results are plain data.
function run(fn, arg) {
  return page.evaluate(
    ({ src, arg }) => {
      const d = window.__domUnderTest;
      const desc = (el) => (el ? el.tagName + (el.id ? "#" + el.id : "") + ":" + (el.textContent || el.getAttribute("alt") || el.getAttribute("value") || "").replace(/\s+/g, " ").trim() : null);
      // The test body arrives as source text and is compiled here, in the page.
      const body = (0, eval)("(" + src + ")");
      return body(d, desc, arg);
    },
    { src: fn.toString(), arg }
  );
}

test("allByRole('heading') finds h1-h6 and role=heading, in document order, skipping hidden ones", async () => {
  const got = await run((d, desc) => d.allByRole("heading").map(desc));
  assert.deepEqual(got, ["H1:Main title", "H2#nav-title:Site navigation", "H2#Early_life:Early life", "H3:Child heading", "DIV:Div heading"]);
});

test("byRole with a name: whole-name, case and whitespace insensitive; substring; RegExp; within", async () => {
  const got = await run((d, desc) => ({
    exact: desc(d.byRole("heading", "early LIFE")),
    nested: desc(d.byRole("heading", "Child heading")),
    partialMiss: desc(d.byRole("heading", "Early")),
    partial: desc(d.byRole("heading", "Early", { exact: false })),
    regex: desc(d.byRole("button", /^save/i)),
    within: d.allByRole("link", null, { within: document.querySelector("nav") }).map(desc),
    noHref: d.allByRole("link").map(desc)
  }));
  assert.deepEqual(got, {
    exact: "H2#Early_life:Early life",
    nested: "H3:Child heading",
    partialMiss: null,
    partial: "H2#Early_life:Early life",
    regex: "BUTTON:Save now",
    within: ["A:Alpha link"],
    noHref: ["A:Alpha link", "A:edit"]
  });
});

test("hidden elements: CSS display, hidden attribute, aria-hidden and visibility are skipped unless includeHidden", async () => {
  const got = await run((d) => ({
    visible: d.allByRole("button").map((b) => d.accName(b)),
    all: d.allByRole("button", null, { includeHidden: true }).length
  }));
  assert.deepEqual(got.visible, ["Close dialog", "Save now", "Send form"]);
  assert.equal(got.all, 7);
});

test("accName: aria-labelledby, aria-label, label[for], wrapping label, alt, input value, placeholder", async () => {
  const got = await run((d) => ({
    nav: d.accName(document.querySelector("nav")),
    close: d.accName(document.querySelector("button[aria-label]")),
    search: d.accName(document.getElementById("q")),
    name: d.accName(document.getElementById("name")),
    submit: d.accName(document.querySelector("input[type=submit]")),
    placeholder: d.accName(document.querySelector("input[placeholder]")),
    img: d.accName(document.querySelector("img[alt='A diagram']")),
    byLabel: d.byRole("searchbox", "Search the site") === document.getElementById("q"),
    byWrap: d.byRole("textbox", "Your name") === document.getElementById("name")
  }));
  assert.deepEqual(got, {
    nav: "Site navigation",
    close: "Close dialog",
    search: "Search the site",
    name: "Your name",
    submit: "Send form",
    placeholder: "Placeholder only",
    img: "A diagram",
    byLabel: true,
    byWrap: true
  });
});

test("roleOf: landmarks, images, table headers, and credential inputs get no role (R6)", async () => {
  const got = await run((d) => ({
    header: d.roleOf(document.querySelector("header")),
    nav: d.roleOf(document.querySelector("nav")),
    main: d.roleOf(document.querySelector("main")),
    img: d.roleOf(document.querySelector("img[alt='A diagram']")),
    decorative: d.roleOf(document.querySelector("img[alt='']")),
    rowHeader: d.roleOf(document.querySelector("th[scope=row]")),
    colHeader: d.roleOf(document.querySelectorAll("th")[1]),
    region: d.roleOf(document.querySelector("section[aria-label]")),
    plainSection: d.roleOf(document.querySelectorAll("section")[1]),
    secret: d.roleOf(document.getElementById("pw")),
    textboxes: d.allByRole("textbox").map((e) => e.id || "(placeholder)")
  }));
  assert.deepEqual(got, {
    header: "banner",
    nav: "navigation",
    main: "main",
    img: "img",
    decorative: "presentation",
    rowHeader: "rowheader",
    colHeader: "columnheader",
    region: "region",
    plainSection: null,
    secret: null,
    textboxes: ["name", "(placeholder)"]
  });
});

test("waitFor resolves when an element appears later", async () => {
  const got = await run(async (d) => {
    setTimeout(() => {
      const p = document.createElement("p");
      p.id = "late";
      p.textContent = "late";
      document.body.appendChild(p);
    }, 150);
    const t0 = performance.now();
    const el = await d.waitFor(() => document.getElementById("late"), { timeout: 3000, interval: 25 });
    return { id: el.id, waited: performance.now() - t0 };
  });
  assert.equal(got.id, "late");
  assert.ok(got.waited >= 100, String(got.waited));
});

test("settle: quiet page settles after quietMs; mutations postpone it; endless mutations hit the timeout", async () => {
  const got = await run(async (d) => {
    let t0 = performance.now();
    const quiet = await d.settle({ quietMs: 100, timeout: 2000 });
    const quietMs = performance.now() - t0;

    // Mutate for about 300 ms, then stop: settles about quietMs after the last change.
    const box = document.createElement("div");
    document.body.appendChild(box);
    let n = 0;
    const burst = setInterval(() => { box.textContent = String(++n); if (n >= 6) clearInterval(burst); }, 50);
    t0 = performance.now();
    const afterBurst = await d.settle({ quietMs: 120, timeout: 3000 });
    const burstMs = performance.now() - t0;

    // Never quiet: resolves settled false at the timeout.
    const forever = setInterval(() => { box.textContent = String(++n); }, 30);
    t0 = performance.now();
    const noisy = await d.settle({ quietMs: 200, timeout: 500 });
    const noisyMs = performance.now() - t0;
    clearInterval(forever);
    return { quiet: quiet.settled, quietMs, afterBurst: afterBurst.settled, burstMs, noisy: noisy.settled, noisyMs };
  });
  assert.equal(got.quiet, true);
  assert.ok(got.quietMs >= 90 && got.quietMs < 1000, String(got.quietMs));
  assert.equal(got.afterBurst, true);
  assert.ok(got.burstMs >= 350, "waited for the burst to end: " + got.burstMs);
  assert.equal(got.noisy, false);
  assert.ok(got.noisyMs >= 480 && got.noisyMs < 1500, String(got.noisyMs));
});

test("teardown cancels a pending settle and waitFor", async () => {
  const got = await run(async (d) => {
    const w = d.waitFor(() => false, { timeout: 5000 }).then(() => "resolved", (e) => e.code);
    const s = d.settle({ quietMs: 4000, timeout: 5000 });
    d.teardown();
    return { wait: await w, settle: (await s).settled };
  });
  assert.deepEqual(got, { wait: "torn-down", settle: false });
});
