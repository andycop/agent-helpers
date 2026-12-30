# cgamanagement.co.uk helper

Wraps the **Ideas Canvas** at <https://cgamanagement.co.uk/tools/idea-canvas/>
(also `www.cgamanagement.co.uk`), so an agent can read and edit a canvas as
data instead of driving the page. Installs at
`window.__agentHelpers["cgamanagement.co.uk"]`. The reference implementation
from spec section 8.

| | |
|---|---|
| Version | 1.1.0 |
| matches | `cgamanagement.co.uk`, `www.cgamanagement.co.uk` (exact) |
| pathPrefix | `/tools/idea-canvas/` |
| local | true: also runs on a local copy of the canvas, see below |
| requiresAuth | false (public page, canvases live in the visitor's own browser) |
| Reads | `getCanvas`, `listNodes`, `findNodes`, `listCanvases`, `getChanges` |
| Writes | `write.addNodes`, `write.moveNodes`, `write.setFields` |

Call `__meta.help()` after install for the full reference. Every tool is async,
returns plain JSON data, and resolves to `{ ok: false, reason, error? }` on
failure instead of throwing. Reasons: `wrong-host`, `no-ideas-api`,
`unsupported-ideas-version`, `ideas-error`, `bad-input`, `apply-rejected`.

Each write call is exactly one `ideas.apply` batch: all-or-nothing, one undo
step for the person, and logged in the page's Changes panel with via `api`
(pass `{ agent, note }` to label it). The helper always sets the command's op
itself, so a write cannot be turned into a delete. Not exposed in v1: delete,
`newCanvas`, `openCanvas`.

## On a local copy

`"local": true` lets the helper run on a development copy of the canvas: on
`localhost`, a name ending in `.localhost`, an IPv4 address or `[::1]`, at any
port and path (the path prefix applies to the public site only). Everywhere
else it is inert, as before.

A local address does not say which app is running there, so the helper installs
on any local page and leaves the rest to its usual checks: where the page has
no `window.ideas`, every tool returns `no-ideas-api` after a wait of 2 seconds,
and where it has another version, `unsupported-ideas-version`. A local page
must publish `window.ideas` for the helper to be of any use. In the
`ideas-canvas` repo on 2026-12-30 that is `demo/index.html`; the main
`index.html` does not have it.

## Selector strategy

This helper uses **no DOM selectors**. The page publishes `window.ideas`, its
own documented interface for scripts and AI agents (`ideas.help()` is the
reference, and the page logs an invitation to use it on load). That sits
**above** the spec's selector list (accessibility tree, test attributes,
framework props, text): a public, versioned page API maintained by the site
owner is more durable than any of them. It is not a private or
reverse-engineered endpoint (R8): it runs in the page and applies the same
edits a person can make by hand. The helper checks `ideas.version === 1`; if
the page changes that, the helper refuses with `unsupported-ideas-version`
rather than guessing.

The only `_lib/dom.js` function used is `waitFor` (briefly, for `window.ideas`
to appear) and `settle` (after a write, so the call resolves once the canvas
has re-rendered).

## R9 record

- **Date:** 2026-12-11
- **Decision:** helper may ship.
- **Basis:** the site is owned by CGA Management. The page itself invites
  scripts and AI agents to use `window.ideas`.
- **Clause consulted:** the page's own agent note: the comment above the API
  ("A small command interface so scripts and AI agents can read and edit the
  current canvas without driving the keyboard"), `ideas.help()`, and the
  console message "Ideas: scripts and AI agents can read and edit this canvas
  with window.ideas".

Running on a local copy changes nothing here: it is the owner's own app.

## Testing

- Unit tests (`npm test`) run the built dist in a `node:vm` context against a
  stub `window.ideas`, including the exact `ideas.apply` commands each write
  tool produces.
- The contract test (`npm run test:contract`, `contract.test.mjs`) runs against
  the **live** site in headless Chromium: it injects the dist as source text,
  checks every declared read's shape, idempotency and clean re-install, and
  checks the same dist is inert on `https://example.com/` and on
  `https://cgamanagement.co.uk/` (outside the path prefix).
- `tests/local.test.mjs` and `tests/browser/cgamanagement.co.uk.fixture.mjs`
  cover local addresses against a stub `window.ideas`.
- **Write tools are not contract-tested live** (spec section 7). The site has
  no sandbox. Writes only touch the test browser's own local copy of a canvas,
  so a live write test would be harmless, but it is left out to keep to the
  rule; a future option is a write test against a throwaway canvas in a fresh
  browser context.
