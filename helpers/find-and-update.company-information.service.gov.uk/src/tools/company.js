(function () {
  /* Companies House module "company": getCompany, listFilings,
     latestAccounts. Evaluate it after the core (src/index.js); it takes the
     shared parsing code from the core's api.__core (documented there) and
     registers its tools with api.__register. The constants are read by
     tools/build.mjs and must agree with meta.json. */
  var DOMAIN = "find-and-update.company-information.service.gov.uk";
  var MATCHES = ["find-and-update.company-information.service.gov.uk"];
  var VERSION = "1.1.1";
  var MODULE = "company";
  var READS = ["getCompany", "listFilings", "latestAccounts"];
  var WRITES = [];

  /* _lib/module.js is inlined here by the build */

  var core = __module(DOMAIN, MATCHES, null, VERSION);
  if (!core.ok) return core;
  var { B, tool, need, cnum, lim, doc, walk, q, qa, t, iso, row, kv } = core.api.__core;

  /* Filing type code prefixes per filing history category (the site's own
     category names, psc shortened). */
  var CATS = { accounts: "AA", "confirmation-statement": "CS01|AR01", officers: "AP|TM|CH", capital: "SH", mortgage: "MR", incorporation: "NEWINC|IN01", address: "AD", resolution: "RES", psc: "PSC" };

  /* The overview tab. Free-text fields are capped so the JSON stays under
     MAX even at the worst case: a 160 character name (the legal maximum),
     status 30, type 50, address 100 and four SIC lines of 70 come to 941
     characters with the fixed fields. */
  var overview = (d, c) => {
    need(q(d, "#company-number"), "parse-error");
    var x = t(q(d, "#content-container")), at = (re) => iso((RegExp(re + " (.{0,20})").exec(x) || [])[1]), g = (s, m) => t(q(d, "#" + s), m);
    return {
      name: t(q(d, ".company-header h1"), 160),
      number: c,
      status: g("company-status", 30),
      type: g("company-type", 50),
      incorporated: iso(g("company-creation-date")),
      dissolved: iso(kv(d)["dissolved on"]),
      address: g("roa-address", 100),
      sic: qa(d, "span[id^=sic]").slice(0, 4).map((e) => t(e, 70)),
      accounts: { lastMadeUpTo: at("Last accounts made up to"), nextMadeUpTo: at("Next accounts made up to"), nextDue: at("accounts made up to .{0,20}due by") },
      confirmation: { last: at("statement dated"), next: at("Next statement date"), nextDue: at("statement date .{0,20}due by") }
    };
  };

  /* Filing rows: [date, type, description, document path]. */
  var filings = (d) =>
    qa(d, "#fhTable tr:has(td)").map((r) => {
      var c = qa(r, "td");
      return [iso(t(c[0])), t(c[1]), t(c[2], 100), q(r, "[href*='/document']")?.getAttribute("href")];
    });

  var T = {
    getCompany: async (n) => overview(await doc("/company/" + (n = cnum(n)), B(1)), n),

    listFilings: async (n, o) => {
      var c = cnum(n), m = o.category, max = lim(o.limit, 10, 100), lines = [];
      need(!m || CATS.hasOwnProperty(m));
      var re = RegExp("^(" + (m ? CATS[m] : "") + ")");
      var truncated = await walk("/company/" + c + "/filing-history", B(lim(o.maxPages, 5)), (d) => {
        filings(d).map((f) => re.test(f[1]) && lines.length < max && lines.push(row(f)));
        return lines.length < max;
      });
      return { number: c, truncated, lines };
    },

    /* Overview dates, then the newest accounts filing (type AA..., with
       "made up to" in its description) from the filing history. */
    latestAccounts: async (n, o) => {
      var c = cnum(n), b = B(lim(o.maxPages, 4)), f, r = { number: c, ...overview(await doc("/company/" + c, b), c).accounts };
      r.truncated = await walk("/company/" + c + "/filing-history", b, (d) => !(f ||= filings(d).find((g) => /^AA/.test(g[1]) && /made up to/i.test(g[2]))));
      r.filing = f && { filed: f[0], type: f[1], madeUpTo: iso(f[2].split(/made up to/i)[1]), description: f[2], doc: f[3] };
      return r;
    }
  };

  var HELP = [
    "company: getCompany(n) latestAccounts(n,{maxPages:4})",
    "listFilings(n,{category,limit:10,maxPages:5}) date|type|description|doc. category: " + Object.keys(CATS).join(" ")
  ].join("\n");

  var R = {};
  for (var k in T) R[k] = tool(T[k]);
  return core.api.__register(MODULE, R, {}, HELP);
})()
