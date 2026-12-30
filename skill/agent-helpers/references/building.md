# Building a helper

Work in a checkout of the registry repository. Read its `README.md` and one
existing helper end to end before writing anything; the three shipped helpers
are one example of each pattern below. For results, paging and size limits
follow the Companies House helper; the Wikipedia helper predates those rules
(its core is over the size limit and its section reads are not paged).

Contents: 1 the bar, 2 terms check, 3 choosing a pattern, 4 explore by hand,
5 layout, 6 the helper contract, 7 selectors, 8 limits the build enforces,
9 results and paging, 10 modules, 11 tests, 12 measuring, 13 lessons learned,
14 finishing.

## 1. The bar

A helper has to make an agent more efficient than it would be improvising
navigate-and-scrape snippets, and it has to stay readable. Efficiency is
counted in model round trips and in tokens the agent must type, not in bytes
on disk. Readable matters because the agent, and the person watching the tool
call, are the last reviewers of what runs in the browser: no renamed
identifiers, no encoded or compressed payloads, no minifier dependencies.

## 2. Terms check (do this before any code)

1. Fetch and read the site's terms of use and its `robots.txt`, today. Do not
   rely on memory; terms change and many sites added AI clauses recently.
2. Judge them against what the helper does: reading pages for a person who is
   at the browser, at human scale. Volume limits are compatible with that if
   the helper enforces a budget. A ban on automated or AI use is not.
3. If the terms prohibit it, stop. Tell the user which clause, and suggest an
   alternative target (a site they own, or one that licenses its content
   openly). Example: BBC News was refused because its `robots.txt` rules out
   agentic AI and automated extraction outright.
4. If it is allowed, write the record into the helper's `README.md`: date,
   the URLs consulted, the clause, and the judgement in two or three
   sentences. This record is a merge requirement.

Sites the user or their client owns are the intended target and need only a
one-line record.

## 3. Choosing a pattern

| Pattern | Use when | Cost shape | Example |
|---|---|---|---|
| Page's own API | The site already exposes a documented JavaScript API in the page | Thin wrapper; nothing to scrape | `cgamanagement.co.uk` wraps `window.ideas` |
| Inject once, read same-origin | The task spans several server-rendered pages of one site, and the pages are public | Install once per tab; the helper requests and parses other pages itself; one call can replace many navigations | Companies House |
| Read the current page, restore after navigation | The value is structured reads of the page the user is on | Install once per tab, then a small restore snippet per navigation | Wikipedia |

The patterns combine: the GOV.UK helper reads the tab by default and another
page by path through the same-origin lib. While exploring, check the site's
Content-Security-Policy header. Without `unsafe-eval`, the install and restore
snippets may be blocked in some agent browsers, which favours reading by path
over navigating and restoring.

A fourth kind is the **generic helper**, for a job that is the same on every
website (marking part of a page for the person, for example). Build one only
when the code needs no knowledge of any site: no site's selectors, no site's
paths, nothing that differs from page to page. Its rules:

- Its id is `_` and a lower-case name (`_assist`), used as the directory name,
  `domain` and install key. `_lib` is taken.
- `meta.json` has `"anyHost": true` and `"matches": []`, and no `pathPrefix`.
- The core and every module declare `var ANY_HOST = true;` and
  `var MATCHES = [];`. The core has no host check; a module passes
  `[location.hostname]` to `__module` in place of `MATCHES`.
- No network at all: it may not inline `_lib/sameorigin.js`. The other lints
  apply as usual. It may declare `write.*` tools.
- It meets every kind of page, so it must not depend on the site's styles, must
  work under a strict Content-Security-Policy, and must put back whatever it
  touched when it is torn down.
- It has no terms check and no live contract test, since it belongs to no
  site. Its fixture pages stand in: include a hostile one.

A site helper can also run on a **local copy** of its site, for a site the user
develops: set `"local": true` in `meta.json`, for no other kind of site. Then:

- The core and every module name `_lib/local.js` in their marker (about 230
  bytes each). It declares `__local()`: true on `localhost`, `*.localhost`, an
  IPv4 address and `[::1]`.
- The core passes its host check when `__local() || __guard.hostOk(...)`, at
  install and at each call, so the path prefix does not apply locally. A module
  calls `__module(DOMAIN, __local() ? [location.hostname] : MATCHES,
  __local() ? null : PATH_PREFIX, VERSION)`.
- The helper installs on any local page, so its tools must recognise a page
  that is not the site and say so with a reason.

If you own the site, the best answer is usually not a helper at all: ship the
API in the page (as the Ideas Canvas does) so nothing needs injecting. A
registry helper earns its keep on sites you do not control.

For the same-origin pattern, requests go through `_lib/sameorigin.js` only. It
sends no cookies (`credentials: "omit"`), refuses any path that is not a plain
site-relative path, rejects a response that left the origin, spaces requests
apart and enforces a per-call page budget. Give every multi-page tool a
`maxPages` option with a modest default and a hard ceiling, and stop on 429 or
403 with `reason: "rate-limited"`.

## 4. Explore by hand first

Before writing `src`, do the target task in a real browser tab with ad hoc
JavaScript, the way an agent without a helper would. This is not optional
busywork. It gives you:

- the baseline to beat (count round trips, page loads and what you missed);
- the real markup: which ids and attributes exist, how lists paginate;
- the awkward pages. On Companies House a "withdrawn statement" block inside
  the controllers list had no name element and crashed the first version on a
  real company, though tests on a large public company passed;
- the shape of answer that is actually useful.

Try at least three different records, including a small messy one and a large
one. Tidy examples hide the cases that break parsers.

## 5. Layout

```
helpers/<domain>/
  meta.json            domain, version, matches, summary, reads, writes,
                       modules, requiresAuth, maxDistBytes, optional pathPrefix
                       and local
  src/index.js         the core (authored)
  src/tools/<name>.js  one file per module (authored)
  dist/                generated by the build; never edit
  contract.test.mjs    live test
  README.md            what it does, selector notes, the terms record
```

`matches` is a list of exact hostnames, no wildcards. The directory name and
`domain` are the install key, which can differ from the tab's hostname.
`node tools/build.mjs` inlines the `_lib` files a source file names at its
marker, strips comments, runs the checks in section 8 and writes `dist` and
`manifest.json`. Never hand-edit either.

## 6. The helper contract

Each injected file is one IIFE expression: no imports, no module syntax, no
top-level await. It must:

1. Check `location.hostname` (and `pathPrefix` if declared) before doing
   anything (a generic helper has nothing to check, and one marked `local` also accepts a local address, section 3), and return `{ ok: false, reason: "wrong-host" }` otherwise. A
   helper evaluated on the wrong site must be inert. Tools re-check at call
   time, because the tab may have moved.
2. Install through `__guard.install`, which refuses an API whose tools do not
   match `__meta.reads` and `__meta.writes` exactly.
3. Expose `__meta` with `domain`, `version`, `reads`, `writes` and `help()`.
   `help()` is the agent's only documentation in the session: one terse line
   per tool with its arguments and the column order of its rows. It counts
   against the size limit, so write it tightly.
4. Make every tool async, never throw, and return plain JSON. Failures are
   `{ ok: false, reason }` with a small fixed vocabulary of reasons.
5. Keep reads on the API root. Anything that changes remote state goes under
   `api.write.*` and is listed in `writes`; the agent asks the user before
   calling those. Prefer shipping read-only first.
6. Be safe to evaluate twice: a second install replaces the first cleanly.
7. Never contact another origin and never touch credentials, cookies or
   storage. The build fails on the identifiers involved, even in comments
   and plain-English prose (the word for a network request, cookie and
   storage names, and similar; `tools/lib.mjs` has the list).

## 7. Selectors, in order of preference

Comment every selector in `src` with the hook chosen and why (comments are
stripped from `dist`, so they cost nothing to inject).

1. A public, documented interface the site offers: its own JavaScript API in
   the page, or a public documented HTTP API on the same origin (GOV.UK's
   Content API, MediaWiki's REST and action APIs). Use these whenever they
   exist. They are what the site intends programs to read, they return
   structured data, and they need far less code than parsing pages, which
   matters when every byte is typed.
2. Roles and accessible names.
3. The site's own stable ids and data attributes (GOV.UK services and
   MediaWiki both have long-standing ones).
4. Framework internals such as React props. Powerful for reading, brittle.
5. Text and DOM shape. Last resort. Never class names from an obfuscated build.

Read fields by their visible label inside a row when ids differ between page
types. Skip rows that lack the element you key on instead of assuming every
row has it.

Public documented APIs are in; private or reverse-engineered endpoints are
out (decided by the owner, 2026-12-11). The test is whether the site documents
the interface for outside use, not whether a person could click it. The usual
limits still apply to an API: it goes through `_lib/sameorigin.js` (same
origin, no cookies, page budget, stop on rate limiting; pass its third
argument to get parsed JSON instead of an HTML document), it must not need a
key or sign-in, its own terms and etiquette go in the terms record, and its
documentation URL goes in a comment beside the call. An API on a different
origin, or one that needs a key, is outside the current rules; raise it with
the user instead of working around it.

## 8. Limits the build enforces

- **Size per injected file** (`maxDistBytes` in `meta.json`, core and each
  module separately). An agent types every byte, at about one token per 3.5
  bytes. New helpers use 9,000 per file unless the user agrees otherwise. The
  number is a reviewed decision: if a file does not fit, split it or cut it,
  and if that fails, report the sizes to the user. Do not raise the limit
  yourself. Budget before you write: guard plus sameorigin take about 2,900
  bytes, and register (needed only with modules) about 1,500 more. When a
  file is over, cut in this order: help text down to one terse line per
  tool, then optional output fields, then rarely used options. Do not cut
  the checks that keep a tool from failing on odd pages.
- **No backtick and no `${`** in `dist`, because the agent wraps the file in a
  `String.raw` template to hash-check its typed copy.
- **No escape for a printable character** (`\u2013`, `\xe9`, `\u{1F600}`).
  Such escapes are decoded to the literal character somewhere between the
  agent and the page, which changes the bytes and fails the hash check.
  Control-character escapes survive. Build other characters from codes:
  `String.fromCharCode(8211)`. The same decoding can happen to any file you
  write, tests included, so search your new files for literal typographic
  dashes before finishing.
- **Network and credential lint.** Network identifiers are allowed only inside
  `_lib/sameorigin.js`.
- **Single IIFE shape**, and `meta.json` agreeing with what the built file
  declares.

## 9. Results and paging

The browser JavaScript tool truncates a returned string at about 1,000
characters, so anything longer is silently lost. Therefore:

- `JSON.stringify` of any single return must be at most 950 characters. Test
  this.
- Return lists as `lines`: one pipe-separated string per row, columns
  documented in `help()`. Rows are far more compact than objects.
- When a result would be longer, keep the full result in the helper's closure,
  return part 1 with `part` and `parts`, and serve the rest through `more(n)`.
- Cap long single fields (names, addresses, descriptions).
- Use ISO dates. Normalise typographic dashes in page text to hyphens.
- Say when a result is incomplete: `truncated` with the reason, and for
  composite tools a `notFollowed` list of what the budget prevented.

## 10. Modules

Split a helper into a core and modules when it has more tools than one task
needs. The core carries the guard, any libs, shared parsing, paging and
registration; a module carries tools. Modules are evaluated separately, so
they cannot see the core's variables: the core passes what they need through
one small `__core` object, and a module registers with `__register`. A module
checks the host itself, and refuses with `no-core` or `core-version` when the
core is missing or from another version.

Group tools by the question they answer, not by page type, so a task usually
needs one module. Keep the core small: on Companies House the shared core is
most of the bytes, which limits what modules alone can save. The larger saving
is the session cache (install once per tab, restore after navigation).

The size limit can force a split even when one task needs every tool, and a
split adds overhead (the GOV.UK helper went from 11.8 KB as one file to 15.6 KB
as three, before it was rebuilt on the site's API as one 9 KB file). When that happens, say so in your report with both numbers; it is a
trade-off for the user, not something to hide inside the build.

## 11. Tests

- **Unit** (`node --test`, no browser): wrong-host inertness, `__meta` against
  the manifest, lint and size failures, path validation, result-size logic.
- **Offline browser fixtures** (`tests/browser/`): run the built `dist` in
  the Playwright browser against small synthetic pages, with every request
  answered from a fixture or aborted. Write the pages yourself to reproduce
  the markup, including the awkward cases found in section 4. Do not commit
  copies of real pages or real people's names.
- **Live contract test** (`contract.test.mjs`, site helpers only): shapes and loose invariants on
  long-lived public records, injecting `dist` as text exactly as an agent
  does. Keep it to a few dozen page loads, sequential, default user agent, no
  personal data in requests. Do not run write tools against live sites.

Where things go: unit tests in `tests/<name>.test.mjs`; fixture tests in
`tests/browser/<domain>.fixture.mjs` with a page generator beside them;
`tests/browser/_browser.mjs` provides `openOffline` and `installAll`. The
source marker in each `src` file names the `_lib` files to inline (a core
needs `guard.js` and, with modules, `register.js`; a module needs
`module.js`; `fields.js` is for modules that read or set form fields on any
page). The unit-test fake context has no `location.origin` or
`location.search`; add them when testing a same-origin helper.

Run `npm run build`, `npm run verify`, `npm test`, `npm run test:fixture` and
`npm run test:contract`. Report what you ran and what you did not.

## 12. Measuring against no helper

Repeat the section 4 task with the helper, through a real agent browser tool
if one is available, and compare:

| | Without helper | With helper |
|---|---|---|
| Round trips to the model | | |
| Pages loaded on the site | | |
| Tokens of code typed | | |
| Was the answer complete? | | |

Count everything, setup included: the shell commands, each install, and every
result part. Use the task the user actually described, over as many pages as
they would realistically touch in a sitting, and say at what session length
the helper breaks even. Your by-hand numbers are optimistic once you know the
markup, so also report what went wrong on first attempts. If the helper does
not clear the bar, say so plainly and let the user decide whether it ships;
the first GOV.UK helper was recorded that way (32 round trips against 30 on a
three-page task). Rebuilt on the site's public Content API it became one file
with a single install and came in at 29. Before replacing a helper, keep a
copy of its old `dist` so the comparison can be re-run.

Reference point: mapping a company network on Companies House took about 12
round trips and was incomplete by hand, and 5 round trips and complete with
the helper. After a navigation, restoring costs about 230 tokens against about
4,000 to type the files again.

## 13. Lessons learned

- A helper that must be retyped after every navigation loses to improvising.
  Either avoid navigating (same-origin pattern) or rely on restore.
- The live test site you pick will be tidier than the user's real case. The
  first real company crashed a helper that passed its live tests.
- One real-world entity can have several records (a director with two officer
  ids). Composite tools should flag likely duplicates, not silently merge or
  miss them.
- The typed copy is not the verified file until the in-page hash says so.
  Anything in `dist` that a relay might rewrite will fail that check.
- Shared libraries inflate every helper. Inline only the lib files a source
  file actually uses.
- Prefer the site's public API over parsing its pages. The GOV.UK helper
  halved its install size and lost its modules when it moved to the API.
- Playwright's request routing does not follow a fulfilled 303 for a
  same-origin request, so test redirects live, not only in fixtures.
- A size limit set too tight is still a decision for the user. An agent that
  quietly raises a limit it was given has removed a control.

## 14. Finishing

- Update the root `README.md` helper list and the helper's own `README.md`.
- Bump `version` in `meta.json` whenever `dist` changes for users.
- Leave the work uncommitted unless the user asked for a commit, and never
  advance `pin.env`; a new helper becomes usable when the user moves the pin
  to a commit that contains it.
