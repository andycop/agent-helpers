# _assist helper (generic, any website)

Lets an agent mark parts of any web page for the person it is working with:
a frame round an element and a numbered comment bubble beside it. For
commentary ("this is the total I meant") and support ("press this next").
Two modules read a page's forms and help to fill them in. Nothing here ever
submits a form.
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

## Module `forms` (reads only)

| Tool | Does |
|---|---|
| `listForms()` | `form\|title\|fields\|visible or hidden` per form. The title is its id, name, label or nearest heading. Fields outside any form are grouped by the dialog or `role=form` around them, else as one group. |
| `getFields(form?, { field }?)` | `handle\|label\|type\|value\|flags\|choices` per field of one form (its number, id or name; the first visible one by default). Flags: `required`, `disabled`, `readonly`, `hidden`. A group of radio buttons is one field; a checkbox is `true` or `false`. With `field`, every choice of that field: `value\|text\|now\|disabled`. |
| `more(n)` | Part `n` of the last listing, when it said `parts`. |

The handle is a CSS selector that finds exactly that field
(`input[name='email']`), so `pin` takes it too and it holds after a redraw.
Labels come from `aria-label`, `aria-labelledby`, label elements, `title`, and
the placeholder last. Long labels, values and choice lists are cut.

## Module `fill`

| Tool | Does |
|---|---|
| `propose(field, value, text?, { from }?)` | A pin on the field with the value now, the value proposed and, for a drop-down or radio group, the choices with the proposed one marked. "Use this" sets it, "No" declines. Choosing a value in the page settles it too. |
| `write.fill(form, { field: value })` | Sets several fields. Returns `set`, `notSet` and `field\|set or not set\|why or note`, what was not set first. |
| `write.applyProposal(n)` | Sets proposal `n` for the agent, after the person agreed elsewhere. |

- `field` is a handle, a name or id, or the whole label. When several match,
  it is refused and nothing is guessed.
- Values: text or a number; `true` or `false` for a checkbox; an option's value
  or its text for a drop-down or radio group; a list for a multiple select. A
  value that is not a choice, or that the field will not hold, is refused.
- `changes()` adds these outcomes: `accepted`, `declined`, `changed to X`,
  `not set, why`.
- Text goes in through the element's native setter with bubbling `input` and
  `change` events, so pages built with React and the like register it.
  Checkboxes and radio buttons are clicked. If the page puts the old value
  back the field is reported as not set; if it changes the value, the note
  says to what.
- Closed `details` around a field are opened. Disabled and read-only fields
  are skipped. A field that is set but not on screen is noted as hidden.
- Filled fields (or the label around them) are outlined for ten seconds by an
  animation, which leaves the page's own styles and attributes alone.

**It never submits**: there is no submit call, no button of the page is
pressed and no key is sent. A page can still act by itself when a value
changes (a drop-down that submits or reloads); that cannot be seen from
outside.

**Withheld fields.** Hidden and file fields, masked text fields, fields whose
`autocomplete` names a credential, a one-time code or a payment card, and
fields whose name or id says so (`passcode`, `cvv`, `card_number`, ...) are
listed without their value, and `propose` and `write.*` refuse them. The name
rule can catch a harmless field; the person fills that one in. It can also
miss one that carries no sign at all, or that is named in another language.

## Reads or writes?

The core and `forms` are `reads`. They change none of the site's data and
nothing the site would send. They do draw on the person's screen: an overlay
the person can close at any time. `propose` is a read for the same reason: it
draws an offer, and only the person's click (or their own choice) changes the
field. `write.fill` and `write.applyProposal` change what the site would be
sent, so the agent asks first.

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
- Only native form controls. Drop-downs and editors built from other elements
  (`role=combobox`, `contenteditable`) are not listed.
- A proposal opens the closed `details` around its field, so that it shows.
- Pins do not survive navigation. After `restore`, pin again. A stored copy is
  per origin, so on a new site install again.
- Bubbles beside neighbouring targets can overlap; the later one is on top.
- Needs a browser with popovers and `checkVisibility` (Chrome 114 or later).

## Terms record

2026-12-30: none needed. The helper is for no particular site, requests
nothing and collects nothing. The person who brings an agent onto a site with
them takes responsibility for that (Andy, 2026-12-30), so a generic helper is
not held back by a terms check that refused a site helper for the same site.
