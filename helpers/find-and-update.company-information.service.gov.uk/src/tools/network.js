(function () {
  /* Companies House module "network": mapNetwork. Evaluate it after the
     core (src/index.js); it takes the shared parsing code from the core's
     api.__core (documented there) and registers its tool with
     api.__register. The constants are read by tools/build.mjs and must
     agree with meta.json. */
  var DOMAIN = "find-and-update.company-information.service.gov.uk";
  var MATCHES = ["find-and-update.company-information.service.gov.uk"];
  var VERSION = "1.1.1";
  var MODULE = "network";
  var READS = ["mapNetwork"];
  var WRITES = [];

  /* _lib/module.js is inlined here by the build */

  var core = __module(DOMAIN, MATCHES, null, VERSION);
  if (!core.ok) return core;
  var { B, tool, need, cnum, lim, get, doc, q, t, lc, iso, row, officers, appts, ctrl } = core.api.__core;

  /* Normalised name for the same-person check: lower case, letters only,
     titles dropped, words sorted, so "BECKER, Ann Jo" equals "Ann Jo BECKER". */
  var nn = (s) =>
    lc(s)
      .replace(/[^a-z ]+/g, " ")
      .split(" ")
      .filter((w) => !/^(|mr|mrs|ms|miss|dr|sir|dame|lord|lady|prof)$/.test(w))
      .sort()
      .join(" ");

  /* The composite. Start company (overview, officers, controllers); then
     corporate controllers upward by registration number (each: officers
     and controllers) until there is none or a loop; then the appointments
     of every active human officer of the start company and that chain,
     each officer id once; at depth 2 also the officers of the other
     companies found. All within one page budget; a rate limit stops it.
     Officers are active ones only (the first officers page, where the
     register lists them first). */
  var mapNetwork = async (n, o) => {
    var c = cnum(n), b = B(lim(o.maxPages, 25)), C = {}, P = {}, E = new Set(), N = [], chain = [c], G = {}, S = [], stop, k, d;
    /* The start company's overview: only its name and status are needed. */
    var ov = await doc("/company/" + c, b);
    need(q(ov, "#company-number"), "parse-error");
    var co = (k, name, st) => {
      var x = (C[k] ||= ["", ""]);
      x[0] ||= name;
      x[1] = st || x[1];
    };
    /* A page, or undefined after noting why it was not read. */
    var page = async (p, what, k) => {
      var x = stop ? { reason: stop } : await get(p, b);
      if (x.ok) return x.doc;
      if (x.reason == "rate-limited") stop = x.reason;
      N.push(row(["N", x.reason, what, k]));
    };
    /* Active officers of company k: officer-of edges, and human ones as
       people (a birth month, or the "SURNAME, Forenames" form). Current
       officers are listed first, so the walk stops at the first resigned
       officer and the next page is read only while a whole page is
       current. Checked on the live register on 2026-12-11: 00000006
       ("52 officers / 49 resignations") lists its 3 current officers first
       on page 1, then 32 resigned, and page 2 holds 17 resigned; 00445790
       ("75 officers / 63 resignations") lists its 12 current officers
       first on page 1, then 23 resigned, and pages 2 (35) and 3 (5) are
       all resigned. tests/browser (mapNetwork: officers after the first
       resigned one are not read) pins this dependency: if the register
       ever interleaves them, current officers would be missed. */
    var staff = async (k, p = "/company/" + k + "/officers") => {
      if ((d = await page(p, "officers", k))) {
        co(k, t(q(d, ".company-header h1")));
        if (officers(d).every((f) => !f[4] && (E.add(row(["O", f[1], k, f[2], f[3], ""])), (f[5] || f[0].includes(",")) && (P[f[1]] ||= [f[0], f[5]]), 1)) && (p = q(d, "a[rel=next]")))
          await staff(k, p.getAttribute("href"));
      }
    };
    co(c, t(q(ov, ".company-header h1"), 160), lc(t(q(ov, "#company-status"))));
    /* chain grows while it is walked; a number already in it is never
       added again, which also ends a loop of controllers. */
    for (k of chain) {
      await staff(k);
      if ((d = await page("/company/" + k + "/persons-with-significant-control", "controllers", k)))
        ctrl(d).map((x) => {
          if (x[2] == "A") {
            var up = x[1] == "company" && x[7] && /^[a-z\d]{1,8}$/i.test(x[5]) && cnum(x[5]);
            E.add(row(["K", up || x[0], k, x[6]]));
            if (up) co(up, x[0]), chain.includes(up) || chain.push(up);
          }
        });
    }
    for (k of Object.keys(P))
      if ((d = await page("/officers/" + k + "/appointments", "appointments", k))) {
        P[k][1] ||= iso(t(q(d, "#officer-date-of-birth-value")));
        appts(d).map((x) => (x[5] && !o.resigned) || (co(x[1], x[0], x[2]), E.add(row(["O", k, x[1], x[3], x[4], x[5]]))));
        q(d, "a[rel=next]") && N.push(row(["N", "more", "appointments", k]));
      }
    if (o.depth == 2) for (k in C) chain.includes(k) || (await staff(k));
    var L = Object.keys(C).map((k) => row(["C", k, ...C[k]]));
    /* possibleSamePerson: officer ids with the same normalised name and
       birth month. */
    for (k in P) L.push(row(["P", k, ...P[k]])), P[k][1] && (G[nn(P[k][0]) + P[k][1]] ||= []).push(k);
    for (k in G) G[k][1] && S.push(row(["S", G[k].join(" "), ...P[G[k][0]]]));
    return { number: c, pagesFetched: b.used, companies: Object.keys(C).length, people: Object.keys(P).length, possibleSamePerson: S.length, notFollowed: N.length, truncated: !!(stop || N.length), reason: stop, lines: [...L, ...E, ...S, ...N] };
  };

  var HELP = [
    "network: mapNetwork(n,{maxPages:25,depth:1|2,resigned}) C|number|name|status P|officerId|name|dob",
    "K|controller|company|natures O|officerId|number|role|appointed|resigned S|officerIds|name|dob (same person?)",
    "N|reason|what|id (skipped)"
  ].join("\n");

  return core.api.__register(MODULE, { mapNetwork: tool(mapNetwork) }, {}, HELP);
})()
