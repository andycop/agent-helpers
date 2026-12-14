// Shared test utilities. Scratch copies of the repo live under .test-tmp/
// inside the repository (gitignored) and are removed after each test.

import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { REPO_ROOT, helperDomains, makeContext, plain, runDist } from "../tools/lib.mjs";

export { REPO_ROOT, makeContext, plain, runDist };
export const DOMAIN = "cgamanagement.co.uk";
export const DIST_PATH = join(REPO_ROOT, "helpers", DOMAIN, "dist", "index.js");
export const PREFIX = "/tools/idea-canvas/";

export function readDist() {
  return readFileSync(DIST_PATH, "utf8");
}

export function readManifest(root = REPO_ROOT) {
  return JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
}

// Copy the parts of the repo that build/verify read into a scratch root,
// with every helper (the manifest lists them all).
export function scratchRepo(t, { withBuilt = true } = {}) {
  const base = join(REPO_ROOT, ".test-tmp");
  mkdirSync(base, { recursive: true });
  const root = mkdtempSync(join(base, "repo-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(join(REPO_ROOT, "schema"), join(root, "schema"), { recursive: true });
  cpSync(join(REPO_ROOT, "helpers", "_lib"), join(root, "helpers", "_lib"), { recursive: true });
  for (const domain of helperDomains(REPO_ROOT)) {
    const h = join(root, "helpers", domain);
    cpSync(join(REPO_ROOT, "helpers", domain, "src"), join(h, "src"), { recursive: true });
    cpSync(join(REPO_ROOT, "helpers", domain, "meta.json"), join(h, "meta.json"));
    if (withBuilt) cpSync(join(REPO_ROOT, "helpers", domain, "dist"), join(h, "dist"), { recursive: true });
  }
  if (withBuilt) cpSync(join(REPO_ROOT, "manifest.json"), join(root, "manifest.json"));
  return root;
}

export function addFixtureHelper(root, fixtureName, domain) {
  const dir = join(root, "helpers", domain);
  cpSync(join(REPO_ROOT, "tests", "fixtures", fixtureName), dir, { recursive: true });
  return dir;
}

export function edit(path, fn) {
  writeFileSync(path, fn(readFileSync(path, "utf8")));
}

export function runTool(tool, args = [], env = {}) {
  const r = spawnSync(process.execPath, [join(REPO_ROOT, "tools", tool), ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env }
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

// A stub of the page's window.ideas that records calls.
export function stubIdeas(overrides = {}) {
  const calls = [];
  const tree = { id: "root", text: "My canvas", children: [{ id: "n1", text: "Alpha", side: "right", children: [] }] };
  const ideas = {
    version: 1,
    help: () => "stub help",
    get: (opts) => {
      calls.push(["get", opts]);
      return { canvas: { id: "c1", name: "My canvas" }, selected: "root", changeSeq: 3, statuses: ["todo", "doing", "done"], tags: [{ key: "none", label: "None" }], root: tree };
    },
    list: (opts) => {
      calls.push(["list", opts]);
      return [
        { id: "root", text: "My canvas", parent: null, depth: 0, path: [] },
        { id: "n1", text: "Alpha", parent: "root", depth: 1, path: ["My canvas"] }
      ];
    },
    find: (text, opts) => {
      calls.push(["find", text, opts]);
      return [{ id: "n1", text: "Alpha", parent: "root", depth: 1, path: ["My canvas"] }];
    },
    canvases: () => {
      calls.push(["canvases"]);
      return [{ id: "c1", name: "My canvas", open: true, current: true }];
    },
    changes: (opts) => {
      calls.push(["changes", opts]);
      return { canvas: { id: "c1", name: "My canvas" }, latest: 3, changes: [{ seq: 3, via: "ui", type: "add", summary: "x" }] };
    },
    apply: (cmds, opts) => {
      calls.push(["apply", cmds, opts]);
      return { ok: true, results: cmds.map((c, i) => ({ op: c.op, id: "id" + i })), tagsCreated: [], seq: 4 };
    },
    newCanvas: () => { throw new Error("must not be called"); },
    openCanvas: () => { throw new Error("must not be called"); },
    ...overrides
  };
  return { ideas, calls, tree };
}

// Install the real dist into a fresh fake page and return { ctx, res, api }.
export function installOn({ hostname = DOMAIN, pathname = PREFIX, ideas, dist = readDist() } = {}) {
  const ctx = makeContext({ hostname, pathname, ideas });
  const res = runDist(dist, ctx);
  const api = ctx.__agentHelpers ? ctx.__agentHelpers[DOMAIN] : undefined;
  return { ctx, res: plain(res), api };
}
