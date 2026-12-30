// Site helpers on a local copy of their site: "local": true in meta.json, the
// address test in _lib/local.js, and the build's checks that a helper which
// did not opt in stays inert there. agent-fetch.test.mjs covers the lookup.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { LOCAL_HOSTS, canonicalJSON, isGeneric, makeContext, plain, runDist } from "../tools/lib.mjs";
import { DOMAIN, PREFIX, REPO_ROOT, addFixtureHelper, edit, installOn, readManifest, runTool, scratchRepo, stubIdeas } from "./_util.mjs";

// The text of every dist file of a manifest entry, the core first.
const dists = (e, root = REPO_ROOT) => [e, ...Object.values(e.modules)].map((x) => readFileSync(join(root, x.path), "utf8"));

const YES = ["localhost", "app.localhost", "a.b-c.localhost", "0.0.0.0", "127.0.0.1", "192.168.1.20", "255.255.255.255", "[::1]"];
const NO = [
  "", "local", "localhost.", ".localhost", "-a.localhost", "a_b.localhost", "notlocalhost", "localhost.example.com", "127.0.0.1.example.com",
  "256.0.0.1", "1.2.3", "1.2.3.4.5", "01.2.3.4", "1x2.3.4", "::1", "[::]", "[::2]", "[fe80::1]", "cgamanagement.co.uk.localhost.evil.example"
];

test("_lib/local.js and agent-fetch.sh agree on what a local address is", () => {
  const lib = readFileSync(join(REPO_ROOT, "helpers", "_lib", "local.js"), "utf8");
  const inLib = (hostname) => runDist(`(function () { ${lib}\n return __local(); })()`, makeContext({ hostname }));
  const script = readFileSync(join(REPO_ROOT, "tools", "agent-fetch.sh"), "utf8");
  const defs = script.split("\n").filter((l) => /^(octet|local_re)=/.test(l));
  assert.equal(defs.length, 2);
  const r = spawnSync("bash", ["-c", `${defs.join("\n")}\nfor h in "$@"; do if [[ $h =~ $local_re ]]; then echo 1; else echo 0; fi; done`, "bash", ...YES, ...NO], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const inScript = r.stdout.trim().split("\n").map((x) => x === "1");
  [...YES, ...NO].forEach((h, i) => {
    assert.equal(inLib(h), i < YES.length, `_lib/local.js on ${JSON.stringify(h)}`);
    assert.equal(inScript[i], i < YES.length, `agent-fetch.sh on ${JSON.stringify(h)}`);
  });
  assert.ok(LOCAL_HOSTS.every((h) => YES.includes(h)), "the build's probe hosts are local addresses");
});

test("Ideas Canvas: installs and answers on every local address, at any path", async () => {
  for (const hostname of YES) {
    for (const pathname of ["/", "/demo/", PREFIX]) {
      const { ideas } = stubIdeas();
      const { res, api } = installOn({ hostname, pathname, ideas });
      assert.equal(res.ok, true, hostname + pathname);
      assert.equal(plain(await api.listNodes()).nodes.length, 2);
    }
  }
});

test("Ideas Canvas: still inert on every other host, and on its own host outside the path", () => {
  for (const [hostname, pathname] of [...NO.map((h) => [h, PREFIX]), [DOMAIN, "/"], ["www." + DOMAIN, "/demo/"]]) {
    const { ctx, res } = installOn({ hostname, pathname, ideas: stubIdeas().ideas });
    assert.deepEqual(res, { ok: false, reason: "wrong-host" }, hostname + pathname);
    assert.equal(ctx.__agentHelpers, undefined);
  }
});

test("Ideas Canvas: on a local page that is not the canvas it installs, and every tool says no-ideas-api", async () => {
  const { res, api } = installOn({ hostname: "localhost", pathname: "/" });
  assert.equal(res.ok, true);
  assert.equal(plain(await api.listNodes()).reason, "no-ideas-api");
  assert.equal(plain(await api.write.setFields({ id: "n1", text: "x" })).reason, "no-ideas-api");
});

test("every helper that did not opt in is inert on local addresses, modules included, and does not carry the check", () => {
  const { helpers } = readManifest();
  assert.deepEqual(Object.keys(helpers).filter((k) => helpers[k].local), [DOMAIN]);
  for (const [k, e] of Object.entries(helpers)) {
    for (const text of dists(e)) {
      assert.equal(text.includes("__local"), k === DOMAIN, k);
      if (k === DOMAIN || isGeneric(k)) continue;
      for (const hostname of LOCAL_HOSTS) {
        const ctx = makeContext({ hostname, pathname: e.pathPrefix || "/" });
        assert.deepEqual(plain(runDist(text, ctx)), { ok: false, reason: "wrong-host" }, `${k} on ${hostname}`);
        assert.equal(ctx.__agentHelpers, undefined);
      }
    }
  }
});

// ---- the build, on the fixture with a module ----

const MOD = "modular.example";
const at = (root, ...p) => join(root, "helpers", MOD, ...p);
const CORE_LOCAL = [["_lib/guard.js and _lib/register.js are", "_lib/guard.js, _lib/register.js and _lib/local.js are"], ["if (!__guard.hostOk(MATCHES))", "if (!__local() && !__guard.hostOk(MATCHES))"]];
const MOD_LOCAL = [["_lib/module.js is", "_lib/module.js and _lib/local.js are"], ["__module(DOMAIN, MATCHES,", "__module(DOMAIN, __local() ? [location.hostname] : MATCHES,"]];
const swap = (file, pairs) => edit(file, (s) => pairs.reduce((t, [a, b]) => {
  assert.ok(t.includes(a), a);
  return t.replace(a, b);
}, s));
function modular(t, { meta = true, core = CORE_LOCAL, module = MOD_LOCAL } = {}) {
  const root = scratchRepo(t);
  addFixtureHelper(root, "modular", MOD);
  if (meta) swap(at(root, "meta.json"), [['"version"', '"local": true,\n  "version"']]);
  swap(at(root, "src", "index.js"), core);
  swap(at(root, "src", "tools", "extra.js"), module);
  return root;
}

test("a helper with modules can opt in: core and module run on local addresses; the manifest says local", (t) => {
  const root = modular(t);
  const r = runTool("build.mjs", ["--root", root]);
  assert.equal(r.code, 0, r.stderr);
  const { helpers } = readManifest(root);
  assert.equal(helpers[MOD].local, true);
  assert.equal("local" in helpers["www.gov.uk"], false);
  assert.equal(runTool("verify.mjs", ["--root", root]).code, 0);
  const [core, extra] = dists(helpers[MOD], root);
  for (const hostname of LOCAL_HOSTS) {
    const ctx = makeContext({ hostname });
    assert.equal(runDist(core, ctx).ok, true, hostname);
    assert.deepEqual(plain(runDist(extra, ctx)), { ok: true, module: "extra", added: ["pong", "write.poke"] }, hostname);
  }
  // verify notices the field going missing from the manifest.
  const m = readManifest(root);
  delete m.helpers[MOD].local;
  writeFileSync(join(root, "manifest.json"), canonicalJSON(m));
  assert.match(runTool("verify.mjs", ["--root", root]).stderr, /manifest modular\.example\.local is undefined but meta\.json says true/);
});

test("the build refuses every disagreement between local in meta.json and what the files do", (t) => {
  const cases = [
    ["not declared", { meta: false }, /src\/index\.js inlines _lib\/local\.js but meta\.json has no local[\s\S]*not inert on localhost/],
    ["core without the lib", { core: [] }, /src\/index\.js must inline _lib\/local\.js/],
    ["module without the lib", { module: [] }, /src\/tools\/extra\.js must inline _lib\/local\.js/],
    ["core that carries the lib but ignores it", { core: CORE_LOCAL.slice(0, 1) }, /dist does not install on localhost\//],
    ["module that carries the lib but ignores it", { module: MOD_LOCAL.slice(0, 1) }, /module extra on localhost: expected/],
    ["core that runs anywhere", { core: [CORE_LOCAL[0], ["if (!__guard.hostOk(MATCHES))", "if (false)"]] }, /not inert on not-a-match\.invalid/],
    ["undeclared, by its own code", { meta: false, core: [["if (!__guard.hostOk(MATCHES))", 'if (location.hostname != "127.0.0.1" && !__guard.hostOk(MATCHES))']], module: [] }, /dist\/index\.js is not inert on 127\.0\.0\.1/]
  ];
  for (const [what, how, why] of cases) {
    const r = runTool("build.mjs", ["--root", modular(t, how)]);
    assert.equal(r.code, 1, what);
    assert.match(r.stderr, why, what);
  }
  const root = scratchRepo(t);
  edit(join(root, "helpers", DOMAIN, "meta.json"), (s) => s.replace('"local": true', '"local": false'));
  assert.match(runTool("build.mjs", ["--root", root]).stderr, /\$\.local: must equal true/);
});

test("a generic helper may not set local", (t) => {
  const root = scratchRepo(t);
  addFixtureHelper(root, "generic", "_generic");
  edit(join(root, "helpers", "_generic", "meta.json"), (s) => s.replace('"version"', '"local": true,\n  "version"'));
  const r = runTool("build.mjs", ["--root", root]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /a generic helper works on any host already, so it cannot set local/);
});
