(function () {
  /* English Wikipedia module "refs-langs": listReferences and listLanguages. Evaluate it after the core
     (src/index.js); it takes the shared page readers from the core's
     api.__core (documented there) and registers its tools with
     api.__register. The constants are read by tools/build.mjs and must
     agree with meta.json. */
  var DOMAIN = "en.wikipedia.org";
  var MATCHES = ["en.wikipedia.org"];
  var PATH_PREFIX = "/wiki/";
  var VERSION = "1.1.0";
  var MODULE = "refs-langs";
  var READS = ["listReferences", "listLanguages"];
  var WRITES = [];

  /* _lib/module.js is inlined here by the build */

  var core = __module(DOMAIN, MATCHES, PATH_PREFIX, VERSION);
  if (!core.ok) return core;
  var C = core.api.__core;
  var run = C.run;
  var withContent = C.withContent;
  var isObj = C.isObj;
  var intOpt = C.intOpt;
  var norm = C.norm;
  var textOf = C.textOf;
  var decodeTitle = C.decodeTitle;

  var LIMITS = {
    refs: { def: 100, max: 2000 },
    langs: { def: 400, max: 1000 }
  };

  function alphaLabel(n, upper) {
    var s = "";
    while (n > 0) {
      var r = (n - 1) % 26;
      s = String.fromCharCode(97 + r) + s;
      n = Math.floor((n - 1) / 26);
    }
    return upper ? s.toUpperCase() : s;
  }

  function listReferences(opts) {
    var limit = intOpt(opts, "limit", LIMITS.refs);
    return withContent(function (root) {
      /* Hook: ol.references, the list the Cite extension renders for
         <references/>, legacy and Parsoid alike. Each li (id cite_note-...)
         holds span.reference-text. Parsoid also sets data-mw-footnote-number
         on the li (the label shown in the text, "1" or "a") and
         data-mw-group on the list; without them the label is the position,
         lettered when the list is styled lower-alpha. */
      var lists = root.querySelectorAll("ol.references");
      var refs = [];
      var total = 0;
      for (var k = 0; k < lists.length; k++) {
        var list = lists[k];
        var group = list.getAttribute("data-mw-group") || "";
        var start = parseInt(list.getAttribute("start"), 10) || 1;
        var style = typeof getComputedStyle === "function" ? getComputedStyle(list).listStyleType : "";
        var n = 0;
        for (var c = list.firstElementChild; c; c = c.nextElementSibling) {
          if (c.tagName !== "LI") continue;
          var pos = start + n;
          n++;
          total++;
          if (refs.length >= limit) continue;
          var label = c.getAttribute("data-mw-footnote-number");
          if (!label) label = /alpha|latin/.test(style) ? alphaLabel(pos, /upper/.test(style)) : String(pos);
          var body = c.querySelector(".reference-text") || c;
          var urls = [];
          /* Hook: a.external (core class on external links) or rel mw:ExtLink (Parsoid) */
          var ext = body.querySelectorAll("a.external[href], a[rel~='mw:ExtLink'][href]");
          for (var e = 0; e < ext.length; e++) {
            var href = String(ext[e].href);
            if (/^https?:/i.test(href) && urls.indexOf(href) === -1) urls.push(href);
          }
          refs.push({ label: label, group: group, id: c.id || "", text: norm(textOf(body)), urls: urls });
        }
      }
      return { ok: true, references: refs, total: total, truncated: total > refs.length };
    });
  }

  function listLanguages(opts) {
    var limit = intOpt(opts, "limit", LIMITS.langs);
    var want = isObj(opts) && opts.lang !== undefined ? [].concat(opts.lang).map(function (x) { return String(x).toLowerCase(); }) : null;
    return run(function () {
      /* Hook: li.interlanguage-link > a, the core interlanguage links. They
         are rendered into the page (in Vector 2022 inside the language menu,
         which only toggles their visibility), so no menu has to be opened.
         Attributes: lang/hreflang, and data-title, data-language-autonym,
         data-language-local-name where the skin provides them. */
      var anchors = document.querySelectorAll("li.interlanguage-link > a[href]");
      var langs = [];
      var seen = {};
      var total = 0;
      for (var i = 0; i < anchors.length; i++) {
        var a = anchors[i];
        var lang = a.getAttribute("lang") || a.getAttribute("hreflang") || "";
        var href = String(a.href);
        if (!lang || seen[href]) continue;
        seen[href] = true;
        if (want && want.indexOf(lang.toLowerCase()) === -1 && want.indexOf(String(a.getAttribute("hreflang")).toLowerCase()) === -1) continue;
        total++;
        if (langs.length >= limit) continue;
        var title = a.getAttribute("data-title");
        if (!title) {
          var m = /\/wiki\/([^?#]*)/.exec(href);
          title = m ? decodeTitle(m[1]) : "";
        }
        langs.push({
          lang: lang,
          name: a.getAttribute("data-language-local-name") || a.getAttribute("data-language-autonym") || norm(a.textContent),
          title: title,
          href: href
        });
      }
      return { ok: true, languages: langs, total: total, truncated: total > langs.length };
    });
  }

  var HELP = [
    "  listReferences(opts?)     -> { ok, references: [{ label, group, id, text, urls }], total, truncated }",
    "                               label as shown in the text (\"12\", or \"a\" for notes); group \"\" for the",
    "                               main list. urls: external links in the reference. opts.limit (default 100).",
    "  listLanguages(opts?)      -> { ok, languages: [{ lang, name, title, href }], total, truncated }",
    "                               the article in other Wikipedias. opts.lang: a code or list of codes",
    "                               (\"fr\" or [\"fr\", \"de\"]); opts.limit (default 400)."
  ].join("\n");

  return core.api.__register(MODULE, { listReferences: listReferences, listLanguages: listLanguages }, {}, HELP);
})()
