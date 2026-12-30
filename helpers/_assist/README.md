# _assist helper (generic, any website)

Lets an agent mark parts of any web page for the person it is working with:
a frame round an element and a numbered comment bubble beside it. For
commentary ("this is the total I meant") and support ("press this next").
Installs at `window.__agentHelpers["_assist"]`.

It belongs to no site. It is fetched by its id
(`agent-fetch.sh _assist <dir>`), holds no site's selectors, makes no network
request and reads no storage.

## Tools (core)

| Tool | Does |
|---|---|
| `pin(target, text, { from }?)` | Puts a pin on one element. `target` is a CSS selector or `{ selector?, text?, nth? }`; `text` finds elements by what they show or are labelled with (any case), narrowed by `selector` if given. Waits up to 2 s for it, scrolls it into view, returns `{ ok, pin, on, note? }`. |
| `unpin(n)`, `clear()` | Take one pin, or all, away. |
| `list()` | `n\|shown or off screen\|on` per pin. |
| `changes()` | What happened to pins since the last call: `n\|outcome\|by\|on`. |

- The comment is plain text, 300 characters at most. `from` is the name in the
  bubble's head, `AI` unless given.
- `on` says which element was taken ("button: Save changes"). When several
  matched, `note` says how many; `nth` picks another.
- At most 6 pins. A new pin takes the lowest free number, so "pin 2" keeps
  meaning the same pin while it is there.
- Outcomes: `closed` by the person (Close, or Clear all, offered from the
  second pin on), `cleared` by the agent, `gone` when the target left the page
  for 5 seconds. Five are returned at a time; `left` says how many wait. The
  last 40 are kept.
- Failures: `bad-input`, `not-found` (nothing visible matched), `busy` (6
  pins), `replaced` (the helper was installed again meanwhile), `page-error`.

## Reads or writes?

All of these are declared as `reads`. They change none of the site's data and
nothing the site would send. They do draw on the person's screen: an overlay
the person can close at any time.

## What it does to the page

- One host element per pin (`<div data-agent-pin="n">`), at the end of the
  body or of the target's open dialog, with everything else in a shadow root.
  The target element itself is not touched: the frame is drawn over it, not
  set as its outline.
- Page styles do not reach the bubble (shadow root, `all: initial`, inline
  important declarations), and it works under a strict Content-Security-Policy
  because every style is set through `style.setProperty`.
- The host is a popover in the browser's top layer, so nothing on the page
  covers, clips or moves it.
- While there are pins it listens for scroll and resize and checks positions
  every 400 ms, for pages that redraw without scrolling. A redrawn target is
  found again if it reads the same, or if it was and is the only match.
- Clearing the last pin removes the listeners and the timer. Installing the
  helper again removes everything the old copy drew.

## Limits

- The page's own document only: not inside frames or shadow roots.
- Pins do not survive navigation. After `restore`, pin again. A stored copy is
  per origin, so on a new site install again.
- Bubbles beside neighbouring targets can overlap; the later one is on top.
- Needs a browser with popovers and `checkVisibility` (Chrome 114 or later).

## Terms record

2026-12-30: none needed. The helper is for no particular site, requests
nothing and collects nothing. Whether an agent may work on a given site is
judged for that site, not here.
