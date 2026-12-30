/* ---- _lib/local.js: is this page on a local address? ----
   Inlined by tools/build.mjs only into the files of a site helper whose
   meta.json says "local": true, so no other helper carries these bytes.
   Declares one variable, __local, in the scope of the file's IIFE.
   __local() is true on localhost, a name ending in .localhost, an IPv4
   address or [::1], as location.hostname spells them. The registry lookup script
   (local_re in it) has the same definition; tests/local.test.mjs compares them.
   A core skips its hostname and path checks when it is true, because a local
   copy of the site may be served from any path. A module passes __module the
   tab's own hostname and no path prefix instead of its constants. */
var __local = () => typeof location != "undefined" && /^(([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*localhost|((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)|\[::1\])$/.test(String(location.hostname || "").toLowerCase());
