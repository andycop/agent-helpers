# agent-helpers

A pinned, verified registry of JavaScript helpers for browser agents, most for
one site each, some for any website. An agent fetches a helper from this repository at a fixed commit,
checks its hash, and evaluates it in the page, so it can drive the site through
named functions that return structured data instead of screenshots and clicks.

Normative spec: the Outline document "Spec: agent-helpers - a pinned, verified
helper registry for browser agents". This repo is a proof of concept with five
helpers:

| Helper | Site | Reads | Writes |
|---|---|---|---|
| [`cgamanagement.co.uk`](helpers/cgamanagement.co.uk/README.md) | Ideas Canvas, `/tools/idea-canvas/` (wraps the page's own `window.ideas`) | 5 | 3 |
| [`en.wikipedia.org`](helpers/en.wikipedia.org/README.md) | English Wikipedia articles, `/wiki/` (reads the DOM and `mw.config`) | 8 (4 in the core, modules `infobox`, `links`, `refs-langs`) | none (read-only) |
| [`find-and-update.company-information.service.gov.uk`](helpers/find-and-update.company-information.service.gov.uk/README.md) | Companies House register, any page (injected once, reads other pages same-origin) | 9 (`more` in the core, modules `company`, `people`, `network`) | none (read-only) |
| [`www.gov.uk`](helpers/www.gov.uk/README.md) | GOV.UK content pages, through GOV.UK's public Content API on the same origin (the tab's page, or another by path) | 6 (one file) | none (read-only) |
| [`_assist`](helpers/_assist/README.md) | Any website (generic): numbered comment bubbles beside parts of the page, for the person to read; reads forms, proposes values for fields and fills them, never submits | 9 (5 in the core, modules `forms`, `fill`) | 2 (`write.fill`, `write.applyProposal`, in `fill`) |

Two ways a helper can work across pages:

- **Navigate and re-inject** (`cgamanagement.co.uk`, `en.wikipedia.org`): the
  helper reads the page in the tab only; the agent navigates and evaluates the
  verified copy again on each new page.
- **Inject once, read same-origin** (Companies House, `www.gov.uk`): the
  helper is injected once and never navigates. It reads other pages of the
  same site, or the site's public documented JSON API on the same origin
  (`www.gov.uk` reads GOV.UK's Content API, `/api/content/<path>`), with GET
  requests through `_lib/sameorigin.js` (credentials omitted, off-origin
  redirects refused, a page budget per call, about 400 ms between requests,
  stop on 429/403) and parses pages, and HTML inside JSON, with `DOMParser`.
  One tool call can replace several navigations, and the user's tab stays
  where it is.

**Site helpers and generic helpers.** A site helper is named by its hostname
and works there only. A generic helper works on any website: its id starts
with an underscore (never valid in a hostname, so an id and a site cannot
collide), its `meta.json` has `"anyHost": true` and `"matches": []`, and it
is fetched by that id when the task calls for it. It holds no knowledge of any
site and makes no network request. Generic helpers are on offer everywhere:
every lookup by hostname also lists them, whether or not the site has a
helper, and fetches none of them.

**Output-size cap.** Tool results go straight into the agent's context, and
browser tools cut long results, so a helper keeps each result's JSON small.
Longer results are paged: the first part carries `part: 1, parts: N`, and
`more(n)` returns the rest from the helper's closure. The Companies House
helper caps every return at 950 characters of JSON (single fields are capped
too) and its unit, fixture and contract tests assert that for every call.
Two helpers do not page: Wikipedia, which predates the rule, and the Ideas
Canvas, which passes on what the app's own tools return. When a result comes
back cut, the agent asks for less in the page.

**Modules.** Every byte an agent types into the browser costs tokens (about
one per 3.5 bytes), so a helper may be split into a core and named modules.
The core holds the guard, shared parsing and the tools nearly every task
needs; each module adds a few tools. The agent fetches the core plus only
the modules it needs, verifies each file's hash, and evaluates the core and
then the modules. See "Modules" below.

**Send once per tab.** Injected globals are lost on navigation. Agent-side
snippets in `skill/agent-helpers/snippets/` let the agent type a verified
file once per tab: `install` hashes the typed copy in the page, evaluates it
and keeps it in sessionStorage; after a navigation `restore` re-hashes each
stored copy against hashes the agent supplies and evaluates them again in
about 700 characters instead of the full source. See "Send once per tab"
below.

## Security rules

- **R1** The visited domain is an index key, never a source: nothing is loaded from the site being automated.
- **R2** The trust anchor is a full 40-character commit SHA in the agent's own config; never a branch or tag.
- **R3** The sha256 of each dist file is checked before evaluation; a mismatch is a hard stop reported to the user.
- **R4** A site helper asserts its own hostname (and path prefix) and is inert anywhere else, except that one marked `local` in `meta.json` also runs on a local address (`localhost`, `*.localhost`, an IPv4 address, `[::1]`), at any path, for work on a local copy of the site. The check is in the helper's own code, and the build tests it. A generic helper runs anywhere, so it carries no site knowledge and no network access, and is listed with `anyHost` in the manifest.
- **R5** Helpers never contact a third party (lint in `tools/build.mjs`; the only network call allowed is the same-origin wrapper `_lib/sameorigin.js`).
- **R6** Helpers never touch credentials, cookies or browser storage (lint in `tools/build.mjs`).
- **R7** Reads sit on the API root, writes under `api.write.*`; the agent asks the user before any write. A write changes the site's data or what the site would be sent. Drawing an overlay the person can close (`_assist` pins) does neither, so it counts as a read; so does a proposal in one (`propose`), because only the person's own click sets the field.
- **R8** Helpers use the semantic UI layer or the site's own published page API, never private endpoints.
- **R9** No helper for a site whose terms prohibit automation; each README records the dated judgement.
- **R10** Any failure means the agent proceeds without a helper, never with a partial one.

## Layout

```
manifest.json                 generated by tools/build.mjs, never hand-edited
schema/                       manifest.schema.json, helper-meta.schema.json
helpers/_lib/                 guard.js (host check, install), dom.js (selectors, waits),
                              sameorigin.js (same-origin GET of a page or JSON, page budget),
                              register.js (core side of modules), module.js (module side),
                              fields.js (a page's forms and fields, shared by the _assist modules),
                              local.js (local address check, only for helpers marked local)
helpers/<domain>/meta.json    authored metadata, including any modules (addition to the spec layout)
helpers/<domain>/src/index.js authored helper, or its core
helpers/<domain>/src/tools/<module>.js  authored module (optional)
helpers/<domain>/dist/index.js generated: _lib inlined, comments stripped; this is what agents fetch
helpers/<domain>/dist/tools/<module>.js generated module
helpers/<domain>/contract.test.mjs  live-site contract test (site helpers only)
helpers/_<id>/                a generic helper: same layout, no contract test (it has no live site)
tools/build.mjs, verify.mjs   build and consistency check (zero dependencies)
tools/lib.mjs                 shared build/verify code (addition)
tools/strip.mjs               comment and whitespace stripper for dist (addition)
tools/agent-fetch.sh          agent loop steps 3 to 6 (addition)
skill/agent-helpers/SKILL.md  draft agent skill for the loop (addition)
skill/agent-helpers/snippets/ install.js, restore.js, clear.js: agent-side templates (addition)
tests/                        unit tests (node --test, no browser)
tests/browser/                offline browser tests against hand-written or generated synthetic HTML (and synthetic API JSON)
```

## Build, verify, test

Node 22. Build and verify have no dependencies; `playwright-core` (pinned to
1.63.0, which matches the Chromium 1243 build) is only for the browser tests.

```
npm ci
npm run build          # inline _lib, lint R5/R6, strip comments, check, write dist + manifest.json
npm run verify         # fail if dist is stale, a hash mismatches, or the manifest is invalid
npm test               # unit tests, no browser (vm-based guard and tool tests, strip, build, verify, agent-fetch)
npm run test:fixture   # offline browser tests: dists against tests/browser/pages, no network
npm run test:contract  # live-site tests in headless Chromium, every helper, one at a time, reads only
```

What the build does to each dist file (the core and every module), in order:

1. Inline the `_lib` files the marker names. The spec's marker
   `/* _lib/guard.js and _lib/dom.js are inlined here by the build */`
   inlines both; `/* _lib/guard.js is inlined here by the build */` inlines
   only the guard. A core always needs `guard.js`, and `register.js` when it
   has modules; a module needs `module.js` and must not inline `guard.js` or
   `register.js`.
2. Lint the authored src and `_lib` text for R5/R6, comments included.
3. Strip comments, indentation and blank lines (`tools/strip.mjs`), then add
   one header line naming the helper, its version and that the file is
   generated.
4. Lint the result again, refuse any backtick or `${` and any escape for a
   printable character (see below), check it is a single IIFE, check its
   size against `maxDistBytes` when `meta.json` sets one, and check
   `meta.json` against what the core and modules really expose.
5. Hash the exact bytes of every dist file into `manifest.json`.

Notes on the build:

- **Size.** An agent passes the dist to the browser as text on every install,
  at roughly one token per 3 to 4 bytes, so the dist carries no comments.
  `tools/strip.mjs` is a small scanner that tracks strings, template literals,
  regex literals and comments. It removes comments and indentation, drops a
  space unless joining the two tokens would change them (`a b`, `+ +`,
  `/ /`, `1 .x`, `< !`), and drops a line break only where automatic
  semicolon insertion cannot depend on it (after `; { , ( [ : = & | ?` or
  before `} ) ] . , ; : ? =`); every other line break is kept. It never
  renames anything and has no dependency. The src keeps its comments; a
  comment-only change to src leaves the dist and its hash unchanged. Sizes on
  2026-12-11: `cgamanagement.co.uk` 27571 bytes as first committed, then 16736
  (16989 since 1.1.0); `en.wikipedia.org` 55424 bytes through the old unstripped build, 32829
  as one stripped file, now a 21408-byte core plus modules of 2196
  (`infobox`), 3880 (`links`) and 4395 (`refs-langs`); Companies House 13826
  as one file, now an 8868-byte core plus modules of 3423 (`company`), 3386
  (`people`) and 3642 (`network`); `www.gov.uk` 11782 as one file reading
  page HTML, then an 8697-byte core plus modules of 4943 (`sections`) and
  1977 (`related`), now one 8965-byte file reading the Content API.
- **Size budget.** `meta.json` may set `maxDistBytes`. It applies to each dist
  file separately (the core and each module): a file over it fails the build
  and verify with the byte count and the excess. Raising a budget is a
  reviewed decision. Companies House and `www.gov.uk` set 9000.
- **No escapes for printable characters.** A `\uXXXX`, `\u{...}` or `\xHH`
  escape for a character at 0x20 or above (other than 0x7f) fails the build,
  naming the file, line and escape. Such escapes hide what a string really
  says from a reader of the dist, and agents relaying the file have been
  seen to decode them. Escapes for control characters are fine; build a
  printable character with `String.fromCharCode` instead.
- **String.raw safety.** Agents wrap the dist in a `String.raw` template
  literal to hash-check their own transcription before evaluating it, so the
  build fails with a clear message if the dist contains a backtick or `${`
  anywhere. Write src with quoted strings and `+`, or
  `String.fromCharCode(96)`. Comments may contain either, they are stripped
  first.
- The lint scans raw text, comments and strings included, so a comment that
  names a banned API fails the build: reword it. It is a tripwire, not a
  proof; review is the real control. One narrow allowlist exists
  (`LINT_ALLOW` in `tools/lib.mjs`): the network identifier is allowed in
  `helpers/_lib/sameorigin.js` only, and in a dist only as many times as the
  inlined wrapper itself uses it, so the same call in a helper's own src
  still fails the build (tested).
- **Generic helpers.** The build requires `anyHost: true`, empty `matches` and
  no `pathPrefix` exactly when the id starts with an underscore (`_lib` is
  reserved), and `var ANY_HOST = true;` in the core and every module; it
  refuses `ANY_HOST` or `anyHost` in a site helper. In place of the check
  that a helper is inert on a foreign host, it installs a generic helper on
  two unrelated hosts. A generic helper that inlines `_lib/sameorigin.js`, in
  its core or a module, fails the build.
- **Local copies.** `"local": true` in a site helper's `meta.json` goes with
  `_lib/local.js` in the marker of its core and every module; the build refuses
  one without the other. It installs such a helper on five local addresses at
  `/`, and checks that every other site helper is inert on them.
- `meta.json` must agree with the helper's own constants and with what the
  built dist really exposes (checked by running it in `node:vm`), or the build
  fails.
- Rebuilding unchanged inputs is byte-identical. `lastVerified` is the date of
  the last build that changed that entry's hash, `generatedAt` the time of the
  last build that changed the manifest; both carry forward otherwise.
  `SOURCE_DATE_EPOCH` pins the clock.
- `lastVerified` changes when the hash of the core or of any module changes.
- An existing `status: "broken"` survives rebuilds. Set or clear it with
  `node tools/build.mjs --mark-broken <domain>` / `--clear-broken <domain>`.

## Modules

A helper with modules declares them in `meta.json`:

```json
"reads": ["more"],
"modules": [
  { "name": "network", "summary": "mapNetwork: ...", "reads": ["mapNetwork"], "writes": [] }
]
```

`reads`/`writes` at the top are the core's own tools. Each module lives in
`src/tools/<name>.js` and builds to `dist/tools/<name>.js`. Module names are
lower-case words joined by `-`; `core` is reserved; no tool may be declared
twice. The manifest entry then carries:

- `path`, `sha256`, `bytes`: the core file.
- `coreReads`: the core's own reads.
- `reads`, `writes`: the union over the core and every module.
- `help`: the core's tool reference, `__meta.help()` of the built core
  installed alone (in `node:vm` during the build).
- `modules`: `{ <name>: { path, sha256, bytes, summary, reads, writes, help } }`
  (an empty object for a single-file helper); a module's `help` is the lines
  it adds to `help()` when loaded on the core.

`verify` checks every module file like the core (stale, hash, bytes, path),
reports a dist under `dist/tools/` that `meta.json` does not declare, and
checks each `help` against the built files.

How a module attaches to its core at runtime (`_lib/register.js`,
`_lib/module.js`): the core installs normally and adds two non-enumerable
properties to its api, `__core` (one object of shared internals, documented
in the core's src) and `__register(name, reads, writes, help)`. A module
checks its own `MATCHES` (and path prefix) and returns `wrong-host`
elsewhere (a generic helper's module passes the tab's own hostname, so it runs
on any page that has one); returns `no-core` if the core is not installed and
`core-version` if the core's version differs from its own; otherwise it
calls `__register`, which adds its tools and returns
`{ ok: true, module, added }`. `__meta.reads`, `__meta.writes`,
`__meta.modules` and `help()` always describe exactly the core plus the
modules loaded now. Evaluating a module again replaces it; re-installing the
core drops all modules. `__register` refuses a tool name the api already has
(`bad-module`). `__core` is an internal interface: it is only stable between
a core and modules of the same version, which the version check enforces.

## Send once per tab

`skill/agent-helpers/snippets/` holds three templates for the agent's
browser JavaScript tool. They are agent-side code, not helpers: helpers
never touch storage, and the R6 lint is unchanged. `<domain>` is the
install key, so a generic helper's id works in all three. Storage is per
origin: on a new site there is no stored copy, and the agent installs again.
Placeholders are marked
`"<DOMAIN>"`, `"<UNIT>"`, `"<SHA256>"`, `"<MODULE>"` and `<SOURCE>`. The
templates contain no backtick except install's one `String.raw` wrapper,
and no `${`.

- `install.js` (859 characters before filling): normalises the typed text to
  end in exactly one newline (every dist file does, and relays add or drop
  it), computes its sha256 in the page with `crypto.subtle`, and on a
  difference returns `{ ok: false, reason: "typed-copy-mismatch", bytes, got }`
  without evaluating anything. Otherwise it evaluates the text with indirect
  eval and, if the helper's own result is `ok`, stores the text under
  `__agentHelpers:<domain>:<unit>` in sessionStorage.
- `restore.js` (695 characters with a core and two module slots): for an
  ordered `[unit, sha256]` list, reads each stored copy, re-hashes it,
  evaluates only matching copies in order, and returns
  `{ ok, restored, missing, mismatched, failed }`.
- `clear.js` (295 characters): removes that domain's keys.

Security reasoning, honestly:

- The hashes that decide what runs come from the agent's shell, which
  checked them against the pinned manifest (R2, R3), never from the page. A
  copy altered in transit or in storage is refused, not evaluated.
- sessionStorage is per tab and per origin. Scripts of that origin, the site
  included, can read the stored text (public registry code) and overwrite
  it; overwriting yields `mismatched`, not execution. A hostile page can
  also redefine `crypto.subtle`, `eval` or `sessionStorage` before a snippet
  runs. That is not a new exposure: such a page can already subvert any
  code evaluated in it, including a helper typed in full. The trust
  boundary stays the same as before: the registry is trusted, the page is
  only trusted not to be hostile, which R9 and the choice of site cover.
- Under a Content Security Policy without `unsafe-eval`, indirect eval
  throws and the snippets return `eval-blocked`. The fallback is to pass the
  verified file as the JavaScript tool's input, as before, on every page.
  Measured in the fixture tests: code that Playwright evaluates through the
  DevTools protocol may call eval even under `script-src 'self'`, so whether
  an agent sees `eval-blocked` depends on how its tool evaluates; the test
  runs the snippet from a page script to show the blocked case.

## Install the skill

In Claude Code the repository is its own plugin marketplace:

```
/plugin install agent-helpers --marketplace andycop/agent-helpers
```

The skill is then available as `agent-helpers:agent-helpers`.

## How an agent consumes it

The loop (spec section 6), with steps 3 to 6 done by `tools/agent-fetch.sh` in
the agent's shell, outside the browser:

1. Read the current tab's hostname.
2. If the helper is already installed at the manifest version, skip to step 9.
   (The install key is the manifest's domain, e.g. `cgamanagement.co.uk`, also
   for `www.` hosts; `agent-fetch.sh` prints it as `HELPER_DOMAIN`.)
3. Fetch `manifest.json` from the pinned SHA.
4. Look up the hostname by exact match. No entry or `broken`: continue without a helper.
   The lookup also lists the generic helpers, whatever the site; one is
   fetched by its id when the task calls for it.
5. Fetch the entry's `path`, and each module the agent chose, from the same SHA.
6. Check every sha256. Any mismatch: abort, tell the user, never evaluate,
   keep nothing.
7. Pass the verified files' **contents as text** to the browser JavaScript
   tool, core first, through the install snippet.
8. Confirm the install via `__meta`. The tool reference was printed by
   `agent-fetch.sh` (from the manifest's `help` fields), so no `help()` call
   is needed in the page.
9. Call tools; after any navigation, run the restore snippet, or re-install
   from the verified local copy. Helpers that read other pages same-origin
   need no navigation at all.
10. Before any `write.*` call, state the action and target and get the user's agreement.

```
AGENT_HELPERS_REPO=<owner>/agent-helpers \
AGENT_HELPERS_SHA=<40-hex commit sha> \
  tools/agent-fetch.sh find-and-update.company-information.service.gov.uk ./.agent-fetch company network
```

Usage: `agent-fetch.sh <host | _generic-id> <outdir> [module ...]`. Every file is
downloaded under a temporary name and verified before any is kept. The host is
the tab's `location.hostname`, without a port. A local address (`localhost`,
`*.localhost`, an IPv4 address, `[::1]`) has no helper bound to it, so it always
gives exit 10, the generic helpers, and one `HELPERS_LOCAL=key version bytes
tools summary` line per site helper marked `local` (one empty line if there is none);
fetch one of those by its key. stdout:
`HELPER_FILE`, `HELPER_DOMAIN`, `HELPER_VERSION`, `HELPER_PATH_PREFIX`,
`HELPER_SHA256`, `HELPER_BYTES`, `HELPER_READS` (union), `HELPER_WRITES`
(union), `HELPER_CORE_READS`, `HELPER_ANY_HOST` (1 for a generic helper, 0
for a site helper), `HELPER_LOCAL` (1 for a site helper that also runs on a
local address), one `HELPER_MODULES_AVAILABLE=name bytes reads
summary` line per module (one empty line for a single-file helper), one
`HELPERS_ANY_HOST=id version bytes tools summary` line per usable generic
helper (one empty line if there is none; core size and tools; printed for a
lookup by hostname only, also on exits 10, 11 and 13), and per
requested module `MODULE_<NAME>_FILE`, `_SHA256`, `_BYTES` (upper case, `-`
as `_`); then, after all `KEY=value` lines, the tool reference of the core and
of each requested module, one block each between `HELP_BEGIN <unit>` and
`HELP_END` (none from a manifest without `help` fields). Exit codes: 0 verified, 2 usage (including a malformed module
name), 3 pin refused, 4 download failed, 5 manifest unusable, 10 no entry,
11 broken, 12 hash mismatch of the core or any module (hard stop; no file of
the run is left on disk, nor an earlier copy of it), 13 unknown module (the
available ones are still printed). For local trials only, `AGENT_HELPERS_BASE_URL`
(for example `file://$PWD`) replaces the pinned URL and prints a warning that
the pin is bypassed.

`skill/agent-helpers/SKILL.md` is the same loop written as agent instructions.

## PoC status / not done yet

- The repo has a public GitHub remote with one commit; later work, including
  the Companies House helper, is uncommitted. The GitHub workflows
  (`build.yml`, `contract.yml`) have not been seen to run yet;
  `contract.yml` pushes to the default branch, which needs adjusting if it is
  protected.
- The Companies House helper is split into a core and three modules; every
  file is within its unchanged `maxDistBytes` of 9000.
- CODEOWNERS has no reviewers (spec open decision 2). Signed commits (open
  decision 3) are not configured. Repo visibility (decision 1) is undecided.
- Write tools are unit-tested against a stub only, never against the live site.
- `_lib/dom.js` `byRole`, `allByRole`, `accName`, `waitFor` and `settle` run
  against a real DOM in `tests/browser/dom.fixture.mjs`. The Wikipedia core
  no longer inlines it (it carries a small heading finder and wait of its
  own, which saved more than the file is worth there); the Ideas Canvas
  helper still does. Accessible-name matching is still an approximation
  of accname. `scrollUntil` and `fiberProps` have no real-DOM user yet.
- The SKILL.md and the snippets are drafts and have not been trialled in a
  real agent session; the snippets are tested in Playwright (offline, and
  live on Companies House), not through an agent's own browser tool.
- Four site helpers, all on public pages, and one generic helper. The spec's intended second target (a
  client-owned app with no API, section 8) will raise test-account questions
  (open decision 4).
