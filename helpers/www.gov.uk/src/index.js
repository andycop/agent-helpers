(function () {
  /* Helper for GOV.UK content pages, https://www.gov.uk/
     Read-only. It answers "what is this page, when was it last updated, what
     sections does it have, what does one section say, what is it related
     to, what changed" for a GOV.UK content page: detailed guides, manual
     and HMRC manual sections, publications and HTML publications, and
     mainstream guides with parts.

     Pattern: install once, read same-origin through the site's public API.
     Every tool reads the GOV.UK Content API, GET /api/content/<base path>
     on www.gov.uk itself (documented at
     https://content-api.publishing.service.gov.uk/ : public, no key, no
     sign-in, read-only, at most 10 requests a second per client). That is
     selector level 1 in references/building.md: the structured data GOV.UK
     publishes for programs, instead of parsing its page HTML. With no path
     a tool reads the item for the page in the tab (location.pathname); with
     a path ("/guidance/x", or a full https://www.gov.uk/... URL) another
     page, so the agent need not navigate. Requests go through
     _lib/sameorigin.js (GET only, credentials "omit", a page budget per
     call, stop on 429/403). The last item read is kept in this closure, so
     several tools on one page cost one request.

     Fields used (all checked against the live API on 2026-12-11):
       title, description, document_type, base_path, first_published_at,
       public_updated_at, withdrawn_notice {explanation (HTML),
       withdrawn_at}
       details.body (HTML), or details.parts [{title, slug, body}] (guides,
         travel advice)
       details.change_history [{public_timestamp, note}] (Whitehall pages,
         manual sections; not always newest first, so sorted here). HMRC
         manual sections have none; an HMRC manual's own item has
         details.change_notes for every section, which is not read
       details.attachments [{title, url, attachment_type, filename}],
         details.national_applicability, details.manual.base_path (HMRC
         manual sections, whose links have no manual),
         details.external_related_links, details.child_section_groups
         (manual contents pages)
       links.<type>: arrays of {title, base_path}; organisations, manual,
         part_of_step_navs, document_collections, ordered_related_items,
         taxons, parent ... (OMIT below lists the types listRelated leaves
         out)
     A path below a guide's base path (one part) is answered by the API
     with a 303 to the guide; the request follows it on this origin and
     getPage names the part. HTML in the JSON is parsed with DOMParser (an
     inert document: nothing loads or runs), never by regex.
     Not served: pages the API has no item for (search, finders, services,
     some unmigrated pages) answer 404, reported as not-found; nothing falls
     back to the page HTML. Dates are the first ten characters of the API's
     timestamps: change notes are in UTC, so one made just after midnight
     in UK summer time shows the day before.
     Size: the dist must stay under meta.json maxDistBytes and is within a
     few dozen bytes of it, so the code is terse; comments cost nothing.

     Output size: every result's JSON is at most MAX characters (the agent's
     browser tool cuts at about 1,000). Lists and section text come as lines;
     a longer result is split into parts held here and served by more(n).
     The constants below are read by tools/build.mjs and must stay one-line
     JSON literals; the build fails if they disagree with meta.json. */
  var DOMAIN = "www.gov.uk";
  var MATCHES = ["www.gov.uk"];
  var VERSION = "2.0.0";
  var READS = ["getPage", "listSections", "getSection", "listRelated", "listUpdates", "more"];
  var WRITES = [];

  /* _lib/guard.js and _lib/sameorigin.js are inlined here by the build */

  if (!__guard.hostOk(MATCHES)) return { ok: false, reason: "wrong-host" };

  var MAX = 950;
  /* Text uses en and em dashes; output uses "-". Built from char codes: the
     build refuses an escape for a printable character. */
  var DASH = RegExp("[" + String.fromCharCode(8211, 8212) + "]", "g");
  /* The last paged result's parts, for more(); the last item read. */
  var store, cache = {};

  var fail = (reason, error) => ({ ok: false, reason, error });
  var need = (ok, reason = "bad-input") => {
    if (!ok) throw fail(reason);
  };
  var qa = (d, s) => [...d.querySelectorAll(s)];
  var norm = (s) => String(s || "").replace(DASH, "-").replace(/\s+/g, " ").trim();
  var cap = (s, m) => ((s = norm(s)).length > m ? s.slice(0, m - 3) + "..." : s);
  /* ISO timestamps to their date part, as GOV.UK shows them. */
  var day = (s) => String(s || "").slice(0, 10);
  /* One output row: fields joined by "|", each capped, a "|" inside replaced. */
  var row = (a) => a.map((x) => cap(String(x ?? "").replace(/\|/g, "/"), 150)).join("|");
  var site = (s) => String(s || "").replace(/^https:\/\/www\.gov\.uk(?=\/)/, "");
  /* A tool's first argument: a path, or an options object with path. */
  var opts = (a) => (a && typeof a == "object" ? a : { path: a });
  /* HTML from the JSON as the body of an inert document. */
  var html = (s) => new DOMParser().parseFromString(s || "", "text/html").body;

  /* The content item for a tool's first argument (a path, or options with
     path; default the tab's page): { p, j }. A full
     GOV.UK URL is cut to its path; the fragment and query are dropped. An
     item that is only a redirect (schema "redirect", for example an old
     path) is reported as moved, with its destination in error. */
  var item = async (a) => {
    var p = site(opts(a).path || location.pathname).replace(/[?#].*/, "");
    need(!__so.badPath(p));
    if (cache.p != p) {
      /* https://content-api.publishing.service.gov.uk/reference.html */
      var r = await __so.get("/api/content" + p, __so.budget(1), 1), j = r.json;
      if (!r.ok) throw r;
      if (j.schema_name == "redirect") throw fail("moved", j.redirects?.[0]?.destination);
      cache = { p, j };
    }
    return cache;
  };
  var det = (j) => j.details || {};

  /* details.change_history as [date, note], newest first (a stable sort:
     the API's order is not always newest first). */
  var hist = (j) => (det(j).change_history || []).map((x) => [day(x.public_timestamp), x.note]).sort((x, y) => y[0].localeCompare(x[0]));

  /* ---- section text ----
     Lines of one top-level body element: a list as one "- " line per item
     (a nested list stays inside its item's line), a table as one line per
     row with the cells joined by " | ", anything else as its text. */
  var lines = (x) =>
    (/^[OU]L$/.test(x.tagName) ? qa(x, ":scope>li").map((l) => "- " + norm(l.textContent))
      : x.tagName == "TABLE" ? qa(x, "tr").map((r) => [...r.cells].map((c) => norm(c.textContent)).join(" | "))
      : [norm(x.textContent)]).filter(Boolean);

  /* The body of item j split into sections: [H, S]. H: the headings as
     [level, title, id]; S[0]: the text lines before the first heading,
     S[k]: the k-th heading's own lines. The body is details.body, or each
     of details.parts opened by an h1 holding the part's title, with the
     part's slug as id. (The API's body HTML holds no scripts, styles or
     visually hidden text; an svg has no text.) Govspeak HTML is flat apart from wrapper divs (the "govspeak"
     div, call-outs, addresses, details), which are unwrapped, so every
     heading is then a child of the body. An attachment embedded in a body
     is a section element, so its title heading is not taken as a section.
     l (getSection's links option): each link's text is followed by its
     target, " <path>" (a.href resolves against this page, so a relative
     link reads as a GOV.UK path too). A line break inside a paragraph or cell (addresses)
     becomes ", ". */
  var secs = (j, l) => {
    var d = det(j), b = html(d.body), H = [], S = [[]], x;
    for (x of d.parts || []) b.append(Object.assign(b.ownerDocument.createElement("h1"), { id: x.slug, textContent: x.title }), ...html(x.body).childNodes);
    l && qa(b, "a[href]").map((a) => a.append(" <" + site(a.href) + ">"));
    qa(b, "br").map((x) => x.replaceWith(", "));
    while ((x = b.querySelector("div"))) x.replaceWith(...x.childNodes);
    for (x of b.childNodes) /^H\d$/.test(x.tagName) ? (H.push([+x.tagName[1], cap(x.textContent, 150), x.id]), S.push([])) : S.at(-1).push(...lines(x));
    return [H, S];
  };

  /* A section key: 0 (text before the first heading), a 1-based index, an
     id or part slug ("#how-to-pay" or "how-to-pay"), or a title or part of
     one, case-insensitive (the first heading that contains it). */
  var find = (H, key) => {
    if (typeof key == "number") return key === 0 || H[key - 1] ? key : -1;
    var k = norm(key).replace(/^#/, ""), l = k.toLowerCase();
    return H.findIndex((h) => h[2] == k || h[1].toLowerCase().includes(l)) + 1 || -1;
  };

  /* Long lines are cut into pieces of at most 600 characters, at a space
     where there is one, so one line always fits in a part. */
  var chunk = (L) => L.flatMap((l) => l.match(/.{1,600}(?=\s|$)|.{600}/g).map(norm));

  /* ---- output size ----
     A result whose JSON is over MAX keeps its other fields and carries the
     first lines that fit, with part: 1 and parts: N; the rest wait in store
     for more(). Lines are capped by the tools, so every part fits. Any
     later call other than more() replaces the stored parts. */
  var pack = (r) => {
    var s = JSON.stringify, P = [[]], u = 0, room = MAX - 24 - s({ ...r, lines: [] }).length;
    if (!r.lines || s(r).length <= MAX) return r;
    for (var x of r.lines) {
      var n = s(x).length + 1;
      if (u + n > room && P[0][0]) P.unshift([]), (u = 0), (room = MAX - 48);
      P[0].push(x);
      u += n;
    }
    store = P.reverse();
    return { ...r, lines: P[0], part: 1, parts: P.length };
  };

  /* Every tool: re-check the host at call time, never throw, keep the
     result under the cap. A thrown { ok: false } is the result (a failed
     read keeps its reason and status). keep: do not clear the stored parts
     (only more). */
  var tool = (fn, keep) => async (a, o) => {
    try {
      need(__guard.hostOk(MATCHES), "wrong-host");
      keep || (store = 0);
      return pack({ ok: true, ...(await fn(a, Object(o))) });
    } catch (e) {
      return e?.ok === false ? fail(e.reason, e.error || e.status) : fail("parse-error", String(e).slice(0, 200));
    }
  };

  var getPage = tool(async (a) => {
    var { p, j } = await item(a), d = det(j), L = j.links || {}, w = j.withdrawn_notice || {}, c = hist(j), P = d.parts || [];
    return {
      path: j.base_path,
      title: cap(j.title, 150),
      /* The part a path below a guide's base path names. */
      part: cap(P.find((x) => p == j.base_path + "/" + x.slug)?.title, 150) || undefined,
      partOf: cap(L.manual?.[0]?.title || d.manual?.base_path, 100) || undefined,
      type: j.document_type,
      from: cap((L.organisations || []).map((x) => x.title).join(", "), 120),
      published: day(j.first_published_at),
      updated: day(j.public_updated_at),
      lastChange: c[0] && cap(c[0][1], 160),
      changes: c.length,
      appliesTo: Object.values(d.national_applicability || {}).filter((x) => x.applicable).map((x) => x.label).join(", ") || undefined,
      withdrawn: w.withdrawn_at ? { on: day(w.withdrawn_at), note: cap(html(w.explanation).textContent, 160) } : undefined,
      description: cap(j.description, 220),
      attachments: d.attachments?.length || 0
    };
  });


  /* Rows index|level|title|subsections. Top-level headings only unless
     all: true (parts of a guide are level 1); the index counts every
     heading, so it is the same either way and is what getSection takes. */
  var listSections = tool(async (a) => {
    var o = opts(a), [H, S] = secs((await item(o)).j), t = Math.min(...H.map((h) => h[0])), L = [];
    H.map((h, i) => {
      for (var j = i + 1, n = 0; j < H.length && H[j][0] > h[0]; j++) n++;
      (o.all || h[0] == t) && L.push(row([i + 1, h[0], h[1], n]));
    });
    return { total: H.length, lead: S[0].length > 0, lines: L };
  });


  /* One section's text as lines, with its subsections unless subs: false;
     each subsection starts with a "## title" line. */
  var getSection = tool(async (key, o) => {
    need(typeof key == "number" ? isFinite(key) : typeof key == "string" && norm(key));
    var j = (await item(o)).j, [H, S] = secs(j, o.links), s = find(H, key), L = [], e = s + 1;
    need(s >= 0, "no-such-section");
    if (s && o.subs !== false) while (e <= H.length && H[e - 1][0] > H[s - 1][0]) e++;
    for (var i = s; i < e; i++) i > s && L.push("## " + H[i - 1][1]), L.push(...S[i]);
    L = chunk(L);
    return { index: s, title: s ? H[s - 1][1] : cap(j.title, 150), level: s ? H[s - 1][0] : 1, chars: L.join(" ").length, lines: L };
  });


  /* Rows group|title|path, plus |info for attachments. group is the API's
     link type (OMIT: translations, governments, the organisation copies
     that getPage reports, and children, which repeat the attachments), or
     external (details.external_related_links), section (a manual contents
     page's child sections) or attachment (info: the file type from its
     name, or "html" for an HTML attachment, whose path is a GOV.UK page). */
  var OMIT = /^(available|government|organisations|original|primary|children|suggested)/;
  var listRelated = tool(async (a) => {
    var j = (await item(a)).j, d = det(j), R = [], k;
    for (k in j.links) OMIT.test(k) || j.links[k].map((x) => R.push(row([k, x.title, x.base_path || x.web_url])));
    (d.external_related_links || []).map((x) => R.push(row(["external", x.title, x.url])));
    (d.child_section_groups || []).map((g) => g.child_sections.map((x) => R.push(row(["section", x.section_id + " " + x.title, x.base_path]))));
    (d.attachments || []).map((x) =>
      R.push(row(["attachment", x.title, site(x.url), x.filename?.split(".").pop() || x.attachment_type]))
    );
    return { lines: R };
  });


  /* Rows date|note, newest first. */
  var listUpdates = tool(async (a) => ({ lines: hist((await item(a)).j).map(row) }));


  var more = (p = 2) => {
    need(p > 0 && store?.[p - 1]);
    return { part: p, parts: store.length, lines: store[p - 1] };
  };

  var HELP = [
    "GOV.UK " + VERSION + " read-only. path?: \"/x/y\" or URL, default the tab. Fails as {ok:false,reason}. parts>1: more(2..)",
    "getPage(path?) what, dates, last change, withdrawn. listSections(path?|{path,all}) i|level|title|subs, total, lead",
    "getSection(key,{path,subs,links}) key i (0 lead), id, title part. listRelated(path?) group|title|path[|type]. listUpdates(path?) date|note"
  ].join("\n");

  var api = {
    __meta: { domain: DOMAIN, version: VERSION, reads: READS, writes: WRITES, help: () => HELP },
    getPage,
    listSections,
    getSection,
    listRelated,
    listUpdates,
    more: tool(more, 1)
  };

  return __guard.install(DOMAIN, api);
})()
