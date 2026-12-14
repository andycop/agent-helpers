/* ---- _lib/register.js: the core side of helper modules ----
   Inlined by tools/build.mjs into a helper core whose marker names it (after
   _lib/guard.js). Declares one variable, __reg, in the scope of the core's
   IIFE.
   A helper may be split into a core (src/index.js) and named tool modules
   (src/tools/<name>.js), so an agent types only the tools it needs. A module
   is evaluated on its own and cannot see the core's closure, so the core
   hands it what it needs through two non-enumerable properties of the
   installed api, set here by __reg(api, core):
     api.__core      the core's shared internals: one object the core chooses
                     and documents in its own src
     api.__register  (name, reads, writes, help) -> result, called by a module
                     (see _lib/module.js). reads and writes are objects of
                     functions, help is the module's lines for help().
   Registration keeps the api honest: __meta.reads, __meta.writes,
   __meta.modules and help() always describe exactly the core plus the
   modules loaded now, and __guard.check must still pass afterwards or the
   module is taken out again (R10). Registering a module that is already
   loaded first removes its old tools, so evaluating a module twice replaces
   it cleanly. Neither property is enumerable, so they are not tools.
   Written compactly on purpose: cores that inline it can have a byte budget
   (meta.json maxDistBytes). */
var __reg = (api, core) => {
  var meta = api.__meta, base = { reads: meta.reads, writes: meta.writes, help: meta.help() };
  /* name -> { reads, writes, help }, or null once removed (the slot keeps
     the load order stable when a module is registered again). */
  var mods = Object.create(null);
  var no = (reason, detail) => ({ ok: false, reason, detail });

  /* Rebuild __meta: the core's own lists, then each loaded module in order. */
  var sync = () => {
    var on = Object.keys(mods).filter((k) => mods[k]), help = [base.help, ...on.map((k) => mods[k].help)].join("\n");
    meta.reads = base.reads.concat(...on.map((k) => mods[k].reads));
    meta.writes = base.writes.concat(...on.map((k) => mods[k].writes));
    meta.modules = on;
    meta.help = () => help;
  };

  var drop = (name) => {
    var m = mods[name];
    if (!m) return;
    m.reads.map((k) => delete api[k]);
    m.writes.map((k) => delete api.write[k.slice(6)]);
    if (api.write && !base.writes.length && !Object.keys(api.write).length) delete api.write;
    mods[name] = null;
  };

  var register = (name, reads = {}, writes = {}, help = "") => {
    if (typeof name != "string" || !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(name)) return no("bad-module", "name");
    drop(name);
    sync();
    var r = Object.keys(reads), w = Object.keys(writes);
    /* A tool name must be new: not a core tool, not another module's, not
       write, not a name the object already has (toString ...), not __*. */
    var bad = r.find((k) => k in api || k == "write" || k.startsWith("__") || typeof reads[k] != "function") ||
      w.find((k) => (api.write && k in api.write) || k.startsWith("__") || typeof writes[k] != "function");
    if (bad !== undefined) return no("bad-module", bad);
    r.map((k) => (api[k] = reads[k]));
    if (w.length) api.write ||= {};
    w.map((k) => (api.write[k] = writes[k]));
    mods[name] = { reads: r, writes: (w = w.map((k) => "write." + k)), help: String(help) };
    sync();
    var problem = __guard.check(meta.domain, api);
    if (problem) return drop(name), sync(), no("bad-helper", problem);
    return { ok: true, module: name, added: r.concat(w) };
  };

  Object.defineProperties(api, { __core: { value: core, configurable: true }, __register: { value: register, configurable: true } });
  sync();
  return api;
};
