# www.gov.uk helper

Reads a **GOV.UK content page** as structured data: what it is, when it was
published and last updated (and what changed), its sections, the text of one
section, its related links and its change history. Installs at
`window.__agentHelpers["www.gov.uk"]`.

Since 2.0.0 every tool reads **GOV.UK's public Content API**,
`GET /api/content/<base path>` on www.gov.uk itself, documented at
<https://content-api.publishing.service.gov.uk/>. It returns the page's
metadata, links and body (as HTML inside the JSON) for any live content page.
That replaced parsing the page HTML (1.0.0), and with it most of the code:
one file of 8,965 bytes instead of a core and two modules of 15,617.

Explored on detailed guides (`/guidance/...`), manual sections, HMRC manual
sections and contents pages (`/hmrc-internal-manuals/...`), publication pages
and HTML publications (`/government/publications/...`), withdrawn pages and
mainstream guides with parts (`/limited-company-formation/...`).

**Install once, read same-origin.** With no `path` a tool reads the item for
the page in the tab (`location.pathname`). With a `path` (`"/guidance/x"`, or
a full `https://www.gov.uk/...` URL; fragment and query are dropped) it reads
another page's item, so the agent need not navigate. Each page is one GET
through `_lib/sameorigin.js`; the last item read is cached, so several tools
on one page cost one request. GOV.UK's Content Security Policy has no
`unsafe-eval`, so the restore snippet works only where the agent's browser
tool evaluates through the DevTools protocol (it did in Playwright); reading
by path keeps the cost at one install per tab either way.

| | |
|---|---|
| Version | 2.0.0 |
| matches | `www.gov.uk` (exact) |
| pathPrefix | none: content lives under many paths |
| requiresAuth | false |
| Files | one: `dist/index.js` (guard, same-origin reader, every tool); no modules |
| Writes | none (read-only) |
| maxDistBytes | 9000 (the file is 8965) |

Every tool is async, returns plain JSON and resolves to
`{ ok: false, reason, error? }` instead of throwing. Reasons: `wrong-host`,
`bad-input`, `no-such-section`, `not-found` (the API has no item for the
path), `moved` (the path is a redirect item; `error` holds the destination
path), `rate-limited`, `fetch-failed` (any other status, including 410 for
removed content, or a body that is not JSON), `parse-error`. `path?` is
optional everywhere.

| Tool | Returns (rows are `|`-separated strings in `lines`) |
|---|---|
| `getPage(path?)` | `{ path, title, part?, partOf?, type, from, published, updated, lastChange?, changes, appliesTo?, withdrawn?: { on, note }, description, attachments }`; `path` is the item's base path, `part` the part of a guide a part path names, `partOf` a manual's title (an HMRC manual's path), `type` the API's `document_type` (`detailed_guide`, `guidance`, `manual_section`, `guide`...), `from` the organisations |
| `listSections(path? \| { path, all })` | `total`, `lead` (text before the first heading exists); `index|level|title|subsections`, top-level headings unless `all`; a guide's parts are level 1 |
| `getSection(key, { path, subs, links })` | `{ index, title, level, chars, lines }`; key is an index from `listSections` (0 = text before the first heading), a heading id or part slug, or a title or part of one (case-insensitive). Lines: `- ` list item (a nested list stays in its item's line), `## ` subsection (left out with `subs: false`), table cells joined by ` | `, a line break as `, `; `links: true` appends ` <path>` after each link's text |
| `listRelated(path?)` | `group|title|path`, plus `|type` for attachments. `group` is the API's link type (`part_of_step_navs` for step-by-step membership, `document_collections`, `ordered_related_items`, `manual`, `parent`, `taxons`, `mainstream_browse_pages` ...), `external` (external related links), `section` (an HMRC manual contents page's child sections) or `attachment` (type: the file extension, or `html` for an HTML attachment, whose path is a GOV.UK page) |
| `listUpdates(path?)` | `date|note`, newest first |
| `more(part)` | the next part of the last paged result: `{ ok, lines, part, parts }` |

The reference above is printed by `agent-fetch.sh` (from the manifest's
`help` field) in a terser form. Dates are ISO. En and em dashes are
normalised to hyphens. A result whose JSON would exceed 950 characters
carries `part: 1, parts: N`; call `more(2)` ... `more(N)`. Text lines are cut
at 600 characters so a line always fits in a part.

## The Content API: fields, gaps and awkward cases (2026-12-11)

Checked on the live API, one request each: a short HMRC guide
(`/guidance/how-to-use-your-duty-deferment-account`), VAT Notice 700 (425 KB
of JSON, 490 headings), a manual section
(`/guidance/insolvency-practitioner-s-handbook/1-overview`), an HMRC manual and
one of its sections (`/hmrc-internal-manuals/employment-income-manual`,
`.../eim00100`), a withdrawn publication
(`/government/publications/covid-19-stay-at-home-guidance`) and its HTML
attachment, a mainstream guide part that is in a step-by-step
(`/limited-company-formation/register-your-company`), and an old path that is
a redirect item (`/vat-registration`).

| Want | Field | Notes |
|---|---|---|
| title, description | `title`, `description` | description can be empty or end in `\r\n` |
| document type, schema | `document_type`, `schema_name` | `schema_name` decides the shape of `details` (publication pages are `guidance` in `publication`); only `type` is returned, to fit the size budget |
| publishing organisation | `links.organisations[].title` | `primary_publishing_organisation` can differ (a mainstream guide's is GDS); a manual section also has `details.organisations` |
| first published, updated | `first_published_at`, `public_updated_at` | local-time ISO strings |
| change history | `details.change_history [{public_timestamp, note}]` | UTC; not always newest first (sorted by the helper); none on mainstream guides or HMRC manual sections; an HMRC manual's own item has `details.change_notes` for every section (1,038 for EIM), which is not read |
| withdrawn notice | `withdrawn_notice {explanation (HTML), withdrawn_at}` | `{}` when not withdrawn |
| body | `details.body` (HTML) or `details.parts [{title, slug, body}]` | HTML is clean govspeak: flat elements inside a `govspeak` div, wrapper divs for call-outs, addresses and details; no scripts or page furniture. Headings carry ids. `details.headers` (a heading tree) exists only for some schemas, so headings are read from the body |
| headings | `h2`..`h6` in the body | manual sections keep ids; parts get an `h1` per part from the helper |
| related links | `links.<type>` | one array per link type; `ordered_related_items` (mainstream), `document_collections`, `taxons`, `mainstream_browse_pages`, `parent`, `manual`; `details.external_related_links` for links off GOV.UK |
| collections | `links.document_collections` | |
| step-by-step membership | `links.part_of_step_navs` | each item carries the whole step-by-step in its own `details`, which is not read |
| attachments | `details.attachments [{title, url, attachment_type, filename, file_size, number_of_pages, ...}]` | publication pages also have `details.documents`, the rendered attachment HTML, which is not needed; `links.children` repeats HTML attachments and is left out |
| applies to | `details.national_applicability` | Whitehall pages only |
| manual | `links.manual[0].title` | HMRC manual sections have no `links.manual`, only `details.manual.base_path`, so `partOf` is that path |

Awkward cases, each handled or recorded:

- **Guide parts**: a part path (`/limited-company-formation/register-your-company`)
  is answered with a 303 to the guide's item; the request follows it on the
  origin, and `getPage` names the part from the requested path.
- **Redirect items**: an old path can answer 200 with `schema_name:
  "redirect"` and a `redirects` list; reported as `moved` with the
  destination, not followed.
- **Not served**: pages the API has no item for (site search, finders,
  transactional services, some unmigrated pages) answer 404 with an HTML
  body; reported as `not-found`. Nothing falls back to the page HTML: a
  fallback would cost more bytes than the budget leaves, and these pages are
  not guidance. Content that was removed answers 410, reported as
  `fetch-failed` with that status.
- **Dates**: change notes are UTC timestamps cut to their date, so a change
  published just after midnight in UK summer time shows the day before.
- **Line breaks** (`<br>`) inside a paragraph or cell, mostly addresses, are
  read as `, `.

## Hard limits and load (R5, R6, R8)

- Requests go only to `location.origin + "/api/content" + path` through
  `_lib/sameorigin.js` (its JSON mode): GET, `credentials: "omit"`, a plain
  site-relative path only, an off-origin redirect is refused, and 429 or 403
  stops with `rate-limited`. Each tool call makes at most one request;
  nothing is retried or crawled.
- HTML in the JSON is parsed with `DOMParser`, an inert document: images do
  not load and handlers do not run (asserted in the fixtures). It is never
  parsed by regular expression.

## Size

1.0.0 read page HTML: 11,782 bytes as one file, over the 9,000-byte budget,
so it shipped as a core (8,697) and modules `sections` (4,943) and `related`
(1,977), 15,617 bytes in all. 2.0.0 reads the Content API and is one file of
8,965 bytes (2026-12-11), about 2,600 tokens to type once per tab. It fits
the budget with 35 bytes to spare: to get there the help text was cut to
three lines, `schema` was dropped from `getPage`, attachment sizes and page
counts were dropped from `listRelated`, HMRC manual change notes are not
read, and redirect items are reported rather than followed. The shared libs
(`guard.js`, `sameorigin.js`) are 2,942 bytes of it.

## Measured against no helper (2026-12-11)

Task, on three pages (a small HMRC guide, VAT Notice 700, a manual section):
what is it and when was it updated, its sections, the text of one named
section (here "How to pay", "VAT invoices" and "Status of this handbook"),
its related links. Run in Playwright on the live site, one evaluate or
navigation per model round trip, counting setup and every result part; no
interactive agent browser tool was used. The by-hand and 1.0.0 figures are
from the earlier measurement of the same task, recorded in this README for
1.0.0; 1.0.0 could not be re-run because its files were replaced in the
working tree before they were ever committed.

| | By hand | Helper 1.0.0 (page HTML) | Helper 2.0.0 (Content API) |
|---|---|---|---|
| Round trips to the model | 30 to a complete answer (first tries were 15, incomplete) | 32: 6 setup (shell, navigate, 3 installs, `help()`), then 5, 17, 4 | 29: 3 setup (shell, which now prints the reference; navigate; 1 install), then 5, 17, 4 |
| Requests to the site | 3 navigations | 1 navigation + 2 GETs | 1 navigation + 3 API GETs (the tab's item too) |
| Characters of code typed | 3,676 (about 1,050 tokens) | 21,128 (about 6,000 tokens; 18,527 of it the install) | 11,967 (about 3,400 tokens; 9,894 of it the install) |
| Was the answer complete? | First tries: no on every page | Yes, every page, first time | Yes, every page, first time |

Reading: 2.0.0 clears the "fewer round trips" bar on this task, narrowly (29
against 30), and is complete first time. Per page after setup it matches
1.0.0 (5, 17, 4 against 6, 16, 8 by hand); the gain is in setup (3 round
trips instead of 6) and in typing (about 2,500 fewer tokens of install). It
still costs about 2,350 more tokens to type than doing the task by hand.
On one page by hand is cheaper (8 round trips against 6 on the small
guide); from two pages of that kind the helper is ahead on round trips (12
against 14 for the small guide and the manual section). A page dominated by
one long section gains nothing: VAT Notice 700 costs 17 against 16, because
its section is 12 parts whichever way it is read.

## Terms record (R9)

- **Date:** 2026-12-11
- **Decision:** helper may be built, read-only, for in-session use at human
  scale, through the Content API.
- **Site terms:** <https://www.gov.uk/help/terms-conditions> (last updated 3
  September 2024) and <https://www.gov.uk/robots.txt>, read for 1.0.0 on
  2026-12-11. "You agree to use GOV.UK only for lawful purposes ... in a way
  that does not infringe the rights of, or restrict or inhibit the use and
  enjoyment of, this site by anyone else." Most content is Crown copyright
  under the Open Government Licence. robots.txt disallows only print views
  and site search for general agents and names no AI or agent restriction.
- **Content API:** documentation at
  <https://content-api.publishing.service.gov.uk/> (pages "GOV.UK Content
  API", "Get started", "How the GOV.UK Content API works" and "API
  reference", read 2026-12-11). "The GOV.UK Content API is public, and anyone
  can use it. You do not need to seek permission or sign any agreements to
  use this API." "You do not need to authenticate or include any custom HTTP
  headers." Base URL `https://www.gov.uk/api/content/` (the same origin as
  the site). Rate limit: "There is a maximum limit of 10 requests per second
  per client. If you exceed this your request won't be processed until the
  limit is no longer exceeded and you may see timeout errors." Content is
  available under the Open Government Licence v3.0 except where otherwise
  stated.
- **Judgement:** the API is documented for outside use, needs no key or
  sign-in and is on the site's own origin, so it meets the selector rule in
  `references/building.md`. The helper makes at most one request per tool
  call, and an agent makes one call per model round trip, so it stays far
  under 10 a second; it reads only what a person at the page asks about, and
  never crawls. Reused text should carry the OGL
  attribution.

## Testing

- Unit (`npm test`, `tests/govuk.test.mjs`, `node:vm`): inert on other hosts,
  install and `__meta` against the manifest (including its `help`), the size
  budget, no printable escapes or literal dashes, the documentation URL in
  src, paths that could name another origin refused with no request, host
  re-checked at call time, one GET to `/api/content/<path>` with
  `credentials: "omit"` shared by later calls (the tab's path by default),
  429/403/404/410/500 and a non-JSON body mapped with no retry, a redirect
  item reported as `moved`, and paging with `more()`. The JSON mode of
  `_lib/sameorigin.js` is unit-tested in `tests/sameorigin.test.mjs`.
- Fixtures (`npm run test:fixture`, `tests/browser/www.gov.uk.fixture.mjs`):
  the dist in headless Chromium against synthetic Content API responses from
  `tests/browser/govuk-pages.mjs` (invented organisations and text, no real
  response copied): a detailed guide, a manual section, a withdrawn
  publication, a guide with parts read from a part path, an HMRC manual and
  section, and a redirect item. Every tool, every key form, paging and
  `more()`, line cutting, dash normalisation, the 950 character cap on
  every call, related links by type with the left-out types, an image and
  handler in the body that never load or run, one request per page with no
  cookie sent, 404/429/403 and a non-JSON answer, and the install snippet
  under GOV.UK's CSP through the DevTools protocol. Playwright's routing did
  not follow a fulfilled 303 for a fetch, so the fixture answers a part path
  with the guide's item directly; the contract test covers the real 303.
- Contract (`npm run test:contract`, `contract.test.mjs`): live, one page
  load on www.gov.uk and five Content API requests by the helper (the tab's
  item, VAT Notice 700, a manual section, a guide part answered by a 303,
  a withdrawn publication), sequential, default user agent, and one load of
  example.com for inertness. Shapes and loose invariants only.
