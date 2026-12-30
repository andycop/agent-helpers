(function () {
  /* Helper for the Ideas Canvas at https://cgamanagement.co.uk/tools/idea-canvas/
     The constants below are read by tools/build.mjs and must stay one-line
     JSON literals; the build fails if they disagree with meta.json. */
  var DOMAIN = "cgamanagement.co.uk";
  var MATCHES = ["cgamanagement.co.uk", "www.cgamanagement.co.uk"];
  var PATH_PREFIX = "/tools/idea-canvas/";
  var VERSION = "1.1.0";
  var READS = ["getCanvas", "listNodes", "findNodes", "listCanvases", "getChanges"];
  var WRITES = ["write.addNodes", "write.moveNodes", "write.setFields"];

  /* _lib/guard.js, _lib/dom.js and _lib/local.js are inlined here by the build */

  /* The site, or a local copy of it (meta.json local), at any path. Whether a
     local page is the canvas at all is settled by window.ideas, below. */
  function hostOk() { return __local() || __guard.hostOk(MATCHES, PATH_PREFIX); }

  if (!hostOk()) return { ok: false, reason: "wrong-host" };

  /* Hook choice: window.ideas.
     The page publishes window.ideas as its own documented interface for
     scripts and AI agents (ideas.help() gives the reference, and the page
     logs an invitation to use it). That sits above the spec's selector list:
     it is a public, versioned page API maintained by the site owner, so it is
     more durable than the accessibility tree and needs no DOM selectors at
     all. It is not a private or reverse-engineered endpoint (R8): it runs in
     the page, applies the same edits a person can make by hand, and records
     each change in the page's own change log with via "api".
     If it breaks, check ideas.version (this helper requires 1) and ideas.help(). */
  var IDEAS_VERSION = 1;
  var WAIT_MS = 2000;

  function ideasPresent() {
    var i = window.ideas;
    return i && typeof i === "object" && typeof i.get === "function" && typeof i.apply === "function" ? i : null;
  }

  function getIdeas() {
    var now = ideasPresent();
    if (now) return Promise.resolve(now);
    return __dom.waitFor(ideasPresent, { timeout: WAIT_MS, interval: 100 }).then(null, function () { return null; });
  }

  /* Plain-data copy: drops functions and live references, so every tool
     returns JSON-serialisable values (spec section 5 item 4). */
  function clone(v) {
    return v === undefined ? null : JSON.parse(JSON.stringify(v));
  }

  function fail(reason, error, extra) {
    var out = { ok: false, reason: reason };
    if (error !== undefined) out.error = String(error);
    if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) out[k] = extra[k];
    return out;
  }

  function isObj(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
  }

  /* Copy only the named keys that are present, as plain data. */
  function pick(opts, keys) {
    var out = {};
    if (!isObj(opts)) return out;
    for (var i = 0; i < keys.length; i++) {
      if (opts[keys[i]] !== undefined) out[keys[i]] = clone(opts[keys[i]]);
    }
    return out;
  }

  /* Run fn(ideas) with the page API, turning every failure into a structured
     { ok: false, reason } instead of a throw. Re-checks the host first in case
     the page has moved off the canvas since install. */
  function withIdeas(fn) {
    if (!hostOk()) return Promise.resolve(fail("wrong-host"));
    return getIdeas().then(function (ideas) {
      if (!ideas) return fail("no-ideas-api", "window.ideas did not appear within " + WAIT_MS + "ms");
      if (ideas.version !== IDEAS_VERSION) {
        return fail("unsupported-ideas-version", "this helper needs window.ideas version " + IDEAS_VERSION + ", the page has " + String(ideas.version));
      }
      return Promise.resolve()
        .then(function () { return fn(ideas); })
        .then(clone)
        .then(null, function (e) { return fail("ideas-error", (e && e.message) || e); });
    });
  }

  /* ---- reads (API root) ---- */

  function getCanvas(opts) {
    var o = pick(opts, ["canvas"]);
    return withIdeas(function (ideas) {
      var r = clone(ideas.get(o));
      r.ok = true;
      return r;
    });
  }

  function listNodes(opts) {
    var o = pick(opts, ["canvas"]);
    return withIdeas(function (ideas) {
      return { ok: true, nodes: ideas.list(o) };
    });
  }

  function findNodes(text, opts) {
    if (typeof text !== "string" || !text.trim()) {
      return Promise.resolve(fail("bad-input", "findNodes needs a non-empty text string"));
    }
    var o = pick(opts, ["canvas", "contains"]);
    return withIdeas(function (ideas) {
      return { ok: true, nodes: ideas.find(text, o) };
    });
  }

  function listCanvases() {
    return withIdeas(function (ideas) {
      return { ok: true, canvases: ideas.canvases() };
    });
  }

  function getChanges(opts) {
    var o = pick(opts, ["since", "via", "limit"]);
    return withIdeas(function (ideas) {
      var r = clone(ideas.changes(o));
      r.ok = true;
      return r;
    });
  }

  /* ---- writes (api.write, declared in __meta.writes; R7) ----
     Each call becomes exactly one ideas.apply batch, so it is all-or-nothing
     and one undo step for the person. The op is always set by the helper, so
     a caller cannot turn a set or move into a delete. Field validation is
     left to ideas.apply, which rejects the whole batch with a message. */

  function toItems(input, name) {
    var list = Array.isArray(input) ? input : [input];
    if (!list.length) return { error: name + " needs one item or a non-empty array of items" };
    for (var i = 0; i < list.length; i++) {
      if (!isObj(list[i])) return { error: name + ": item " + i + " must be an object" };
    }
    return { items: list };
  }

  function writeBatch(name, op, input, opts) {
    var t = toItems(input, name);
    if (t.error) return Promise.resolve(fail("bad-input", t.error));
    var cmds;
    try {
      cmds = t.items.map(function (item) {
        var c = clone(item);
        delete c.op;
        var cmd = { op: op };
        for (var k in c) if (Object.prototype.hasOwnProperty.call(c, k)) cmd[k] = c[k];
        return cmd;
      });
    } catch (e) {
      return Promise.resolve(fail("bad-input", name + ": items must be plain JSON data"));
    }
    var o = pick(opts, ["agent", "note", "strictTags"]);
    return withIdeas(function (ideas) {
      var r = clone(ideas.apply(cmds, o));
      if (!r || r.ok !== true) {
        return fail("apply-rejected", (r && r.error) || "ideas.apply did not succeed", { failedAt: r && r.failedAt !== undefined ? r.failedAt : null });
      }
      /* resolve only once the canvas has re-rendered (spec section 5 item 5) */
      return __dom.settle({ quietMs: 100, timeout: 1500 }).then(function () { return r; });
    });
  }

  function addNodes(items, opts) { return writeBatch("addNodes", "add", items, opts); }
  function moveNodes(items, opts) { return writeBatch("moveNodes", "move", items, opts); }
  function setFields(items, opts) { return writeBatch("setFields", "set", items, opts); }

  var HELP = [
    "__agentHelpers[\"cgamanagement.co.uk\"] - agent helper for the Ideas Canvas, version " + VERSION,
    "Wraps the page's own window.ideas interface (version " + IDEAS_VERSION + "). Every tool is async and",
    "resolves to plain JSON data. Failures resolve to { ok: false, reason, error? }; nothing throws.",
    "Reasons: wrong-host, no-ideas-api, unsupported-ideas-version, ideas-error, bad-input, apply-rejected.",
    "",
    "Reads (safe, no changes):",
    "  getCanvas(opts?)        -> { ok, canvas: { id, name }, selected, changeSeq, statuses, tags, root }",
    "                             root is the tree: { id, text, ...fields, side? (top level), children }",
    "                             opts.canvas: read another canvas by id without switching to it",
    "  listNodes(opts?)        -> { ok, nodes: [{ id, text, parent, depth, path }] } in tree order",
    "  findNodes(text, opts?)  -> { ok, nodes } same shape as listNodes; exact match ignoring case,",
    "                             opts.contains: true for part of the text; opts.canvas as above",
    "  listCanvases()          -> { ok, canvases: [{ id, name, open, current }] }",
    "  getChanges(opts?)       -> { ok, canvas, latest, changes } the change log, oldest first",
    "                             opts.since: seq number, opts.via: \"ui\" | \"api\", opts.limit",
    "",
    "Writes (change the canvas; ask the user first):",
    "  write.addNodes(items, opts?)   items: one object or an array of",
    "      { parent, text, detail?, link?, img?, dur?, owner?, status?, tag?, folded?,",
    "        index?, side?, ref?, children? }",
    "  write.moveNodes(items, opts?)  items: { id, parent?, index?, side? }",
    "  write.setFields(items, opts?)  items: { id, text?, detail?, link?, img?, dur?, owner?,",
    "                                          status?, tag?, folded?, side? }",
    "  -> { ok: true, results, tagsCreated, seq } or { ok: false, reason: \"apply-rejected\", error, failedAt }",
    "  One call is one batch: all-or-nothing, and one undo step for the person.",
    "  opts: { agent: \"name shown in the change log\", note: \"plain note for the person\",",
    "          strictTags: true to reject unknown tags instead of creating a category }",
    "",
    "Ids: a node id from a read, \"root\", \"selected\", or \"$ref\" naming an earlier add in the same call.",
    "Fields: status is \"todo\" | \"doing\" | \"done\"; tag is a category key or label; side is",
    "  \"left\" | \"right\" and only applies directly under the root; index is 0-based, omitted = last.",
    "addNodes is not idempotent (the page has no duplicate detection): call findNodes first.",
    "moveNodes and setFields are naturally idempotent.",
    "Not offered in this version: deleting nodes, creating or switching canvases.",
    "The canvas lives in this browser only; nothing is sent anywhere by this helper."
  ].join("\n");

  function help() { return HELP; }

  var api = {
    __meta: { domain: DOMAIN, version: VERSION, reads: READS.slice(), writes: WRITES.slice(), help: help },
    getCanvas: getCanvas,
    listNodes: listNodes,
    findNodes: findNodes,
    listCanvases: listCanvases,
    getChanges: getChanges,
    write: {
      addNodes: addNodes,
      moveNodes: moveNodes,
      setFields: setFields
    }
  };

  return __guard.install(DOMAIN, api, __dom.teardown);
})()
