(function () {
  /* _assist module "forms": listForms, getFields, more. Reads the forms on
     any page and changes nothing. Evaluate it after the core. Which controls
     make a form, their labels, their handles and which values are withheld
     are in _lib/fields.js, shared with the module "fill". The constants are
     read by tools/build.mjs and must agree with meta.json. */
  var DOMAIN = "_assist";
  var ANY_HOST = true;
  var MATCHES = [];
  var VERSION = "1.1.0";
  var MODULE = "forms";
  var READS = ["listForms", "getFields", "more"];
  var WRITES = [];

  /* _lib/module.js and _lib/fields.js are inlined here by the build */

  /* A generic helper runs on any host, so the tab's own is the match. */
  var core = __module(DOMAIN, [location.hostname], null, VERSION);
  if (!core.ok) return core;
  var C = core.api.__core, F = __fields(C), row = C.row, norm = C.norm, tool = C.tool, need = C.need;
  var str = JSON.stringify;

  /* Results stay under 950 characters of JSON: lines that do not fit wait in
     store, as parts, for more(). A new listing replaces them. */
  var store = [];
  var paged = (r) => {
    var room = 900 - str({ ...r, lines: [] }).length, used = room;
    store = [];
    for (var x of r.lines) {
      x = norm(x, 800);
      used += str(x).length + 1;
      if (used > room) store.push([]), (used = str(x).length + 1);
      store[store.length - 1].push(x);
    }
    return store[1] ? { ...r, lines: store[0], part: 1, parts: store.length } : { ...r, lines: store[0] || [] };
  };

  /* A form's id or name (either works as the form argument), else its label,
     else the heading in it or before it. The attributes, not form.id: a
     field named "id" would hide that. */
  var title = ({ el }) => {
    if (el == document.body) return "(outside any form)";
    var h = [...document.querySelectorAll("h1,h2,h3,h4")];
    return norm(F.attr(el, "id") || F.attr(el, "name") || F.labelOf(el) || F.words(h.find((x) => el.contains(x)) || h.filter((x) => x.compareDocumentPosition(el) & 4).pop()), 60);
  };

  var visible = (f) => f.els.some(C.seen);
  var listForms = () => paged({ lines: F.forms().map((g) => row(g.i, title(g), g.fields.length, g.fields.some(visible) ? "visible" : "hidden")) });

  /* Choices as "value=text", or once when they are the same. A long list is
     cut here; getFields(form, { field }) gives it in full. */
  var choice = (c) => (c.t && c.t != c.v ? c.v + "=" + c.t : c.v);
  var getFields = (k, { field } = {}) => {
    var g = F.form(k), head = { form: g.i + " " + title(g) }, f, why;
    if (field) {
      f = F.pick(field, g.fields);
      why = F.secret(f.e);
      return paged({ ...head, lines: (F.choices(f) || []).map((c) => row(c.v, c.t, !why && F.on(c) ? "now" : "", c.el.disabled ? "disabled" : "")) });
    }
    return paged({
      ...head,
      lines: g.fields.map((f) => {
        var e = f.e, why = F.secret(e), l = F.choices(f);
        var flags = [(e.required || e.ariaRequired == "true") && "required", f.els.every((x) => x.matches(":disabled")) && "disabled", e.readOnly && "readonly", !visible(f) && "hidden"];
        return row(F.handle(f), norm(F.label(f), 60), f.type, why ? "(withheld: " + why + ")" : norm(F.value(f), 60), flags.filter(Boolean).join(","), l ? norm(l.map(choice).join("; "), 120) : "");
      })
    });
  };

  var more = (n = 2) => {
    need(store[n - 1], "bad-input", "no such part");
    return { part: n, parts: store.length, lines: store[n - 1] };
  };

  var HELP = [
    "forms: listForms() -> lines form|title|fields|visible or hidden",
    "getFields(form?, {field}?) -> {form, lines handle|label|type|value|flags|choices}. form: number, id or name (default:",
    "  first visible). flags: required disabled readonly hidden. handle: selector for pin, propose, fill. Checkbox: true or false.",
    "  {field: handle}: all its choices, value|text|now|disabled. Secret, file and hidden values are withheld.",
    "more(n): part n when parts > 1"
  ].join("\n");

  return core.api.__register(MODULE, { listForms: tool(listForms), getFields: tool(getFields), more: tool(more) }, {}, HELP);
})()
