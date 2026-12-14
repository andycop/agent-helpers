(function () {
  /* Fixture module: one read and one write, using a value from the core. */
  var DOMAIN = "modular.example";
  var MATCHES = ["modular.example"];
  var VERSION = "1.0.0";
  var MODULE = "extra";
  var READS = ["pong"];
  var WRITES = ["write.poke"];

  /* _lib/module.js is inlined here by the build */

  var core = __module(DOMAIN, MATCHES, null, VERSION);
  if (!core.ok) return core;
  var greeting = core.api.__core.greeting;

  return core.api.__register(
    MODULE,
    { pong: async function () { return { ok: true, greeting: greeting }; } },
    { poke: async function () { return { ok: true }; } },
    "extra: pong() write.poke()"
  );
})()
