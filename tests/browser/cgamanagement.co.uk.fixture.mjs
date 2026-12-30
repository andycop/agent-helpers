// The Ideas Canvas helper on a local copy of its site, installed with the
// agent-side snippets, in headless Chromium with no network (see _browser.mjs).
// The page is a stub that publishes a small window.ideas; the live page is
// covered by helpers/cgamanagement.co.uk/contract.test.mjs.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, dists, launch, openOffline } from "./_browser.mjs";

const DOMAIN = "cgamanagement.co.uk";
const CORE = dists(DOMAIN).core;
const SHA = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8")).helpers[DOMAIN].sha256;
const snippet = (name) => readFileSync(join(ROOT, "skill", "agent-helpers", "snippets", name + ".js"), "utf8")
  .replace('"<DOMAIN>"', () => JSON.stringify(DOMAIN));
const INSTALL = snippet("install").replace('"<UNIT>"', '"core"').replace('"<SHA256>"', () => JSON.stringify(SHA)).replace("<SOURCE>", () => CORE);
const RESTORE = snippet("restore").replace(/\[\["core".*\]\]/, () => JSON.stringify([["core", SHA]]));
const PAGE = `<!DOCTYPE html><title>Ideas</title><script>
  window.ideas = { version: 1, get: () => ({}), apply: () => ({ ok: true }), list: () => [{ id: "n1", text: location.host }] };
</script>`;

let browser;
before(async () => { browser = await launch(); });
after(async () => { if (browser) await browser.close(); });

const nodes = (p) => p.evaluate((d) => window.__agentHelpers[d].listNodes(), DOMAIN);

test("on localhost: install, answer, restore after a reload; another port has no stored copy", async () => {
  const a = "http://localhost:3000/";
  const b = "http://localhost:5173/demo/";
  const o = await openOffline(browser, a, { [a]: PAGE, [b]: PAGE });
  try {
    const r = await o.page.evaluate(INSTALL);
    assert.deepEqual([r.ok, r.stored], [true, true], JSON.stringify(r));
    assert.deepEqual(await nodes(o.page), { ok: true, nodes: [{ id: "n1", text: "localhost:3000" }] });
    await o.page.reload({ waitUntil: "load" });
    assert.deepEqual((await o.page.evaluate(RESTORE)).restored, ["core"]);
    assert.equal((await nodes(o.page)).ok, true);
    await o.page.goto(b, { waitUntil: "load" });
    assert.deepEqual((await o.page.evaluate(RESTORE)).missing, ["core"]);
    assert.equal((await o.page.evaluate(INSTALL)).ok, true);
    assert.equal((await nodes(o.page)).nodes[0].text, "localhost:5173");
  } finally {
    await o.context.close();
  }
});

test("[::1] and *.localhost: the snippet works; a LAN address over http has no crypto.subtle, so the file is evaluated directly", async () => {
  for (const [url, secure] of [["http://[::1]:3000/", true], ["http://app.localhost:3000/", true], ["http://127.0.0.1:3000/", true], ["http://192.168.1.20:3000/", false]]) {
    const o = await openOffline(browser, url, { [url]: PAGE });
    try {
      assert.equal(await o.page.evaluate(() => !!(window.crypto && crypto.subtle)), secure, url);
      if (secure) assert.equal((await o.page.evaluate(INSTALL)).ok, true, url);
      else {
        await assert.rejects(o.page.evaluate(INSTALL), /digest/);
        assert.equal((await o.page.evaluate(CORE)).ok, true, url);
      }
      assert.equal((await nodes(o.page)).ok, true, url);
    } finally {
      await o.context.close();
    }
  }
});
