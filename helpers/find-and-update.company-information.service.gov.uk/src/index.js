(function () {
  /* Helper for the Companies House register service,
     https://find-and-update.company-information.service.gov.uk/
     Read-only. Unlike the other helpers it is injected ONCE into a tab on the
     site and never navigates: injected globals do not survive navigation, and
     every re-injection costs the agent the file again as typed output.
     It reads other pages of the same site through _lib/sameorigin.js (R5's
     allowlisted same-origin wrapper: GET only, credentials "omit", a hard page
     budget per call, a fixed pause between requests, stop on rate limiting)
     and parses them with DOMParser. When the page asked for is the one already
     in the tab it reads document instead.

     This file is the CORE. It holds the guard, the same-origin wrapper, the
     page parsing more than one module shares, output paging (more) and the
     module registration entry point, and no tools beyond more. The tools are in
     three modules the agent loads only when it needs them:
       src/tools/company.js   getCompany, listFilings, latestAccounts
       src/tools/people.js    listOfficers, listControllers,
                              getOfficerAppointments, findOfficerRecords
       src/tools/network.js   mapNetwork
     A module is evaluated separately and cannot see this closure: it gets the
     shared code from api.__core (CORE below), the one interface between the
     core and its modules. It is internal, not a tool: a module only works
     with the core version it was built with, which _lib/module.js checks.

     Output size: the agent's browser JavaScript tool truncates a returned
     value at roughly 1,000 characters (a 1,200 character result was cut in a
     real session), so every tool keeps its JSON at most MAX characters. Rows
     are pipe-separated strings in lines; a longer result is split into parts
     held in this closure, and more(part) returns the others (pack and more).
     Size: each dist file has a byte budget (meta.json maxDistBytes), because
     the agent types it into the page. The code is therefore written tersely
     (arrow functions, rows as arrays); comments cost nothing, the build
     strips them.
     The constants below are read by tools/build.mjs and must stay one-line
     JSON literals; the build fails if they disagree with meta.json. */
  var DOMAIN = "find-and-update.company-information.service.gov.uk";
  var MATCHES = ["find-and-update.company-information.service.gov.uk"];
  var VERSION = "1.1.1";
  var READS = ["more"];
  var WRITES = [];

  /* _lib/guard.js, _lib/register.js and _lib/sameorigin.js are inlined here by the build */

  if (!__guard.hostOk(MATCHES)) return { ok: false, reason: "wrong-host" };

  /* Selector strategy. The service is a server-rendered GOV.UK Design System
     app. Its own element ids are the hooks (selector strategy level 2), all
     checked against the live site on 2026-12-11:
       overview      #company-number, #company-status, #company-type,
                     #company-creation-date, #roa-address, span[id^=sic]
                     (sic0, sic1 ...; the bare prefix would also hit the
                     #sic-title heading), .company-header h1 (the company
                     name, on every company tab)
       officers      #company-appointments (the counts line),
                     .appointments-list > div (one per officer) with a link
                     a[href^="/officers/<id>/appointments"]
       controllers   #company-pscs (counts), .appointments-list > div with
                     [id^=psc-name], and one dd per nature of control whose id
                     is psc-noc-<n>-<slug>; #exemption-info when exempt
       appointments  #officer-name, #officer-date-of-birth-value,
                     #personal-appointments, .appointments-list > div with a
                     link a[href^="/company/<number>"]
       filings       #fhTable rows: date, type, description, document link
       search        #results > li: link, .crumbtrail ("Total number of
                     appointments 3 - Born March 1960"; the .inset variant is
                     a matched-names snippet), last paragraph = address
       paging        a[rel=next] (GOV.UK pagination component)
     Field values inside a row are read by their dt label (kv below) rather
     than by id: the per-field ids follow different schemes on different
     pages (officer-appointed-on-1, appointed-value1, psc-notified-on-1),
     while the visible labels ("Appointed on", "Resigned on", "Date of birth",
     "Registration number" ...) are the same everywhere and are part of the
     page's public content. The overview's accounts and confirmation dates are
     plain sentences ("Last accounts made up to ..."), matched as text.
     The filter checkboxes on the officers and filing history pages are not
     used: the site keeps those filters in browser-side state, not in the URL
     (a ?filter= or ?category= parameter is ignored by the server), so the
     active and category filters are applied here, to the rows. */

  var MAX = 950;
  var MONTHS = "janfebmaraprmayjunjulaugsepoctnovdec";
  /* Registers whose numbers are Companies House numbers, so a corporate
     controller registered there can be followed by its number. A number from
     any other register could name an unrelated UK company, so it is not. */
  var UK = /companies house|england|wales|scotland|northern ireland|united kingdom/i;
  /* The parts of the last paged result, for more(). */
  var store;

  var fail = (reason, error) => ({ ok: false, reason, error });
  /* A failure thrown by need() becomes the tool's result (see tool()). */
  var need = (ok, reason = "bad-input") => {
    if (!ok) throw fail(reason);
  };
  var q = (d, s) => d.querySelector(s);
  var qa = (d, s) => [...d.querySelectorAll(s)];
  var lc = (s) => String(s || "").toLowerCase();
  /* Text of a node, whitespace collapsed, cut to n characters. The site's
     own text uses en and em dashes (nature of control, date ranges); output
     normalises them to "-". The dashes are built from char codes: a \u
     escape for a printable character in the dist is decoded to the literal
     character between the agent and the page, which breaks the agent's hash
     check of its typed copy (the build refuses such escapes). */
  var DASH = RegExp("[" + String.fromCharCode(8211, 8212) + "]", "g");
  var t = (n, m) => (n ? n.textContent.replace(DASH, "-").replace(/\s+/g, " ").trim().slice(0, m) : "");
  var p2 = (n) => ("0" + n).slice(-2);
  /* "13 September 2016" or "13 Sep 2016" -> "2016-09-13"; "March 1963" ->
     "1963-03"; anything else -> "". */
  var iso = (s) => {
    var m = /(?:(\d\d?) )?([A-Za-z]{3})[a-z]* (\d{4})/.exec(s), i = m ? MONTHS.indexOf(lc(m[2])) : 1;
    return i % 3 ? "" : m[3] + "-" + p2(i / 3 + 1) + (m[1] ? "-" + p2(m[1]) : "");
  };
  /* One output row: fields joined by "|", each capped, a "|" inside replaced. */
  var row = (a) => a.map((x) => String(x ?? "").replace(/\|/g, "/").slice(0, 120)).join("|");
  var lim = (v, d, m = 60) => ((v = Math.floor(v)) >= 1 ? Math.min(v, m) : d);

  /* The company number: given (all digits: zero-padded to 8), or the company
     in this tab's path (/company/<number>...). */
  var cnum = (n) => {
    n = String(n || (/^\/company\/(\w{8})\b/.exec(location.pathname) || need(0, "no-company"))[1]).trim().toUpperCase();
    if (/^\d+$/.test(n)) n = n.padStart(8, "0");
    need(/^[A-Z0-9]{8}$/.test(n));
    return n;
  };

  /* The page in this tab is read in place; any other goes through __so.
     A budget is one per tool call: B(max pages). */
  var B = __so.budget;
  var get = (p, b) => (location.pathname + location.search == p ? { ok: 1, doc: document } : __so.get(p, b));
  var doc = async (p, b) => {
    var r = await get(p, b);
    if (r.ok) return r.doc;
    throw r;
  };
  /* Read p and the pages after it (a[rel=next]) while each(doc) does not
     return false. A failure on the first page is the result; a later one
     ends the walk and is returned as the truncated reason, so the rows read
     so far survive. */
  var walk = async (p, b, each) => {
    for (var n = 0, r; p; n++) {
      r = await get(p, b);
      if (!r.ok) {
        if (n) return r.reason;
        throw r;
      }
      p = each(r.doc) !== false && q(r.doc, "a[rel=next]")?.getAttribute("href");
    }
  };

  /* dt label (its first text node, lower case) -> text of the next dd. */
  var kv = (e) => {
    var o = {};
    qa(e, "dt").forEach((d) => (o[lc(t(d.firstChild))] = t(d.nextElementSibling)));
    return o;
  };
  /* The rows of an officers, controllers or appointments list:
     [link text, id or number from its href, ...the labelled values (dates as
     ISO, other text lower case), labels, row element]. A company link reads
     "NAME (number)"; the number is dropped from the text. Rows without the
     link are skipped: the controllers list also holds "Statement" blocks
     (for example a withdrawn statement) with no name. */
  var list = (d, sel, labels) =>
    qa(d, ".appointments-list>div").filter((e) => q(e, sel)).map((e) => {
      var k = kv(e), a = q(e, sel);
      return [t(a).replace(/ \(\w+\)$/, ""), a.getAttribute("href")?.split("/")[2], ...labels.map((l) => iso(k[l]) || lc(k[l])), k, e];
    });
  /* [name, officerId, role, appointed, resigned, dob] */
  var officers = (d) => list(d, "a[href^='/officers/']", ["role", "appointed on", "resigned on", "date of birth"]);
  /* [company, number, status, role, appointed, resigned] */
  var appts = (d) => list(d, "a[href^='/company/']", ["company status", "role", "appointed on", "resigned on"]);

  /* A nature of control, shortened: "shares 75%+", "votes 25-50%",
     "appoint dirs", "influence", plus " trust" or " firm" when held that way.
     The dd id slug (ownership-of-shares-75-to-100-percent) is preferred; the
     visible text ("Ownership of shares - 75% or more", "more than 25% but not
     more than 50%") is the fallback. */
  var noc = (e) => {
    var s = lc(e.id.replace(/^psc-noc-\d+-?/, "") || t(e)), n = s.match(/\d+/g) || [];
    return (
      (/shar/.test(s) ? "shares" : /voting/.test(s) ? "votes" : /appoint/.test(s) ? "appoint dirs" : /influence/.test(s) ? "influence" : t(e, 40)) +
      (n[0] ? " " + n[0] + (n[1] < 100 ? "-" + n[1] + "%" : "%+") : "") +
      (/trust/.test(s) ? " trust" : "") +
      (/firm/.test(s) ? " firm" : "")
    );
  };
  /* [name, person|company|other, A|C, notified, ceased, registration number,
     natures, followable (registered at Companies House)] */
  var ctrl = (d) =>
    list(d, "[id^=psc-name]", ["notified on", "ceased on"]).map(([name, , no, ce, k, e]) => [
      name,
      k["date of birth"] || k.nationality ? "person" : k["registration number"] ? "company" : "other",
      ce ? "C" : "A",
      no,
      ce,
      k["registration number"],
      qa(e, "[id*='-noc-']").map(noc).join(", "),
      UK.test([k["place registered"], k["incorporated in"], k["governing law"]])
    ]);

  /* ---- output size ----
     A result whose JSON is over MAX characters keeps its summary fields and
     carries the first rows that fit, with part: 1 and parts: N; the other
     parts wait in store for more(). Rows are capped (row()), so every part
     fits: room for a later part leaves space for
     {"ok":true,"part":NNN,"parts":NNN,"lines":[]}. Any later call other
     than more() replaces the stored parts. */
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

  /* Every tool, the modules' included: re-check the host at call time,
     accept (opts) in place of (first, opts), never throw, and keep the
     result under the size cap. A thrown { ok: false } is the result; any
     other exception means the page did not look as expected. keep: do not
     clear the stored parts (only more). */
  var tool = (fn, keep) => (n, o) =>
    Promise.resolve()
      .then(() => {
        need(__guard.hostOk(MATCHES), "wrong-host");
        if (!keep) store = 0;
        if (n && typeof n == "object") (o = n), (n = null);
        return fn(n, o && typeof o == "object" ? o : {});
      })
      .then(
        (r) => pack({ ok: true, ...r }),
        (e) => (e?.ok === false ? e : fail("parse-error", e?.message))
      );

  var more = (p = 2) => {
    need(store?.[p - 1] && p % 1 == 0 && p > 0);
    return { part: p, parts: store.length, lines: store[p - 1] };
  };

  /* help() of the core alone; each module appends its own lines. */
  var HELP = [
    "Companies House " + VERSION + ", read-only; tools in modules company, people, network. Tools GET other",
    "pages same-origin, no session; async, never throw: {ok:false,reason}. n: company number (default: this",
    "tab's). Rows: pipe strings in lines; JSON <= 950 chars, if parts>1 call more(2..parts). truncated: why cut."
  ].join("\n");

  var api = { __meta: { domain: DOMAIN, version: VERSION, reads: READS.slice(), writes: WRITES.slice(), help: () => HELP }, more: tool(more, 1) };

  /* CORE: what the modules may use (api.__core). Budget and paging: B, tool.
     Input: need, cnum, lim. Pages: get (tab or same-origin, never throws),
     doc (throws the failure), walk (follow a[rel=next]). Text: q, qa, t, lc,
     iso, row, kv (dt label -> dd text). Parsed lists: officers, appts, ctrl
     (row shapes are documented where each is defined above). */
  var CORE = { B, tool, need, cnum, lim, get, doc, walk, q, qa, t, lc, iso, row, kv, officers, appts, ctrl };

  return __guard.install(DOMAIN, __reg(api, CORE));
})()
