// A small stand-in for the parts of the DOM the _assist helper uses, for unit
// tests without a browser: elements with rectangles set by the test, shadow
// roots, events, and selectors of the forms tag, #id, [attr], [attr='v'] and
// comma lists of them. Real layout, CSS, CSP and modal dialogs are tested in
// tests/browser/_assist.fixture.mjs.

import { makeContext } from "../tools/lib.mjs";

class Text {
  constructor(t) { this.data = String(t); }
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
    querySelectorAll: (s) => (s === "body *" ? body.all() : body.querySelectorAll(s))
  };
  const ctx = makeContext({
    hostname,
    extra: {
      document,
      innerWidth: 1000,
      innerHeight: 800,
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
