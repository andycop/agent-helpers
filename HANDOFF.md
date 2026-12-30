# Handoff: agent-helpers proof of concept

State as of 2026-12-14. Read this first when picking the work up again.

Spec: "agent-helpers - a pinned, verified helper registry for browser agents"
(Outline, CGA). This repo is a proof of concept with no plan to go public as a
product. The GitHub repo `andycop/agent-helpers` is currently public
visibility because pinned fetches from raw.githubusercontent.com need it.

**2026-12-30: generic helpers.** A helper no
longer has to belong to one site. An id that starts with an underscore names a
helper that works on any website: `anyHost: true`, no `matches`, no network,
fetched by id with `agent-fetch.sh _<id>`. The build, both schemas, verify,
the fetch script and the skill all know about it; no existing helper's dist or
hash changed. The first one is `_assist`: `pin`, `unpin`, `clear`, `list`,
`changes`, a port of the pins in Andy's agent-framework, with two modules:
`forms` (`listForms`, `getFields`, `more`) and `fill` (`propose`,
`write.fill`, `write.applyProposal`), which never submit. The skill's `pin.env`
reaches it since the pin moved (item 1 below).

**2026-12-30: generic helpers are offered on every site.** A lookup by
hostname in `agent-fetch.sh` now also prints one `HELPERS_ANY_HOST` line per
usable generic helper, also when the site has no helper (exit 10) or a broken
one (exit 11). It is a listing only: fetching one still takes its id. A new
generic helper needs no change to the skill text to be found. The script also
accepts local addresses (`localhost`, `*.localhost`, IPv4, `[::1]`), for work on
dev servers: always exit 10 and the list.

**2026-12-30: site helpers on a local copy of their site.** A site helper with
`"local": true` in `meta.json` also runs on a local address, at any path,
through `_lib/local.js`; every other helper's dist is unchanged and the build
checks it is inert there. A lookup by local address lists such helpers as
`HELPERS_LOCAL`, and the agent decides whether the page is that site and
fetches by key. Only `cgamanagement.co.uk` (1.1.0) sets it. Tried on the files
of the `ideas-canvas` repo served as `localhost:8080` in Playwright: works on
`demo/index.html`; the main `index.html` has no `window.ideas`, so there every
tool returns `no-ideas-api`.

**2026-12-30: first live test of the installed skill (Claude in Chrome).**
Fixed since: `HELPERS_LOCAL` lines list the helper's tools, as
`HELPERS_ANY_HOST` lines do; the skill says to load `pin.env` in the same shell
call as the script every time, that the path prefix is ignored on a local
address, that `clear.js` runs once per installed helper, that `__meta.modules`
exists only on a helper with modules, and what to do when a result comes back
cut. The skill's copy of the script reaches users with the next plugin update;
no helper changed, so the pin need not move for it.

The same test found that the Ideas Canvas helper's results are not paged:
`listNodes()` on a 15-node canvas returned 1,784 characters, and the Chrome
JavaScript tool cuts at about 1,000. Andy's decision (2026-12-30): leave that
helper alone, because its tools are the app's own. The agent asks for less in
the page instead (`references/using.md`, step 9).

## What this is

A registry of small JavaScript helpers that a browser agent (Claude in Chrome)
injects into a page so it can read the site through named tools instead of
screenshots, page inspection and mouse or keyboard emulation. The working
model is a person and an agent side by side: Claude Desktop on half the
screen, the browser on the other half, either one driving. Helpers serve one
person's question at human scale. They are not for bulk extraction.

Success bar for any helper: fewer round trips and tokens for a real task than
improvising without it, setup included.

## What exists

| Helper | Version | Shape | Notes |
|---|---|---|---|
| `cgamanagement.co.uk` (Ideas Canvas) | 1.1.0 | one file, 17.0 KB | Wraps the page's own `window.ideas` API. Has `write.*` tools. Also runs on a local copy (`local`). Results are not paged, by decision (2026-12-30). |
| `en.wikipedia.org` | 1.1.0 | core 21.4 KB + 3 modules | Parses pages. Predates the size and paging rules. |
| `find-and-update.company-information.service.gov.uk` | 1.1.1 | core 8.9 KB + company, people, network | Reads same-origin pages without navigating. `mapNetwork` is the flagship tool. |
| `www.gov.uk` | 2.0.0 | one file, 8,965 bytes | Reads the public Content API. 35 bytes under the limit. |
| `_assist` | 1.1.0 | core 8,995 bytes + forms, fill (8,984) | Generic. Comment bubbles on any page; reads, proposes and fills form fields. 5 and 16 bytes under the limit. Not yet tried in Claude in Chrome. |

Also in the tree:

- `tools/`: `build.mjs` (inlines `_lib` files, strips comments, lints,
  enforces `maxDistBytes`, writes `manifest.json`), `verify.mjs`,
  `agent-fetch.sh` (pinned fetch, sha256 check, prints tool reference).
- `helpers/_lib/`: `guard.js`, `dom.js`, `sameorigin.js` (HTML or JSON),
  `register.js`, `module.js`, `fields.js` (forms and fields, for `_assist`),
  `local.js` (local address check, for helpers marked `local`).
- `skill/agent-helpers/`: the skill that teaches an agent to use and build
  helpers. `SKILL.md`, `references/using.md`, `references/building.md`,
  `scripts/agent-fetch.sh` (must stay identical to `tools/agent-fetch.sh`),
  `snippets/install.js`, `restore.js`, `clear.js`, and `pin.env`.
- Tests: 187 unit (`npm test`), 78 offline browser (`npm run test:fixture`),
  plus a live `contract.test.mjs` per helper.

## Verified, and not

Verified by re-running on 2026-12-30: build, verify, unit tests, fixture
tests, all green.

Not verified:

- Companies House live contract test since `sameorigin.js` changed: only 4 of
  its tests were re-run.
- Wikipedia and Ideas Canvas live contract tests: not re-run since their
  first build.
- The GOV.UK helper in Claude in Chrome. GOV.UK's Content-Security-Policy has
  no `unsafe-eval`, and the install snippet uses eval. Measured in Playwright
  only.
- GitHub workflows beyond the first build run. `contract.yml` is disabled.

## Measurements

- Companies House, mapping a company's network (09061327): by hand about 12
  round trips and incomplete; helper about 5 round trips, complete, about 8
  seconds. First install about 3,800 tokens; restore after navigation about
  230 tokens.
- GOV.UK, three-page task: by hand 30 round trips; page-parsing helper 32;
  Content API helper 29, complete first time. By hand is still cheaper for a
  single page.
- Skill use-test: a fresh agent with only the skill answered a Companies
  House question correctly in about 2 minutes.

## Decisions made by Andy

- Scope is AI alongside a person, not data extraction. Background tabs are
  fine if the person keeps focus.
- No compression or identifier renaming of helper code: it makes the code
  ambiguous and so insecure. Whitespace and comment stripping only.
- Public, documented site APIs should be used and are preferred over parsing
  pages (2026-12-11). Private or reverse-engineered endpoints stay banned.
  Same-origin and no-key limits are Claude's reading, not Andy's words.
- No leaky controls (2026-12-13). A guardrail the agent can bypass erodes
  trust, so do not build in-page enforcement of write confirmation. "Ask
  before any `write.*` call" is agent conduct, not a control. Write control
  is not a current priority.
- BBC News was refused under the terms check: its `robots.txt` rules out
  agentic AI and automated extraction.
- Generic helpers on any site (2026-12-30): "if I call an agent into a
  website with me, that is on me". The terms check decides whether a site
  helper is built. It does not stop a generic helper being used on a page the
  person has brought the agent to, and the agent should not raise it there.

## Things learned the hard way

- Everything injected is typed by the model: about 1 token per 3.5 bytes.
  Size is the main cost, hence modules and the session cache.
- Injected globals are lost on navigation; `sessionStorage` survives
  same-origin navigation, which is what `restore.js` uses.
- Printable `\uXXXX` escapes are decoded to literal characters on the way
  through the tool channel, which breaks hashes. Build such characters with
  `String.fromCharCode`.
- The Chrome JavaScript tool truncates output near 1,000 characters (paging
  limit is 950) and can block output that looks like cookie or query string
  data, including a helper's `help()` text. The fetch script now prints the
  tool reference instead.
- Focus and visibility signals in agent tabs are unreliable.

**2026-12-30: plugin.** The repo is its own Claude Code plugin marketplace:
`.claude-plugin/marketplace.json` and `.claude-plugin/plugin.json`, with the
plugin's `skills` path set to `./skill`. Install with
`/plugin install agent-helpers --marketplace andycop/agent-helpers`. The skill
is then `agent-helpers:agent-helpers`.

**2026-12-30: release to main (Andy).** Andy is the only user, so work is
committed and pushed straight to `main`: no feature branches or staged
release for now. The same day Andy relaxed the repo's standing rules: an agent
working in this repo may move `pin.env` to a pushed commit when a helper
change needs it, and says so afterwards.

## Open items

Decisions waiting on Andy:

1. Done 2026-12-30 (Andy): pushed, and `skill/agent-helpers/pin.env` moved
   to the commit that holds generic helpers and local addresses. Moving the
   pin again stays Andy's decision.
2. Whether the repo goes back to private (pinned fetch would then need
   another route).
3. Done 2026-12-30: `cgamanagement.co.uk` is now 1.1.0.
4. Whether `dist` should be made more readable.
5. `maxDistBytes` stays at 9000 per file unless Andy agrees otherwise.
6. The Outline spec's R4 needs the same generic-helper amendment as the README
   (a site helper is inert elsewhere; a generic helper runs anywhere, with no
   site knowledge and no network, and is listed with `anyHost`), and the local
   one (a site helper marked `local` also runs on a local address).

Work candidates, in suggested order:

1. Try the GOV.UK helper in Claude in Chrome (the eval question above).
2. Rebuild Wikipedia on MediaWiki's API; apply the 9 KB limit and 950
   character paging.
3. One README line marking which rules are enforced by code (pinning, hash
   check, same-origin reads without cookies, network lint) and which rely on
   the agent (asking before writes).
4. Look at WebMCP (W3C draft, human-in-the-loop page tools) as the end state
   where a site offers the tools itself.
5. Re-run the full live contract tests.

## How to check the tree

```
npm run build && npm run verify && npm test && npm run test:fixture
```

Writing rule for this repo and its owner: no em-dash or en-dash characters
anywhere.
