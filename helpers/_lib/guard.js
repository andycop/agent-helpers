/* ---- _lib/guard.js: hostname assertion and namespace install ----
   Inlined into each helper by tools/build.mjs. Not a module: it declares one
   variable, __guard, in the scope of the helper's IIFE.
   Spec section 5 items 1-2 and rule R4 (a helper on the wrong domain is inert),
   R10 (fail safe: never leave a partially installed API). */
var __guard = (function () {
  /* Exact hostname match against the helper's own list (no wildcards in v1),
     then an optional path prefix. location.hostname is already lower case in
     browsers; it is lower-cased again so a faked or odd location cannot slip
     past on case alone. */
  function hostOk(matches, pathPrefix) {
    if (typeof location === "undefined" || !location) return false;
    var host = String(location.hostname || "").toLowerCase();
    if (!host || matches.indexOf(host) === -1) return false;
    if (pathPrefix) {
      var path = String(location.pathname || "");
      if (path.indexOf(pathPrefix) !== 0) return false;
    }
    return true;
  }

  function isObj(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
  }

  /* Check that __meta is complete and that reads/writes describe the API
     exactly: every declared tool exists and every exposed tool is declared.
     Returns a problem string, or null when the API is consistent. */
  function check(domain, api) {
    if (!isObj(api)) return "api is not an object";
    var meta = api.__meta;
    if (!isObj(meta)) return "__meta is missing";
    if (meta.domain !== domain) return "__meta.domain does not match the install domain";
    if (typeof meta.version !== "string" || !meta.version) return "__meta.version is missing";
    if (!Array.isArray(meta.reads) || !Array.isArray(meta.writes)) return "__meta.reads and __meta.writes must be arrays";
    if (typeof meta.help !== "function") return "__meta.help must be a function";
    var i, k;
    for (i = 0; i < meta.reads.length; i++) {
      k = meta.reads[i];
      if (k === "__meta" || k === "write" || typeof api[k] !== "function") return "declared read " + k + " is not a function on the api root";
    }
    var w = api.write === undefined ? {} : api.write;
    if (!isObj(w)) return "api.write must be an object";
    for (i = 0; i < meta.writes.length; i++) {
      k = meta.writes[i];
      if (String(k).indexOf("write.") !== 0 || typeof w[String(k).slice(6)] !== "function") return "declared write " + k + " is not a function under api.write";
    }
    var keys = Object.keys(api);
    for (i = 0; i < keys.length; i++) {
      k = keys[i];
      if (k === "__meta" || k === "write") continue;
      if (meta.reads.indexOf(k) === -1) return "api." + k + " is exposed but not declared in __meta.reads";
    }
    keys = Object.keys(w);
    for (i = 0; i < keys.length; i++) {
      if (meta.writes.indexOf("write." + keys[i]) === -1) return "api.write." + keys[i] + " is exposed but not declared in __meta.writes";
    }
    return null;
  }

  /* Install at window.__agentHelpers[domain], creating the namespace if absent.
     A previous install of the same domain is torn down first (its pending
     waits and observers are cancelled) so re-running replaces cleanly.
     On an inconsistent API nothing is installed and any previous install of
     this domain is removed: the agent then proceeds without a helper (R10). */
  function install(domain, api, teardown) {
    if (typeof window === "undefined" || !window) return { ok: false, reason: "no-window" };
    var ns = window.__agentHelpers;
    var prev = isObj(ns) ? ns[domain] : undefined;
    if (prev && typeof prev.__teardown === "function") {
      try { prev.__teardown(); } catch (e) { /* a broken old copy must not block the new one */ }
    }
    var problem = check(domain, api);
    if (problem) {
      if (isObj(ns)) delete ns[domain];
      return { ok: false, reason: "bad-helper", detail: problem };
    }
    if (!isObj(ns)) {
      ns = {};
      window.__agentHelpers = ns;
    }
    if (typeof teardown === "function") {
      Object.defineProperty(api, "__teardown", { value: teardown, enumerable: false, configurable: true });
    }
    ns[domain] = api;
    return {
      ok: true,
      domain: domain,
      version: api.__meta.version,
      reads: api.__meta.reads.slice(),
      writes: api.__meta.writes.slice()
    };
  }

  return { hostOk: hostOk, install: install, check: check };
})();
