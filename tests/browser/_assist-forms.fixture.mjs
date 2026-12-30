// The form modules of _assist ("forms" and "fill") in a real browser,
// offline, on a synthetic page with several forms: every kind of field,
// fields tucked into details, fields whose values must be withheld, and
// inputs controlled the way React controls them. The page records any submit
// (event or call), key press and button press; every test ends by checking
// that there was none.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { dists, installAll, launch, openOffline, page as fixture } from "./_browser.mjs";

const ID = "_assist";
const FILES = dists(ID);
const URL_ = "https://shop.fixture.example/details";
const CAP = 950;
const GONE = "hidden-value-"; // every value that must never come out starts so

let browser;
before(async () => { browser = await launch(); });
after(async () => { if (browser) await browser.close(); });

// Run body on the form page with the given modules, then check that nothing
// was submitted or pressed and no withheld value came out in any result.
async function on(body, { modules = ["forms", "fill"], headers } = {}) {
  const o = await openOffline(browser, URL_, { [URL_]: { body: fixture("assist-form.html"), headers } });
  const said = [];
  try {
    for (const r of await installAll(o.page, FILES, modules)) assert.equal(r.ok, true, JSON.stringify(r));
    o.call = async (tool, ...args) => {
      const s = await o.page.evaluate(async ({ id, tool, args }) => JSON.stringify(await tool.split(".").reduce((x, k) => x[k], window.__agentHelpers[id])(...args)), { id: ID, tool, args });
      assert.ok(s.length <= CAP, `${tool}: ${s.length} characters`);
      said.push(s);
      return JSON.parse(s);
    };
    // A listing with its further parts.
    o.whole = async (...a) => {
      const r = await o.call(...a);
      for (let i = 2; i <= (r.parts || 1); i++) r.lines.push(...(await o.call("more", i)).lines);
      return r;
    };
    o.val = (sel) => o.page.locator(sel).evaluate((e) => (e.type === "checkbox" || e.type === "radio" ? e.checked : e.multiple ? [...e.selectedOptions].map((x) => x.value) : e.value));
    o.press = (n, label) => o.page.locator(`[data-agent-pin="${n}"]`).getByRole("button", { name: label }).click();
    o.bubble = (n) => o.page.locator(`[data-agent-pin="${n}"]`).evaluate((h) => h.shadowRoot.textContent);
    await body(o);
    assert.deepEqual(await o.page.evaluate(() => [window.submitted, window.keys]), [[], []], "nothing submitted, no key, no button of the page pressed");
    assert.equal(o.page.url(), URL_);
    assert.ok(!said.join().includes(GONE), "no withheld value in any result");
  } finally {
    await o.context.close();
  }
}

test("listForms: each form by id, name, label or heading, with its fields counted; loose fields are a group", async () => {
  await on(async (o) => {
    assert.deepEqual((await o.call("listForms")).lines, [
      "1|old|1|hidden", "2|details|21|visible", "3|Site search|1|visible", "4|(outside any form)|1|visible", "5|Controlled form|4|visible"
    ]);
    // Without id, name or label: the heading inside it, else the one before it.
    await o.page.evaluate(() => {
      document.getElementById("details").removeAttribute("id");
      const f = document.createElement("form");
      f.innerHTML = "<h4>Newsletter</h4><input name=id>";
      document.body.append(f);
    });
    const { lines } = await o.call("listForms");
    assert.equal(lines[1], "2|Your details|21|visible");
    assert.equal(lines[5], "6|Newsletter|1|visible", "a field named id does not hide the form's own");
  });
});

test("getFields: handle, label, type, value, flags and choices per field; paged; the first visible form by default", async () => {
  await on(async (o) => {
    const r = await o.whole("getFields");
    assert.equal(r.form, "2 details");
    assert.ok(r.parts > 1, "this form needs more than one part");
    const by = Object.fromEntries(r.lines.map((l) => { const [h, ...rest] = l.split("|"); return [h, rest.join("|")]; }));
    assert.equal(r.lines.length, 21);
    assert.equal(by["input[name='full_name']"], "Full name|text|Ann Example|required|");
    assert.equal(by["[id=':r1:']"], "Email (work)|email|||", "aria-labelledby, two ids");
    assert.equal(by["select[name='country']"], "Country|select|||=Choose; fr=France; de=Germany; xx=Closed", "a wrapping label without the options");
    assert.equal(by["select[name='topics']"], "Topics|select-multiple|||News; Events; Offers");
    assert.equal(by["input[name='by']"], "Contact by|radio|||post=Post; phone=Phone", "one field for the group, named by its legend");
    assert.equal(by["input[name='extras'][value='note']"], "Gift note|checkbox|false||");
    assert.equal(by["input[name='nick']"], "Nickname|text||hidden|", "in a closed details");
    assert.equal(by["#details>input:nth-of-type(4)"], "Voucher|text|||", "placeholder as the last resort");
    assert.equal(by["input[name='locked']"], "Locked|text|as is|disabled|");
    assert.equal(by["input[name='fixed']"], "Fixed|text|as is|readonly|");
    // Every handle finds exactly its own field, and pin takes it.
    for (const h of Object.keys(by)) assert.ok(await o.page.evaluate((h) => document.querySelectorAll(h).length, h) === (h === "input[name='by']" ? 2 : 1), h);
    assert.equal((await o.call("pin", "select[name='country']", "This one")).ok, true);
    // By number, id, name and label; and what is not there.
    for (const [k, form] of [[1, "1 old"], ["old", "1 old"], ["details", "2 details"], ["4", "4 (outside any form)"], [5, "5 Controlled form"]]) assert.equal((await o.call("getFields", k)).form, form, String(k));
    assert.equal((await o.call("getFields", "nope")).reason, "not-found");
    assert.equal((await o.call("more", 9)).reason, "bad-input");
  }, { modules: ["forms"] });
});

test("getFields for one field lists every choice, however many", async () => {
  await on(async (o) => {
    await o.page.evaluate(() => {
      const s = document.querySelector("[name=country]");
      for (let i = 0; i < 200; i++) s.add(new Option("Country number " + i, "c" + i));
      s.value = "c7";
    });
    const row = (await o.whole("getFields", 2)).lines.find((l) => l.startsWith("select[name='country']"));
    assert.ok(row.endsWith("...") && row.length < 220, "cut in the overview");
    const all = await o.whole("getFields", 2, { field: "country" });
    assert.equal(all.lines.length, 204);
    assert.deepEqual(all.lines.filter((l) => /now|disabled/.test(l)), ["xx|Closed||disabled", "c7|Country number 7|now|"]);
  });
});

test("withheld: hidden, file, credential and payment fields are listed without their value, and neither fill nor propose will set them", async () => {
  await on(async (o) => {
    const { lines } = await o.whole("getFields", "details");
    const secret = { csrf: "a hidden field", pw: "a credential or payment field", new_password: "a credential or payment field", cc: "a credential or payment field", exp: "a credential or payment field", sms: "a credential or payment field", file: "a file field" };
    const before = await o.page.evaluate(() => [...document.querySelectorAll("#details [name]")].map((e) => e.value));
    for (const [name, why] of Object.entries(secret)) {
      assert.ok(lines.some((l) => l.includes(`[name='${name}']|`) && l.includes(`|(withheld: ${why})|`)), name);
      const p = await o.call("propose", name, "1234");
      assert.deepEqual([p.reason, p.error], ["refused", why + ": the person fills it in"], name);
    }
    const f = await o.call("write.fill", "details", Object.fromEntries(Object.keys(secret).map((k) => [k, "01"])));
    assert.deepEqual([f.set, f.notSet], [0, 7]);
    assert.deepEqual(f.lines, Object.entries(secret).map(([k, why]) => `${k}|not set|${why}: the person fills it in`));
    assert.deepEqual(await o.page.evaluate(() => [...document.querySelectorAll("#details [name]")].map((e) => e.value)), before);
    assert.ok(!(await o.call("getFields", "details", { field: "exp" })).lines.some((l) => l.includes("now")), "not even which month is chosen");
    // Ordinary names that only look a little like those stay usable.
    await o.page.evaluate(() => { document.body.insertAdjacentHTML("beforeend", "<form id=trip><input name=passenger value=a><input name=passport_country value=b><input name=cc-list value=c></form>"); });
    assert.deepEqual((await o.call("getFields", "trip")).lines.map((l) => l.split("|")[3]), ["a", "b", "c"]);
  });
});

test("write.fill sets every kind of field as typing does, opens details, and says what was not set and why", async () => {
  await on(async (o) => {
    const r = await o.call("write.fill", "details", {
      full_name: "Bob", "email (WORK)": "b@x.example", country: "germany", topics: ["News", "Offers"], by: "Phone",
      "input[name='extras'][value='note']": true, nick: "Bo", code: "z", comments: "a\r\nb", qty: 3
    });
    assert.deepEqual([r.set, r.notSet], [10, 0], JSON.stringify(r));
    assert.ok(r.lines.includes("code|set|hidden on the page now"));
    assert.ok(r.lines.includes("nick|set|"), "its details were opened");
    const want = { "[name=full_name]": "Bob", "[type=email]": "b@x.example", "[name=country]": "de", "[name=topics]": ["News", "Offers"], "[value=phone]": true, "[value=post]": false, "[value=note]": true, "[value=gift]": false, "[name=nick]": "Bo", "[name=comments]": "a\nb", "[name=qty]": "3" };
    for (const [sel, v] of Object.entries(want)) assert.deepEqual(await o.val("#details " + sel), v, sel);
    const events = await o.page.evaluate(() => window.events.join(" "));
    for (const e of ["input:full_name change:full_name", "input:country change:country", "click:by input:by change:by", "click:extras input:extras change:extras"]) assert.ok(events.includes(e), e);
    // Setting what is already there fires nothing.
    await o.page.evaluate(() => { window.events = []; });
    assert.equal((await o.call("write.fill", "details", { full_name: "Bob", by: "phone" })).set, 2);
    assert.deepEqual(await o.page.evaluate(() => window.events), []);

    assert.equal((await o.call("write.fill", "details", { topics: [] })).set, 1, "an empty list clears a multiple select");
    assert.deepEqual(await o.val("[name=topics]"), []);

    const bad = await o.call("write.fill", "details", { full_name: "x".repeat(21), country: "Spain", topics: ["News", "Sport"], qty: "abc", locked: "n", fixed: "n", "input[name='extras'][value='gift']": "yes", extras: true, nope: "1", nick: { a: 1 } });
    assert.deepEqual([bad.set, bad.notSet], [0, 10]);
    assert.deepEqual(bad.lines, [
      "full_name|not set|over its limit of 20 characters", "country|not set|not one of the choices: Choose, fr, de", "topics|not set|not one of the choices: News, Events, Offers",
      "qty|not set|not a value the field takes", "locked|not set|locked by the page", "fixed|not set|locked by the page",
      "input[name='extras'][value='gift']|not set|give true or false", "extras|not set|several match: use a handle", "nope|not set|no such field", "nick|not set|give text or a number"
    ]);
    assert.equal(await o.val("[name=qty]"), "3", "a refused value leaves the old one");
    assert.equal(await o.val("[name=country]"), "de");
    assert.equal((await o.call("write.fill", "details", null)).reason, "bad-input");
  });
});

test("controlled inputs take the value into the page's own state; what the page puts back or changes is reported", async () => {
  await on(async (o) => {
    const r = await o.call("write.fill", 5, { Controlled: "new", "I agree": true, Stubborn: "x", Postcode: "ab1 2cd" });
    assert.deepEqual(r.lines, ["Stubborn|not set|the page put the old value back", "Controlled|set|", "I agree|set|", "Postcode|set|the page made it: AB1 2CD"]);
    assert.deepEqual(await o.page.evaluate(() => window.state), { controlled: "new", agree: true });
    assert.equal(await o.val("#controlled"), "new");
    // A plain assignment is lost on such an input, so this test means something.
    assert.equal(await o.page.evaluate(async () => {
      const e = document.getElementById("controlled");
      e.value = "plain";
      e.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((f) => setTimeout(f, 30));
      return e.value;
    }), "new");
  });
});

test("filled fields are outlined without touching their style, and re-installing the core takes the outlines and tools away", async () => {
  await on(async (o) => {
    const outline = () => o.page.locator("[name=full_name]").evaluate((e) => [getComputedStyle(e).outlineStyle, e.hasAttribute("style")]);
    await o.call("write.fill", "details", { full_name: "Bob" });
    assert.deepEqual(await outline(), ["dashed", false]);
    await o.call("propose", "country", "fr");
    await o.page.evaluate(FILES.core);
    assert.deepEqual(await outline(), ["none", false]);
    assert.deepEqual(await o.page.evaluate(() => [window.__agentHelpers._assist.__meta.modules, "write" in window.__agentHelpers._assist, document.querySelectorAll("[data-agent-pin]").length]), [[], false, 0]);
    // A change after that is nobody's news.
    await o.page.selectOption("[name=country]", "de");
    assert.deepEqual((await o.call("changes")).lines, []);
  }, { headers: { "content-security-policy": "default-src 'none'; style-src 'self'; script-src 'unsafe-inline'" } });
});

test("propose: shows the value now and proposed and sets nothing; Use this sets it, No declines, and changes() says which", async () => {
  await on(async (o) => {
    assert.deepEqual(await o.call("propose", "full_name", "Robert", "You signed as Robert", { from: "Claude" }), { ok: true, pin: 1, on: "text: Full name", now: "Ann Example", proposed: "Robert", set: false });
    assert.equal(await o.bubble(1), "Claude 1CloseYou signed as RobertNow: Ann ExampleProposed: RobertNoUse this");
    assert.equal(await o.val("[name=full_name]"), "Ann Example");
    await o.press(1, "Use this");
    await o.page.waitForFunction(() => !document.querySelector("[data-agent-pin]"));
    assert.equal(await o.val("[name=full_name]"), "Robert");

    // A drop-down shows its choices, the proposed one marked.
    await o.call("propose", "select[name='country']", "France");
    assert.match(await o.bubble(1), /Now: \(empty\)Proposed: FranceChoose \(now\)France \(proposed\)GermanyClosed/);
    await o.press(1, "No");
    assert.equal(await o.val("[name=country]"), "");

    await o.call("propose", "I agree", true);
    await o.press(1, "Use this");
    await o.page.waitForFunction(() => window.state.agree && !document.querySelector("[data-agent-pin]"));
    await o.call("propose", "nick", "Bo");
    assert.ok(await o.page.locator("[name=nick]").isVisible(), "its details were opened for the person to see");
    await o.press(1, "Close");
    assert.deepEqual((await o.call("changes")).lines, ["1|accepted|person|text: Full name", "1|declined|person|select: Country", "1|accepted|person|checkbox: I agree", "1|closed|person|text: Nickname"]);
    assert.equal(await o.val("[name=nick]"), "");
  }, { modules: ["fill"] });
});

test("propose: the person choosing for themselves settles it; so does write.fill; applyProposal sets it for the agent", async () => {
  await on(async (o) => {
    await o.call("propose", "country", "fr");
    await o.page.selectOption("[name=country]", "de");
    await o.call("propose", "by", "phone");
    await o.page.check("[value=phone]");
    await o.call("propose", "full_name", "Robert");
    await o.page.fill("[name=full_name]", "Zoe");
    await o.page.locator("[name=full_name]").blur();
    await o.call("propose", "comments", "hello");
    await o.call("write.fill", "details", { comments: "other" });
    await o.call("propose", "qty", 9);
    assert.deepEqual(await o.call("write.applyProposal", 1), { ok: true, applied: 1, note: "" });
    assert.equal(await o.val("[name=qty]"), "9");
    assert.deepEqual((await o.call("changes")).lines, [
      "1|changed to de|person|select: Country", "1|accepted|person|radio: Contact by", "1|changed to Zoe|person|text: Full name", "1|changed to other|agent|textarea: Comments", "1|accepted|agent|number: Quantity"
    ]);
    await o.call("pin", "h2", "a comment");
    for (const n of [1, 5]) assert.equal((await o.call("write.applyProposal", n)).reason, "not-found", "a comment is not a proposal");
    await o.call("clear");
    // The page refuses: the outcome says so.
    await o.call("propose", "#stubborn", "yours");
    assert.deepEqual(await o.call("write.applyProposal", 1), { ok: false, reason: "not-set", error: "the page put the old value back" });
    assert.deepEqual((await o.call("changes")).lines.at(-1), "1|not set, the page put the old value back|agent|text: Stubborn");
  });
});

test("propose: refused up front when it cannot work; follows a redrawn field; a hidden checkbox is shown by its label", async () => {
  await on(async (o) => {
    for (const [k, v, reason] of [["country", "Spain", "bad-input"], ["locked", "x", "bad-input"], ["nope", "x", "not-found"], ["code", "x", "not-found"], ["extras", true, "bad-input"], ["qty", {}, "bad-input"]]) {
      assert.equal((await o.call("propose", k, v)).reason, reason, k);
    }
    assert.equal((await o.call("propose", "full_name", "x", "y".repeat(301))).reason, "bad-input");
    assert.equal((await o.call("list")).lines.length, 0);

    await o.call("propose", "full_name", "Robert");
    await o.page.evaluate(() => { const e = document.querySelector("[name=full_name]"); e.replaceWith(e.cloneNode()); });
    await o.page.waitForTimeout(600);
    await o.press(1, "Use this");
    await o.page.waitForFunction(() => document.querySelector("[name=full_name]").value === "Robert");
    await o.call("changes");

    await o.page.evaluate(() => { document.querySelector("[value=gift]").style.display = "none"; });
    const r = await o.call("propose", "Gift wrap", true);
    assert.deepEqual([r.ok, r.now, r.proposed], [true, "false", "true"]);
    await o.press(1, "Use this");
    await o.page.waitForFunction(() => document.querySelector("[value=gift]").checked);
    // One closed option does not lock the rest of a group.
    await o.page.evaluate(() => { document.querySelector("[value=post]").disabled = true; });
    assert.equal((await o.call("write.fill", "details", { by: "phone" })).set, 1);
    assert.match((await o.call("write.fill", "details", { by: "post" })).lines[0], /not one of the choices: phone$/);
  });
});

test("a large form: every result stays within the cap, problems first, and the rest is counted", async () => {
  await on(async (o) => {
    await o.page.evaluate(() => {
      document.body.insertAdjacentHTML("beforeend", "<form id=big>" + Array.from({ length: 60 }, (_, i) => `<label>${"Long label ".repeat(12)}${i} <input name="field_with_a_long_name_${i}" value='${'"x\\'.repeat(40)}'></label>`).join("") + "</form>");
    });
    assert.equal((await o.whole("getFields", "big")).lines.length, 60);
    const r = await o.call("write.fill", "big", Object.fromEntries(Array.from({ length: 60 }, (_, i) => ["field_with_a_long_name_" + i, i === 59 ? {} : "v" + i])));
    assert.deepEqual([r.set, r.notSet, r.lines.length + r.left], [59, 1, 60]);
    assert.match(r.lines[0], /_59\|not set\|/);
    assert.equal(await o.val("[name=field_with_a_long_name_58]"), "v58");
  });
});
