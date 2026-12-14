// Synthetic GOV.UK Content API responses for
// tests/browser/www.gov.uk.fixture.mjs.
//
// Hand-written to reproduce the shape of the live API (GET
// /api/content/<base path>) as seen on 2026-12-11: a detailed guide whose
// body is govspeak HTML inside a "govspeak" div, with a call-out div that
// holds a heading, a details element, a table, a nested list, an embedded
// attachment whose title is a heading, and change history that is not in
// date order; a manual section (links.manual); a withdrawn publication with
// HTML and file attachments and national applicability; a mainstream guide
// with parts, whose part paths answer with the guide's item; an HMRC manual
// section (details.manual only) and an HMRC manual contents page
// (details.child_section_groups); a redirect item; and typographic dashes.
// All names and text are invented; no real response is copied.

export const HOST = "https://www.gov.uk";
const EN = String.fromCharCode(8211);
const EM = String.fromCharCode(8212);

const org = { title: "Department for Examples", base_path: "/government/organisations/department-for-examples" };
const link = (title, base_path) => ({ title, base_path });
const base = (path, extra) => ({
  base_path: path, content_id: "00000000-0000-0000-0000-000000000000", locale: "en", phase: "live", withdrawn_notice: {},
  links: { available_translations: [link("Translation copy", path)], organisations: [org], primary_publishing_organisation: [org], government: [link("An invented government", "/government/invented")] },
  ...extra
});

// A long paragraph (about 1,500 characters) and enough paragraphs to need
// several parts.
export const LONG_PARA = Array.from({ length: 60 }, (_, i) => `Clause ${i + 1} explains a rule in plain words.`).join(" ");
const longSection = Array.from({ length: 30 }, (_, i) => `<p>Paragraph ${i + 1} of the long section, which keeps going so the section needs more than one part.</p>\n`).join("") + `<p>${LONG_PARA}</p>`;

const guideBody =
  `<div class="govspeak"><p>An introduction before the first heading, with <a href="/guidance/other-guide">a link to another guide</a>.</p>\n\n` +
  `<h2 id="what-you-can-do">What you can do</h2>\n\n<p>You can do these things ${EN} within limits:</p>\n\n` +
  `<ul>\n  <li>the first thing</li>\n  <li>the second thing, see <a href="https://www.gov.uk/guidance/second-thing">second thing guidance</a></li>\n  <li>a thing with a list\n<ul><li>nested one</li></ul></li>\n</ul>\n\n` +
  `<h3 id="rates">Rates</h3>\n\n<table>\n<thead><tr><th>Band</th><th>Rate</th></tr></thead>\n<tbody><tr><td>Low</td><td>5%</td></tr>\n<tr><td>High</td><td>20%</td></tr></tbody>\n</table>\n\n` +
  `<h3 id="exceptions">Exceptions</h3>\n\n<p>Some exceptions apply.</p>\n\n` +
  `<details class="govuk-details"><summary class="govuk-details__summary">If you are not sure</summary>\n<div class="govuk-details__text"><p>Ask the example helpline.</p></div></details>\n\n` +
  `<h2 id="long-section">Long section</h2>\n\n${longSection}\n\n` +
  `<div class="call-to-action"><h2 id="downloads">Downloads</h2>\n<p>Download the PDF:</p></div>\n` +
  `<section class="gem-c-attachment"><h3 class="gem-c-attachment__title"><a href="https://assets.publishing.service.gov.uk/media/abc/example.pdf">Example guide (PDF)</a></h3>\n<p class="gem-c-attachment__metadata">PDF, 1.2 MB, 30 pages</p></section>\n` +
  `<p>An image that must never load, with a handler that must never run:</p><img src="https://www.gov.uk/media/tracker.png" alt="" onerror="window.__ranFromBody = 1">\n` +
  `</div>`;

// A detailed guide.
export function guideItem() {
  const b = base("/guidance/example-guide", {
    title: "Example guide", description: `How to follow the example rules ${EN} a short summary.`, document_type: "detailed_guide", schema_name: "detailed_guide",
    first_published_at: "2019-04-02T00:00:00+01:00", public_updated_at: "2025-07-24T15:45:15+01:00",
    details: {
      body: guideBody,
      change_history: [
        { public_timestamp: "2024-11-13T10:00:00Z", note: "Removed old guidance." },
        { public_timestamp: "2025-07-24T14:45:15Z", note: `Renamed a notice ${EM} see section 2.` },
        { public_timestamp: "2019-04-02T08:00:00Z", note: "First published." }
      ],
      attachments: [{ attachment_type: "file", title: "Example guide (PDF)", url: "https://assets.publishing.service.gov.uk/media/abc/example.pdf", filename: "example.pdf", file_size: 1258291, number_of_pages: 30 }],
      national_applicability: { england: { applicable: true, label: "England" }, wales: { applicable: false, label: "Wales" } },
      external_related_links: [{ title: "Elsewhere", url: "https://www.legislation.gov.uk/example" }]
    }
  });
  Object.assign(b.links, {
    part_of_step_navs: [link("Start an example business: step by step", "/example-step-by-step")],
    document_collections: [link("Example notices in numerical order", "/government/collections/example-notices"), link("Example notices A to Z", "/government/collections/example-notices-a-z")],
    original_primary_publishing_organisation: [org],
    taxons: [link("Example topic", "/money/example-topic")]
  });
  return b;
}

// A manual section: its manual in links.manual; sections with ids, one with
// h3 and h4 subsections; an address in nested divs.
export function manualItem() {
  const b = base("/guidance/example-handbook/1-overview", {
    title: "1. Overview", description: "What this handbook covers.", document_type: "manual_section", schema_name: "manual_section",
    first_published_at: "2025-12-19T11:24:10+00:00", public_updated_at: "2026-10-01T11:58:52+01:00",
    details: {
      body:
        `<h2 id="what-this-handbook-is-about">1.1 What this handbook is about</h2>\n<p>This handbook explains the:</p>\n<ul>\n  <li>basic principles</li>\n  <li>procedures to follow</li>\n</ul>\n` +
        `<h2 id="status-of-this-handbook">1.2 Status of this handbook</h2>\n<p>This handbook does not have the force of law.</p>\n` +
        `<h2 id="more-information">1.3 More information</h2>\n<p>Contact the right team.</p>\n<h3 id="for-individuals">For individuals</h3>\n<h4 id="bankruptcies">Bankruptcies</h4>\n` +
        `<div class="address"><div class="adr org fn"><p>Example Team<br>Example Department<br>EX1 1XX</p></div></div>\n<p>Telephone: 0300 000 0000</p>\n` +
        `<h3 id="for-companies">For companies</h3>\n<p>Write to the company team.</p>`,
      change_history: [{ public_timestamp: "2025-12-19T11:24:10Z", note: "First published." }, { public_timestamp: "2026-10-01T10:58:51Z", note: "Updated the status section." }],
      manual: { base_path: "/guidance/example-handbook" },
      organisations: [{ title: "Department for Examples", web_url: "https://www.gov.uk/government/organisations/department-for-examples" }]
    }
  });
  b.links.manual = [link("Example handbook", "/guidance/example-handbook")];
  return b;
}

// A withdrawn publication page: a short body with no headings, an HTML and
// a file attachment, national applicability, children that repeat the
// HTML attachment.
export function publicationItem() {
  const b = base("/government/publications/example-publication", {
    title: "Example publication", description: "Guidance for example households.\r\n", document_type: "guidance", schema_name: "publication",
    first_published_at: "2020-03-12T16:36:00+00:00", public_updated_at: "2022-02-15T09:33:29+00:00",
    withdrawn_notice: { explanation: `<div class="govspeak"><p>This guidance has been superseded by <a href="https://www.gov.uk/guidance/newer-example">newer guidance</a>.</p>\n</div>`, withdrawn_at: "2022-02-24T00:29:25Z" },
    details: {
      body: `<div class="govspeak"><p>This guidance is for example households.</p>\n</div>`,
      document_type_label: "Guidance",
      change_history: [{ public_timestamp: "2022-02-15T09:33:29Z", note: "Added translated versions." }],
      attachments: [
        { attachment_type: "html", title: "[Withdrawn] Stay at home: example guidance", url: "/government/publications/example-publication/stay-at-home" },
        { attachment_type: "file", title: "[Withdrawn] Example infographic", url: "https://assets.publishing.service.gov.uk/media/def/infographic.pdf", filename: "infographic.pdf", content_type: "application/pdf", file_size: 512000, number_of_pages: 1 }
      ],
      national_applicability: { england: { applicable: true, label: "England" }, scotland: { applicable: false, label: "Scotland" } }
    }
  });
  b.links.children = [link("[Withdrawn] Stay at home: example guidance", "/government/publications/example-publication/stay-at-home")];
  b.links.parent = [link("Example browse page", "/browse/example")];
  return b;
}

// A mainstream guide with parts; no change history.
export function partsItem() {
  const b = base("/example-business-guide", {
    title: "Set up an example business", description: "How to set one up.", document_type: "guide", schema_name: "guide",
    first_published_at: "2012-07-03T17:21:39+01:00", public_updated_at: "2025-02-03T14:30:48+00:00",
    details: {
      parts: [
        { title: "Overview", slug: "overview", body: `<p>An example business is one way to work.</p>\n<h2 id="who-can">Who can set one up</h2>\n<p>Anyone over 16.</p>` },
        { title: "Register your business", slug: "register", body: `<p>Register online. It costs ${EN} at most ${EN} 100 pounds.</p>\n<h2 id="what-you-need">What you need</h2>\n<ul><li>a name</li><li>an address</li></ul>` }
      ],
      external_related_links: []
    }
  });
  b.links.ordered_related_items = [link("Run an example business", "/run-example-business")];
  b.links.part_of_step_navs = [link("Set up an example business: step by step", "/set-up-example-business")];
  b.links.suggested_ordered_related_items = [link("A machine suggestion", "/suggested")];
  return b;
}

// An HMRC manual section (no links.manual, no change history) and the
// manual's own item, whose contents are child_section_groups.
export function hmrcSectionItem() {
  return base("/hmrc-internal-manuals/example-manual/exm1000", {
    title: "About this manual", description: "", document_type: "hmrc_manual_section", schema_name: "hmrc_manual_section",
    first_published_at: "2014-05-22T10:00:00+01:00", public_updated_at: "2020-04-08T12:41:08+01:00",
    details: { body: `<p>This manual is an invented guide.</p>\n<p>It has two paragraphs.</p>`, manual: { base_path: "/hmrc-internal-manuals/example-manual" }, section_id: "EXM1000", child_section_groups: [] }
  });
}
export function hmrcManualItem() {
  return base("/hmrc-internal-manuals/example-manual", {
    title: "Example Manual", description: "An invented manual.", document_type: "hmrc_manual", schema_name: "hmrc_manual",
    first_published_at: "2014-05-22T10:00:00+01:00", public_updated_at: "2026-12-07T15:33:33+00:00",
    details: {
      child_section_groups: [{ title: "", child_sections: [
        { base_path: "/hmrc-internal-manuals/example-manual/exm1000", section_id: "EXM1000", title: "About this manual", description: "" },
        { base_path: "/hmrc-internal-manuals/example-manual/exm2000", section_id: "EXM2000", title: "Example rules: contents", description: "" }
      ] }],
      change_notes: [{ base_path: "/hmrc-internal-manuals/example-manual/exm1000", change_note: "Added.", published_at: "2016-08-02T15:45:24Z", section_id: "EXM1000", title: "About this manual" }]
    }
  });
}

export const redirectItem = {
  base_path: "/old-example", content_id: null, details: {}, document_type: "redirect", schema_name: "redirect", links: {}, title: null,
  redirects: [{ destination: "/example-business-guide", path: "/old-example", type: "prefix" }]
};

// Every response of the invented site, keyed by full URL: an empty HTML
// page for each tab path (the helper never reads the tab's HTML) and the
// API answers.
const json = (o) => ({ status: 200, contentType: "application/json", body: JSON.stringify(o) });
const tab = (title) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${title} - GOV.UK</title></head><body><main><h1>${title}</h1></main></body></html>`;
export function site() {
  const r = {};
  for (const [path, item] of [
    ["/guidance/example-guide", guideItem()],
    ["/guidance/example-handbook/1-overview", manualItem()],
    ["/government/publications/example-publication", publicationItem()],
    ["/example-business-guide", partsItem()],
    ["/hmrc-internal-manuals/example-manual/exm1000", hmrcSectionItem()],
    ["/hmrc-internal-manuals/example-manual", hmrcManualItem()],
    ["/old-example", redirectItem]
  ]) {
    r[HOST + path] = tab(item.title || "Redirect");
    r[HOST + "/api/content" + path] = json(item);
  }
  // A part of a guide: the page exists, and the live API answers its path
  // with a 303 to the guide's item. Playwright's request routing does not
  // follow a fulfilled 303 for fetch (it surfaced as a 404), so the router
  // answers with the guide's item directly, as the browser sees it after
  // the redirect; the live contract test covers the real 303.
  r[HOST + "/example-business-guide/register"] = tab("Register your business");
  r[HOST + "/api/content/example-business-guide/register"] = json(partsItem());
  return r;
}
