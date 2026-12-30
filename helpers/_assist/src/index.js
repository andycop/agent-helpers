(function () {
  /* _assist: a generic helper, for any website. An agent working beside a
     person marks parts of the page with numbered comment bubbles ("pins").
     A pin is a frame round the target and a bubble beside it, both following
     the target until the person closes the pin or the agent clears it. Every
     outcome is kept for changes(), so the agent learns what the person did.

     It changes nothing of the site's own: not its data, and not the target
     element, whose style and attributes are left alone. All it adds is one
     host element per pin, taken out again by unpin, clear, the person's
     click or teardown.

     There are no site selectors here: every selector comes from the agent.
     A page can get in the way of an overlay, and each case is met like this:
       its CSS       frame and bubble are in a shadow root, on a host with
                     all: initial; every declaration is inline and important,
                     which beats any rule of the page's
       its CSP       a strict policy refuses style attributes and inline
                     style elements, in a shadow root too, but not
                     style.setProperty, so that is the only way used (css)
       its layers    the host is a popover, so it is in the top layer: no
                     transform, overflow or z-index moves, clips or covers it
       its modals    all outside an open modal dialog is inert, so a pin on
                     something in a dialog lives in that dialog
       its redraws   a slow timer, running only while there are pins, places
                     them again and finds a redrawn target again
     The agent's text only ever becomes text nodes (append with a string).

     This file is the core: the pins, and what the two modules need of them.
       src/tools/forms.js   listForms, getFields, more: read a page's forms
       src/tools/fill.js    propose, write.fill, write.applyProposal
     A module gets shared code from api.__core (the last lines of this file).

     Size: the build holds this file to maxDistBytes, so it is written
     tersely; comments are free. The constants below are read by
     tools/build.mjs and must stay one-line JSON literals. ANY_HOST says that
     this helper has no host check (rule R4). */
  var DOMAIN = "_assist";
  var ANY_HOST = true;
  var MATCHES = [];
  var VERSION = "1.1.0";
  var READS = ["pin", "unpin", "clear", "list", "changes"];
  var WRITES = [];

  /* _lib/guard.js and _lib/register.js are inlined here by the build */

  /* The attribute on each host element: its pin's number. */
  var TAG = "data-agent-pin";
  /* Frame, border and label: 5.2:1 on white, so white text on it is readable
     too, and it still shows on a dark page. */
  var INK = "#c2410c";
  var doc = document;
  /* pins: number -> pin. log: what happened, for changes(). dead: this copy
     was torn down. */
  var pins = new Map(), log = [], timer, dead;

  var need = (ok, reason, error) => {
    if (!ok) throw { ok: false, reason, error };
  };
  /* One line of text: control characters and runs of space collapsed, cut
     to n characters when n is given. */
  var norm = (s, n) => {
    s = String(s ?? "").replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim();
    return s.length > n ? s.slice(0, n - 3) + "..." : s;
  };
  /* One output row. A "|" would split it, and a quote or backslash doubles in
     JSON: all become an apostrophe, so a row is as long in JSON as it looks
     and the row counts below keep every result under 950 characters. */
  var row = (...a) => a.map((x) => String(x ?? "").replace(/["\\|]/g, "'")).join("|");

  /* Every tool: async, never throws. What need() throws is the result. */
  var tool = (fn) => async (...a) => {
    try {
      return { ok: true, ...(await fn(...a)) };
    } catch (e) {
      return e.reason ? e : { ok: false, reason: e.name == "SyntaxError" ? "bad-input" : "page-error", error: norm(e.message, 200) };
    }
  };

  /* ---- finding and naming elements ---- */

  /* Its rectangle, if it takes up room and is not hidden by CSS or by a
     closed details. */
  var seen = (e) => {
    var r = e.getBoundingClientRect();
    return r.width + r.height > 0 && e.checkVisibility({ checkVisibilityCSS: true }) && r;
  };
  /* The label a person knows it by, or "": aria-label, the label element, a
     button-like input's caption, alt, title, placeholder. Never what was
     typed into a field. */
  var nameOf = (e) => norm(e.ariaLabel || e.labels?.[0]?.textContent || (/submit|button|reset/.test(e.type) && e.value) || e.alt || e.title || e.placeholder || "");
  /* How results name an element: "button: Save changes". A text field (the
     elements with a select method) falls back to its name, not its text. */
  var describe = (e) => norm(e.tagName.toLowerCase() + ": " + (nameOf(e) || norm(e.select ? e.name : e.innerText ?? e.textContent) || e.id), 70);
  /* The visible elements a target names, in page order. With text and no
     selector: the innermost ones that show the text or are labelled with it.
     textContent is asked before innerText because it is far cheaper and
     holds at least as much. */
  var find = (t) => {
    var is = (s) => norm(s).toLowerCase().includes(norm(t.text).toLowerCase());
    var has = (e) => seen(e) && (is(nameOf(e)) || (is(e.textContent) && is(e.innerText ?? e.textContent)));
    return [...doc.querySelectorAll(t.selector || "body *")].filter((e) => !e.hasAttribute(TAG) && has(e) && (t.selector || ![...e.children].some(has)));
  };

  /* ---- drawing ---- */

  var css = (e, s) =>
    s.split(";").map((d) => {
      var [k, v] = d.split(":");
      e.style.setProperty(k, v, "important");
    });
  /* mk(tag, css, ...kids): string kids become text nodes. */
  var mk = (tag, s, ...kids) => {
    var e = doc.createElement(tag);
    css(e, s);
    e.append(...kids);
    return e;
  };
  /* The browser's own button, in the shadow root where no page rule reaches. */
  var button = (textContent, onclick) => Object.assign(doc.createElement("button"), { type: "button", textContent, onclick });

  /* ---- pins ---- */

  /* Take a pin away, once, and record why: outcome closed, cleared or gone
     (or a proposal's, fill.js), by person, agent or page. p.off is a module's
     own clean-up. */
  var end = (p, outcome, by) => {
    if (!pins.delete(p.n)) return;
    p.off?.();
    p.host.remove();
    log = [...log, row(p.n, outcome, by, p.on)].slice(-40);
    place();
  };
  var endAll = (...why) => [...pins.values()].map((p) => end(p, ...why)).length;

  /* Put each pin where its target is now. The bubble goes right of the
     target if there is room, else left, else below or above. While the
     target is hidden or off screen the host is out of the page; putting it
     back also puts it on top of the top layer, so a dialog that was closed
     and opened again does not cover its own pins. A redrawn target is found
     again; one that stays gone for 5 s takes its pin with it. The styles
     written here are inside the shadow root, so the page's own mutation
     observers see nothing. */
  var place = () => {
    var W = innerWidth - 8, H = innerHeight - 8, now = Date.now();
    for (var p of pins.values()) {
      var e = p.el.isConnected ? p.el : p.again(), r, w, h, x, y, to;
      if (e) {
        p.el = e;
        p.last = now;
      } else if (now - p.last > 5000) end(p, "gone", "page");
      r = e && seen(e);
      p.shown = r && r.bottom > 0 && r.top < H && r.right > 0 && r.left < W;
      if (!p.shown) {
        p.host.remove();
        continue;
      }
      to = e.closest("dialog[open]") || doc.body;
      if (p.host.parentNode != to) to.append(p.host), p.host.showPopover();
      css(p.frame, "left:" + (r.left - 5) + "px;top:" + (r.top - 5) + "px;width:" + (r.width + 4) + "px;height:" + (r.height + 4) + "px");
      ({ width: w, height: h } = p.box.getBoundingClientRect());
      x = r.right + 12;
      y = Math.min(r.top, H - h);
      if (x + w > W) x = r.left - 12 - w;
      if (x < 8) {
        x = Math.min(r.left, W - w);
        y = r.bottom + 12;
        if (y + h > H) y = r.top - 12 - h;
      }
      css(p.box, "left:" + Math.max(8, x) + "px;top:" + Math.max(8, y) + "px");
    }
    /* Listeners and timer exist only while there is a pin. */
    if (!pins.size == !timer) return;
    var on = timer ? removeEventListener : addEventListener;
    on("scroll", place, true);
    on("resize", place);
    timer = timer ? clearInterval(timer) : setInterval(place, 400);
  };

  /* The lowest free number, so "pin 2" keeps meaning the same pin. */
  var free = () => {
    for (var n = 1; pins.has(n); ) n++;
    need(n < 7, "busy", "6 pins at most");
    return n;
  };
  /* A new pin on el. again() finds the target anew, or gives nothing. more:
     what a module puts under the text. */
  var add = (el, again, text, from, ...more) => {
    var n = free(), p = { n, el, again, on: describe(el) };
    p.frame = mk("div", "position:fixed;pointer-events:none;border:3px solid " + INK);
    p.box = mk(
      "div",
      "position:fixed;width:max-content;max-width:280px;padding:8px;font:13px/1.4 sans-serif;overflow-wrap:anywhere;color:#111;background:#fff;border-radius:8px;box-shadow:0 2px 9px #0006;border:2px solid " + INK,
      mk(
        "div",
        "display:flex;gap:6px",
        mk("b", "flex:1;color:" + INK, norm(from || "AI", 40) + " " + n),
        /* Offered from the second pin on. */
        n > 1 ? button("Clear all", () => endAll("closed", "person")) : "",
        button("Close", () => end(p, "closed", "person"))
      ),
      text,
      ...more
    );
    var h = (p.host = mk("div", "all:initial"));
    h.setAttribute(TAG, n);
    h.popover = "manual";
    /* A click in a bubble is not a click on the page: without this a menu
       that closes on an outside click would close. */
    h.onclick = h.onpointerdown = h.onmousedown = (e) => e.stopPropagation();
    h.attachShadow({ mode: "open" }).append(p.frame, p.box);
    pins.set(n, p);
    place();
    return p;
  };

  /* ---- tools ---- */

  var pin = async (t, text, { from } = {}) => {
    if (typeof t == "string") t = { selector: t };
    var k = t?.nth ?? 1, until = Date.now() + 2000, m, n, p;
    need(t && (t.selector || norm(t.text)), "bad-input", "target: selector or {selector?,text?,nth?}");
    text = typeof text == "string" && norm(text);
    need(text && text.length <= 300, "bad-input", "text: 1 to 300 long");
    free();
    while (!(m = find(t))[k - 1] && Date.now() < until) await new Promise((f) => setTimeout(f, 100));
    need(!dead, "replaced");
    n = m.length;
    need(m[k - 1], "not-found", n + " visible matches");
    m[k - 1].scrollIntoView({ block: "center", behavior: "instant" });
    /* A redrawn target must read the same, or be the only match as it was
       before: a comment must not jump to the neighbour of a removed row. */
    p = add(m[k - 1], () => (m = find(t)).find((e) => describe(e) == p.on) || (n + m.length == 2 && m[0]), text, from);
    return { pin: p.n, on: p.on, note: n > 1 ? n + " matched: pinned " + "number " + k : undefined };
  };

  var HELP = [
    "_assist " + VERSION + ". Async; failure {ok:false,reason,error}",
    "pin(target, text, {from: name}?): comment bubble. target: selector or {selector?,text?,nth?}, text as seen or labelled",
    "  max 6, 300 characters; no frames; lost on navigation",
    "unpin(n) clear() list(): n|shown?|on",
    "changes() since last call: n|closed, cleared or gone|by|on; left: call again"
  ].join("\n");

  /* The second object is api.__core, for the modules: input (need, norm),
     output (row, tool), elements (seen, mk, button) and pins (pins, add,
     end), each documented where it is defined. */
  return __guard.install(
    DOMAIN,
    __reg({
      __meta: { domain: DOMAIN, version: VERSION, reads: READS, writes: WRITES, help: () => HELP },
      pin: tool(pin),
      unpin: tool((n) => {
        need(pins.has(n), "not-found");
        end(pins.get(n), "cleared", "agent");
      }),
      clear: tool(() => ({ cleared: endAll("cleared", "agent") })),
      list: tool(() => ({ lines: [...pins.values()].map((p) => row(p.n, p.shown ? "shown" : "off screen", p.on)) })),
      /* Five entries fit one result; the rest wait for the next call. */
      changes: tool(() => ({ lines: log.splice(0, 5), left: log.length }))
    }, { need, norm, row, tool, seen, mk, button, pins, add, end }),
    () => {
      dead = 1;
      endAll();
    }
  );
})()
