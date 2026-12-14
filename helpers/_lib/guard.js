/* ---- _lib/guard.js: hostname assertion and namespace install ----
   Inlined into each helper core by tools/build.mjs. Not a module: it declares
   one variable, __guard, in the scope of the helper's IIFE.
   Spec section 5 items 1-2 and rule R4 (a helper on the wrong domain is inert),
   R10 (fail safe: never leave a partially installed API).
   Written compactly on purpose: every core carries it, and some have a byte
   budget (meta.json maxDistBytes). */
var __guard = (function () {
  var isObj = (v) => !!v && typeof v == "object" && !Array.isArray(v);

  /* Exact hostname match against the helper's own list (no wildcards in v1),
     then an optional path prefix. location.hostname is already lower case in
     browsers; it is lower-cased again so a faked or odd location cannot slip
     past on case alone. */
  var hostOk = (matches, pathPrefix) => {
    var l = typeof location != "undefined" && location;
    return !!l && matches.includes(String(l.hostname || "").toLowerCase()) && (!pathPrefix || String(l.pathname || "").startsWith(pathPrefix));
  };

  /* Check that __meta is complete and that reads/writes describe the API
     exactly: every declared tool exists and every exposed tool is declared.
     Returns a short problem string (terse on purpose: every helper carries
     this file in its dist), or null when the API is consistent. find() is
     compared with undefined so an empty-string key is still caught. */
  var check = (domain, api) => {
    if (!isObj(api)) return "api not an object";
    var meta = api.__meta, w = api.write === undefined ? {} : api.write, R, W, k;
    if (!isObj(meta)) return "__meta is missing";
    if (meta.domain !== domain) return "bad __meta.domain";
    if (typeof meta.version != "string" || !meta.version) return "bad __meta.version";
    if (!Array.isArray((R = meta.reads)) || !Array.isArray((W = meta.writes))) return "bad __meta.reads/writes";
    if (typeof meta.help != "function") return "bad __meta.help";
    if ((k = R.find((k) => k == "__meta" || k == "write" || typeof api[k] != "function")) !== undefined) return "read " + k + " missing";
    if (!isObj(w)) return "bad api.write";
    if ((k = W.find((k) => !String(k).startsWith("write.") || typeof w[String(k).slice(6)] != "function")) !== undefined) return k + " missing";
    if ((k = Object.keys(api).find((k) => k != "__meta" && k != "write" && !R.includes(k))) !== undefined) return "api." + k + " undeclared";
    if ((k = Object.keys(w).find((k) => !W.includes("write." + k))) !== undefined) return "api.write." + k + " undeclared";
    return null;
  };

  /* Install at window.__agentHelpers[domain], creating the namespace if absent.
     A previous install of the same domain is torn down first (its pending
     waits and observers are cancelled) so re-running replaces cleanly.
     On an inconsistent API nothing is installed and any previous install of
     this domain is removed: the agent then proceeds without a helper (R10). */
  var install = (domain, api, teardown) => {
    if (typeof window == "undefined" || !window) return { ok: false, reason: "no-window" };
    var ns = window.__agentHelpers, prev = isObj(ns) ? ns[domain] : undefined, problem = check(domain, api), m;
    if (prev && typeof prev.__teardown == "function") {
      try { prev.__teardown(); } catch (e) { /* a broken old copy must not block the new one */ }
    }
    if (problem) {
      if (isObj(ns)) delete ns[domain];
      return { ok: false, reason: "bad-helper", detail: problem };
    }
    if (!isObj(ns)) ns = window.__agentHelpers = {};
    if (typeof teardown == "function") Object.defineProperty(api, "__teardown", { value: teardown, configurable: true });
    ns[domain] = api;
    m = api.__meta;
    return { ok: true, domain, version: m.version, reads: m.reads.slice(), writes: m.writes.slice() };
  };

  return { hostOk, install, check };
})();
