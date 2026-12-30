// The form modules of _assist without a browser: their built dists in a vm
// context with a fake DOM (tests/_fakedom.mjs). Which values are withheld,
// how fields are named and matched, what a proposal records, and that nothing
// is submitted. Real forms, handles by position, controlled inputs and CSP
// are in tests/browser/_assist-forms.fixture.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, plain, readManifest, runDist } from "./_util.mjs";
import { El, Field, fakePage, select } from "./_fakedom.mjs";

const read = (...p) => readFileSync(join(REPO_ROOT, "helpers", "_assist", "dist", ...p), "utf8");
const CORE = read("index.js");
const ENTRY = readManifest().helpers._assist;

function setup(...els) {
  const p = fakePage();
  const form = new El("form", { id: "f" }, ...els);
  p.submitted = 0;
  form.submit = form.requestSubmit = () => p.submitted++;
  p.add(form);
  assert.equal(runDist(CORE, p.ctx).ok, true);
  p.added = ["forms", "fill"].map((m) => plain(runDist(read("tools", m + ".js"), p.ctx)));
  p.api = p.ctx.__agentHelpers._assist;
  p.call = async (tool, ...a) => {
    const r = await tool.split(".").reduce((x, k) => x[k], p.api)(...a);
    assert.ok(JSON.stringify(r).length <= 950, `${tool}: over the output cap`);
    assert.equal(p.submitted, 0);
    return plain(r);
  };
  p.press = (n, label) => p.host(n).shadowRoot.all().find((e) => e.tagName === "BUTTON" && e.textContent === label).click();
  p.lines = async (...a) => (await p.call("getFields", ...a)).lines;
  p.outcomes = async () => (await p.call("changes")).lines.map((l) => l.split("|").slice(1, 3).join(" by "));
  return p;
}
const input = (attrs, label) => { const e = new Field("input", attrs); if (label) new El("label", {}, label, e); return e; };
const boxed = (e) => e.parentNode || e;
const settle = () => new Promise((r) => setTimeout(r, 5));

test("both modules attach, with the tools the manifest declares; only fill has writes", () => {
  const p = setup();
  assert.deepEqual(p.added, [
    { ok: true, module: "forms", added: ["listForms", "getFields", "more"] },
    { ok: true, module: "fill", added: ["propose", "write.fill", "write.applyProposal"] }
  ]);
  assert.deepEqual(Object.keys(p.api.write).sort(), ["applyProposal", "fill"]);
  assert.deepEqual([ENTRY.modules.forms.writes, ENTRY.modules.fill.writes], [[], ["write.fill", "write.applyProposal"]]);
  for (const m of ["forms", "fill"]) assert.ok(Buffer.byteLength(read("tools", m + ".js")) <= 9000, m);
});

test("the form modules hold no call that submits or resets a form, sends a key or reads a form in bulk", () => {
  for (const f of ["forms.js", "fill.js"]) assert.doesNotMatch(read("tools", f), /\.(submit|requestSubmit|reset)\b|SubmitEvent|KeyboardEvent|FormData/, f);
});

test("withheld: by type, by autocomplete and by name; ordinary names are not", async () => {
  const secret = [
    { type: "password", name: "a" }, { type: "hidden", name: "b" }, { type: "file", name: "c" },
    { name: "d", autocomplete: "current-password" }, { name: "e", autocomplete: "new-password" }, { name: "f", autocomplete: "one-time-code" },
    { name: "g", autocomplete: "cc-number" }, { name: "h", autocomplete: "section-pay billing CC-CSC" },
    { name: "userPassword" }, { name: "j", id: "card-number" }, { name: "cvv2" }, { name: "cardCvc" }, { name: "passcode" }
  ];
  for (const attrs of secret) {
    const e = input({ ...attrs, value: "s3cret" });
    const p = setup(e);
    const label = JSON.stringify(attrs);
    const [line] = await p.lines("f");
    assert.match(line, /\|\(withheld: a (hidden field|file field|credential or payment field)\)\|/, label);
    assert.ok(!line.includes("s3cret"), label);
    assert.equal((await p.call("propose", attrs.name, "x")).reason, "refused", label);
    const r = await p.call("write.fill", "f", { [attrs.name]: "x" });
    assert.deepEqual([r.set, r.notSet, e.v], [0, 1, "s3cret"], label);
    assert.match(r.lines[0], /the person fills it in$/, label);
  }
  for (const attrs of [{ name: "passenger" }, { name: "passport_country" }, { name: "cc" }, { name: "x", autocomplete: "email" }, { name: "discard_reason" }]) {
    assert.match((await setup(input({ ...attrs, value: "open" })).lines("f"))[0], /\|open\|/, attrs.name);
  }
});

test("labels: aria-label, aria-labelledby, label, title, then placeholder; a field is found by handle, name, id or whole label", async () => {
  const p = setup(
    new El("b", { id: "l" }, "By reference"),
    input({ name: "a", "aria-label": "By aria", placeholder: "p" }), input({ name: "b", "aria-labelledby": "l nope" }),
    boxed(input({ name: "c", placeholder: "p" }, "By label")), input({ name: "d", placeholder: "By placeholder" }), input({ name: "e", id: "own" }),
    boxed(input({ name: "g" }, "Twin")), boxed(input({ name: "h" }, "Twin"))
  );
  assert.deepEqual((await p.lines()).map((l) => l.split("|").slice(0, 2)), [
    ["input[name='a']", "By aria"], ["input[name='b']", "By reference"], ["input[name='c']", "By label"], ["input[name='d']", "By placeholder"], ["input[name='e']", ""],
    ["input[name='g']", "Twin"], ["input[name='h']", "Twin"]
  ]);
  const r = await p.call("write.fill", "f", { "input[name='a']": "1", b: "2", "by LABEL": "3", own: "4", Twin: "5", "By": "6" });
  assert.deepEqual(r.lines, ["Twin|not set|several match: use a handle", "By|not set|no such field", "input[name='a']|set|", "b|set|", "by LABEL|set|", "own|set|"]);
});

test("a proposal changes nothing until accepted; each way it can end is recorded once", async () => {
  const name = input({ name: "n", value: "Ann" });
  const s = select("s", ["", "Choose", true], ["fr", "France"], ["de", "Germany"]);
  const box = input({ name: "c", type: "checkbox" });
  const p = setup(name, s, box);
  const seen = [];
  for (const t of ["input", "change", "click"]) p.body.addEventListener(t, (e) => e.target instanceof Field && seen.push(t + ":" + e.target.name));

  assert.deepEqual(await p.call("propose", "n", "Bob", "why"), { ok: true, pin: 1, on: "text:", now: "Ann", proposed: "Bob", set: false });
  await p.call("propose", "s", "fr");
  await p.call("propose", "c", true);
  assert.deepEqual([name.value, s.value, box.checked, seen], ["Ann", "", false, []]);
  p.press(1, "Use this");
  p.press(2, "No");
  p.press(3, "Close");
  await settle();
  assert.deepEqual([name.value, s.value, box.checked, seen], ["Bob", "", false, ["input:n", "change:n"]]);
  assert.deepEqual((await p.outcomes()).sort(), ["accepted by person", "closed by person", "declined by person"]);

  // The person sets it in the page: the proposed value, or another.
  for (const [v, outcome] of [["fr", "accepted by person"], ["de", "changed to de by person"]]) {
    await p.call("propose", "s", "France");
    s.options.forEach((o) => { o.selected = o.value === v; });
    s.dispatchEvent({ type: "change", bubbles: true });
    assert.deepEqual([p.hosts().length, await p.outcomes()], [0, [outcome]]);
  }
  await p.call("propose", "c", true);
  assert.equal((await p.call("write.applyProposal", 1)).ok, true);
  assert.deepEqual([box.checked, await p.outcomes()], [true, ["accepted by agent"]]);
  assert.equal((await p.call("write.applyProposal", 1)).reason, "not-found");
  assert.equal(p.body.listeners.change.length, 1, "only this test still listens");
});

test("the outline is an animation, cancelled by teardown; no attribute of the field changes", async () => {
  const e = input({ name: "n" });
  const p = setup(e);
  await p.call("write.fill", "f", { n: "x" });
  assert.deepEqual([e.attrs, e.declared, e.animations.length, e.animations[0].ms], [{ name: "n" }, [], 1, 10000]);
  assert.equal(runDist(CORE, p.ctx).ok, true);
  assert.equal(e.animations[0].cancelled, true);
});

test("a failure in one field does not stop the others, and a page error is a result", async () => {
  const [a, b] = [input({ name: "a", type: "checkbox" }), input({ name: "b" })];
  const p = setup(a, b);
  a.click = () => { throw new Error("page code"); };
  assert.deepEqual((await p.call("write.fill", "f", { a: true, b: "x" })).lines, ["a|not set|page code", "b|set|"]);
  await p.call("write.fill", "f", { a: true });
  // The failed click must not leave later changes counted as the agent's.
  await p.call("propose", "b", "y");
  b.value = "z";
  b.dispatchEvent({ type: "change", bubbles: true });
  assert.deepEqual(await p.outcomes(), ["changed to z by person"]);
});
