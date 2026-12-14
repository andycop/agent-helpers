(function () {
  /* Fixture core: one read, and the module interface (__core, __register). */
  var DOMAIN = "modular.example";
  var MATCHES = ["modular.example"];
  var VERSION = "1.0.0";
  var READS = ["ping"];
  var WRITES = [];

  /* _lib/guard.js and _lib/register.js are inlined here by the build */

  if (!__guard.hostOk(MATCHES)) return { ok: false, reason: "wrong-host" };

  var api = {
    __meta: { domain: DOMAIN, version: VERSION, reads: READS.slice(), writes: WRITES.slice(), help: function () { return "ping()"; } },
    ping: async function () { return { ok: true }; }
  };

  return __guard.install(DOMAIN, __reg(api, { greeting: "hello" }));
})()
