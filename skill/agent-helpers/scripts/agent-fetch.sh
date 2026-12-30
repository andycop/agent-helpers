#!/usr/bin/env bash
# tools/agent-fetch.sh - agent-side loop steps 3 to 6 (spec section 6).
#
# Fetch manifest.json from a pinned commit, look up a hostname (or a generic
# helper by its id, such as _assist), fetch the helper's core file and any named tool modules from the same commit, and
# verify the sha256 of every file before anything evaluates it. Runs in the
# agent's shell, outside the browser, so verification never happens in the
# context being protected.
#
# Usage: agent-fetch.sh <hostname | _generic-id> <output-dir> [module ...]
#
# The hostname is the tab's location.hostname, without a port. Besides a dotted
# hostname it may be a local address: localhost, a name ending in .localhost, an
# IPv4 address or [::1]. No helper is bound to one of those, whatever matches
# says, so the answer is exit 10 with two lists: the generic helpers, and the
# site helpers that also run on a local copy of their site (HELPERS_LOCAL,
# below). Fetch one of either by running this again with its key.
#
# A first argument that starts with an underscore names a generic helper: one
# that works on any website. It is looked up by its manifest key only, and an id
# never finds a site's helper. A lookup by hostname fetches only that site's
# helper, and also lists the generic helpers on offer (HELPERS_ANY_HOST,
# below), whether or not the site has one; fetch one by running this again
# with its id.
#
# With no module names only the core is fetched. HELPER_MODULES_AVAILABLE
# (below) lists every module with its size, so an agent can choose which to
# fetch, and pay to type, before it fetches them.
#
# Configuration (environment):
#   AGENT_HELPERS_REPO      owner/repo on GitHub
#   AGENT_HELPERS_SHA       full 40-character commit SHA (R2: never a branch or tag)
#   AGENT_HELPERS_BASE_URL  LOCAL PoC ONLY: replaces the pinned base URL, for
#                           example file:///path/to/checkout. Bypasses the pin
#                           and prints a warning. Never set this in a real agent.
#
# Exit codes (one line on stderr for every non-zero code). Every non-zero
# code except 13 means: continue the task WITHOUT that helper (R10).
#   0   verified; stdout has KEY=value lines (see below)
#   2   usage or configuration error
#   3   pin refused: AGENT_HELPERS_SHA is not a full 40-hex commit SHA (R2)
#   4   download failed (manifest or a helper file)
#   5   manifest unusable (not JSON, wrong schemaVersion, malformed entry)
#   10  no manifest entry for this hostname or generic id. For a hostname,
#       HELPERS_ANY_HOST is still printed on stdout. Always the result for
#       a local address, which prints HELPERS_LOCAL as well
#   11  entry status is "broken". HELPERS_ANY_HOST as for 10
#   12  HASH MISMATCH on any file: hard stop. Nothing fetched is kept. Do not
#       evaluate, do not retry, tell the user (R3)
#   13  a requested module is not in the helper's manifest entry. Nothing is
#       fetched; HELPER_MODULES_AVAILABLE is still printed on stdout, so the
#       agent can ask again with names from it. HELPERS_ANY_HOST as for 10
#
# On success stdout carries:
#   HELPER_FILE=<absolute path of the verified core file>
#   HELPER_DOMAIN=<manifest key = install namespace window.__agentHelpers[<key>]>
#   HELPER_VERSION=<version>
#   HELPER_PATH_PREFIX=<pathPrefix or empty>
#   HELPER_SHA256=<verified hash of the core>
#   HELPER_BYTES=<size of the core in bytes>
#   HELPER_READS=<comma-separated read tools of the whole helper>
#   HELPER_WRITES=<comma-separated write tools of the whole helper>
#   HELPER_CORE_READS=<comma-separated read tools the core alone installs>
#   HELPER_ANY_HOST=<1 for a generic helper, 0 for a site helper>
#   HELPER_LOCAL=<1 for a site helper that also runs on a local address, at
#       any path; 0 for every other helper>
#   HELPER_MODULES_AVAILABLE=<name> <bytes> <tools> <summary>
#       one line per module; tools comma-separated (writes as write.x, "-"
#       for none); a single empty value when the helper has no modules
#   HELPERS_ANY_HOST=<id> <version> <core bytes> <core tools> <summary>
#       lookup by hostname only (exit 0, 10, 11 and 13): one line per generic
#       helper in the manifest, tools as above; a single empty value when
#       there is none. An entry that is malformed or not "ok" is left out.
#       A lookup by generic id does not print this key
#   HELPERS_LOCAL=<key> <version> <core bytes> <summary>
#       lookup by local address only (exit 10): one line per site helper the
#       manifest marks local, with the same rules as HELPERS_ANY_HOST
#   and for each requested module, NAME upper-cased with "-" as "_":
#   MODULE_<NAME>_FILE=<absolute path of the verified module file>
#   MODULE_<NAME>_SHA256=<verified hash>
#   MODULE_<NAME>_BYTES=<size in bytes>
# and then, after all KEY=value lines, the tool reference (the text
# __meta.help() returns in the page) of the core and of each requested
# module, from the same manifest, one delimited block per unit:
#   HELP_BEGIN core
#   <the core's help lines>
#   HELP_END
#   HELP_BEGIN <module name>
#   <the lines that module adds>
#   HELP_END
# A manifest built before the help field existed prints no blocks. The
# reference is printed here because some browser tools block the output of
# __meta.help() in the page.

set -euo pipefail

EXIT_USAGE=2
EXIT_PIN=3
EXIT_DOWNLOAD=4
EXIT_MANIFEST=5
EXIT_NO_ENTRY=10
EXIT_BROKEN=11
EXIT_HASH=12
EXIT_NO_MODULE=13

die() {
  local code=$1
  shift
  printf 'agent-fetch: %s\n' "$*" >&2
  exit "$code"
}

if [ "$#" -lt 2 ]; then
  die "$EXIT_USAGE" "usage: agent-fetch.sh <hostname | _generic-id> <output-dir> [module ...]"
fi

host=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')
outdir=$2
shift 2

host_re='^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'
id_re='^_[a-z][a-z0-9-]*$'
octet='(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])'
local_re="^(([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)*localhost|($octet\\.){3}$octet|\\[::1\\])\$"
is_local=0
if [[ $host =~ $local_re ]]; then
  is_local=1
elif ! [[ $host =~ $host_re || $host =~ $id_re ]]; then
  die "$EXIT_USAGE" "not a plain hostname, a local address or a generic helper id: $host"
fi
module_re='^[a-z][a-z0-9]*(-[a-z0-9]+)*$'
wanted=()
for m in "$@"; do
  [[ $m =~ $module_re ]] || die "$EXIT_USAGE" "not a module name: $m"
  [[ " ${wanted[*]-} " == *" $m "* ]] || wanted+=("$m")
done
command -v node >/dev/null 2>&1 || die "$EXIT_USAGE" "node is required for manifest lookup"
command -v curl >/dev/null 2>&1 || die "$EXIT_USAGE" "curl is required"

if command -v sha256sum >/dev/null 2>&1; then
  hash_file() { sha256sum "$1" | cut -d' ' -f1; }
elif command -v shasum >/dev/null 2>&1; then
  hash_file() { shasum -a 256 "$1" | cut -d' ' -f1; }
else
  die "$EXIT_USAGE" "sha256sum or shasum is required"
fi

sha=${AGENT_HELPERS_SHA:-}
repo=${AGENT_HELPERS_REPO:-}
override=${AGENT_HELPERS_BASE_URL:-}

# A SHA, when given, must always be a full commit SHA, even with the override.
sha_re='^[0-9a-f]{40}$'
if [ -n "$sha" ] && ! [[ $sha =~ $sha_re ]]; then
  die "$EXIT_PIN" "refusing AGENT_HELPERS_SHA '$sha': it must be a full 40-character lower-case commit SHA, never a branch or tag (R2)"
fi

if [ -n "$override" ]; then
  {
    echo "################################################################"
    echo "## WARNING: AGENT_HELPERS_BASE_URL is set to: $override"
    echo "## The commit-SHA pin (R2) is BYPASSED. Local PoC use only."
    echo "## Never use this override in a real agent configuration."
    echo "################################################################"
  } >&2
  base=${override%/}
  protos='=https,file'
else
  [ -n "$repo" ] || die "$EXIT_USAGE" "AGENT_HELPERS_REPO (owner/repo) is not set"
  repo_re='^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'
  [[ $repo =~ $repo_re ]] || die "$EXIT_USAGE" "AGENT_HELPERS_REPO must look like owner/repo, got '$repo'"
  [ -n "$sha" ] || die "$EXIT_PIN" "AGENT_HELPERS_SHA is not set: a pinned 40-character commit SHA is required (R2)"
  base="https://raw.githubusercontent.com/$repo/$sha"
  protos='=https'
fi

mkdir -p "$outdir"
outdir=$(cd "$outdir" && pwd)

fetch() {
  # $1 url, $2 destination. Restricted protocols, no redirects to other schemes,
  # bounded size and time. curl's default user agent is generic.
  curl --fail --silent --show-error --location --proto "$protos" --proto-redir "$protos" \
    --max-time 30 --max-filesize 2000000 --output "$2" "$1"
}

# Step 3: manifest from the pinned commit.
manifest="$outdir/manifest.json"
fetch "$base/manifest.json" "$manifest.tmp" 2>/dev/null || {
  rm -f "$manifest.tmp"
  die "$EXIT_DOWNLOAD" "could not download $base/manifest.json"
}
mv "$manifest.tmp" "$manifest"

# Step 4: exact lookup, by hostname or by generic id. The node script exits 10 (no entry), 5
# (unusable manifest) or 13 (a requested module is not in the entry). For a
# hostname it first prints the HELPERS_ANY_HOST lines (and for a local address
# the HELPERS_LOCAL lines), ready to pass on. Then, unless there is no entry,
# it prints 12 fields, one per line, then one tab-separated line per module:
# name, path, sha256, bytes, tools, summary, requested (1 or 0).
set +e
lookup=$(node - "$manifest" "$host" "$is_local" "${wanted[@]}" <<'NODE'
const fs = require("fs");
const [file, host, isLocal, ...wanted] = process.argv.slice(2);
let m;
try { m = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { console.error("manifest is not valid JSON"); process.exit(5); }
if (!m || m.schemaVersion !== 1 || !m.helpers || typeof m.helpers !== "object") { console.error("manifest has an unexpected shape or schemaVersion"); process.exit(5); }
// A generic id is a key; a hostname is looked up in matches, and only among
// the entries that are not generic, whatever their matches say.
const generic = (k) => k.startsWith("_");
const hash = (h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h);
const size = (b) => Number.isInteger(b) && b > 0;
const list = (a) => Array.isArray(a) && a.every((x) => typeof x === "string");
const clean = (s) => String(s).replace(/[\r\n\t]/g, " ");
const modules = (e) => (e.modules === undefined ? {} : e.modules);
function wellFormed(key, e) {
  const dir = /^(helpers\/(?:[a-z0-9]+(?:[.-][a-z0-9]+)*|_[a-z][a-z0-9-]*)\/dist\/)index\.js$/.exec(typeof e.path === "string" ? e.path : "");
  const mods = modules(e);
  const ok = !!dir && (e.local === undefined || (e.local === true && !generic(key))) && (generic(key) ? e.anyHost === true && dir[1] === "helpers/" + key + "/dist/" && Array.isArray(e.matches) && !e.matches.length : e.anyHost === undefined)
    && hash(e.sha256) && size(e.bytes)
    && typeof e.version === "string" && (e.status === "ok" || e.status === "broken")
    && list(e.reads) && list(e.writes) && (e.coreReads === undefined || list(e.coreReads))
    && (e.pathPrefix === undefined || typeof e.pathPrefix === "string")
    && !!mods && typeof mods === "object" && !Array.isArray(mods);
  // A module file must sit in the core's own dist/tools directory.
  return ok && Object.entries(mods).every(([n, x]) => /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(n) && n !== "core" && !!x && x.path === dir[1] + "tools/" + n + ".js"
    && hash(x.sha256) && size(x.bytes) && list(x.reads) && list(x.writes) && typeof x.summary === "string");
}
// What a hostname lookup lists beside its own result: every usable generic
// helper and, for a local address, every usable site helper marked local. One
// that is not usable is skipped, so it cannot spoil the lookup.
const offer = (name, wanted, line) => {
  const lines = Object.entries(m.helpers).filter(([k, e]) => e && wanted(k, e) && wellFormed(k, e) && e.status === "ok" && typeof e.summary === "string").map(line);
  for (const l of lines.length ? lines : [[]]) console.log(name + "=" + l.map(clean).join(" "));
};
if (!generic(host)) {
  offer("HELPERS_ANY_HOST", generic, ([k, e]) => {
    const inModules = new Set(Object.values(modules(e)).flatMap((x) => x.writes));
    const tools = [...(e.coreReads || e.reads), ...e.writes.filter((w) => !inModules.has(w))].join(",") || "-";
    return [k, e.version, e.bytes, tools, e.summary];
  });
}
if (isLocal === "1") offer("HELPERS_LOCAL", (k, e) => e.local === true, ([k, e]) => [k, e.version, e.bytes, e.summary]);
// A local address says nothing about which site runs there: matches is not read.
const hits = isLocal === "1" ? [] : Object.entries(m.helpers).filter(([k, e]) => e && (generic(host) ? k === host : !generic(k) && Array.isArray(e.matches) && e.matches.includes(host)));
if (hits.length === 0) process.exit(10);
if (hits.length > 1) { console.error("more than one manifest entry matches " + host); process.exit(5); }
const [key, e] = hits[0];
if (!wellFormed(key, e)) { console.error("manifest entry " + key + " is malformed"); process.exit(5); }
const mods = modules(e);
const out = [key, e.path, e.sha256, e.bytes, e.version, e.status, e.pathPrefix || "", e.reads.join(","), e.writes.join(","), (e.coreReads || e.reads).join(","), e.anyHost ? 1 : 0, e.local ? 1 : 0].map(clean);
for (const [n, x] of Object.entries(mods)) {
  out.push([n, x.path, x.sha256, x.bytes, [...x.reads, ...x.writes].join(",") || "-", x.summary, wanted.includes(n) ? 1 : 0].map(clean).join("\t"));
}
console.log(out.join("\n"));
const unknown = wanted.filter((n) => !Object.prototype.hasOwnProperty.call(mods, n));
if (unknown.length) { console.error("helper " + key + " has no module " + unknown.join(", ")); process.exit(13); }
NODE
)
rc=$?
set -e
mapfile -t f <<<"$lookup"
offers=()
while [[ ${f[0]-} == HELPERS_ANY_HOST=* || ${f[0]-} == HELPERS_LOCAL=* ]]; do
  offers+=("${f[0]}")
  f=("${f[@]:1}")
done
# Empty after a lookup by generic id, which prints no such line.
print_offers() {
  [ "${#offers[@]}" -eq 0 ] || printf '%s\n' "${offers[@]}"
}
case $rc in
  0 | 13) ;;
  10)
    print_offers
    [ "$is_local" = 0 ] || die "$EXIT_NO_ENTRY" "no helper is bound to a local address ($host): if this page is a local copy of a site listed in HELPERS_LOCAL, run again with that key; generic helpers are in HELPERS_ANY_HOST"
    die "$EXIT_NO_ENTRY" "no helper for $host in the manifest: continue without one"
    ;;
  *) die "$EXIT_MANIFEST" "manifest unusable (lookup exit $rc): continue without a helper" ;;
esac

key=${f[0]}
path=${f[1]}
want=${f[2]}
version=${f[4]}
status=${f[5]}
prefix=${f[6]:-}
reads=${f[7]:-}
writes=${f[8]:-}
core_reads=${f[9]:-}
any_host=${f[10]}
local_copy=${f[11]}

# Modules: what is on offer (printed below in every case) and what was asked for.
available=()
mod_names=()
mod_paths=()
mod_hashes=()
for line in "${f[@]:12}"; do
  IFS=$'\t' read -r m_name m_path m_sha m_bytes m_tools m_summary m_wanted <<<"$line"
  available+=("$m_name $m_bytes $m_tools $m_summary")
  if [ "$m_wanted" = 1 ]; then
    mod_names+=("$m_name")
    mod_paths+=("$m_path")
    mod_hashes+=("$m_sha")
  fi
done
print_available() {
  if [ "${#available[@]}" -eq 0 ]; then
    printf 'HELPER_MODULES_AVAILABLE=\n'
  else
    printf 'HELPER_MODULES_AVAILABLE=%s\n' "${available[@]}"
  fi
}

if [ "$rc" -eq 13 ]; then
  print_available
  print_offers
  die "$EXIT_NO_MODULE" "helper $key has no module named in: ${wanted[*]} (see HELPER_MODULES_AVAILABLE): nothing was fetched"
fi

if [ "$status" = "broken" ]; then
  print_offers
  die "$EXIT_BROKEN" "helper $key is marked broken in the manifest: continue without it"
fi

# Step 5: every file from the same base, the core and then each requested
# module. Each is downloaded under a name an agent would not mistake for a
# verified copy, and renamed only once ALL of them have passed step 6. Any
# earlier copy of these files is removed first, so a failed run never leaves
# an old file that looks current.
mkdir -p "$outdir/$key"
[ "${#mod_names[@]}" -eq 0 ] || mkdir -p "$outdir/$key/tools"
dests=("$outdir/$key/index.js")
paths=("$path")
hashes=("$want")
for i in "${!mod_names[@]}"; do
  dests+=("$outdir/$key/tools/${mod_names[$i]}.js")
  paths+=("${mod_paths[$i]}")
  hashes+=("${mod_hashes[$i]}")
done
unverified=()
for d in "${dests[@]}"; do
  rm -f "$d"
  unverified+=("$(dirname "$d")/.$(basename "$d").unverified")
done
for i in "${!dests[@]}"; do
  fetch "$base/${paths[$i]}" "${unverified[$i]}" 2>/dev/null || {
    rm -f "${unverified[@]}"
    die "$EXIT_DOWNLOAD" "could not download $base/${paths[$i]}"
  }
done

# Step 6: verify every file before anything can evaluate any of them. One
# mismatch is a hard stop for the whole helper: nothing fetched is kept.
got_hashes=()
for i in "${!dests[@]}"; do
  got=$(hash_file "${unverified[$i]}")
  if [ "$got" != "${hashes[$i]}" ]; then
    rm -f "${unverified[@]}"
    die "$EXIT_HASH" "HASH MISMATCH for $key file ${paths[$i]}: manifest ${hashes[$i]}, downloaded $got. HARD STOP: do not evaluate, do not retry, tell the user (R3)"
  fi
  got_hashes+=("$got")
done
for i in "${!dests[@]}"; do
  mv -f "${unverified[$i]}" "${dests[$i]}"
done

size_of() { wc -c <"$1" | tr -d ' '; }

printf 'HELPER_FILE=%s\n' "${dests[0]}"
printf 'HELPER_DOMAIN=%s\n' "$key"
printf 'HELPER_VERSION=%s\n' "$version"
printf 'HELPER_PATH_PREFIX=%s\n' "$prefix"
printf 'HELPER_SHA256=%s\n' "${got_hashes[0]}"
printf 'HELPER_BYTES=%s\n' "$(size_of "${dests[0]}")"
printf 'HELPER_READS=%s\n' "$reads"
printf 'HELPER_WRITES=%s\n' "$writes"
printf 'HELPER_CORE_READS=%s\n' "$core_reads"
printf 'HELPER_ANY_HOST=%s\n' "$any_host"
printf 'HELPER_LOCAL=%s\n' "$local_copy"
print_available
print_offers
for i in "${!mod_names[@]}"; do
  var=$(printf '%s' "${mod_names[$i]}" | tr '[:lower:]-' '[:upper:]_')
  printf 'MODULE_%s_FILE=%s\n' "$var" "${dests[$((i + 1))]}"
  printf 'MODULE_%s_SHA256=%s\n' "$var" "${got_hashes[$((i + 1))]}"
  printf 'MODULE_%s_BYTES=%s\n' "$var" "$(size_of "${dests[$((i + 1))]}")"
done

# The tool reference of each unit fetched, after the KEY=value lines. A
# failure here does not undo the verified files; it is reported on stderr.
node - "$manifest" "$key" "${mod_names[@]}" <<'NODE' || printf 'agent-fetch: could not print the tool reference; call __meta.help() in the page instead\n' >&2
const fs = require("fs");
const [file, key, ...mods] = process.argv.slice(2);
const e = JSON.parse(fs.readFileSync(file, "utf8")).helpers[key];
// A line that starts like a delimiter is indented, so the blocks stay unambiguous.
const block = (unit, help) => {
  if (typeof help !== "string" || !help) return;
  const body = help.replace(/[\r\t]/g, " ").split("\n").map((l) => (l.startsWith("HELP_") ? " " + l : l));
  console.log(["HELP_BEGIN " + unit, ...body, "HELP_END"].join("\n"));
};
block("core", e.help);
for (const m of mods) block(m, (e.modules && e.modules[m] || {}).help);
NODE
