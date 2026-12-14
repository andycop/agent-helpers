(function () {
  /* Companies House module "people": listOfficers, listControllers,
     getOfficerAppointments, findOfficerRecords. Evaluate it after the core
     (src/index.js); it takes the shared parsing code from the core's
     api.__core (documented there) and registers its tools with
     api.__register. The constants are read by tools/build.mjs and must
     agree with meta.json. */
  var DOMAIN = "find-and-update.company-information.service.gov.uk";
  var MATCHES = ["find-and-update.company-information.service.gov.uk"];
  var VERSION = "1.1.1";
  var MODULE = "people";
  var READS = ["listOfficers", "listControllers", "getOfficerAppointments", "findOfficerRecords"];
  var WRITES = [];

  /* _lib/module.js is inlined here by the build */

  var core = __module(DOMAIN, MATCHES, null, VERSION);
  if (!core.ok) return core;
  var { B, tool, need, cnum, lim, doc, walk, q, qa, t, iso, row, officers, appts, ctrl } = core.api.__core;

  var T = {
    listOfficers: async (n, o) => {
      var c = cnum(n), lines = [], counts;
      var truncated = await walk("/company/" + c + "/officers", B(lim(o.maxPages, 5)), (d) => {
        counts ||= t(q(d, "#company-appointments")).replace("Officers: ", "");
        /* The register lists current officers first, so with activeOnly the
           first resigned one ends the walk. */
        return officers(d).every((f) => (f[4] && o.activeOnly ? 0 : lines.push(row([f[0], f[1], f[2], f[4] ? "R" : "A", f[3], f[4], f[5]]))));
      });
      return { number: c, counts, truncated, lines };
    },

    listControllers: async (n) => {
      var c = cnum(n), d = await doc("/company/" + c + "/persons-with-significant-control", B(1)), ex = q(d, "#exemption-info");
      return {
        number: c,
        counts: t(q(d, "#company-pscs")).replace("Persons with significant control: ", ""),
        exempt: ex ? t(ex.parentNode).replace(t(ex), "").trim().slice(0, 200) : void 0,
        lines: ctrl(d).map((x) => row(x.slice(0, 7)))
      };
    },

    getOfficerAppointments: async (id, o) => {
      need(/^[\w-]{8,40}$/.test(id) && typeof id == "string");
      var r = { officerId: id, lines: [] };
      r.truncated = await walk("/officers/" + id + "/appointments", B(lim(o.maxPages, 5)), (d) => {
        r.name ||= t(q(d, "#officer-name"), 160);
        r.dob ||= iso(t(q(d, "#officer-date-of-birth-value")));
        r.total ||= +t(q(d, "#personal-appointments")).replace(/\D/g, "");
        appts(d).map((x) => (x[5] && o.activeOnly) || r.lines.push(row(x.slice(0, 6))));
      });
      return r;
    },

    /* One page of officer search results. A person often has several officer
       records (ids), each with its own appointments list. */
    findOfficerRecords: async (name, o) => {
      need(/^.{2,100}$/.test((name = String(name ?? "").trim())) && (!o.dob || /^\d{4}-\d\d$/.test(o.dob)));
      var d = await doc("/search/officers?q=" + encodeURIComponent(name), B(1));
      return {
        lines: qa(d, "#results>li")
          .map((li) => {
            var a = q(li, "a"), m = t(q(li, ".crumbtrail:not(.inset)"));
            return [a.getAttribute("href").split("/")[2], t(a), iso(m.split("Born")[1]), (/appointments (\d+)/.exec(m) || [])[1], t(qa(li, "p").pop(), 60)];
          })
          .filter((f) => !o.dob || f[2] == o.dob)
          .map(row)
      };
    }
  };

  var HELP = [
    "people: listOfficers(n,{activeOnly,maxPages:5}) name|officerId|role|A/R|appointed|resigned|dob",
    "listControllers(n) name|kind|A/C|notified|ceased|regNo|natures",
    "getOfficerAppointments(officerId,{activeOnly,maxPages:5}) company|number|status|role|appointed|resigned",
    "findOfficerRecords(name,{dob:'YYYY-MM'}) officerId|name|dob|appointments|address"
  ].join("\n");

  var R = {};
  for (var k in T) R[k] = tool(T[k]);
  return core.api.__register(MODULE, R, {}, HELP);
})()
