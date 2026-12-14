// Synthetic Companies House pages for the offline fixture tests. They
// reproduce the markup the helper reads (element ids, dt/dd labels, the
// GOV.UK pagination link), checked against the live service on 2026-12-11,
// but every company, number, person and address here is invented. No real
// page is copied.
//
// The invented group:
//   TT000001 FIXTURE WIDGETS LIMITED   start company, controlled by TT000002
//   TT000002 FIXTURE HOLDINGS LIMITED  controlled by TT000003, and by a
//                                       foreign entity that must not be followed
//   TT000003 FIXTURE GROUP PLC         controlled by TT000002 (a loop)
//   TT000009 SIDE PROJECTS LIMITED     reached only through an appointment
// People: Alma Jane PARKER holds two officer ids with the same birth month
// (offAlmaParker01 at TT000001, offAlmaParker02 at TT000002), which mapNetwork
// must flag. Ivo Brand is a resigned director. Quill Nominees is a corporate
// secretary.

export const HOST = "https://find-and-update.company-information.service.gov.uk";
const EN_DASH = "\u2013";

const shell = (title, body) =>
  `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>` +
  `<main id="page-container"><div id="content-container">${body}</div></main></body></html>`;

const header = (name, number) =>
  `<div class="company-header"><div class="company-name-row"><h1 class="heading-xlarge">${name}</h1></div>` +
  `<p id="company-number">\n Company number\n <strong>${number}</strong>\n</p></div>`;

const pager = (next) =>
  next
    ? `<nav class="govuk-pagination" aria-label="Pagination"><div class="govuk-pagination__next">` +
      `<a class="govuk-link govuk-pagination__link" id="next-page" href="${next}" rel="next">Next</a></div></nav>`
    : "";

export function overview(c) {
  const dissolved = c.dissolved ? `<dl><dt id="company-death-type">Dissolved on</dt><dd class="data">${c.dissolved}</dd></dl>` : "";
  return shell(
    c.name,
    header(c.name, c.number) +
      `<div class="govuk-tabs__panel">` +
      `<dl><dt>Registered office address</dt><dd><span class="text data" id="roa-address">\n ${c.address}\n </span></dd></dl>` +
      `<dl><dt>Company status</dt><dd class="text data" id="company-status">\n ${c.status}\n </dd></dl>` +
      `<dl><dt>Company type</dt><dd id="company-type"><span class="text data" id="company-type-value">${c.type}</span></dd></dl>` +
      `<dl><dt id="company-birth-type">Incorporated on</dt><dd class="data" id="company-creation-date">${c.incorporated}</dd></dl>` +
      dissolved +
      `<div class="column-half"><h2 class="heading-medium"><strong>Accounts</strong></h2>` +
      `<p>\nNext accounts made up to <strong>31 March 2027</strong>\n<br>\n due by\n <strong>31 December 2027</strong>\n</p>` +
      `<p>\n Last accounts made up to\n <strong>31 March 2026</strong>\n</p></div>` +
      `<div class="column-half"><h2 class="heading-medium"><strong>Confirmation statement</strong></h2>` +
      `<p>\nNext statement date <strong>1 May 2027</strong> <br>\n due by <strong>15 May 2027</strong>\n</p>` +
      `<p>\n Last statement dated <strong>1 May 2026</strong>\n</p></div>` +
      `<h2 id="sic-title" class="heading-medium">Nature of business (SIC)</h2><ul>` +
      c.sic.map((s, i) => `<li><span id="sic${i}">\n ${s}\n </span></li>`).join("") +
      `</ul></div>`
  );
}

// Officer: { id, name, role, appointed, resigned?, dob? }
export function officersPage(c, officers, counts, next) {
  const rows = officers
    .map((o, i) => {
      const n = i + 1;
      const tag = o.resigned ? `\n<span id="officer-status-tag-${n}" class="status-tag ceased-tag font-xsmall">Resigned</span>` : "";
      return (
        `<div class="appointment-${n}"><h2 class="heading-medium"><span id="officer-name-${n}">` +
        `<a class="govuk-link" href="/officers/${o.id}/appointments">${o.name}</a></span></h2>` +
        `<dl><dt id="officer-address-field-${n}">Correspondence address</dt><dd class="data" id="officer-address-value-${n}">1 Fixture Street, Testtown, TT1 1TT</dd></dl>` +
        `<div class="grid-row"><dl class="column-quarter"><dt>Role${tag}\n</dt><dd id="officer-role-${n}" class="data">\n ${o.role}\n </dd></dl>` +
        (o.dob ? `<dl class="column-quarter"><dt>Date of birth</dt><dd id="officer-date-of-birth-${n}" class="data">\n ${o.dob}\n </dd></dl>` : "") +
        `<dl class="column-quarter"><dt>Appointed on</dt><dd id="officer-appointed-on-${n}" class="data">\n ${o.appointed}\n </dd></dl>` +
        (o.resigned ? `<dl class="column-quarter"><dt>Resigned on</dt><dd id="officer-resigned-on-${n}" class="data">\n ${o.resigned}\n </dd></dl>` : "") +
        `</div></div>`
      );
    })
    .join("");
  return shell(
    c.name + " people",
    header(c.name, c.number) +
      `<h2 class="heading-medium" id="company-appointments">\n<span class="govuk-visually-hidden">Officers:</span> ${counts}\n</h2>` +
      `<div class="appointments-list">${rows}</div>` +
      pager(next)
  );
}

// Controller: { name, kind: "company"|"person"|"legal", ceased?, reg?, place?, law?,
// natures: [[slug, text]] }. An empty slug exercises the visible-text fallback.
// Or a statement block: { statement: text, withdrawn?: date }. A statement has
// no name element (on the live site its heading carries psc-statement-label-<n>
// and statement-status-tag-<n>); a real page with one crashed an earlier
// version of the helper.
export function pscPage(c, pscs, { exempt } = {}) {
  const rows = pscs
    .map((p, i) => {
      const n = i + 1;
      if (p.statement) {
        return (
          `<div class="appointment-${n}"><h2 class="heading-medium"><span id="psc-statement-label-${n}">Statement</span>` +
          `<span id="statement-status-tag-${n}" class="status-tag font-xsmall">${p.withdrawn ? "Withdrawn" : "Active"}</span></h2>` +
          `<div class="grid-row"><dl class="column-quarter"><dt>Notified on</dt><dd id="psc-statement-notified-on-${n}" class="data">\n 6 April 2016\n </dd></dl>` +
          (p.withdrawn ? `<dl class="column-quarter"><dt>Withdrawn on</dt><dd id="psc-statement-withdrawn-on-${n}" class="data">\n ${p.withdrawn}\n </dd></dl>` : "") +
          `</div><p id="psc-statement-${n}" class="data">${p.statement}</p></div>`
        );
      }
      const field = (id, label, value) => `<dl class="column-half"><dt>${label}</dt><dd id="psc-${id}-${n}" class="data">\n ${value}\n </dd></dl>`;
      let details = "";
      if (p.kind === "person") details = field("date-of-birth", "Date of birth", "June 1960") + field("nationality", "Nationality", "British");
      else {
        details = field("legal-authority", "Governing law", p.law || "United Kingdom (England)") + field("legal-form", "Legal form", "Limited By Shares");
        if (p.reg) details += field("place-registered", "Place registered", p.place || "Companies House") + field("registration-number", "Registration number", p.reg);
      }
      return (
        `<div class="appointment-${n}"><h2 class="heading-medium"><span id="psc-name-${n}"><span><b>${p.name}</b></span></span>` +
        `<span id="psc-status-tag-${n}" class="status-tag font-xsmall">${p.ceased ? "Ceased" : "Active"}</span></h2>` +
        `<div class="grid-row"><dl class="column-quarter"><dt>Notified on</dt><dd id="psc-notified-on-${n}" class="data">\n 6 April 2016\n </dd></dl>` +
        (p.ceased ? `<dl class="column-quarter"><dt>Ceased on</dt><dd id="psc-ceased-on-${n}" class="data">\n ${p.ceased}\n </dd></dl>` : "") +
        `</div><div class="grid-row">${details}</div>` +
        `<div class="grid-row"><dl class="column-full"><dt>Nature of control</dt>` +
        p.natures.map(([slug, text]) => `<dd id="psc-noc-${n}-${slug}" class="data">\n ${text}\n </dd>`).join("") +
        `</dl></div></div>`
      );
    })
    .join("");
  const ex = exempt
    ? `<div class="warning-overview"><p id="exemption-info" class="heading-small">\nThe PSC information is not available because:\n</p>` +
      `<ul class="list list-bullet"><li id="psc-exempt-as-trading-on-uk-regulated-market-exemption"> ${exempt}</li></ul></div>`
    : "";
  return shell(
    c.name + " PSC",
    header(c.name, c.number) +
      ex +
      `<p class="heading-medium total-appointments" id="company-pscs">\n<span class="govuk-visually-hidden">Persons with significant control:</span>\n${pscs.filter((p) => !p.ceased && !p.statement).length}\n active person with significant control /\n 0\n active statements\n</p>` +
      `<div class="appointments-list">${rows}</div>`
  );
}

// Appointment: { co, number, status, role, appointed, resigned? }
export function appointmentsPage(person, appts, total, next) {
  const rows = appts
    .map((a, i) => {
      const n = i + 1;
      return (
        `<div class="appointment-${n}"><h2 class="heading-medium heading-with-border" id="company-name-${n}">` +
        `<a href="/company/${a.number}">${a.co} (${a.number})</a></h2>` +
        `<div class="grid-row"><dl class="column-third"><dt id="company-status-field-${n}">Company status</dt><dd class="data" id="company-status-value-${n}">\n ${a.status}\n </dd></dl>` +
        `<dl class="column-two-thirds"><dt id="correspondence-address-field-${n}">Correspondence address</dt><dd class="data" id="correspondence-address-value-${n}">1 Fixture Street, Testtown</dd></dl></div>` +
        `<div class="grid-row"><dl class="column-third"><dt id="appointment-type-field-${n}">Role\n<span id="${a.number}-appointment-status-tag-${n}" class="status-tag font-xsmall">${a.resigned ? "Resigned" : "Active"}</span>\n</dt>` +
        `<dd id="appointment-type-value${n}" class="data">\n ${a.role}\n </dd></dl>` +
        `<dl class="column-third"><dt id="appointed-field${n}">Appointed on</dt><dd id="appointed-value${n}" class="data">\n ${a.appointed}\n </dd></dl>` +
        (a.resigned ? `<dl class="column-third"><dt id="resigned-field${n}">Resigned on</dt><dd id="resigned-value${n}" class="data">\n ${a.resigned}\n </dd></dl>` : "") +
        `</div></div>`
      );
    })
    .join("");
  const dob = person.dob ? `<dl><dt id="officer-date-of-birth-field">Date of birth</dt><dd class="data" id="officer-date-of-birth-value">${person.dob}</dd></dl>` : "";
  return shell(
    person.name,
    `<header class="text"><h1 class="heading-xlarge" id="officer-name">${person.name}</h1></header>` +
      dob +
      `<div class="appointments"><h2 class="heading-medium" id="personal-appointments">\n Total number of appointments ${total}\n</h2>` +
      `<div class="appointments-list">${rows}</div></div>` +
      pager(next)
  );
}

// Filing: [date "24 Nov 2026", type, description html, document id?]
export function filingsPage(c, filings, next) {
  const rows = filings
    .map(
      ([date, type, desc, docId]) =>
        `<tr><td class="nowrap">\n ${date}                </td><td class="filing-type sft-toggled js-hidden">\n ${type}                </td>` +
        `<td>\n ${desc}\n </td><td class="nowrap">` +
        (docId ? `<div><a href="/company/${c.number}/filing-history/${docId}/document?format=pdf&amp;download=0" class="download govuk-link">View PDF</a> (3 pages)</div>` : "") +
        `</td></tr>`
    )
    .join("");
  return shell(
    c.name + " filing history",
    header(c.name, c.number) +
      `<div id="filing-history-content"><table id="fhTable" class="full-width-table">` +
      `<tr><th class="nowrap">Date</th><th class="filing-type">Type</th><th>Description</th><th class="nowrap">View / Download</th></tr>` +
      rows +
      `</table></div>` +
      pager(next)
  );
}

// Result: { id, name, appointments, born?, address }
export function searchPage(results) {
  const rows = results
    .map(
      (r) =>
        `<li class="type-officer"><h3><a class="govuk-link" href="/officers/${r.id}/appointments">${r.name}</a></h3>` +
        (r.snippet ? `<p class="meta crumbtrail inset">Matching appointment names:<br/><span>${r.snippet}</span></p>` : "") +
        `<p class="meta crumbtrail">Total number of appointments ${r.appointments}${r.born ? " - Born " + r.born : ""}</p>` +
        `<p>${r.address}</p></li>`
    )
    .join("");
  return shell("Officer search", `<h2 class="govuk-heading-m">Officer results</h2><ul id='results' class="results-list">${rows}</ul>`);
}

// ---- the invented group ----

export const CO = {
  TT000001: { name: "FIXTURE WIDGETS LIMITED", number: "TT000001", status: "Active", type: "Private limited Company", incorporated: "1 April 1990", address: "1 Fixture Street, Testtown, TT1 1TT", sic: ["62020 - Information technology consultancy activities", "62090 - Other information technology service activities"] },
  TT000002: { name: "FIXTURE HOLDINGS LIMITED", number: "TT000002", status: "Active", type: "Private limited Company", incorporated: "2 May 1995", address: "2 Fixture Street, Testtown, TT1 1TT", sic: ["64209 - Activities of other holding companies n.e.c."] },
  TT000003: { name: "FIXTURE GROUP PLC", number: "TT000003", status: "Active", type: "Public limited Company", incorporated: "3 June 2001", address: "3 Fixture Street, Testtown, TT1 1TT", sic: ["70100 - Activities of head offices"] },
  TT000009: { name: "SIDE PROJECTS LIMITED", number: "TT000009", status: "Dissolved", type: "Private limited Company", incorporated: "9 September 2009", dissolved: "10 October 2020", address: "9 Side Lane, Testtown", sic: ["74909 - Other professional, scientific and technical activities n.e.c."] }
};

export const PEOPLE = {
  offAlmaParker01: { name: "Alma Jane PARKER", dob: "March 1970" },
  offAlmaParker02: { name: "Alma Jane PARKER", dob: "March 1970" },
  offBenOkafor001: { name: "Ben OKAFOR", dob: "July 1982" },
  offCaraVance001: { name: "Cara VANCE", dob: "January 1975" },
  offIvoBrand0001: { name: "Ivo BRAND", dob: "May 1960" },
  offQuillNomin01: { name: "QUILL NOMINEES LIMITED" }
};

const noc75 = (n) => [
  ["ownership-of-shares-75-to-100-percent", "Ownership of shares " + EN_DASH + " 75% or more"],
  ["voting-rights-75-to-100-percent", "Ownership of voting rights - 75% or more"],
  ["right-to-appoint-and-remove-directors", "Right to appoint or remove directors"]
].slice(0, n);

const u = (path) => HOST + path;

// Every page of the invented site, keyed by full URL.
export function site() {
  const r = {};
  for (const c of Object.values(CO)) r[u("/company/" + c.number)] = overview(c);

  r[u("/company/TT000001/officers")] = officersPage(
    CO.TT000001,
    [
      { id: "offAlmaParker01", name: "PARKER, Alma Jane", role: "Director", dob: "March 1970", appointed: "1 April 2015" },
      { id: "offBenOkafor001", name: "OKAFOR, Ben", role: "Director", dob: "July 1982", appointed: "13 September 2016" }
    ],
    "4 officers / 1 resignations",
    "/company/TT000001/officers?page=2"
  );
  r[u("/company/TT000001/officers?page=2")] = officersPage(
    CO.TT000001,
    [
      { id: "offQuillNomin01", name: "QUILL NOMINEES LIMITED", role: "Secretary", appointed: "1 January 2018" },
      { id: "offIvoBrand0001", name: "BRAND, Ivo", role: "Director", dob: "May 1960", appointed: "1 April 1990", resigned: "29 June 2001" }
    ],
    "4 officers / 1 resignations"
  );
  r[u("/company/TT000002/officers")] = officersPage(
    CO.TT000002,
    [
      { id: "offAlmaParker02", name: "PARKER, Alma Jane", role: "Director", dob: "March 1970", appointed: "2 May 2019" },
      { id: "offCaraVance001", name: "VANCE, Cara", role: "Director", dob: "January 1975", appointed: "2 May 2019" }
    ],
    "2 officers / 0 resignations"
  );
  r[u("/company/TT000003/officers")] = officersPage(CO.TT000003, [{ id: "offCaraVance001", name: "VANCE, Cara", role: "Director", dob: "January 1975", appointed: "3 June 2001" }], "1 officers / 0 resignations");
  r[u("/company/TT000009/officers")] = officersPage(CO.TT000009, [{ id: "offBenOkafor001", name: "OKAFOR, Ben", role: "Director", dob: "July 1982", appointed: "9 September 2009", resigned: "10 October 2020" }], "1 officers / 1 resignations");

  r[u("/company/TT000001/persons-with-significant-control")] = pscPage(CO.TT000001, [
    { name: "Fixture Holdings Limited", kind: "company", reg: "TT000002", natures: noc75(3) },
    { name: "Ivo Brand", kind: "person", ceased: "1 May 2019", natures: [["ownership-of-shares-25-to-50-percent", "Ownership of shares - More than 25% but not more than 50%"]] }
  ]);
  r[u("/company/TT000002/persons-with-significant-control")] = pscPage(CO.TT000002, [
    { name: "Fixture Group Plc", kind: "company", reg: "TT000003", natures: noc75(2) },
    { name: "Fernwald Beteiligungen GmbH", kind: "company", reg: "TT000009", place: "Handelsregister Testburg", law: "Germany", natures: [["", "Has significant influence or control"]] }
  ]);
  r[u("/company/TT000003/persons-with-significant-control")] = pscPage(CO.TT000003, [{ name: "Fixture Holdings Limited", kind: "company", reg: "TT000002", natures: [["significant-influence-or-control-as-trust", "Has significant influence or control as a member of a trust"]] }]);
  r[u("/company/TT000009/persons-with-significant-control")] = pscPage(CO.TT000009, [], { exempt: "Exempt for a test reason" });

  const appt = (number, role, appointed, resigned) => ({ co: CO[number].name, number, status: CO[number].status, role, appointed, resigned });
  r[u("/officers/offAlmaParker01/appointments")] = appointmentsPage(PEOPLE.offAlmaParker01, [appt("TT000001", "Director", "1 April 2015"), appt("TT000009", "Director", "9 September 2009", "10 October 2020")], 2);
  r[u("/officers/offAlmaParker02/appointments")] = appointmentsPage(PEOPLE.offAlmaParker02, [appt("TT000002", "Director", "2 May 2019")], 1);
  r[u("/officers/offBenOkafor001/appointments")] = appointmentsPage(PEOPLE.offBenOkafor001, [appt("TT000001", "Director", "13 September 2016")], 3, "/officers/offBenOkafor001/appointments?page=2");
  r[u("/officers/offBenOkafor001/appointments?page=2")] = appointmentsPage(PEOPLE.offBenOkafor001, [appt("TT000009", "Director", "9 September 2009", "10 October 2020"), appt("TT000003", "Secretary", "1 January 2022")], 3);
  r[u("/officers/offCaraVance001/appointments")] = appointmentsPage(PEOPLE.offCaraVance001, [appt("TT000002", "Director", "2 May 2019"), appt("TT000003", "Director", "3 June 2001")], 2);

  r[u("/company/TT000001/filing-history")] = filingsPage(
    CO.TT000001,
    [
      ["24 Nov 2026", "CS01", "<strong>Confirmation statement</strong> made on 1 May 2026 with no updates", "ZmlsMDAwMQ"],
      ["09 Nov 2026", "AP01", "<strong>Appointment</strong> of Ben Okafor as a director on 1 November 2026", "ZmlsMDAwMg"],
      ["16 Sep 2026", "SH01", "Statement of capital following an allotment of shares on 1 September 2026 <ul><li>GBP 100</li></ul>", "ZmlsMDAwMw"],
      ["01 Aug 2026", "RESOLUTIONS", "Resolutions <ul><li>Resolution of allotment</li></ul>", ""]
    ],
    "/company/TT000001/filing-history?page=2"
  );
  r[u("/company/TT000001/filing-history?page=2")] = filingsPage(CO.TT000001, [
    ["25 Jul 2026", "AA", "Full accounts made up to 31 March 2026", "ZmlsMDAwNA"],
    ["20 Jul 2025", "AA", "Full accounts made up to 31 March 2025", "ZmlsMDAwNQ"],
    ["02 Feb 2025", "AA01", "Previous accounting period shortened from 30 April 2025 to 31 March 2025", "ZmlsMDAwNg"]
  ]);

  r[u("/search/officers?q=Alma%20Jane%20Parker")] = searchPage([
    { id: "offAlmaParker01", name: "Alma Jane PARKER", appointments: 2, born: "March 1970", address: "1 Fixture Street, Testtown, TT1 1TT" },
    { id: "offAlmaParker02", name: "Alma Jane PARKER", appointments: 1, born: "March 1970", address: "2 Fixture Street, Testtown, TT1 1TT", snippet: "PARKER, Alma" },
    { id: "offAlmaParker77", name: "Alma PARKER", appointments: 4, born: "October 1988", address: "77 Other Road, Elsewhere" }
  ]);
  return r;
}

// Many-row pages for the output-size tests: an officer search with n results.
export function bigSearch(n) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    rows.push({ id: "offBulkRecord" + String(i).padStart(3, "0"), name: "Testperson Number" + i + " EXAMPLE", appointments: i, born: "May 1980", address: i + " Long Fixture Avenue, Somewhere Quite Far Away, Testshire, TT9 9TT" });
  }
  return searchPage(rows);
}
