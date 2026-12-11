#!/usr/bin/env bash
# tools/agent-fetch.sh - agent-side loop steps 3 to 6 (spec section 6).
#
# Fetch manifest.json from a pinned commit, look up a hostname, fetch the
# helper's dist file from the same commit, and verify its sha256 before
# anything evaluates it. Runs in the agent's shell, outside the browser, so
# verification never happens in the context being protected.
#
# Usage: agent-fetch.sh <hostname> <output-dir>
#
# Configuration (environment):
#   AGENT_HELPERS_REPO      owner/repo on GitHub
#   AGENT_HELPERS_SHA       full 40-character commit SHA (R2: never a branch or tag)
#   AGENT_HELPERS_BASE_URL  LOCAL PoC ONLY: replaces the pinned base URL, for
#                           example file:///path/to/checkout. Bypasses the pin
#                           and prints a warning. Never set this in a real agent.
#
# Exit codes (one line on stderr for every non-zero code). Every non-zero
# code means: continue the task WITHOUT a helper (R10).
#   0   verified; stdout has KEY=value lines (see below)
#   2   usage or configuration error
#   3   pin refused: AGENT_HELPERS_SHA is not a full 40-hex commit SHA (R2)
#   4   download failed (manifest or helper file)
#   5   manifest unusable (not JSON, wrong schemaVersion, malformed entry)
#   10  no manifest entry for this hostname
#   11  entry status is "broken"
#   12  HASH MISMATCH: hard stop. Do not evaluate, do not retry, tell the user (R3)
#
# On success stdout carries:
#   HELPER_FILE=<absolute path of the verified file>
#   HELPER_DOMAIN=<manifest key = install namespace window.__agentHelpers[<key>]>
#   HELPER_VERSION=<version>
#   HELPER_PATH_PREFIX=<pathPrefix or empty>
#   HELPER_SHA256=<verified hash>
#   HELPER_READS=<comma-separated read tools>
#   HELPER_WRITES=<comma-separated write tools>

set -euo pipefail

EXIT_USAGE=2
EXIT_PIN=3
EXIT_DOWNLOAD=4
EXIT_MANIFEST=5
EXIT_NO_ENTRY=10
EXIT_BROKEN=11
EXIT_HASH=12

die() {
  local code=$1
  shift
  printf 'agent-fetch: %s\n' "$*" >&2
  exit "$code"
}

if [ "$#" -ne 2 ]; then
  die "$EXIT_USAGE" "usage: agent-fetch.sh <hostname> <output-dir>"
fi

host=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')
outdir=$2

host_re='^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'
if ! [[ $host =~ $host_re ]]; then
  die "$EXIT_USAGE" "not a plain hostname: $1"
fi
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

# Step 4: exact hostname lookup. The node script exits 10 (no entry) or 5
# (unusable manifest) and otherwise prints one field per line.
set +e
lookup=$(node - "$manifest" "$host" <<'NODE'
const fs = require("fs");
const [file, host] = process.argv.slice(2);
let m;
try { m = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { console.error("manifest is not valid JSON"); process.exit(5); }
if (!m || m.schemaVersion !== 1 || !m.helpers || typeof m.helpers !== "object") { console.error("manifest has an unexpected shape or schemaVersion"); process.exit(5); }
const hits = Object.entries(m.helpers).filter(([, e]) => e && Array.isArray(e.matches) && e.matches.includes(host));
if (hits.length === 0) process.exit(10);
if (hits.length > 1) { console.error("more than one manifest entry matches " + host); process.exit(5); }
const [key, e] = hits[0];
const ok = typeof e.path === "string" && /^helpers\/[a-z0-9]+([.-][a-z0-9]+)*\/dist\/index\.js$/.test(e.path)
  && typeof e.sha256 === "string" && /^[0-9a-f]{64}$/.test(e.sha256)
  && typeof e.version === "string" && (e.status === "ok" || e.status === "broken")
  && Array.isArray(e.reads) && Array.isArray(e.writes)
  && (e.pathPrefix === undefined || typeof e.pathPrefix === "string");
if (!ok) { console.error("manifest entry " + key + " is malformed"); process.exit(5); }
const clean = (s) => String(s).replace(/[\r\n]/g, "");
console.log([key, e.path, e.sha256, e.version, e.status, e.pathPrefix || "", e.reads.join(","), e.writes.join(",")].map(clean).join("\n"));
NODE
)
rc=$?
set -e
case $rc in
  0) ;;
  10) die "$EXIT_NO_ENTRY" "no helper for $host in the manifest: continue without a helper" ;;
  *) die "$EXIT_MANIFEST" "manifest unusable (lookup exit $rc): continue without a helper" ;;
esac

mapfile -t f <<<"$lookup"
key=${f[0]}
path=${f[1]}
want=${f[2]}
version=${f[3]}
status=${f[4]}
prefix=${f[5]:-}
reads=${f[6]:-}
writes=${f[7]:-}

if [ "$status" = "broken" ]; then
  die "$EXIT_BROKEN" "helper $key is marked broken in the manifest: continue without a helper"
fi

# Step 5: the helper file from the same base. Downloaded under a name an agent
# would not mistake for a verified copy, and only renamed after step 6.
dest="$outdir/$key/index.js"
mkdir -p "$outdir/$key"
unverified="$outdir/$key/.index.js.unverified"
rm -f "$unverified"
fetch "$base/$path" "$unverified" 2>/dev/null || {
  rm -f "$unverified"
  die "$EXIT_DOWNLOAD" "could not download $base/$path"
}

# Step 6: verify before anything can evaluate it.
got=$(hash_file "$unverified")
if [ "$got" != "$want" ]; then
  rm -f "$unverified"
  die "$EXIT_HASH" "HASH MISMATCH for $key: manifest $want, downloaded $got. HARD STOP: do not evaluate, do not retry, tell the user (R3)"
fi
mv -f "$unverified" "$dest"

printf 'HELPER_FILE=%s\n' "$dest"
printf 'HELPER_DOMAIN=%s\n' "$key"
printf 'HELPER_VERSION=%s\n' "$version"
printf 'HELPER_PATH_PREFIX=%s\n' "$prefix"
printf 'HELPER_SHA256=%s\n' "$got"
printf 'HELPER_READS=%s\n' "$reads"
printf 'HELPER_WRITES=%s\n' "$writes"
