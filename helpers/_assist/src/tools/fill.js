(function () {
  /* _assist module "fill": propose, write.fill, write.applyProposal. Sets
     form fields on any page, on the person's say. Evaluate it after the core;
     it does not need the module "forms", though that is where handles come
     from. The constants are read by tools/build.mjs and must agree with
     meta.json.

     It never submits: there is no submit call here, no button is pressed and
     no key is sent. A page may still act on a change by itself (some submit
     when a drop-down changes); that cannot be known from outside, so the
     README and the guidance say it.

     Values are set the way typing sets them, so that the page's own code
     notices: through the native value setter of the element's prototype
     (frameworks such as React put a setter of their own on the element to
     tell their changes from the person's), then bubbling input and change
     events. Checkboxes and radio buttons are clicked, which is what sets
     them and fires click, input and change in the browser's own order. */
  var DOMAIN = "_assist";
  var ANY_HOST = true;
  var MATCHES = [];
  var VERSION = "1.1.0";
  var MODULE = "fill";
  var READS = ["propose"];
  var WRITES = ["write.fill", "write.applyProposal"];

  /* _lib/module.js and _lib/fields.js are inlined here by the build */

  /* A generic helper runs on any host, so the tab's own is the match. */
  var core = __module(DOMAIN, [location.hostname], null, VERSION);
  if (!core.ok) return core;
  var api = core.api, C = api.__core, F = __fields(C), { need, norm, seen, mk, button, tool } = C;

  /* ---- showing what was filled ---- */

  /* Each filled field is outlined for ten seconds by an animation that does
     not move: it needs no style attribute, so there is nothing to put back
     and no Content-Security-Policy to refuse it. The core's teardown takes
     the outlines with it. */
  var marks = [];
  var mark = (e) => marks.push(e.animate({ outline: ["3px dashed #c2410c", "3px dashed #c2410c"] }, 10000));
  var down = api.__teardown;
  Object.defineProperty(api, "__teardown", { configurable: true, value: () => (marks.map((a) => a.cancel()), down()) });

  /* ---- setting one field ---- */

  var typed = (e) => ["input", "change"].map((t) => e.dispatchEvent(new Event(t, { bubbles: true })));
  var native = (e, v) => {
    for (var p = e, d; !d; ) d = Object.getOwnPropertyDescriptor((p = Object.getPrototypeOf(p)), "value");
    d.set.call(e, v);
  };

  /* Look before touching: { why } when v cannot go in field f, else
     { show, is, put }: v as text, whether f has it now, and setting it. put
     gives back why not when the control itself refuses. For a field with
     choices also all of them and got, the ones v names (the same objects). */
  var plan = (f, v) => {
    var e = f.e, why = F.secret(e), all = F.choices(f), got, s;
    if (why) return { why: why + ": the person fills it in", secret: 1 };
    if (f.els.every((x) => x.matches(":disabled")) || e.readOnly) return { why: "locked by the page" };
    if (f.type == "checkbox") {
      if (typeof v != "boolean") return { why: "give true or false" };
      return { show: String(v), is: () => e.checked == v, put: () => void (e.checked != v && e.click()) };
    }
    if (all) {
      /* By value first, then by the text shown. */
      got = (e.multiple && Array.isArray(v) ? v : [v]).map((x) => all.find((c) => c.v === String(x)) || all.find((c) => c.t.toLowerCase() == norm(x).toLowerCase()));
      if (got.some((c) => !c || c.el.disabled)) return { why: norm("not one of the choices: " + all.filter((c) => !c.el.disabled).map((c) => c.v || c.t).join(", "), 120) };
      return {
        show: got.map((c) => c.t || c.v).join(", "),
        got,
        all,
        is: () => all.every((c) => !!F.on(c) == got.includes(c)),
        put: () => {
          if (f.type == "radio") return void got[0].el.click();
          all.map((c) => (c.el.selected = got.includes(c)));
          typed(e);
        }
      };
    }
    if (!/string|number/.test(typeof v)) return { why: "give text or a number" };
    s = String(v).replace(/\r\n?/g, "\n");
    if (e.maxLength > 0 && s.length > e.maxLength) return { why: "over its limit of " + e.maxLength + " characters" };
    return {
      show: s,
      is: () => e.value == s,
      put: () => {
        var old = e.value;
        native(e, s);
        if (e.value != s) return native(e, old), "not a value the field takes";
        typed(e);
      }
    };
  };

  /* Set f to v; gives { why } when it is not set, else { note }. Waits a
     moment before looking, since a page may put the old value back. */
  var agent;
  var set = async (f, v) => {
    var p = plan(f, v), old, now;
    if (p.why) return p;
    reveal(f);
    old = F.value(f);
    if (!p.is()) {
      agent = 1;
      try {
        p.why = p.put();
      } finally {
        agent = 0;
      }
      if (p.why) return p;
      await new Promise((r) => setTimeout(r, 30));
    }
    now = F.value(f);
    if (!p.is() && now == old) return { why: "the page put the old value back" };
    mark((p.got?.[0]?.el || f.e).closest("label") || f.e);
    return { note: !p.is() ? "the page made it: " + norm(now, 60) : f.els.some(seen) ? "" : "hidden on the page now" };
  };
  /* Open every details around a field, so it is not tucked away. */
  var reveal = (f) => {
    for (var d = f.e; (d = d.parentElement?.closest("details")); ) d.open = true;
  };

  /* ---- tools ---- */

  /* Several fields of one form, in the order given. The form is looked up
     again for each: setting one field can redraw the others. What was not set
     comes first; rows of set fields are left out when there is no room. */
  var fill = async (k, values) => {
    need(values && typeof values == "object", "bad-input", "values: {field: value}");
    var el = F.form(k).el, bad = [], good = [], r, key, v;
    for ([key, v] of Object.entries(values)) {
      try {
        r = await set(F.pick(key, F.form(el.isConnected ? el : k).fields), v);
      } catch (e) {
        r = { why: e.error || norm(e.message, 120) };
      }
      (r.why ? bad : good).push(C.row(norm(key, 80), r.why ? "not set" : "set", r.why || r.note));
    }
    r = { set: good.length, notSet: bad.length, lines: [...bad, ...good] };
    while (JSON.stringify(r).length > 900) r.lines.pop(), (r.left = (r.left || 0) + 1);
    return r;
  };

  /* A pin on the field with the value now and the value proposed. The field
     changes only when the person presses "Use this" or picks something
     themselves, or the agent calls write.applyProposal. */
  var propose = async (key, v, text, { from } = {}) => {
    var at = (k) => F.pick(k, F.forms().flatMap((g) => g.fields));
    var f = at(key), id = F.handle(f), p = plan(f, v), now, list, pin, look;
    need(!p.why, p.secret ? "refused" : "bad-input", p.why);
    text = norm(text);
    need(text.length <= 300, "bad-input", "text: max 300");
    reveal(f);
    /* A styled checkbox is often hidden, with only its label to see. */
    look = () => f.els.find(seen) || [...f.e.labels].find(seen);
    need(look(), "not-found", "the field is hidden");
    look().scrollIntoView({ block: "center", behavior: "instant" });
    now = F.value(f);
    var line = (name, v) => mk("div", "", name, mk("b", "", norm(v, 200) || "(empty)"));
    /* The two lines come first, so that a long list of choices, which
       scrolls, never hides what is proposed. */
    list = mk("div", "margin:6px 0;max-height:150px;overflow:auto", line("Now: ", now), line("Proposed: ", p.show),
      ...(p.all || []).map((c) => mk("div", "", (c.t || c.v) + (p.got.includes(c) ? " (proposed)" : F.on(c) ? " (now)" : ""))));
    var use = async (by) => {
      pin.off();
      var r = await set(f, v);
      C.end(pin, r.why ? "not set, " + norm(r.why, 50) : "accepted", by);
      return r;
    };
    /* The person, or fill, may set the field without the buttons. */
    var heard = (e) => {
      if (!f.els.includes(e.target)) return;
      var q = plan(f, v);
      C.end(pin, q.is?.() ? "accepted" : "changed to " + norm(F.value(f), 50), agent ? "agent" : "person");
    };
    /* After a redraw the handle finds the new field. */
    var again = () => {
      try {
        f = at(id);
        return look();
      } catch (e) { /* not there now */ }
    };
    pin = C.add(look(), again, text, from, list,
      mk("div", "", button("No", () => C.end(pin, "declined", "person")), button("Use this", () => use("person"))));
    pin.on = norm(f.type + ": " + F.label(f), 70);
    pin.use = use;
    pin.off = () => document.removeEventListener("change", heard, true);
    document.addEventListener("change", heard, true);
    return { pin: pin.n, on: pin.on, now: norm(now, 60), proposed: norm(p.show, 60), set: false };
  };

  var applyProposal = async (n) => {
    var p = C.pins.get(n), r;
    need(p?.use, "not-found", "no such proposal");
    r = await p.use("agent");
    need(!r.why, "not-set", r.why);
    return { applied: n, note: r.note };
  };

  var HELP = [
    "fill: propose(field, value, text?, {from}?): pin offering a value, set by the person's click. changes(): accepted,",
    "  declined, changed to X, not set. field: handle, name or label. Checkbox: true or false",
    "write.fill(form, {field: value}) -> lines field|set or not set|note; never submits. write.applyProposal(n)",
    "  Ask before any write. Refused: credential, payment, hidden, file fields"
  ].join("\n");

  return api.__register(MODULE, { propose: tool(propose) }, { fill: tool(fill), applyProposal: tool(applyProposal) }, HELP);
})()
