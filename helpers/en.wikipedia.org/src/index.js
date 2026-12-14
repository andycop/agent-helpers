(function () {
  /* Helper for English Wikipedia article pages, https://en.wikipedia.org/wiki/...
     Read-only: it reads the page already open in the tab, as structured data.

     This file is the CORE: the guard, the page readers every tool shares and
     the four tools most tasks need (getPage, getSummary, listSections,
     getSection). The other tools are modules the agent loads only when it
     needs them:
       src/tools/infobox.js     getInfobox
       src/tools/links.js       listLinks
       src/tools/refs-langs.js  listReferences, listLanguages
     A module is evaluated separately and cannot see this closure: it gets the
     shared readers from api.__core (CORE near the end), the one interface
     between the core and its modules. It is internal, not a tool: a module
     only works with the core version it was built with, which _lib/module.js
     checks.
     The constants below are read by tools/build.mjs and must stay one-line
     JSON literals; the build fails if they disagree with meta.json. */
  var DOMAIN = "en.wikipedia.org";
  var MATCHES = ["en.wikipedia.org"];
  var PATH_PREFIX = "/wiki/";
  var VERSION = "1.1.0";
  var READS = ["getPage", "getSummary", "listSections", "getSection"];
  var WRITES = [];

  /* _lib/guard.js and _lib/register.js are inlined here by the build */

  if (!__guard.hostOk(MATCHES, PATH_PREFIX)) return { ok: false, reason: "wrong-host" };

  /* Hook choices, in the order of spec section 5 adapted to MediaWiki.
     1. Page metadata comes from mw.config.get(...). That is MediaWiki's
        documented, public page-level JavaScript interface (Manual:Interface/
        JavaScript on mediawiki.org), relied on by every gadget and user
        script: the equivalent of the site's own data attributes. When it is
        absent the helper falls back to the DOM (#firstHeading,
        link[rel=canonical], #catlinks).
     2. Content comes from long-standing MediaWiki core and English Wikipedia
        ids and classes (#mw-content-text, .mw-parser-output, heading ids,
        table.infobox, ol.references, .mw-editsection, #catlinks ...). These
        are stable hooks that gadgets, the mobile site and print styles key
        on, not obfuscated build classes. Each is named and explained where
        it is used.
     3. Section headings are found by role (headings below), so both heading
        markups and hidden headings are handled the same way. This is the
        heading case of _lib/dom.js allByRole, written out here because the
        rest of dom.js is not needed and every byte is typed by the agent.
     The helper makes no requests of any kind and never changes the page. */

  var READY_MS = 5000;
  var LIMITS = {
    sectionChars: { def: 10000, max: 200000 },
    summaryChars: { def: 6000, max: 100000 }
  };

  /* Content that is not article prose, skipped by every text reader.
     Each entry is a MediaWiki core or English Wikipedia template hook: */
  var SKIP_TEXT = [
    "style", "script", "noscript", "link", "meta", "template", /* never visible text */
    ".mw-editsection", /* core: the [edit] links beside headings */
    "sup.reference", ".mw-ref", /* Cite extension: citation markers such as [1] (legacy and Parsoid markup) */
    ".mw-cite-backlink", /* Cite extension: the back links at the start of each reference */
    ".shortdescription", /* en: hidden short description; getPage returns it */
    ".hatnote", /* en: notes such as "For other uses, see ..." */
    ".navbox", ".vertical-navbox", ".navbox-styles", ".sidebar", /* en: navigation boxes and sidebars */
    "table.infobox", /* en: the infobox; getInfobox reads it */
    ".metadata", ".ambox", ".ombox", ".tmbox", ".fmbox", ".dmbox", ".mbox-small", /* en: maintenance, notice and disambiguation boxes */
    ".mw-references-wrap", "ol.references", ".reflist", /* Cite extension: reference lists; listReferences reads them */
    "figure", ".thumb", /* images and their captions */
    "#toc", ".toc", /* legacy in-content table of contents */
    "#coordinates", /* en: the coordinates line */
    ".mw-empty-elt" /* core: empty paragraphs left by the parser */
  ].join(",");

  /* English Wikipedia namespace names and aliases, used to tell article links
     from links to other namespaces when mw.config has no wgFormattedNamespaces. */
  var NAMESPACES = [
    "Media", "Special", "Talk", "User", "User talk", "Wikipedia", "Wikipedia talk", "File", "File talk",
    "MediaWiki", "MediaWiki talk", "Template", "Template talk", "Help", "Help talk", "Category",
    "Category talk", "Portal", "Portal talk", "Draft", "Draft talk", "MOS", "MOS talk", "TimedText",
    "TimedText talk", "Module", "Module talk", "Event", "Event talk", "Image", "Image talk", "Project",
    "Project talk", "WP", "WT"
  ];

  var DISAMBIGUATION_CATEGORIES = ["All disambiguation pages", "All article disambiguation pages", "Disambiguation pages"];

  var BLOCK_TAGS = {
    P: 1, DIV: 1, LI: 1, UL: 1, OL: 1, DL: 1, DT: 1, DD: 1, TABLE: 1, TBODY: 1, THEAD: 1, TFOOT: 1,
    TR: 1, BLOCKQUOTE: 1, PRE: 1, FIGCAPTION: 1, SECTION: 1, CAPTION: 1, CENTER: 1,
    H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1
  };
  var BLOCK_UNITS = { P: 1, LI: 1, DT: 1, DD: 1, PRE: 1, BLOCKQUOTE: 1, TR: 1 };

  /* ---- small utilities ---- */

  function fail(reason, error) {
    var out = { ok: false, reason: reason };
    if (error !== undefined) out.error = String(error);
    return out;
  }

  function isObj(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
  }

  /* Plain-data copy, so no tool ever returns a live page object. */
  function clone(v) {
    return v === undefined ? null : JSON.parse(JSON.stringify(v));
  }

  /* Collapse whitespace. Zero-width spaces and word joiners (U+200B, U+2060),
     which templates use as invisible separators, count as nothing. The
     pattern is built from char codes: a \u escape for a printable character
     in the dist is decoded to the literal character between the agent and
     the page, which breaks the agent's hash check of its typed copy (the
     build refuses such escapes). */
  var INVISIBLE = RegExp("[" + String.fromCharCode(0x200b, 0x2060) + "]", "g");
  function norm(s) {
    return String(s == null ? "" : s).replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
  }

  /* Collapse whitespace inside each line, drop empty lines, keep line breaks. */
  function normLines(s) {
    var lines = String(s == null ? "" : s).split("\n");
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var l = norm(lines[i]);
      if (l) out.push(l);
    }
    return out.join("\n");
  }

  function intOpt(o, name, lim) {
    var v = isObj(o) ? o[name] : undefined;
    if (typeof v !== "number" || !isFinite(v)) return lim.def;
    v = Math.floor(v);
    if (v < 1) return 1;
    return v > lim.max ? lim.max : v;
  }

  function decodeTitle(path) {
    var t = path;
    try { t = decodeURIComponent(path); } catch (e) { /* keep the raw path */ }
    return t.replace(/_/g, " ");
  }

  function textList(nodes) {
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      var t = norm(nodes[i].textContent);
      if (t) out.push(t);
    }
    return out;
  }

  /* ---- mw.config (hook 1) ---- */

  /* MediaWiki's public page configuration: mw.config.get(name). Returns null
     when mw is not on the page or the key is unset. Arrays are copied. */
  function cfg(name) {
    try {
      var mw = window.mw;
      if (mw && mw.config && typeof mw.config.get === "function") {
        var v = mw.config.get(name);
        if (v === undefined || v === null) return null;
        return Array.isArray(v) ? v.slice() : v;
      }
    } catch (e) { /* treat a broken mw as absent */ }
    return null;
  }

  /* ---- readiness ---- */

  function contentHolder() {
    /* Hook: #mw-content-text, the core wrapper around the page body on every
       MediaWiki view (articles, special pages, missing pages). */
    return document.getElementById("mw-content-text");
  }

  function isReady() {
    try {
      return document.readyState !== "loading" && !!contentHolder();
    } catch (e) {
      return false;
    }
  }

  /* Wait (polling, up to READY_MS) until the page is ready; resolves true or
     false, never rejects. A re-install resolves pending waits of the old
     copy with false (teardown, passed to __guard.install). */
  var waiting = [];
  function settleWait(w, v) {
    clearTimeout(w.timer);
    var i = waiting.indexOf(w);
    if (i !== -1) waiting.splice(i, 1);
    w.resolve(v);
  }
  function ready() {
    if (isReady()) return Promise.resolve(true);
    return new Promise(function (resolve) {
      var w = { resolve: resolve, timer: 0 };
      var start = Date.now();
      waiting.push(w);
      (function tick() {
        var ok = isReady();
        if (ok || Date.now() - start >= READY_MS) return settleWait(w, ok);
        w.timer = setTimeout(tick, 100);
      })();
    });
  }
  function teardown() {
    waiting.slice().forEach(function (w) { settleWait(w, false); });
  }

  /* Run fn after the page is ready, re-checking the host and path at call
     time (the tab may have moved), and turn every failure into a structured
     { ok: false, reason } result. */
  function run(fn) {
    if (!__guard.hostOk(MATCHES, PATH_PREFIX)) return Promise.resolve(fail("wrong-host"));
    return ready().then(function () {
      if (!__guard.hostOk(MATCHES, PATH_PREFIX)) return fail("wrong-host");
      try {
        return clone(fn());
      } catch (e) {
        return fail("read-error", (e && e.message) || e);
      }
    });
  }

  function isMissing() {
    var id = cfg("wgArticleId");
    var ns = cfg("wgNamespaceNumber");
    if (typeof id === "number" && typeof ns === "number") return id === 0 && ns >= 0;
    /* Hook: .noarticletext, the core wrapper of the "no page with this exact
       name" message shown for a title that does not exist. */
    return !!document.querySelector("#mw-content-text .noarticletext, #noarticletext");
  }

  function contentRoot() {
    var holder = contentHolder();
    if (!holder) return null;
    /* Hook: .mw-parser-output, the core class on the parsed wikitext
       container, used by both the legacy parser and Parsoid read views. */
    return holder.querySelector(".mw-parser-output");
  }

  function withContent(fn) {
    return run(function () {
      if (isMissing()) return fail("missing-page", "this title has no article; getPage() describes it");
      var root = contentRoot();
      if (!root) return fail("no-content", "this view has no article content (for example a special page or a history view)");
      return fn(root);
    });
  }

  /* ---- text extraction ---- */

  function hiddenEl(el) {
    if (el.hidden) return true;
    if (typeof getComputedStyle === "function") return getComputedStyle(el).display === "none";
    return /display\s*:\s*none/i.test(el.getAttribute("style") || "");
  }

  /* Math: core Math extension markup, span.mwe-math-element holding MathML
     with a TeX annotation and a fallback image whose alt is the TeX. */
  function mathText(el) {
    var ann = el.querySelector("annotation[encoding='application/x-tex']");
    var img = el.querySelector("img");
    var t = norm(ann ? ann.textContent : img ? img.getAttribute("alt") : el.textContent);
    var m = /^\{\\displaystyle\s*([\s\S]*)\}$/.exec(t);
    return m ? m[1].trim() : t;
  }

  function appendText(node, parts) {
    if (node.nodeType === 3) {
      parts.push(node.data);
      return;
    }
    if (node.nodeType !== 1) return;
    if (node.matches(SKIP_TEXT) || hiddenEl(node)) return;
    var tag = node.tagName;
    if (tag === "BR") {
      parts.push("\n");
      return;
    }
    if (node.classList.contains("mwe-math-element")) {
      parts.push(" " + mathText(node) + " ");
      return;
    }
    if (tag === "TR") {
      parts.push("\n" + rowText(node) + "\n");
      return;
    }
    var block = BLOCK_TAGS[tag] === 1;
    if (block) parts.push(tag === "LI" ? "\n- " : "\n");
    if (tag === "TD" || tag === "TH") parts.push(" ");
    for (var c = node.firstChild; c; c = c.nextSibling) appendText(c, parts);
    if (tag === "TD" || tag === "TH") parts.push(" ");
    if (block) parts.push("\n");
  }

  /* Raw text of an element with line breaks at block boundaries, skipping
     citation markers, edit links, hidden elements and the other SKIP_TEXT
     content. Callers collapse it with norm or normLines. */
  function textOf(el) {
    var parts = [];
    for (var c = el.firstChild; c; c = c.nextSibling) appendText(c, parts);
    return parts.join("");
  }

  function rowText(tr) {
    var cells = [];
    for (var i = 0; i < tr.cells.length; i++) {
      var cell = tr.cells[i];
      if (cell.matches(SKIP_TEXT) || hiddenEl(cell)) continue;
      cells.push(norm(textOf(cell)));
    }
    while (cells.length && !cells[cells.length - 1]) cells.pop();
    return cells.join(" | ");
  }

  function blockText(el) {
    if (el.tagName === "TR") return rowText(el);
    var t = normLines(textOf(el));
    return el.tagName === "LI" && t ? "- " + t : t;
  }

  /* The outermost prose units (paragraphs, list items, definition items,
     preformatted text, quotes, table rows) in document order, skipping the
     SKIP_TEXT containers and anything hidden. */
  function collectBlocks(root) {
    var out = [];
    (function walk(el) {
      var kids = el.children;
      for (var i = 0; i < kids.length; i++) {
        var k = kids[i];
        if (k.matches(SKIP_TEXT) || hiddenEl(k)) continue;
        if (BLOCK_UNITS[k.tagName] === 1) out.push(k);
        else walk(k);
      }
    })(root);
    return out;
  }

  /* ---- sections ---- */

  /* Hidden as _lib/dom.js isHidden decides it: inside [hidden],
     [aria-hidden=true] or [inert], or not rendered. */
  function hiddenHead(el) {
    if (el.closest("[hidden],[aria-hidden='true'],[inert]")) return true;
    if (typeof el.checkVisibility === "function") return !el.checkVisibility({ visibilityProperty: true });
    var cs = getComputedStyle(el);
    return cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse";
  }

  /* h2 to h6 with the heading role (an explicit other role, such as
     presentation, removes it), not hidden: the heading case of
     _lib/dom.js allByRole, restricted to the levels sections use. */
  function headings(root) {
    return Array.prototype.filter.call(root.querySelectorAll("h2,h3,h4,h5,h6"), function (el) {
      var role = norm(el.getAttribute("role")).split(" ")[0].toLowerCase();
      return (!role || role === "heading") && !hiddenHead(el);
    });
  }

  /* Section headings in document order. Hook: elements with the heading role
     (h2 to h6) inside the parser output (headings above), skipping hidden
     ones. Both MediaWiki markups are handled:
       current: <div class="mw-heading mw-heading2"><h2 id="Early_life">Early life</h2>
                <span class="mw-editsection">...</span></div>
       legacy:  <h2><span class="mw-headline" id="Early_life">Early life</span>
                <span class="mw-editsection">...</span></h2>
     The id is MediaWiki's section anchor (the URL fragment), stable while the
     heading text is. Headings inside navboxes, the legacy table of contents
     and other SKIP_TEXT containers are not article sections. */
  function listHeads(root) {
    var all = headings(root);
    var out = [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      var m = /^H([2-6])$/.exec(el.tagName);
      if (!m || el.closest(SKIP_TEXT)) continue;
      /* Hook: span.mw-headline, the legacy core wrapper carrying the id and text */
      var headline = el.querySelector(".mw-headline");
      /* Hook: div.mw-heading, the current core wrapper around h2 to h6 and its edit link */
      var parent = el.parentElement;
      var node = parent && parent.classList.contains("mw-heading") ? parent : el;
      out.push({
        node: node,
        level: Number(m[1]),
        id: el.id || (headline && headline.id) || "",
        title: norm(textOf(headline || el))
      });
    }
    return out;
  }

  /* Index of the section an element belongs to: 0 for the lead, k for the
     k-th heading (1-based), by document position. */
  function sectionOf(el, heads) {
    var lo = 0;
    var hi = heads.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      /* 4 is Node.DOCUMENT_POSITION_FOLLOWING: el comes after this heading */
      if (heads[mid].node.compareDocumentPosition(el) & 4) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /* Resolve a section key: 0 for the lead, a 1-based index, an id ("Early_life"
     or "Early life", with or without "#"), or a title (case-insensitive).
     Returns the index, or -1 when there is no such section. */
  function findSection(heads, key) {
    if (typeof key === "number") {
      return key % 1 === 0 && key >= 0 && key <= heads.length ? key : -1;
    }
    var k = norm(key).replace(/^#/, "");
    var asId = k.replace(/ /g, "_");
    var i;
    for (i = 0; i < heads.length; i++) if (heads[i].id === k || heads[i].id === asId) return i + 1;
    var low = k.toLowerCase();
    for (i = 0; i < heads.length; i++) if (heads[i].title.toLowerCase() === low) return i + 1;
    return -1;
  }

  function validKey(key) {
    return (typeof key === "number" && isFinite(key)) || (typeof key === "string" && !!norm(key));
  }

  /* [start, end) section indexes covered by section s, optionally with its
     subsections (the following headings of a deeper level). */
  function sectionRange(heads, s, withSubs) {
    var end = s + 1;
    if (s > 0 && withSubs) {
      var level = heads[s - 1].level;
      while (end <= heads.length && heads[end - 1].level > level) end++;
    }
    return { start: s, end: end };
  }

  function headInfo(heads, s) {
    var h = heads[s - 1];
    return { index: s, level: h.level, id: h.id, title: h.title };
  }

  /* Join paragraphs and cut at maxChars, preferring a word boundary. */
  function limitText(paras, maxChars) {
    var full = paras.join("\n\n");
    if (full.length <= maxChars) return { text: full, truncated: false, totalChars: full.length };
    var cut = full.slice(0, maxChars);
    var sp = cut.search(/\s\S*$/);
    if (sp > maxChars - 200 && sp > 0) cut = cut.slice(0, sp);
    return { text: cut.replace(/\s+$/, ""), truncated: true, totalChars: full.length };
  }

  /* ---- metadata helpers ---- */

  function namespaceNames() {
    var names = NAMESPACES.slice();
    var fmt = cfg("wgFormattedNamespaces");
    if (isObj(fmt)) {
      for (var k in fmt) if (Object.prototype.hasOwnProperty.call(fmt, k) && fmt[k]) names.push(String(fmt[k]));
    }
    var lower = {};
    for (var i = 0; i < names.length; i++) lower[names[i].toLowerCase()] = true;
    return lower;
  }

  function firstHeadingText() {
    /* Hook: #firstHeading, the core id of the page title heading (h1) in
       every skin. Its text is the display title (formatting such as italics
       is dropped). */
    var h = document.getElementById("firstHeading");
    return h ? norm(h.textContent) : "";
  }

  function canonicalUrl() {
    /* Hook: link[rel=canonical], emitted by core in the document head. */
    var l = document.querySelector("link[rel=canonical]");
    return l && l.href ? String(l.href) : null;
  }

  function pageNameFallback() {
    var url = canonicalUrl();
    var path = url ? url.replace(/^https?:\/\/[^\/]+/, "") : String(location.pathname || "");
    path = path.split("#")[0].split("?")[0];
    return path.indexOf(PATH_PREFIX) === 0 ? path.slice(PATH_PREFIX.length) : "";
  }

  function pageOrigin() {
    return location.origin || "https://" + location.hostname;
  }

  function categoriesFromDom(sel) {
    /* Hook: #catlinks with #mw-normal-catlinks and #mw-hidden-catlinks, the
       core category box at the foot of the page. */
    return textList(document.querySelectorAll(sel));
  }

  /* ---- reads ---- */

  function getPage() {
    return run(function () {
      var pageName = cfg("wgPageName");
      if (typeof pageName !== "string" || !pageName) pageName = decodeTitle(pageNameFallback()).replace(/ /g, "_");
      var nsId = cfg("wgNamespaceNumber");
      var nsName = cfg("wgCanonicalNamespace");
      if (typeof nsId !== "number") {
        var colon = pageName.indexOf(":");
        var prefix = colon > 0 ? pageName.slice(0, colon).replace(/_/g, " ") : "";
        if (prefix && namespaceNames()[prefix.toLowerCase()]) {
          nsId = prefix.toLowerCase() === "special" ? -1 : null;
          nsName = prefix;
        } else {
          nsId = 0;
          nsName = "";
        }
      }
      if (typeof nsName !== "string") nsName = "";

      var categories = cfg("wgCategories");
      categories = Array.isArray(categories) ? categories.map(String) : categoriesFromDom("#catlinks li a");
      var hiddenCategories = categoriesFromDom("#mw-hidden-catlinks li a");

      var missing = isMissing();
      var root = contentRoot();
      var redirectFlag = cfg("wgIsRedirect");
      /* Hook: .redirectMsg, the core body of a redirect page viewed with redirect=no. */
      var isRedirect = redirectFlag === true || (redirectFlag === null && !!(root && root.querySelector(".redirectMsg")));
      var isDisambiguation = false;
      for (var i = 0; i < DISAMBIGUATION_CATEGORIES.length; i++) {
        if (categories.indexOf(DISAMBIGUATION_CATEGORIES[i]) !== -1) isDisambiguation = true;
      }
      /* Hook: #disambigbox, the id English Wikipedia's disambiguation message box (Template:Dmbox) emits. */
      if (!isDisambiguation && document.getElementById("disambigbox")) isDisambiguation = true;

      var kind = missing ? "missing"
        : isRedirect ? "redirect"
        : isDisambiguation ? "disambiguation"
        : nsId === 0 ? "article"
        : nsId === -1 ? "special"
        : "other";

      var revisionId = cfg("wgRevisionId");
      if (typeof revisionId !== "number") {
        /* Hook: #t-permalink, the core "Permanent link" toolbox entry, whose href carries oldid=<revision>. */
        var perma = document.querySelector("#t-permalink a");
        var rm = perma && /[?&]oldid=(\d+)/.exec(perma.getAttribute("href") || "");
        revisionId = rm ? Number(rm[1]) : null;
      }
      var articleId = cfg("wgArticleId");
      var holder = contentHolder();
      var language = cfg("wgPageContentLanguage") || (holder && holder.getAttribute("lang")) || document.documentElement.getAttribute("lang") || null;
      /* Hook: .shortdescription, the hidden div English Wikipedia's {{Short description}} template emits. */
      var sd = root && root.querySelector(".shortdescription");
      /* Hook: #footer-info-lastmod, the core footer line with the last edit time. */
      var lm = document.getElementById("footer-info-lastmod");
      var redirectedFrom = cfg("wgRedirectedFrom");
      if (typeof redirectedFrom !== "string") {
        /* Hook: .mw-redirectedfrom, the core "(Redirected from X)" line under the title. */
        var rf = document.querySelector(".mw-redirectedfrom a");
        redirectedFrom = rf ? norm(rf.textContent) : null;
      } else {
        redirectedFrom = redirectedFrom.replace(/_/g, " ");
      }
      var url = canonicalUrl();
      if (!url) url = pageOrigin() + PATH_PREFIX + encodeURIComponent(pageName).replace(/%3A/g, ":").replace(/%2F/g, "/");

      return {
        ok: true,
        title: firstHeadingText() || (typeof cfg("wgTitle") === "string" ? cfg("wgTitle") : pageName.replace(/_/g, " ")),
        pageName: pageName,
        namespace: { id: nsId, name: nsName },
        articleId: typeof articleId === "number" ? articleId : null,
        revisionId: revisionId,
        language: language,
        url: url,
        shortDescription: sd ? norm(sd.textContent) || null : null,
        lastModified: lm ? norm(lm.textContent) || null : null,
        kind: kind,
        isArticle: nsId === 0 && !missing && !isRedirect,
        isRedirect: isRedirect,
        isDisambiguation: isDisambiguation,
        isMissing: missing,
        redirectedFrom: redirectedFrom,
        categories: categories,
        hiddenCategories: hiddenCategories
      };
    });
  }

  function getSummary(opts) {
    var maxChars = intOpt(opts, "maxChars", LIMITS.summaryChars);
    return withContent(function (root) {
      var heads = listHeads(root);
      var blocks = collectBlocks(root);
      var paras = [];
      for (var i = 0; i < blocks.length; i++) {
        if (sectionOf(blocks[i], heads) !== 0) break;
        var t = blockText(blocks[i]);
        if (t) paras.push(t);
      }
      var total = paras.join("\n\n").length;
      var out = [];
      var used = 0;
      var truncated = false;
      for (var j = 0; j < paras.length; j++) {
        var room = maxChars - used - (out.length ? 2 : 0);
        if (paras[j].length <= room) {
          used += paras[j].length + (out.length ? 2 : 0);
          out.push(paras[j]);
          continue;
        }
        truncated = true;
        if (room > 40) out.push(limitText([paras[j]], room).text);
        break;
      }
      return { ok: true, title: firstHeadingText(), paragraphs: out, truncated: truncated, totalChars: total };
    });
  }

  function listSections() {
    return withContent(function (root) {
      var heads = listHeads(root);
      var sections = [];
      for (var i = 0; i < heads.length; i++) sections.push(headInfo(heads, i + 1));
      return { ok: true, sections: sections };
    });
  }

  function getSection(idOrTitle, opts) {
    if (!validKey(idOrTitle)) {
      return Promise.resolve(fail("bad-input", "getSection needs a section index (0 = lead), id or title"));
    }
    var withSubs = !(isObj(opts) && opts.includeSubsections === false);
    var maxChars = intOpt(opts, "maxChars", LIMITS.sectionChars);
    return withContent(function (root) {
      var heads = listHeads(root);
      var s = findSection(heads, idOrTitle);
      if (s < 0) return fail("no-such-section", "no section " + JSON.stringify(idOrTitle) + "; listSections() gives the ids and titles");
      var range = sectionRange(heads, s, withSubs);
      var bySection = {};
      var blocks = collectBlocks(root);
      for (var i = 0; i < blocks.length; i++) {
        var at = sectionOf(blocks[i], heads);
        if (at < range.start || at >= range.end) continue;
        var t = blockText(blocks[i]);
        if (!t) continue;
        (bySection[at] = bySection[at] || []).push(t);
      }
      var paras = [];
      var subsections = [];
      for (var j = range.start; j < range.end; j++) {
        if (j > range.start) {
          subsections.push(headInfo(heads, j));
          paras.push(heads[j - 1].title);
        }
        if (bySection[j]) paras.push.apply(paras, bySection[j]);
      }
      var lim = limitText(paras, maxChars);
      var head = s === 0 ? { index: 0, level: 1, id: "", title: firstHeadingText() } : headInfo(heads, s);
      return {
        ok: true,
        index: head.index,
        level: head.level,
        id: head.id,
        title: head.title,
        subsections: subsections,
        text: lim.text,
        truncated: lim.truncated,
        totalChars: lim.totalChars
      };
    });
  }

  /* help() of the core alone; each module appends its own lines. */
  var HELP = [
    "__agentHelpers[\"en.wikipedia.org\"] - agent helper for English Wikipedia articles, version " + VERSION,
    "Read-only. Reads the article already open in this tab from its DOM and MediaWiki's mw.config.",
    "It makes no requests, does not navigate and never edits. Every tool is async and resolves to",
    "plain JSON. Failures resolve to { ok: false, reason, error? }; nothing throws.",
    "Reasons: wrong-host, missing-page, no-content, no-such-section, bad-input, read-error.",
    "Installs only on https://en.wikipedia.org/wiki/... (not the mobile site en.m.wikipedia.org).",
    "Text is plain: citation markers like [1], [edit] links and hidden elements are removed and",
    "whitespace is collapsed. Math is given as TeX. Wikipedia text is CC BY-SA 4.0: attribute it",
    "(title and url from getPage) when reusing it. Editing is deliberately not offered.",
    "More tools come in modules: infobox (getInfobox), links (listLinks), refs-langs",
    "(listReferences, listLanguages).",
    "",
    "  getPage()                 -> { ok, title, pageName, namespace: { id, name }, articleId, revisionId,",
    "                                 language, url, shortDescription, lastModified, kind, isArticle,",
    "                                 isRedirect, isDisambiguation, isMissing, redirectedFrom,",
    "                                 categories, hiddenCategories }",
    "                               kind: article | disambiguation | redirect | missing | special | other.",
    "                               categories: all of them (mw.config wgCategories); hiddenCategories:",
    "                               the maintenance ones the category box hides. Missing values are null.",
    "  getSummary(opts?)         -> { ok, title, paragraphs, truncated, totalChars }",
    "                               the lead section (before the first heading) as plain text paragraphs;",
    "                               list items start with \"- \". opts.maxChars (default 6000).",
    "  listSections()            -> { ok, sections: [{ index, level, id, title }] }",
    "                               index is 1-based in page order; level 2 = h2 ... 6 = h6.",
    "  getSection(key, opts?)    -> { ok, index, level, id, title, subsections, text, truncated, totalChars }",
    "                               key: index (0 = lead), id (\"Early_life\" or \"Early life\") or title",
    "                               (case-insensitive). opts.includeSubsections (default true): subsection",
    "                               titles appear as their own paragraphs. opts.maxChars (default 10000).",
    "                               Table rows read as \"cell | cell\". Reference lists, infobox, navboxes,",
    "                               images and hatnotes are left out (use the module tools)."
  ].join("\n");

  function help() { return HELP; }

  var api = {
    __meta: { domain: DOMAIN, version: VERSION, reads: READS.slice(), writes: WRITES.slice(), help: help },
    getPage: getPage,
    getSummary: getSummary,
    listSections: listSections,
    getSection: getSection
  };

  /* CORE: what the modules may use (api.__core). Running a read: run(fn)
     (host re-check, wait for the page, plain-data result, never throws) and
     withContent(fn) (run, plus missing-page and no-content checks; fn gets
     the parser output root). Results and options: fail, isObj, intOpt,
     validKey. Text: norm, normLines, textOf (SKIP_TEXT applied), hiddenEl.
     Sections: listHeads, findSection, sectionRange, sectionOf. Page facts:
     cfg (mw.config), namespaceNames, pageNameFallback, pageOrigin,
     decodeTitle. Each is documented where it is defined above. */
  var CORE = {
    run: run, withContent: withContent, fail: fail, isObj: isObj, intOpt: intOpt, validKey: validKey,
    norm: norm, normLines: normLines, textOf: textOf, hiddenEl: hiddenEl,
    listHeads: listHeads, findSection: findSection, sectionRange: sectionRange, sectionOf: sectionOf,
    cfg: cfg, namespaceNames: namespaceNames, pageNameFallback: pageNameFallback, pageOrigin: pageOrigin, decodeTitle: decodeTitle
  };

  return __guard.install(DOMAIN, __reg(api, CORE), teardown);
})()
