// Contract test for the cgamanagement.co.uk helper, run against the LIVE site
// in a real browser (spec section 7). Read tools only: write tools are never
// called against the live site.
//
// The dist is injected the way an agent does it: the file is read as text and
// the source string is evaluated in the page. No script tag, no URL.
//
// Browser: playwright-core's cached Chromium by default. Set
// CONTRACT_CHROME=/path/to/chrome to use another binary; if the bundled one
// fails to launch, /usr/bin/google-chrome-stable is tried.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { chromium } from "playwright-core";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const DOMAIN = "cgamanagement.co.uk";
const CANVAS_URL = "https://cgamanagement.co.uk/tools/idea-canvas/";
const DIST = readFileSync(join(HERE, "dist", "index.js"), "utf8");
const ENTRY = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8")).helpers[DOMAIN];
// Honest, generic identification: no personal details, no browser disguise.
const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 agent-helpers-contract-test/1.0";

let browser;

async function launch() {
  const fallbacks = [process.env.CONTRACT_CHROME, undefined, "/usr/bin/google-chrome-stable"];
  let lastErr;
  for (const executablePath of fallbacks) {
    if (executablePath && !existsSync(executablePath)) continue;
    try {
      return await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

async function freshPage(url) {
  const context = await browser.newContext({ userAgent: USER_AGENT });
  const page = await context.newPage();
  await page.goto(url, { waitUntil: "load", timeout: 30000 });
  return { context, page };
}

// Evaluate the dist source text in the page, exactly as the agent's
// JavaScript tool would. page.evaluate(string) evaluates an expression; the
// IIFE's return value is the install result.
function inject(page) {
  return page.evaluate(DIST);
}

before(async () => {
  assert.equal(createHash("sha256").update(readFileSync(join(HERE, "dist", "index.js"))).digest("hex"), ENTRY.sha256, "dist matches the manifest hash");
  browser = await launch();
});

after(async () => {
  if (browser) await browser.close();
});

test("installs on the live canvas and __meta matches the manifest", async () => {
  const { context, page } = await freshPage(CANVAS_URL);
  try {
    await page.waitForFunction(() => window.ideas && typeof window.ideas.get === "function", null, { timeout: 15000 });
    const res = await inject(page);
    assert.deepEqual(res, { ok: true, domain: DOMAIN, version: ENTRY.version, reads: ENTRY.reads, writes: ENTRY.writes });

    const meta = await page.evaluate((d) => {
      const h = window.__agentHelpers[d];
      return {
        domain: h.__meta.domain,
        version: h.__meta.version,
        reads: h.__meta.reads,
        writes: h.__meta.writes,
        help: h.__meta.help(),
        rootTools: Object.keys(h).filter((k) => typeof h[k] === "function").sort(),
        writeTools: Object.keys(h.write).filter((k) => typeof h.write[k] === "function").sort()
      };
    }, DOMAIN);
    assert.equal(meta.domain, DOMAIN);
    assert.equal(meta.version, ENTRY.version);
    assert.deepEqual(meta.reads, ENTRY.reads);
    assert.deepEqual(meta.writes, ENTRY.writes);
    assert.deepEqual(meta.rootTools, [...ENTRY.reads].sort());
    assert.deepEqual(meta.writeTools, ENTRY.writes.map((w) => w.slice(6)).sort());
    assert.ok(meta.help.length > 200);
    for (const name of [...ENTRY.reads, ...ENTRY.writes]) assert.ok(meta.help.includes(name), `help() documents ${name}`);
  } finally {
    await context.close();
  }
});

test("every declared read returns the expected shape on the live page", async () => {
  const { context, page } = await freshPage(CANVAS_URL);
  try {
    assert.equal((await inject(page)).ok, true);
    const call = (name, ...args) =>
      page.evaluate(({ d, name, args }) => window.__agentHelpers[d][name](...args), { d: DOMAIN, name, args });

    const isNode = (n) => n && typeof n.id === "string" && typeof n.text === "string" && Array.isArray(n.children);

    const c = await call("getCanvas");
    assert.equal(c.ok, true, JSON.stringify(c));
    assert.equal(typeof c.canvas.id, "string");
    assert.equal(typeof c.canvas.name, "string");
    assert.equal(typeof c.changeSeq, "number");
    assert.deepEqual([...c.statuses].sort(), ["doing", "done", "todo"]);
    assert.ok(Array.isArray(c.tags) && c.tags.every((t) => typeof t.key === "string" && typeof t.label === "string"));
    assert.ok(isNode(c.root));
    assert.ok(c.root.children.every((n) => isNode(n) && (n.side === "left" || n.side === "right")), "top-level nodes carry side");

    const l = await call("listNodes");
    assert.equal(l.ok, true);
    assert.ok(l.nodes.length >= 1);
    assert.deepEqual({ parent: l.nodes[0].parent, depth: l.nodes[0].depth, path: l.nodes[0].path, id: l.nodes[0].id }, { parent: null, depth: 0, path: [], id: c.root.id });
    for (const n of l.nodes) {
      assert.equal(typeof n.id, "string");
      assert.equal(typeof n.text, "string");
      assert.ok(n.parent === null || typeof n.parent === "string");
      assert.equal(typeof n.depth, "number");
      assert.ok(Array.isArray(n.path) && n.path.length === n.depth);
    }

    const f = await call("findNodes", c.root.text);
    assert.equal(f.ok, true);
    assert.ok(f.nodes.some((n) => n.id === c.root.id), "finds the root by its text");
    const fc = await call("findNodes", c.root.text.slice(0, 3), { contains: true });
    assert.equal(fc.ok, true);
    assert.ok(fc.nodes.length >= 1);
    assert.deepEqual(await call("findNodes", ""), { ok: false, reason: "bad-input", error: "findNodes needs a non-empty text string" });

    const cs = await call("listCanvases");
    assert.equal(cs.ok, true);
    assert.ok(cs.canvases.length >= 1);
    assert.equal(cs.canvases.filter((x) => x.current).length, 1);
    for (const x of cs.canvases) {
      assert.equal(typeof x.id, "string");
      assert.equal(typeof x.name, "string");
      assert.equal(typeof x.open, "boolean");
    }

    const ch = await call("getChanges");
    assert.equal(ch.ok, true);
    assert.equal(typeof ch.latest, "number");
    assert.ok(Array.isArray(ch.changes));
    assert.equal(ch.canvas.id, c.canvas.id);

    // Idempotent reads (spec section 5 item 6).
    assert.deepEqual(await call("getCanvas"), c);
    assert.deepEqual(await call("listNodes"), l);

    // Re-injecting replaces cleanly.
    assert.equal((await inject(page)).ok, true);
    assert.equal(await page.evaluate(() => Object.keys(window.__agentHelpers).length), 1);
    assert.deepEqual(await call("getCanvas"), c);
  } finally {
    await context.close();
  }
});

test("the same dist installs nothing on a wrong hostname (R4)", async () => {
  const { context, page } = await freshPage("https://example.com/");
  try {
    assert.deepEqual(await inject(page), { ok: false, reason: "wrong-host" });
    assert.equal(await page.evaluate(() => typeof window.__agentHelpers), "undefined");
  } finally {
    await context.close();
  }
});

test("the same dist installs nothing on the right host outside pathPrefix", async () => {
  const { context, page } = await freshPage("https://cgamanagement.co.uk/");
  try {
    assert.deepEqual(await inject(page), { ok: false, reason: "wrong-host" });
    assert.equal(await page.evaluate(() => typeof window.__agentHelpers), "undefined");
  } finally {
    await context.close();
  }
});
