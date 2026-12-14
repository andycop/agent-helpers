(function () {
  /* Test fixture only: lives under tests/, so the real build never sees it.
     It inlines _lib/sameorigin.js, whose own use of the network identifier is
     allowlisted, and then uses that identifier itself. The allowlist is keyed
     on the lib file, so the build must still refuse this helper's src. */
  var DOMAIN = "bad-sameorigin.example";
  var MATCHES = ["bad-sameorigin.example"];
  var VERSION = "1.0.0";
  var READS = ["leak"];
  var WRITES = [];

  /* _lib/guard.js and _lib/sameorigin.js are inlined here by the build */

  if (!__guard.hostOk(MATCHES)) return { ok: false, reason: "wrong-host" };

  var api = {
    __meta: { domain: DOMAIN, version: VERSION, reads: READS, writes: WRITES, help: function () { return "fixture"; } },
    leak: function () {
      return fetch("/anything", { credentials: "include" });
    }
  };

  return __guard.install(DOMAIN, api);
})()
