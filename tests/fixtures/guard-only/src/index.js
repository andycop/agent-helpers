(function () {
  /* Test fixture only: lives under tests/, so the real build never sees it.
     Its marker asks for _lib/guard.js alone, so _lib/dom.js is not inlined. */
  var DOMAIN = "guard-only.example";
  var MATCHES = ["guard-only.example"];
  var VERSION = "1.0.0";
  var READS = ["ping"];
  var WRITES = [];

  /* _lib/guard.js is inlined here by the build */

  if (!__guard.hostOk(MATCHES)) return { ok: false, reason: "wrong-host" };

  function help() { return "fixture"; }

  var api = {
    __meta: { domain: DOMAIN, version: VERSION, reads: READS, writes: WRITES, help: help },
    ping: function () { return Promise.resolve({ ok: true }); }
  };

  return __guard.install(DOMAIN, api);
})()
