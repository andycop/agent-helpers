(function () {
  /* Fixture generic core: runs on any host, so it has no host check. */
  var DOMAIN = "_generic";
  var ANY_HOST = true;
  var MATCHES = [];
  var VERSION = "1.0.0";
  var READS = ["ping"];
  var WRITES = [];

  /* _lib/guard.js and _lib/register.js are inlined here by the build */

  var api = {
    __meta: { domain: DOMAIN, version: VERSION, reads: READS.slice(), writes: WRITES.slice(), help: function () { return "ping()"; } },
    ping: async function () { return { ok: true }; }
  };

  return __guard.install(DOMAIN, __reg(api, { greeting: "hello" }));
})()
