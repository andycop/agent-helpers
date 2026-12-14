/* ---- _lib/sameorigin.js: the allowlisted same-origin request wrapper ----
   Inlined by tools/build.mjs into helpers whose marker names it. Declares one
   variable, __so, in the scope of the helper's IIFE.
   Rule R5 permits exactly this: a helper may read other pages of the site it
   is installed on, through one reviewed wrapper, and contact nothing else.
   The R5 lint lifts its network rule for this file alone (LINT_ALLOW in
   tools/lib.mjs); a helper's own src that makes a request still fails.
   R6: every request is sent with credentials "omit", so it carries none of
   the signed-in user's session and the helper never acts as them.
   Human scale: the wrapper owns the page budget. A tool makes one budget per
   call (a hard maximum of pages, a counter, and a fixed pause between
   requests); requests are sequential, and a 429 or 403 is reported as
   rate-limited so the caller stops instead of retrying.
   Written compactly on purpose: helpers that inline it can have a byte
   budget (meta.json maxDistBytes). */
var __so = (function () {
  var DELAY_MS = 400;

  /* A path is accepted only when it is a string that starts with exactly one
     "/" and holds no backslash and no control character (URL parsers drop
     tabs and newlines and treat "\" like "/", which could turn "/\x" into a
     scheme-relative URL). With a single leading "/" no scheme or host can be
     expressed, so location.origin + path always names this origin. */
  var badPath = (p) => typeof p != "string" || p[0] != "/" || p[1] == "/" || /[\\\u0000-\u001f\u007f]/.test(p);

  /* One per tool call: max pages, pages used so far, time of the last answer. */
  var budget = (max) => ({ max, used: 0, last: 0 });

  var no = (reason, x) => ({ ok: false, reason, ...x });

  /* GET location.origin + path. Resolves, never rejects, to
     { ok: true, status, doc } with doc parsed by DOMParser as text/html, or,
     when json is truthy (a site's public JSON API on this origin), to
     { ok: true, status, json } with the body parsed as JSON; or to
     { ok: false, reason, status?, error? } with reason one of bad-input,
     budget-exhausted, rate-limited (429, 403), not-found (404), fetch-failed
     (network error, any other status, a body that is not JSON when json was
     asked for, or a redirect that left the origin: redirects are followed,
     but such a response is never used). */
  async function get(path, b, json) {
    if (badPath(path)) return no("bad-input");
    if (b.used >= b.max) return no("budget-exhausted");
    var pause = b.used ? b.last + DELAY_MS - Date.now() : 0, r, s;
    b.used++;
    try {
      if (pause > 0) await new Promise((f) => setTimeout(f, pause));
      r = await fetch(location.origin + path, { credentials: "omit", redirect: "follow" });
      s = r.status;
      if (new URL(r.url).origin != location.origin) return no("fetch-failed", { error: "left origin" });
      if (s == 429 || s == 403) return no("rate-limited", { status: s });
      if (s != 200) return no(s == 404 ? "not-found" : "fetch-failed", { status: s });
      return json ? { ok: true, status: s, json: await r.json() } : { ok: true, status: s, doc: new DOMParser().parseFromString(await r.text(), "text/html") };
    } catch (e) {
      return no("fetch-failed", { error: String((e && e.message) || e) });
    } finally {
      b.last = Date.now();
    }
  }

  return { get, budget, badPath };
})();
