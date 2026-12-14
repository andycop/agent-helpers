(function () {
  /* English Wikipedia module "links": listLinks. Evaluate it after the core
     (src/index.js); it takes the shared page readers from the core's
     api.__core (documented there) and registers its tools with
     api.__register. The constants are read by tools/build.mjs and must
     agree with meta.json. */
  var DOMAIN = "en.wikipedia.org";
  var MATCHES = ["en.wikipedia.org"];
  var PATH_PREFIX = "/wiki/";
  var VERSION = "1.1.0";
  var MODULE = "links";
  var READS = ["listLinks"];
  var WRITES = [];

  /* _lib/module.js is inlined here by the build */

  var core = __module(DOMAIN, MATCHES, PATH_PREFIX, VERSION);
  if (!core.ok) return core;
  var C = core.api.__core;
  var withContent = C.withContent;
  var fail = C.fail;
  var isObj = C.isObj;
  var intOpt = C.intOpt;
  var validKey = C.validKey;
  var listHeads = C.listHeads;
  var findSection = C.findSection;
  var sectionRange = C.sectionRange;
  var sectionOf = C.sectionOf;
  var cfg = C.cfg;
  var namespaceNames = C.namespaceNames;
  var pageNameFallback = C.pageNameFallback;
  var pageOrigin = C.pageOrigin;
  var decodeTitle = C.decodeTitle;

  var LIMIT = { def: 200, max: 5000 };

  /* Links skipped by listLinks: navigation chrome, citation plumbing and
     maintenance boxes. Hatnote and infobox links are kept, they are content. */
  var SKIP_LINKS = [
    ".mw-editsection", "sup.reference", ".mw-ref", ".mw-cite-backlink",
    ".navbox", ".vertical-navbox", ".sidebar",
    ".metadata", ".ambox", ".ombox", ".tmbox", ".fmbox", ".dmbox", ".mbox-small",
    ".mw-references-wrap", "ol.references", ".reflist",
    "#toc", ".toc", "#coordinates"
  ].join(",");

  function listLinks(opts) {
    var limit = intOpt(opts, "limit", LIMIT);
    var hasSection = isObj(opts) && opts.section !== undefined;
    if (hasSection && !validKey(opts.section)) return Promise.resolve(fail("bad-input", "opts.section must be a section index, id or title"));
    var withSubs = !(isObj(opts) && opts.includeSubsections === false);
    return withContent(function (root) {
      var range = null;
      var heads = null;
      if (hasSection) {
        heads = listHeads(root);
        var s = findSection(heads, opts.section);
        if (s < 0) return fail("no-such-section", "no section " + JSON.stringify(opts.section) + "; listSections() gives the ids and titles");
        range = sectionRange(heads, s, withSubs);
      }
      var ns = namespaceNames();
      var self = String(cfg("wgPageName") || pageNameFallback()).replace(/_/g, " ");
      var seen = {};
      var links = [];
      var total = 0;
      var anchors = root.querySelectorAll("a[href]");
      for (var i = 0; i < anchors.length; i++) {
        var a = anchors[i];
        if (a.closest(SKIP_LINKS)) continue;
        if (typeof a.checkVisibility === "function" && !a.checkVisibility()) continue;
        var u;
        try { u = new URL(a.href); } catch (e) { continue; }
        /* Article links are same-origin /wiki/<Title> paths outside the
           non-article namespaces (red links use /w/index.php and drop out). */
        if (u.origin !== pageOrigin() || u.pathname.indexOf(PATH_PREFIX) !== 0) continue;
        var title = decodeTitle(u.pathname.slice(PATH_PREFIX.length));
        if (!title || title === self) continue;
        var colon = title.indexOf(":");
        if (colon > 0 && ns[title.slice(0, colon).toLowerCase()]) continue;
        if (range) {
          var at = sectionOf(a, heads);
          if (at < range.start || at >= range.end) continue;
        }
        if (Object.prototype.hasOwnProperty.call(seen, title)) continue;
        seen[title] = true;
        total++;
        if (links.length < limit) links.push({ title: title, href: u.origin + u.pathname });
      }
      return { ok: true, links: links, total: total, truncated: total > links.length };
    });
  }

  var HELP = [
    "  listLinks(opts?)          -> { ok, links: [{ title, href }], total, truncated }",
    "                               article links in the content, deduplicated, in page order; skips",
    "                               navboxes, citations, other namespaces (File:, Category: ...) and red",
    "                               links. opts.limit (default 200), opts.section (a getSection key),",
    "                               opts.includeSubsections (default true)."
  ].join("\n");

  return core.api.__register(MODULE, { listLinks: listLinks }, {}, HELP);
})()
