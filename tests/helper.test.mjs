// Tool behaviour of the cgamanagement.co.uk helper against a stub window.ideas.

import { test } from "node:test";
import assert from "node:assert/strict";
import { installOn, plain, stubIdeas } from "./_util.mjs";

function setup(overrides) {
  const s = stubIdeas(overrides);
  const { api } = installOn({ ideas: s.ideas });
  return { ...s, api };
}

test("reads return plain data with ok:true and pass only known options", async () => {
  const { api, calls } = setup();
  const c = plain(await api.getCanvas({ canvas: "c1", junk: 1 }));
  assert.equal(c.ok, true);
  assert.deepEqual(c.canvas, { id: "c1", name: "My canvas" });
  assert.equal(c.root.children[0].text, "Alpha");
  assert.deepEqual(plain(calls.at(-1)), ["get", { canvas: "c1" }]);

  const l = plain(await api.listNodes());
  assert.equal(l.ok, true);
  assert.equal(l.nodes.length, 2);
  assert.deepEqual(plain(calls.at(-1)), ["list", {}]);

  const f = plain(await api.findNodes("alpha", { contains: true, canvas: "c1", other: 2 }));
  assert.deepEqual(f.nodes.map((n) => n.id), ["n1"]);
  assert.deepEqual(plain(calls.at(-1)), ["find", "alpha", { canvas: "c1", contains: true }]);

  const cs = plain(await api.listCanvases());
  assert.deepEqual(cs, { ok: true, canvases: [{ id: "c1", name: "My canvas", open: true, current: true }] });

  const ch = plain(await api.getChanges({ since: 2, via: "ui", limit: 5, x: 1 }));
  assert.equal(ch.ok, true);
  assert.equal(ch.latest, 3);
  assert.deepEqual(plain(calls.at(-1)), ["changes", { since: 2, via: "ui", limit: 5 }]);
});

test("reads are idempotent and return detached copies, not live objects", async () => {
  const { api, tree } = setup();
  const a = await api.getCanvas();
  const b = await api.getCanvas();
  assert.deepEqual(plain(a), plain(b));
  tree.children[0].text = "Mutated";
  assert.equal(a.root.children[0].text, "Alpha", "result does not alias page state");
  assert.equal(JSON.stringify(plain(a)), JSON.stringify(a), "fully JSON-serialisable");
});

test("write.addNodes builds one add batch and passes through agent, note, strictTags", async () => {
  const { api, calls } = setup();
  const r = plain(await api.write.addNodes(
    [
      { parent: "root", text: "Risks", side: "left", ref: "r", children: [{ text: "Supplier delay", owner: "AK" }] },
      { parent: "$r", text: "Late fees", status: "doing" }
    ],
    { agent: "Agent", note: "Added risks", strictTags: true, extra: "dropped" }
  ));
  assert.equal(r.ok, true);
  assert.equal(r.seq, 4);
  const [name, cmds, opts] = calls.at(-1);
  assert.equal(name, "apply");
  assert.deepEqual(plain(cmds), [
    { op: "add", parent: "root", text: "Risks", side: "left", ref: "r", children: [{ text: "Supplier delay", owner: "AK" }] },
    { op: "add", parent: "$r", text: "Late fees", status: "doing" }
  ]);
  assert.deepEqual(plain(opts), { agent: "Agent", note: "Added risks", strictTags: true });
});

test("write.moveNodes and write.setFields accept a single item and force their own op", async () => {
  const { api, calls } = setup();
  await api.write.moveNodes({ id: "n1", parent: "root", index: 0, side: "right" });
  assert.deepEqual(plain(calls.at(-1)[1]), [{ op: "move", id: "n1", parent: "root", index: 0, side: "right" }]);
  assert.deepEqual(plain(calls.at(-1)[2]), {});

  // A caller cannot smuggle a delete through setFields.
  await api.write.setFields({ op: "delete", id: "n1", status: "done", tag: "Risk" }, { agent: "Agent" });
  assert.deepEqual(plain(calls.at(-1)[1]), [{ op: "set", id: "n1", status: "done", tag: "Risk" }]);
  assert.deepEqual(plain(calls.at(-1)[2]), { agent: "Agent" });
});

test("write tools reject bad input without calling ideas.apply", async () => {
  const { api, calls } = setup();
  for (const bad of [[], null, "text", 5, [{ id: "a" }, "b"], [[1]]]) {
    const r = plain(await api.write.setFields(bad));
    assert.equal(r.ok, false);
    assert.equal(r.reason, "bad-input", JSON.stringify(bad));
  }
  assert.equal(calls.filter((c) => c[0] === "apply").length, 0);
});

test("a rejected batch becomes { ok:false, reason:'apply-rejected', error, failedAt }", async () => {
  const { api } = setup({ apply: () => ({ ok: false, error: "command 1 (move): no node with id \"zz\". Nothing was changed.", failedAt: 1 }) });
  const r = plain(await api.write.moveNodes([{ id: "n1", index: 0 }, { id: "zz" }]));
  assert.deepEqual(r, { ok: false, reason: "apply-rejected", error: "command 1 (move): no node with id \"zz\". Nothing was changed.", failedAt: 1 });
});

test("ideas throwing becomes ideas-error, never a throw", async () => {
  const { api } = setup({ get: () => { throw new Error("no canvas with id \"x\""); } });
  const r = plain(await api.getCanvas({ canvas: "x" }));
  assert.deepEqual(r, { ok: false, reason: "ideas-error", error: "no canvas with id \"x\"" });
});

test("findNodes with empty text is bad-input", async () => {
  const { api, calls } = setup();
  assert.equal(plain(await api.findNodes("  ")).reason, "bad-input");
  assert.equal(plain(await api.findNodes()).reason, "bad-input");
  assert.equal(calls.length, 0);
});

test("an unsupported window.ideas version is refused", async () => {
  const { api, calls } = setup({ version: 2 });
  const r = plain(await api.listNodes());
  assert.equal(r.reason, "unsupported-ideas-version");
  assert.equal(calls.length, 0);
});

test("missing window.ideas: waits briefly, then returns no-ideas-api instead of throwing", async () => {
  const { api } = installOn();
  const t0 = Date.now();
  const r = plain(await api.write.addNodes({ parent: "root", text: "x" }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, "no-ideas-api");
  assert.ok(Date.now() - t0 >= 1900, "waited for the page API first");
});

test("window.ideas appearing during the wait is picked up", async () => {
  const { ctx, api } = installOn();
  const s = stubIdeas();
  setTimeout(() => { ctx.ideas = s.ideas; }, 250);
  const r = plain(await api.listCanvases());
  assert.equal(r.ok, true);
});
