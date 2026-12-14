/* ---- _lib/module.js: the module side of helper modules ----
   Inlined by tools/build.mjs into every helper module (src/tools/<name>.js).
   Declares one variable, __module, in the scope of the module's IIFE.
   A module is a separate file the agent evaluates after the core. It
   carries its own copy of the helper's constants, so:
     1. R4 holds for every injected file: on a host (or path) outside the
        helper's own lists it returns wrong-host and touches nothing.
     2. It needs the core already installed at
        window.__agentHelpers[domain] (no-core otherwise), and exactly the
        core version it was built with (core-version otherwise): the core's
        internals (__core) are not a stable interface across versions.
   __module(domain, matches, pathPrefix, version) returns
   { ok: true, api } with the installed core, or the failure to return. */
var __module = function (domain, matches, pathPrefix, version) {
  var loc = typeof location != "undefined" && location;
  var host = loc ? String(loc.hostname || "").toLowerCase() : "";
  if (!host || matches.indexOf(host) == -1) return { ok: false, reason: "wrong-host" };
  if (pathPrefix && String(loc.pathname || "").indexOf(pathPrefix) != 0) return { ok: false, reason: "wrong-host" };
  var ns = typeof window != "undefined" && window && window.__agentHelpers;
  var api = ns && typeof ns == "object" ? ns[domain] : null;
  if (!api || !api.__meta || typeof api.__register != "function" || !api.__core) return { ok: false, reason: "no-core" };
  if (api.__meta.version !== version) return { ok: false, reason: "core-version", core: String(api.__meta.version), module: version };
  return { ok: true, api: api };
};
