/* ---- _lib/fields.js: the forms on a page and their fields ----
   Inlined by tools/build.mjs into helper modules whose marker names it.
   Declares one variable, __fields, in the scope of the module's IIFE:
   __fields(C) takes the core's need, norm and seen and returns the functions
   below. It only reads the page. It holds no knowledge of any site.

   A field is { e, els, type }: e is its control, els all of them (the radio
   buttons that share a name in one form are one field; everything else has
   one control), type is the control's own type, "select" for a drop-down.

   R6: callers ask secret() before they read or set anything, and a field it
   names is neither read nor set. */
var __fields = (C) => {
  var { need, norm, seen } = C, doc = document, attr = (e, k) => e?.getAttribute(k) || "";

  /* Why a field's value may be neither read nor set, or "". The control's
     type and its autocomplete attribute (cc-number, one-time-code, ...) are
     how a page says so; name and id catch pages that do not, or that turn a
     masked field into a plain one while its text is shown. "cc-" counts in
     autocomplete only: in a name it can be an e-mail's copy line. */
  var secret = (e) =>
    /^(hidden|file)$/.test(e.type) ? "a " + e.type + " field"
      : /\bcc-|one-time/i.test(attr(e, "autocomplete")) || /passw|passcode|passphrase|cvv|cvc|card.?num/i.test([e.type, attr(e, "autocomplete"), e.name, e.id].join(" ")) ? "a credential or payment field"
        : "";

  /* The forms on the page in page order, each { i, el, fields }, i from 1.
     Controls outside any form are grouped by the dialog or role=form around
     them, else under the body. Buttons are not fields. */
  var forms = () => {
    var m = new Map();
    for (var e of doc.querySelectorAll("input,select,textarea")) {
      if (/^(submit|button|reset|image)$/.test(e.type)) continue;
      var g = e.form || e.closest("dialog,[role=dialog],[role=form]") || doc.body, l = m.get(g);
      if (!l) m.set(g, (l = []));
      var same = e.type == "radio" && e.name && l.find((f) => f.type == "radio" && f.e.name == e.name);
      if (same) same.els.push(e);
      else l.push({ e, els: [e], type: e.type.replace("-one", "") });
    }
    return [...m].map(([el, fields], i) => ({ i: i + 1, el, fields }));
  };

  /* The text of a node without that of the controls in it: a drop-down's
     options are not part of the label wrapped round it. */
  var words = (n) => (n ? (n.nodeType == 3 ? n.data : /^(SELECT|TEXTAREA|SCRIPT|STYLE)$/.test(n.tagName) ? "" : [...n.childNodes].map(words).join("")) : "");
  /* aria-label, aria-labelledby, label elements, title, and the placeholder
     as the last resort. */
  var labelOf = (e) =>
    norm(e.ariaLabel) ||
    norm(attr(e, "aria-labelledby").split(/\s+/).map((i) => i && words(doc.getElementById(i))).join(" ")) ||
    norm([...(e.labels || [])].map(words).join(" ")) ||
    norm(e.title || e.placeholder);
  /* Radio buttons are named by the group round them if it has a name. */
  var label = (f) => {
    var g = f.type == "radio" && f.e.closest("fieldset,[role=radiogroup]");
    return (g && (labelOf(g) || norm(words(g.querySelector("legend"))))) || labelOf(f.e);
  };
  /* A field's handle: a CSS selector that finds exactly its controls, so it
     needs no state here, survives a redraw, and works as a pin's target. By
     name (generated ids change), then id, then position. Names with a quote,
     backslash or "|" are passed over: they would not survive a result row. */
  var handle = (f) => {
    var e = f.e, t = e.tagName.toLowerCase(), at = (k, v) => v && !/["'\\|]/.test(v) && "[" + k + "='" + v + "']";
    var id = (x) => ((x = attr(x, "id")) && /^[a-z][\w-]*$/i.test(x) ? "#" + x : at("id", x));
    var n = at("name", e.name), own = id(e), up = id(e.form), v = f.type == "checkbox" && n && at("value", e.value);
    for (var s of [n && t + n, v && t + n + v, own, n && up && up + " " + t + n]) {
      var l = s ? [...doc.querySelectorAll(s)] : [];
      if (l.length == f.els.length && l.every((x) => f.els.includes(x))) return s;
    }
    for (s = ""; e && e != doc.body; e = e.parentElement) {
      if (s && id(e)) return id(e) + s;
      s = ">" + e.tagName.toLowerCase() + ":nth-of-type(" + ([...e.parentElement.children].filter((x) => x.tagName == e.tagName).indexOf(e) + 1) + ")" + s;
    }
    return "body" + s;
  };

  /* The form asked for: a number, id or name from listForms(), or an element;
     by default the first with a field the person can see. */
  var form = (k) => {
    var l = forms(), g = k == null ? l.find((g) => g.fields.some((f) => f.els.some(seen))) || l[0] : l.find((g) => g.i == k || g.el == k || attr(g.el, "id") == k || attr(g.el, "name") == k);
    need(g, "not-found", "no such form");
    return g;
  };
  /* The one field a key names among fields: a handle, a name or id, or the
     whole label. */
  var pick = (k, fields) => {
    var is = (f) => label(f).toLowerCase() == norm(k).toLowerCase();
    for (var by of [(f) => handle(f) == k, (f) => f.e.name == k || f.e.id == k, is]) {
      var l = fields.filter(by);
      if (l[1]) l = l.filter((f) => f.els.some(seen));
      need(!l[1], "bad-input", "several match: use a handle");
      if (l[0]) return l[0];
    }
    need(0, "not-found", "no such field");
  };

  /* What a field can be set to: { v: value, t: text, el } per option or radio
     button, or nothing for the other types. */
  var choices = (f) =>
    f.type == "radio" ? f.els.map((el) => ({ v: el.value, t: labelOf(el), el }))
      : f.e.options && [...f.e.options].map((el) => ({ v: el.value, t: norm(el.text), el }));
  var on = (c) => c.el.checked || c.el.selected;
  /* The value now, as text. Callers ask secret() first. */
  var value = (f) => {
    var l = choices(f);
    return f.type == "checkbox" ? String(f.e.checked) : l ? l.filter(on).map((c) => c.v).join(", ") : f.e.value;
  };

  return { attr, words, labelOf, secret, forms, form, label, handle, pick, choices, on, value };
};
