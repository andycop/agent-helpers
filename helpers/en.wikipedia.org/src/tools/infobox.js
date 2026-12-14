(function () {
  /* English Wikipedia module "infobox": getInfobox. Evaluate it after the core
     (src/index.js); it takes the shared page readers from the core's
     api.__core (documented there) and registers its tools with
     api.__register. The constants are read by tools/build.mjs and must
     agree with meta.json. */
  var DOMAIN = "en.wikipedia.org";
  var MATCHES = ["en.wikipedia.org"];
  var PATH_PREFIX = "/wiki/";
  var VERSION = "1.1.0";
  var MODULE = "infobox";
  var READS = ["getInfobox"];
  var WRITES = [];

  /* _lib/module.js is inlined here by the build */

  var core = __module(DOMAIN, MATCHES, PATH_PREFIX, VERSION);
  if (!core.ok) return core;
  var C = core.api.__core;
  var withContent = C.withContent;
  var hiddenEl = C.hiddenEl;
  var norm = C.norm;
  var normLines = C.normLines;
  var textOf = C.textOf;

  function getInfobox() {
    return withContent(function (root) {
      /* Hook: table.infobox, the class every English Wikipedia infobox
         template emits (Module:Infobox and the older hand-built ones). The
         first one in the article is "the" infobox. Rows are label/value
         pairs: th.infobox-label + td.infobox-data in Module:Infobox, plain
         th + td or td + td in older ones, so cells are taken by position. */
      var box = root.querySelector("table.infobox");
      if (!box || hiddenEl(box)) return { ok: true, found: false, rows: [] };
      /* Hook: .infobox-above / .infobox-title (Module:Infobox) or the table caption */
      var titleEl = box.querySelector(".infobox-above, .infobox-title") || box.caption;
      var rows = [];
      for (var i = 0; i < box.rows.length; i++) {
        var tr = box.rows[i];
        if (hiddenEl(tr) || tr.cells.length < 2) continue;
        var label = norm(textOf(tr.cells[0]));
        var valueParts = [];
        for (var c = 1; c < tr.cells.length; c++) valueParts.push(textOf(tr.cells[c]));
        var value = normLines(valueParts.join("\n"));
        if (label && value) rows.push({ label: label, value: value });
      }
      var out = { ok: true, found: true, rows: rows };
      var title = titleEl ? norm(textOf(titleEl)) : "";
      if (title) out.title = title;
      return out;
    });
  }

  var HELP = [
    "  getInfobox()              -> { ok, found, title?, rows: [{ label, value }] } from the first infobox;",
    "                               found: false when there is none. Multi-line values keep \"\\n\"."
  ].join("\n");

  return core.api.__register(MODULE, { getInfobox: getInfobox }, {}, HELP);
})()
