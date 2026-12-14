# find-and-update.company-information.service.gov.uk helper

Reads the **Companies House register** (the public "Find and update company
information" service) from one tab: company overview, officers, persons with
significant control, an officer's appointments, filing history, the latest
accounts, officer search, and a small company network. Installs at
`window.__agentHelpers["find-and-update.company-information.service.gov.uk"]`.

The first helper that reads pages other than the one in the tab. It is
**injected once** and never navigates: it reads other pages of the same site
with same-origin GET requests (`_lib/sameorigin.js`) and parses them with
`DOMParser`. The page already open in the tab is read in place, not fetched.

| | |
|---|---|
| Version | 1.1.1 |
| matches | `find-and-update.company-information.service.gov.uk` (exact) |
| pathPrefix | none: company, officer and search pages all count |
| requiresAuth | false |
| Core | `more`, plus the guard, same-origin reader, shared parsing and paging |
| Module `company` | `getCompany`, `listFilings`, `latestAccounts` |
| Module `people` | `listOfficers`, `listControllers`, `getOfficerAppointments`, `findOfficerRecords` |
| Module `network` | `mapNetwork` |
| Writes | none (read-only) |
| maxDistBytes | 9000 per file (core and each module) |

Install the core, then the modules the task needs (see the top-level README,
"Modules"). `agent-fetch.sh` prints the terse reference of the core and of
each module it fetched (the `HELP_BEGIN` blocks); `__meta.help()` returns
the same text in the page and grows with each module. Every tool is
async, returns plain JSON and resolves to `{ ok: false, reason, error? }`
instead of throwing. Reasons: `wrong-host`, `no-company`, `bad-input`,
`not-found`, `rate-limited`, `budget-exhausted`, `fetch-failed`,
`parse-error`. The company number `n` is optional everywhere and defaults to
the company in the tab's path; short all-digit numbers are zero-padded.

| Tool | Returns (rows are `|`-separated strings in `lines`) |
|---|---|
| `getCompany(n)` | `{ name, number, status, type, incorporated, dissolved, address, sic, accounts: { lastMadeUpTo, nextMadeUpTo, nextDue }, confirmation: { last, next, nextDue } }` |
| `listOfficers(n, { activeOnly, maxPages: 5 })` | `counts`; `name|officerId|role|A/R|appointed|resigned|dob` |
| `listControllers(n)` | `counts`, `exempt?`; `name|kind|A/C|notified|ceased|regNo|natures` (kind `person`, `company` or `other`; natures shortened, e.g. `shares 75%+, votes 75%+, appoint dirs`) |
| `getOfficerAppointments(officerId, { activeOnly, maxPages: 5 })` | `name`, `dob`, `total`; `company|number|status|role|appointed|resigned` |
| `listFilings(n, { category, limit: 10, maxPages: 5 })` | `date|type|description|doc`; category is one of `accounts confirmation-statement officers capital mortgage incorporation address resolution psc` |
| `latestAccounts(n)` | `lastMadeUpTo`, `nextMadeUpTo`, `nextDue`, `filing: { filed, type, madeUpTo, description, doc }` |
| `findOfficerRecords(name, { dob: "YYYY-MM" })` | `officerId|name|dob|appointments|address`, one search page |
| `mapNetwork(n, { maxPages: 25, depth: 1, resigned })` | `pagesFetched`, `companies`, `people`, `possibleSamePerson`, `notFollowed`, `truncated`, `reason?`; lines `C|number|name|status`, `P|officerId|name|dob`, `K|controller|company|natures`, `O|officerId|number|role|appointed|resigned`, `S|officerIds|name|dob`, `N|reason|what|id` |
| `more(part)` | the next part of the last paged result: `{ ok, lines, part, parts }` |

Dates are ISO (`2026-03-31`, or `1970-03` for a birth month). En and em
dashes in the site's text are normalised to hyphens.

**mapNetwork.** Starting from company `n`: reads its controllers and follows
UK corporate controllers upward by registration number, with a loop guard
(each company once); reads the current officers of every company in that
chain; reads the appointments of each human officer once (deduplicated by
officer id; first appointments page only); at `depth: 2` also reads the
current officers of the companies those appointments reach. Ended
appointments and ceased controllers are left out unless `resigned: true`.
Two officer ids with the same normalised name and birth month are reported
as an `S` line, a possible same person, never merged. Anything not read is an
`N` line (`budget-exhausted`, `more`, `rate-limited`, `fetch-failed`, ...).
Foreign corporate controllers are edges but are never followed.

**Paging.** A result whose JSON would exceed 950 characters keeps its
summary fields and the first part of `lines`, with `part: 1, parts: N`; call
`more(2)` ... `more(N)` for the rest. The parts are held in the core's
closure until the next tool call (other than `more`) replaces them, whichever
module it comes from. Long single fields (names, addresses, SIC lines) are
capped so that no return exceeds 950 characters. Tests enforce that for
every return.

## Hard limits and load (R5, R6, R8)

- Requests go only to `location.origin + path`, where the path must start
  with exactly one `/` and contain no backslash or control character. A
  redirect that ends on another origin is rejected. Requests use
  `credentials: "omit"`, so no session is sent.
- Every tool call has its own page budget (default 5 pages per listing, 25 for
  `mapNetwork`, ceiling 60), requests are strictly sequential with about
  400 ms between them, and a 429 or 403 stops the call at once with
  `reason: "rate-limited"` and whatever was gathered so far. The helper never
  crawls beyond what one call asks for and never runs in the background.
- Only public HTML pages a person would open are read. No API, no private
  endpoints, no document downloads (filing rows give the document path; the
  agent or the user opens it).

## Selector strategy

Checked against the live service on 2026-12-11. The service uses the GOV.UK
Design System and its own long-standing ids, in this order of preference:

1. **Stable element ids** the service renders for its own tests and styles:
   `#company-number`, `#company-status`, `#company-type`,
   `#company-creation-date`, `#roa-address`, `#sic0..n`, `#company-appointments`,
   `#company-pscs`, `#officer-name`, `#personal-appointments`, `#fhTable`,
   `#results`, and the per-row prefixes `officer-*-N`, `psc-*-N`,
   `psc-noc-N-<slug>`.
2. **`dt`/`dd` labels** inside `.appointments-list > div` rows ("Role",
   "Appointed on", "Date of birth", "Notified on", "Registration number" ...),
   read by label rather than by per-field id, because the ids differ between
   page types and the labels do not.
3. **GOV.UK pagination**: `a[rel=next]`.

Nature-of-control is read from the `psc-noc-*` slug where present and from
the visible text otherwise (some entries carry an empty slug).

The officers and filing-history filters on the site are kept in browser-side
state, not in the URL, so `activeOnly` and `category` filter after reading.
Current officers are listed before resigned ones, so `activeOnly` stops at
the first resigned row, and `mapNetwork` reads officers only up to the first
resigned one and follows the next page only while a whole page is current.
Checked on the live register on 2026-12-11 (5 page loads): 00000006 ("52
officers / 49 resignations") lists its 3 current officers first, then 32
resigned on page 1 and 17 resigned on page 2; 00445790 ("75 officers / 63
resignations") lists its 12 current officers first, then 23 resigned on page
1, and pages 2 and 3 (35 and 5 rows) are all resigned. A fixture test pins
the dependency: if the register ever interleaved them, current officers
listed after a resigned one would be missed.

Version 1.1.1 changes no behaviour: the shared `_lib/sameorigin.js` gained an
optional JSON mode (used by the GOV.UK helper), which changes the core's
bytes.

## Size

As one file the dist was 13826 bytes, over the `maxDistBytes` budget of
9000. It is now split, with the budget unchanged and applied to each file:
core 8868 bytes, `company` 3423, `people` 3386, `network` 3642 (2026-12-11; the core was 8818 before 1.1.1).
The core keeps the guard, the same-origin reader, shared parsing helpers and
paging, and exposes them to the modules through `__core` (listed in
`src/index.js`). `mapNetwork` reads the start company's name and status
itself, so the `network` module does not need the `company` module.

## R9 record

- **Date:** 2026-12-11
- **Decision:** helper may ship, read-only, for in-session use at human
  scale.
- **Terms consulted:** the service links no terms page, and
  <https://find-and-update.company-information.service.gov.uk/robots.txt>
  returns 404. The GOV.UK guidance
  <https://www.gov.uk/guidance/search-the-companies-house-register> says the
  register is free to search and that an API exists, and warns that the
  databases "are not intended to be a source for bulk downloads" and that
  users generating unusually high numbers of accesses, "whether generated
  manually or in an automated fashion", may be denied access. The data is
  Crown copyright, available under the Open Government Licence v3.0.
- **Judgement:** an agent working alongside a person, reading the pages that
  person would read, is permitted use. Bulk or repeated extraction belongs on
  the official Companies House API, not here. The helper enforces this: a page
  budget per call, sequential requests with a pause, a stop on rate limiting,
  no crawling, and no session cookies on its requests. Reuse of the data
  should acknowledge Companies House under the OGL.

## Testing

- Unit tests (`npm test`): `tests/sameorigin.test.mjs` runs the lib in
  `node:vm` with a stub network (path validation, budget, pause, credentials
  `omit`, status mapping, off-origin redirects, network errors);
  `tests/companies-house.test.mjs` runs the core and modules in `node:vm`
  (every file inert on other hosts, install and `__meta` against the
  manifest, tools present only once their module loads, `no-core`,
  `core-version`, re-loading a module, `__register` refusals, read-only,
  each file's size against `maxDistBytes`, no printable escapes, structured
  failures with no request, host re-checked at call time, paging and
  `more()` within the cap);
  `tests/build.test.mjs` covers the lint allowlist and `maxDistBytes`.
- Fixture tests (`npm run test:fixture`,
  `tests/browser/find-and-update.company-information.service.gov.uk.fixture.mjs`)
  run the dist in headless Chromium against **synthetic** pages generated by
  `tests/browser/ch-pages.mjs` (invented companies `TT000001` to `TT000009`
  and invented people; no real page is copied), served through request
  routing with everything else aborted. They cover every tool, pagination, a
  three-company controller chain with a loop, a foreign controller, the
  same-person flag, budget exhaustion with `notFollowed`, a 429 stop, the
  output cap, and that no request leaves the origin or carries a cookie.
- The contract test (`npm run test:contract`, `contract.test.mjs`) runs
  against the **live** service, sequentially, with the browser's default user
  agent: one tab on Tesco Stores Limited (00519500), plus Tesco PLC
  (00445790) and 00000006 (two officers pages), one `mapNetwork` call with
  `maxPages: 8`, an officer search on a corporate name only, and inertness on
  `https://example.com/`. Two page loads and at most 21 helper requests per
  run, asserted. Shapes and loose invariants only.
