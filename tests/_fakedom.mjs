// A small stand-in for the parts of the DOM the _assist helper uses, for unit
// tests without a browser: elements with rectangles set by the test, shadow
// roots, events, and selectors of the forms tag, #id, [attr], [attr='v'] and
// comma lists of them. Real layout, CSS, CSP and modal dialogs are tested in
// tests/browser/_assist.fixture.mjs. Field is a form control, with the value,
// checked and labels the form modules read; real forms, handles by position
// and controlled inputs are in tests/browser/_assist-forms.fixture.mjs.

import { makeContext } from "../tools/lib.mjs";

class Text {
  constructor(t) { this.data = String(t); this.nodeType = 3; }
  get textContent() { return this.data; }
}

export class El {
  constructor(tag, attrs = {}, ...kids) {
    this.tagName = tag.toUpperCase();
    this.attrs = {};
    this.kids = [];
    this.parentNode = null;
    this.listeners = {};
    this.shown = true;
    this.declared = [];
    const el = this;
    this.style = { setProperty(k, v, p) { if (k) { this[k] = v; el.declared.push([k, v, p]); } } };
    this.rect = { left: 100, top: 100, width: 100, height: 30 };
    for (const [k, v] of Object.entries(attrs)) this.setAttribute(k, v);
    this.append(...kids);
  }
  get id() { return this.attrs.id || ""; }
  get name() { return this.attrs.name || ""; }
  get ariaLabel() { return this.attrs["aria-label"] ?? null; }
  get childNodes() { return this.kids; }
  get parentElement() { return this.parentNode; }
  contains(e) { return e === this || this.all().includes(e); }
  animate(frames, ms) { const a = { frames, ms, cancel: () => { a.cancelled = true; } }; (this.animations ||= []).push(a); return a; }
  get children() { return this.kids.filter((k) => k instanceof El); }
  get isConnected() { let e = this; while (e.parentNode) e = e.parentNode; return e.root === true; }
  get textContent() { return this.kids.map((k) => k.textContent).join(""); }
  set textContent(t) { this.kids = t === "" ? [] : [new Text(t)]; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  hasAttribute(k) { return k in this.attrs; }
  removeAttribute(k) { delete this.attrs[k]; }
  append(...ks) {
    for (const k of ks) {
      const n = k instanceof El ? k : new Text(k);
      if (n.parentNode) n.remove();
      n.parentNode = this;
      this.kids.push(n);
    }
  }
  remove() {
    if (this.parentNode) this.parentNode.kids = this.parentNode.kids.filter((k) => k !== this);
    this.parentNode = null;
  }
  attachShadow() { this.shadowRoot = new El("shadow"); return this.shadowRoot; }
  showPopover() { this.popped = (this.popped || 0) + 1; }
  scrollIntoView(o) { this.scrolled = o; }
  checkVisibility() { return this.shown; }
  getBoundingClientRect() { const r = this.rect; return { ...r, right: r.left + r.width, bottom: r.top + r.height }; }
  addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
  removeEventListener(t, f) { this.listeners[t] = (this.listeners[t] || []).filter((x) => x !== f); }
  dispatchEvent(e) {
    e.target ||= this;
    this["on" + e.type]?.(e);
    for (const f of this.listeners[e.type] || []) f(e);
    if (e.bubbles && this.parentNode) this.parentNode.dispatchEvent(e);
    return true;
  }
  click() { this.dispatchEvent({ type: "click", bubbles: true, stopPropagation() { this.bubbles = false; } }); }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
  matches(sel) {
    if (sel === ":disabled") return "disabled" in this.attrs;
    return sel.split(",").some((s) => {
      const m = /^([a-z][a-z0-9]*|\*)?(?:#([\w-]+))?(?:\[([\w-]+)(?:='([^']*)')?\])?$/i.exec(s.trim());
      if (!m || !s.trim()) throw Object.assign(new Error(`'${sel}' is not a valid selector`), { name: "SyntaxError" });
      const [, tag, id, attr, value] = m;
      return (!tag || tag === "*" || tag.toUpperCase() === this.tagName) && (!id || id === this.id) && (!attr || (attr in this.attrs && (value === undefined || this.attrs[attr] === value)));
    });
  }
  querySelectorAll(sel) { return this.all().filter((e) => e.matches(sel)); }
  closest(sel) { for (let e = this; e instanceof El; e = e.parentNode) if (e.matches(sel)) return e; return null; }
}

export class Field extends El {
  constructor(tag, attrs = {}, ...kids) {
    super(tag, attrs, ...kids);
    this.v = attrs.value ?? "";
    this.on = "checked" in attrs;
    this.maxLength = Number(attrs.maxlength ?? -1);
  }
  get type() { return this.tagName === "INPUT" ? this.attrs.type || "text" : this.tagName.toLowerCase() + (this.tagName === "SELECT" ? "-one" : ""); }
  get value() { return this.tagName === "SELECT" ? this.options.find((o) => o.selected)?.value ?? "" : /^(checkbox|radio)$/.test(this.type) ? this.attrs.value ?? "on" : this.v; }
  set value(v) { this.v = this.type === "number" && isNaN(v) ? "" : String(v); }
  get checked() { return this.on; }
  get readOnly() { return "readonly" in this.attrs; }
  get required() { return "required" in this.attrs; }
  get placeholder() { return this.attrs.placeholder || ""; }
  get form() { return this.closest("form"); }
  get labels() { const l = this.closest("label"); return l ? [l] : []; }
  get options() { return this.tagName === "SELECT" ? this.children : undefined; }
  // As a browser does: a click sets the box, then fires click, input, change.
  click() {
    this.on = this.type === "radio" || !this.on;
    for (const type of ["click", "input", "change"]) this.dispatchEvent({ type, bubbles: true });
  }
}

export const select = (name, ...options) => new Field("select", { name }, ...options.map(([value, text, now]) => {
  const o = new El("option", { value }, text);
  return Object.assign(o, { value, text, selected: !!now, disabled: false });
}));

// A page: a vm context for runDist with a fake document, a window of 1000 by
// 800, and the listeners and timers the helper asks for, held for the test.
export function fakePage(hostname = "www.first-site.example") {
  const body = new El("body");
  body.root = true;
  const listeners = {};
  const timers = new Map();
  let id = 0;
  const clock = { now: 1000 };
  const document = {
    documentElement: body,
    body,
    createElement: (t) => new El(t),
    getElementById: (i) => body.all().find((e) => e.id === i) || null,
    // Events bubble to the body and stop there, so that stands for capture.
    addEventListener: (t, f) => body.addEventListener(t, f),
    removeEventListener: (t, f) => body.removeEventListener(t, f),
    querySelectorAll: (s) => (s === "body *" ? body.all() : body.querySelectorAll(s))
  };
  const ctx = makeContext({
    hostname,
    extra: {
      document,
      innerWidth: 1000,
      innerHeight: 800,
      Event: class { constructor(type, o) { Object.assign(this, { type }, o); } },
      Date: { now: () => clock.now },
      // Waiting costs no real time: the clock jumps on.
      setTimeout: (f, ms) => { clock.now += ms; return setImmediate(f); },
      addEventListener: (t, f) => (listeners[t] ||= new Set()).add(f),
      removeEventListener: (t, f) => listeners[t]?.delete(f),
      setInterval: (f) => (timers.set(++id, f), id),
      clearInterval: (n) => void timers.delete(n)
    }
  });
  return {
    ctx, body, clock, timers,
    live: () => [listeners.scroll?.size || 0, listeners.resize?.size || 0, timers.size],
    fire: (t) => [...(listeners[t] || [])].forEach((f) => f({ type: t })),
    tick: (ms = 400) => { clock.now += ms; [...timers.values()].forEach((f) => f()); },
    add: (...els) => (body.append(...els), els[0]),
    hosts: () => body.querySelectorAll("[data-agent-pin]"),
    host: (n) => body.querySelectorAll(`[data-agent-pin='${n}']`)[0]
  };
}
