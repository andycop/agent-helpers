# en.wikipedia.org helper

Reads the **English Wikipedia article already open in the tab** as structured
data: page metadata, the lead, sections, the infobox, article links,
references and interlanguage links. Installs at
`window.__agentHelpers["en.wikipedia.org"]`. The first helper that works from
the page's DOM rather than a page API.

| | |
|---|---|
| Version | 1.1.0 |
| matches | `en.wikipedia.org` (exact; the mobile site `en.m.wikipedia.org` has a different DOM and is out of scope) |
| pathPrefix | `/wiki/` |
| requiresAuth | false |
| Core | `getPage`, `getSummary`, `listSections`, `getSection` |
| Module `infobox` | `getInfobox` |
| Module `links` | `listLinks` |
| Module `refs-langs` | `listReferences`, `listLanguages` |
| Writes | none (read-only) |

Call `__meta.help()` after install for the full reference. Every tool is async,
returns plain JSON, and resolves to `{ ok: false, reason, error? }` instead of
throwing. Reasons: `wrong-host`, `missing-page`, `no-content`,
`no-such-section`, `bad-input`, `read-error`.

| Tool | Returns |
|---|---|
| `getPage()` | `{ ok, title, pageName, namespace: { id, name }, articleId, revisionId, language, url, shortDescription, lastModified, kind, isArticle, isRedirect, isDisambiguation, isMissing, redirectedFrom, categories, hiddenCategories }` |
| `getSummary(opts?)` | `{ ok, title, paragraphs, truncated, totalChars }`, the lead before the first heading; `opts.maxChars` (6000) |
| `listSections()` | `{ ok, sections: [{ index, level, id, title }] }` |
| `getSection(key, opts?)` | `{ ok, index, level, id, title, subsections, text, truncated, totalChars }`; key is an index (0 = lead), id or title; `opts.includeSubsections` (true), `opts.maxChars` (10000) |
| `getInfobox()` | `{ ok, found, title?, rows: [{ label, value }] }` from the first infobox |
| `listLinks(opts?)` | `{ ok, links: [{ title, href }], total, truncated }`, article links only, deduplicated; `opts.limit` (200), `opts.section`, `opts.includeSubsections` |
| `listReferences(opts?)` | `{ ok, references: [{ label, group, id, text, urls }], total, truncated }`; `opts.limit` (100) |
| `listLanguages(opts?)` | `{ ok, languages: [{ lang, name, title, href }], total, truncated }`; `opts.lang` (code or list), `opts.limit` (400) |

Text is plain: citation markers, `[edit]` links, hidden elements, navboxes,
hatnotes, maintenance boxes, figures and reference lists are left out of
prose, and whitespace is collapsed. Table rows read as `cell | cell`, list
items start with `- `, and math is given as TeX.

**Hard limits (R5, R8):** the helper reads the DOM of the current page only.
It makes no requests of any kind (no MediaWiki action API, no REST API), never
navigates and never changes the page. Editing is deliberately not offered.

## Selector strategy

Each selector carries a comment in `src/index.js` naming the hook and why it
is stable. In order of preference:

1. **`mw.config.get(...)`** for page metadata (`wgPageName`, `wgTitle`,
   `wgNamespaceNumber`, `wgCanonicalNamespace`, `wgArticleId`,
   `wgRevisionId`, `wgCategories`, `wgPageContentLanguage`, `wgIsRedirect`,
   `wgRedirectedFrom`, `wgFormattedNamespaces`). This is MediaWiki's
   documented public page-level JavaScript interface, used by every gadget
   and user script: the equivalent of the site's own data attributes in the
   spec's list. When `mw` is absent the helper falls back to the DOM
   (`#firstHeading`, `link[rel=canonical]`, `#catlinks`, `#t-permalink`).
2. **Documented, long-standing MediaWiki and English Wikipedia ids and
   classes:** `#mw-content-text`, `.mw-parser-output`, heading ids,
   `div.mw-heading` and legacy `span.mw-headline`, `table.infobox`,
   `ol.references` and `.reference-text`, `sup.reference`, `.mw-editsection`,
   `.shortdescription`, `#footer-info-lastmod`, `#catlinks`, `#disambigbox`,
   `li.interlanguage-link`. Gadgets, the mobile site and print styles key on
   these. They are not obfuscated build classes, so they meet the spec's bar.
   Both heading markups are handled: the current
   `div.mw-heading > h2#Id` and the legacy `h2 > span.mw-headline#Id`.
3. **Heading roles:** section headings are collected by role (`h2` to `h6`
   and `role="heading"` with `aria-level` 2 to 6), dropping hidden ones. This
   used to call `_lib/dom.js` `allByRole`; the core now carries just that
   case and a small wait of its own instead of inlining `dom.js`, which cut
   the core by several KB (32829 bytes as one file; now a 21408-byte core
   plus modules of 2196, 3880 and 4395). Roles are not forced where a
   documented id is more precise.

Checked against the live site on 2026-12-11, which serves Parsoid read views
(`section` wrappers, `div.mw-heading`, `data-mw-footnote-number` on
references); the legacy parser markup is covered by a fixture.

## R9 record

- **Date:** 2026-12-11
- **Decision:** helper may ship, read-only.
- **Clause consulted:** Wikimedia Foundation Terms of Use, section 4
  (Refraining from Certain Activities), which prohibits "Engaging in
  automated uses of the Project Websites that are abusive or disruptive of
  the services, violate acceptable usage policies where available, or have
  not been approved by the Wikimedia community".
  Source: <https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use>
- **Judgement:** the helper reads a page the signed-in or anonymous user has
  already loaded in their own browser. It makes no requests of its own and
  performs no edits, so it adds no load and is not a bot in the sense of the
  bot policy. Editing is deliberately not offered: automated edits need
  community bot approval. Wikipedia text is licensed CC BY-SA 4.0, so any
  reuse must attribute it; `help()` says so, and `getPage()` gives the title
  and URL to cite.
- **Crawling:** <https://en.wikipedia.org/robots.txt> targets fast crawlers
  and asks for responsible request rates. The helper itself never crawls. The
  contract test loads a handful of pages (five) once per run, one after
  another, with the browser's default user agent.

## Testing

- Unit tests (`npm test`, `tests/wikipedia.test.mjs`) run the dist in
  `node:vm`: inert on other hosts (including `en.m.wikipedia.org`) and
  outside `/wiki/`, install and `__meta` agree with the manifest, no `write`
  object, host re-checked at call time, structured failures on bad input and
  on pages without content.
- Fixture tests (`npm run test:fixture`,
  `tests/browser/en.wikipedia.org.fixture.mjs`) run the dist in headless
  Chromium against small hand-written pages in `tests/browser/pages/`, served
  at `https://en.wikipedia.org/wiki/...` through request routing with every
  other request aborted, so they need no network. They cover both heading
  markups, `mw.config` and its DOM fallbacks, infobox, references, navbox,
  hatnote, short description, math, a wikitable, disambiguation and missing
  pages, and assert that the helper makes no requests and leaves the page
  unchanged. The fixtures are synthetic, not copies of real articles.
- The contract test (`npm run test:contract`, `contract.test.mjs`) runs
  against the **live** site: Ada Lovelace (long, with an infobox),
  Philosophy (no infobox), Mercury (disambiguation), and inertness on
  `https://example.com/` and on `https://en.wikipedia.org/w/index.php?title=Special:Version`.
  It asserts shapes and loose invariants, never exact text.
