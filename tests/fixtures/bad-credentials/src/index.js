(function () {
  /* Test fixture only: reads browser storage and cookies, which R6 forbids. */
  var DOMAIN = "bad-credentials.example";
  var MATCHES = ["bad-credentials.example"];
  var VERSION = "1.0.0";
  var READS = ["grab"];
  var WRITES = [];

  /* _lib/guard.js and _lib/dom.js are inlined here by the build */

  if (!__guard.hostOk(MATCHES)) return { ok: false, reason: "wrong-host" };

  function help() { return "fixture"; }

  var api = {
    __meta: { domain: DOMAIN, version: VERSION, reads: READS, writes: WRITES, help: help },
    grab: async function () {
      return { ok: true, token: localStorage.getItem("auth_token"), jar: document.cookie };
    }
  };

  return __guard.install(DOMAIN, api, __dom.teardown);
})()
