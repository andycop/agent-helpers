// Shared set-up for the offline browser tests (npm run test:fixture).
//
// These run built dists against small hand-written HTML fixtures in headless
// Chromium with NO network: every request is answered from tests/browser/pages
// or aborted. Fixture pages are served at real-looking https URLs (for example
// https://en.wikipedia.org/wiki/Synthetic_Article) through request routing, so
// the hostname guard sees the host it expects without any request leaving the
// machine.
//
// Browser: playwright-core's cached Chromium by default. Set
// CONTRACT_CHROME=/path/to/chrome to use another binary; if the bundled one
// fails to launch, /usr/bin/google-chrome-stable is tried.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

export const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(HERE, "..", "..");

export function page(name) {
  return readFileSync(join(HERE, "pages", name), "utf8");
}

export async function launch() {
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

// Open url in a fresh context where `routes` maps exact URLs to HTML strings,
// or to { status, body, headers?, contentType? } for a non-200 answer, extra
// response headers (for example a Content-Security-Policy) or a script. Any other request (images,
// scripts, anything) is aborted and recorded, so a test can assert that
// nothing tried to leave the page. Every request, answered or not, is also
// recorded in `requests` (method and URL).
export async function openOffline(browser, url, routes) {
  const context = await browser.newContext();
  const blocked = [];
  const requests = [];
  await context.route("**/*", (route) => {
    const u = route.request().url();
    requests.push({ method: route.request().method(), url: u, headers: route.request().headers() });
    if (Object.prototype.hasOwnProperty.call(routes, u)) {
      const r = typeof routes[u] === "string" ? { status: 200, body: routes[u] } : routes[u];
      return route.fulfill({ status: r.status || 200, contentType: r.contentType || "text/html; charset=utf-8", headers: r.headers, body: r.body });
    }
    blocked.push(u);
    return route.abort();
  });
  const p = await context.newPage();
  await p.goto(url, { waitUntil: "load" });
  return { context, page: p, blocked, requests };
}

// Every dist file of a helper, read from the built tree: { core, modules }.
export function dists(domain) {
  const dir = join(ROOT, "helpers", domain, "dist");
  const modules = {};
  const tools = join(dir, "tools");
  if (existsSync(tools)) for (const f of readdirSync(tools).sort()) modules[f.slice(0, -3)] = readFileSync(join(tools, f), "utf8");
  return { core: readFileSync(join(dir, "index.js"), "utf8"), modules };
}

// Evaluate the core and then the named modules in page p, as the agent does;
// returns the results in order.
export async function installAll(p, files, names = Object.keys(files.modules)) {
  const out = [await p.evaluate(files.core)];
  for (const n of names) out.push(await p.evaluate(files.modules[n]));
  return out;
}
