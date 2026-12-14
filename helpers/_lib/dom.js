/* ---- _lib/dom.js: shared selector and wait utilities ----
   Inlined into each helper by tools/build.mjs. Declares one variable, __dom.
   Spec section 5 "_lib/dom.js must provide". Functions here may return live
   DOM nodes or framework objects for internal use; a helper's tools must never
   return those (deep-clone plain data instead).
   Every pending wait and observer is tracked so a re-install can cancel them
   (__dom.teardown, passed to __guard.install). */
var __dom = (function () {
  var active = [];

  function track(cancel) {
    active.push(cancel);
    return function untrack() {
      var i = active.indexOf(cancel);
      if (i !== -1) active.splice(i, 1);
    };
  }

  function teardown() {
    var list = active.slice();
    active.length = 0;
    for (var i = 0; i < list.length; i++) {
      try { list[i](); } catch (e) { /* keep tearing down */ }
    }
  }

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function norm(s) {
    return String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  }

  /* ---- roles ----
     Implicit roles for common elements, following the HTML-AAM mapping in
     simplified form. An explicit role attribute wins (first token).
     Credential-type inputs are deliberately given no role here, so byRole can
     never hand one back (R6). */
  var INPUT_ROLES = {
    button: "button", submit: "button", reset: "button", image: "button",
    checkbox: "checkbox", radio: "radio", range: "slider", number: "spinbutton",
    search: "searchbox", text: "textbox", email: "textbox", tel: "textbox", url: "textbox"
  };
  var TAG_ROLES = {
    BUTTON: "button", SUMMARY: "button", TEXTAREA: "textbox", OPTION: "option",
    H1: "heading", H2: "heading", H3: "heading", H4: "heading", H5: "heading", H6: "heading",
    UL: "list", OL: "list", MENU: "list", LI: "listitem", NAV: "navigation", MAIN: "main",
    ASIDE: "complementary", DIALOG: "dialog", TABLE: "table", TR: "row", TD: "cell",
    TH: "columnheader", ARTICLE: "article", HR: "separator", PROGRESS: "progressbar",
    FIELDSET: "group", DETAILS: "group", OUTPUT: "status"
  };

  function roleOf(el) {
    if (!el || el.nodeType !== 1) return null;
    var explicit = el.getAttribute("role");
    if (explicit && norm(explicit)) return norm(explicit).split(" ")[0].toLowerCase();
    var tag = String(el.tagName || "").toUpperCase();
    if ((tag === "A" || tag === "AREA") && el.hasAttribute("href")) return "link";
    if (tag === "INPUT") {
      var type = String(el.getAttribute("type") || "text").toLowerCase();
      return Object.prototype.hasOwnProperty.call(INPUT_ROLES, type) ? INPUT_ROLES[type] : null;
    }
    if (tag === "SELECT") return el.multiple || Number(el.getAttribute("size")) > 1 ? "listbox" : "combobox";
    if (tag === "IMG") return el.getAttribute("alt") === "" ? "presentation" : "img";
    if (tag === "HEADER") return "banner";
    if (tag === "FOOTER") return "contentinfo";
    if (tag === "FORM") return "form";
    if (tag === "SECTION") return el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby") ? "region" : null;
    if (tag === "TH" && String(el.getAttribute("scope") || "").toLowerCase() === "row") return "rowheader";
    return Object.prototype.hasOwnProperty.call(TAG_ROLES, tag) ? TAG_ROLES[tag] : null;
  }

  /* ---- accessible names ----
     A pragmatic approximation of the W3C accname algorithm, not a full
     implementation: aria-labelledby, aria-label, associated label elements
     (label[for] and wrapping labels via el.labels), alt, button-like input
     values, text content, then title and placeholder. It does not recurse
     through embedded controls or apply CSS-generated content. */
  function textOf(el) {
    return norm(el && (el.innerText !== undefined ? el.innerText : el.textContent));
  }

  function accName(el) {
    if (!el || el.nodeType !== 1) return "";
    var doc = el.ownerDocument || (typeof document !== "undefined" ? document : null);
    var ids = norm(el.getAttribute("aria-labelledby"));
    if (ids && doc) {
      var parts = [];
      ids.split(" ").forEach(function (id) {
        var ref = doc.getElementById(id);
        if (ref) parts.push(textOf(ref));
      });
      if (norm(parts.join(" "))) return norm(parts.join(" "));
    }
    var label = norm(el.getAttribute("aria-label"));
    if (label) return label;
    if (el.labels && el.labels.length) {
      var lt = norm(Array.prototype.map.call(el.labels, textOf).join(" "));
      if (lt) return lt;
    }
    var tag = String(el.tagName || "").toUpperCase();
    if (tag === "IMG" || tag === "AREA" || (tag === "INPUT" && String(el.getAttribute("type")).toLowerCase() === "image")) {
      var alt = norm(el.getAttribute("alt"));
      if (alt) return alt;
    }
    if (tag === "INPUT") {
      var t = String(el.getAttribute("type") || "").toLowerCase();
      if ((t === "button" || t === "submit" || t === "reset") && norm(el.value)) return norm(el.value);
    } else if (tag !== "TEXTAREA" && tag !== "SELECT") {
      var txt = textOf(el);
      if (txt) return txt;
    }
    return norm(el.getAttribute("title")) || norm(el.getAttribute("placeholder"));
  }

  /* A RegExp is recognised by its internal class rather than instanceof, so
     one made in another realm (an iframe, or the agent's own evaluation
     context) still counts. lastIndex is reset first because a g or y flag
     makes test() stateful, which would skip every other matching element. */
  function nameMatches(actual, want, exact) {
    if (want === undefined || want === null) return true;
    if (Object.prototype.toString.call(want) === "[object RegExp]") {
      want.lastIndex = 0;
      return want.test(actual);
    }
    var a = norm(actual).toLowerCase();
    var w = norm(want).toLowerCase();
    return exact === false ? a.indexOf(w) !== -1 : a === w;
  }

  function isHidden(el) {
    if (el.closest && el.closest("[hidden],[aria-hidden='true'],[inert]")) return true;
    if (typeof el.checkVisibility === "function") return !el.checkVisibility({ visibilityProperty: true });
    if (typeof getComputedStyle === "function") {
      var cs = getComputedStyle(el);
      return cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse";
    }
    return false;
  }

  /* allByRole(role, accessibleName?, opts?)
     accessibleName: string (whole-name match, case and whitespace insensitive),
     RegExp, or omitted for any name.
     opts.exact = false: substring match. opts.within: root element or document.
     opts.includeHidden = true: also return hidden elements. */
  function allByRole(role, accessibleName, opts) {
    var o = opts || {};
    var root = o.within || (typeof document !== "undefined" ? document : null);
    if (!root || typeof root.querySelectorAll !== "function") return [];
    var want = String(role).toLowerCase();
    var out = [];
    var all = root.querySelectorAll("*");
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (roleOf(el) !== want) continue;
      if (!o.includeHidden && isHidden(el)) continue;
      /* accName reads innerText, which forces layout: only compute it when a
         name was asked for. */
      if (accessibleName !== undefined && accessibleName !== null && !nameMatches(accName(el), accessibleName, o.exact)) continue;
      out.push(el);
    }
    return out;
  }

  function byRole(role, accessibleName, opts) {
    var list = allByRole(role, accessibleName, opts);
    return list.length ? list[0] : null;
  }

  /* waitFor(predicate, { timeout = 10000, interval = 100 })
     Polls predicate (which may be async) until it returns a truthy value and
     resolves with that value. A predicate that throws counts as "not yet".
     Rejects with an Error whose code is "timeout", or "torn-down" when the
     helper is re-installed while waiting. */
  function waitFor(predicate, opts) {
    var o = opts || {};
    var timeout = o.timeout == null ? 10000 : o.timeout;
    var interval = o.interval == null ? 100 : o.interval;
    return new Promise(function (resolve, reject) {
      var start = Date.now();
      var timer = null;
      var finished = false;
      var untrack = track(function () {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        var err = new Error("waitFor cancelled by helper re-install");
        err.code = "torn-down";
        reject(err);
      });
      function finish(fn, value) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        untrack();
        fn(value);
      }
      function tick() {
        Promise.resolve()
          .then(function () { return predicate(); })
          .then(null, function () { return undefined; })
          .then(function (v) {
            if (finished) return;
            if (v) return finish(resolve, v);
            if (Date.now() - start >= timeout) {
              var err = new Error("waitFor timed out after " + timeout + "ms");
              err.code = "timeout";
              return finish(reject, err);
            }
            timer = setTimeout(tick, interval);
          });
      }
      tick();
    });
  }

  /* scrollUntil(container, predicate, { maxScrolls = 50, step, interval = 150 })
     For virtualised lists, where the wanted node does not exist until it is
     scrolled into view. Scrolls container down by about 80% of its height per
     step and re-checks predicate. Resolves with the predicate's truthy value,
     or null when maxScrolls is reached or the container stops moving. */
  function scrollUntil(container, predicate, opts) {
    var o = opts || {};
    var max = o.maxScrolls == null ? 50 : o.maxScrolls;
    var interval = o.interval == null ? 150 : o.interval;
    var cancelled = false;
    var untrack = track(function () { cancelled = true; });
    function step(i) {
      return Promise.resolve(predicate()).then(function (hit) {
        if (hit || cancelled || i >= max || !container) return hit || null;
        var before = container.scrollTop;
        var by = o.step || Math.max(1, Math.floor((container.clientHeight || 400) * 0.8));
        container.scrollTop = before + by;
        return sleep(interval).then(function () {
          if (container.scrollTop === before) {
            return Promise.resolve(predicate()).then(function (last) { return last || null; });
          }
          return step(i + 1);
        });
      });
    }
    return step(0).then(
      function (v) { untrack(); return v; },
      function (e) { untrack(); throw e; }
    );
  }

  /* fiberProps(el): the React props object for a DOM node, or null.
     Reads the __reactProps$* key React attaches to host nodes, falling back to
     memoizedProps on the __reactFiber$* (or legacy __reactInternalInstance$*)
     node. Brittle across React upgrades (selector strategy level 3). The
     result is a live object: clone what you need before returning it. */
  function fiberProps(el) {
    if (!el || typeof el !== "object") return null;
    var keys = Object.keys(el);
    var i;
    for (i = 0; i < keys.length; i++) {
      if (keys[i].indexOf("__reactProps$") === 0) return el[keys[i]] || null;
    }
    for (i = 0; i < keys.length; i++) {
      if (keys[i].indexOf("__reactFiber$") === 0 || keys[i].indexOf("__reactInternalInstance$") === 0) {
        var f = el[keys[i]];
        return (f && f.memoizedProps) || null;
      }
    }
    return null;
  }

  /* settle({ quietMs = 300, timeout = 5000 })
     Resolves { settled: true } once the document has had no mutations for
     quietMs, or { settled: false } at timeout if it never goes quiet. The
     observer is always disconnected. Without MutationObserver (non-browser
     test contexts) it simply waits quietMs. */
  function settle(opts) {
    var o = opts || {};
    var quiet = o.quietMs == null ? 300 : o.quietMs;
    var timeout = o.timeout == null ? 5000 : o.timeout;
    return new Promise(function (resolve) {
      var MO = typeof MutationObserver === "function" ? MutationObserver : null;
      var root = typeof document !== "undefined" && document ? document.documentElement : null;
      if (!MO || !root) {
        setTimeout(function () { resolve({ settled: true }); }, quiet);
        return;
      }
      var done = false;
      var quietTimer = null;
      var hardTimer = null;
      var obs = null;
      var untrack = track(function () { finish(false); });
      function finish(ok) {
        if (done) return;
        done = true;
        clearTimeout(quietTimer);
        clearTimeout(hardTimer);
        if (obs) obs.disconnect();
        untrack();
        resolve({ settled: ok });
      }
      obs = new MO(function () {
        clearTimeout(quietTimer);
        quietTimer = setTimeout(function () { finish(true); }, quiet);
      });
      obs.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
      quietTimer = setTimeout(function () { finish(true); }, quiet);
      hardTimer = setTimeout(function () { finish(false); }, timeout);
    });
  }

  return {
    byRole: byRole,
    allByRole: allByRole,
    roleOf: roleOf,
    accName: accName,
    waitFor: waitFor,
    scrollUntil: scrollUntil,
    fiberProps: fiberProps,
    settle: settle,
    sleep: sleep,
    teardown: teardown
  };
})();
