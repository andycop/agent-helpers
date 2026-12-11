// Shared logic for tools/build.mjs and tools/verify.mjs. Zero dependencies.
// Every function takes the repository root explicitly so tests can run the
// same code against a scratch copy of the repo.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// The exact marker from the spec skeleton (section 5). It must appear once.
export const MARKER = "/* _lib/guard.js and _lib/dom.js are inlined here by the build */";
export const LIB_FILES = ["guard.js", "dom.js"];

export class BuildError extends Error {}

export function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

export function readText(path) {
  // Normalise line endings so the dist bytes, and therefore the hash, do not
  // depend on the checkout platform.
  return readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
}

// ---------------------------------------------------------------------------
// Lint (R5 and R6)
//
// The lint scans the raw text of every input file and of the dist, comments
// and strings included. That is deliberate: a comment or help string that
// names a banned API must be reworded. It is a tripwire, not a proof; code
// review (CODEOWNERS) is the real control, because string building such as
// window["fe" + "tch"] is not caught by any pattern list.
//
// There is no allowlist. R5 permits a same-origin request wrapper, but no
// helper needs one yet, so none exists. Adding one must be an explicit,
// reviewed change here (for example an exemption keyed to one file in _lib),
// never a comment-based opt-out inside a helper.
// ---------------------------------------------------------------------------

export const LINT_RULES = [
  // R5: no network or code loading
  { rule: "R5", re: /\bfetch\b/, why: "fetch (network access)" },
  { rule: "R5", re: /\bXMLHttpRequest\b/, why: "XMLHttpRequest (network access)" },
  { rule: "R5", re: /\bWebSocket\b/, why: "WebSocket (network access)" },
  { rule: "R5", re: /\bEventSource\b/, why: "EventSource (network access)" },
  { rule: "R5", re: /\bsendBeacon\b/, why: "sendBeacon (network access)" },
  { rule: "R5", re: /\bImage\s*\(/, why: "Image() (beacon via image load)" },
  { rule: "R5", re: /\.src\s*=(?!=)/, why: ".src = (beacon or remote load)" },
  { rule: "R5", re: /\.srcset\s*=(?!=)/, why: ".srcset = (beacon or remote load)" },
  { rule: "R5", re: /setAttribute\s*\(\s*["'`](?:src|srcset)["'`]/, why: "setAttribute(src) (beacon or remote load)" },
  { rule: "R5", re: /createElement\s*\(\s*["'`](?:script|img|iframe|link|object|embed|audio|video|source)["'`]/i, why: "createElement of a loading element" },
  { rule: "R5", re: /\bimport\s*\(/, why: "dynamic import()" },
  { rule: "R5", re: /\bimportScripts\b/, why: "importScripts" },
  // Extra: dynamic code would let a helper sidestep every rule above.
  { rule: "R5", re: /\beval\s*\(/, why: "eval() (dynamic code defeats the lint)" },
  { rule: "R5", re: /\bFunction\s*\(/, why: "Function() constructor (dynamic code defeats the lint)" },
  // R6: no credentials
  { rule: "R6", re: /\.\s*cookie\b/, why: "document.cookie (cookie jar)" },
  { rule: "R6", re: /\bcookieStore\b/, why: "cookieStore (cookie jar)" },
  { rule: "R6", re: /passw(?:or)?d/i, why: "password fields / current-password" },
  { rule: "R6", re: /\blocalStorage\b/, why: "localStorage (token storage)" },
  { rule: "R6", re: /\bsessionStorage\b/, why: "sessionStorage (token storage)" },
  { rule: "R6", re: /navigator\s*\.\s*credentials\b/, why: "navigator.credentials" }
];

// Returns a list of { file, line, rule, why, text } findings.
export function lint(source, file) {
  const findings = [];
  const lines = source.split("\n");
  lines.forEach((text, i) => {
    for (const r of LINT_RULES) {
      if (r.re.test(text)) findings.push({ file, line: i + 1, rule: r.rule, why: r.why, text: text.trim().slice(0, 120) });
    }
  });
  return findings;
}

export function formatFindings(findings) {
  return findings.map((f) => `  ${f.file}:${f.line}  [${f.rule}] ${f.why}\n      ${f.text}`).join("\n");
}

// ---------------------------------------------------------------------------
// Shape check: the dist must be one IIFE expression, with no import/export
// and no top-level await. Compiles without running.
// ---------------------------------------------------------------------------

export function checkShape(dist, file) {
  const body = dist.trim();
  if (!/^\(function\s*\(\s*\)\s*\{/.test(body)) throw new BuildError(`${file}: must start with "(function () {" (single IIFE, spec section 5)`);
  if (!/\}\s*\)\s*\(\s*\)\s*;?$/.test(body)) throw new BuildError(`${file}: must end with "})()" (single IIFE, spec section 5)`);
  // Wrapping in parentheses forces a single expression: "(a; b)" and any
  // import/export statement are syntax errors. In a plain Function body,
  // "await x" at the top level is also a syntax error. Nothing is executed.
  const expr = body.replace(/;\s*$/, "");
  try {
    new vm.Script(`(function () { return (\n${expr}\n); })`, { filename: file });
  } catch (e) {
    throw new BuildError(`${file}: is not a single self-contained expression: ${e.message}`);
  }
}

// ---------------------------------------------------------------------------
// Minimal JSON Schema validator. Supports the keywords our two schemas use
// and rejects any other keyword, so a schema change cannot be silently
// under-enforced.
// ---------------------------------------------------------------------------

const ANNOTATIONS = new Set(["$schema", "$id", "title", "description", "$comment", "$defs", "examples", "default"]);
const SUPPORTED = new Set([
  "type", "properties", "required", "additionalProperties", "propertyNames", "items",
  "enum", "const", "pattern", "minLength", "maxLength", "minItems", "uniqueItems", "$ref"
]);

function typeOf(v) {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v;
}

export function validateSchema(value, schema, root = schema, at = "$") {
  const errors = [];
  for (const k of Object.keys(schema)) {
    if (!ANNOTATIONS.has(k) && !SUPPORTED.has(k)) throw new Error(`schema keyword "${k}" at ${at} is not supported by tools/lib.mjs validateSchema`);
  }
  if (schema.$ref) {
    const m = /^#\/\$defs\/([A-Za-z0-9_-]+)$/.exec(schema.$ref);
    if (!m || !root.$defs || !root.$defs[m[1]]) throw new Error(`unresolvable $ref ${schema.$ref}`);
    errors.push(...validateSchema(value, root.$defs[m[1]], root, at));
  }
  const t = typeOf(value);
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const ok = types.some((x) => x === t || (x === "number" && t === "integer"));
    if (!ok) {
      errors.push(`${at}: expected ${types.join(" or ")}, got ${t}`);
      return errors;
    }
  }
  if ("const" in schema && JSON.stringify(value) !== JSON.stringify(schema.const)) errors.push(`${at}: must equal ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) errors.push(`${at}: must be one of ${JSON.stringify(schema.enum)}`);
  if (t === "string") {
    if (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) errors.push(`${at}: ${JSON.stringify(value)} does not match ${schema.pattern}`);
    if (schema.minLength !== undefined && [...value].length < schema.minLength) errors.push(`${at}: shorter than ${schema.minLength}`);
    if (schema.maxLength !== undefined && [...value].length > schema.maxLength) errors.push(`${at}: longer than ${schema.maxLength}`);
  }
  if (t === "array") {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${at}: needs at least ${schema.minItems} item(s)`);
    if (schema.uniqueItems) {
      const seen = new Set(value.map((v) => JSON.stringify(v)));
      if (seen.size !== value.length) errors.push(`${at}: items must be unique`);
    }
    if (schema.items) value.forEach((v, i) => errors.push(...validateSchema(v, schema.items, root, `${at}[${i}]`)));
  }
  if (t === "object") {
    for (const r of schema.required || []) if (!(r in value)) errors.push(`${at}: missing required property "${r}"`);
    const props = schema.properties || {};
    for (const [k, v] of Object.entries(value)) {
      if (schema.propertyNames) errors.push(...validateSchema(k, schema.propertyNames, root, `${at} key ${JSON.stringify(k)}`));
      if (k in props) errors.push(...validateSchema(v, props[k], root, `${at}.${k}`));
      else if (schema.additionalProperties === false) errors.push(`${at}: unexpected property "${k}"`);
      else if (typeof schema.additionalProperties === "object") errors.push(...validateSchema(v, schema.additionalProperties, root, `${at}.${k}`));
    }
  }
  return errors;
}

export function loadSchema(root, name) {
  return JSON.parse(readFileSync(join(root, "schema", name), "utf8"));
}

// ---------------------------------------------------------------------------
// Canonical JSON: sorted object keys, 2-space indent, trailing newline.
// ---------------------------------------------------------------------------

function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = sortKeys(v[k]);
    return out;
  }
  return v;
}

export function canonicalJSON(v) {
  return JSON.stringify(sortKeys(v), null, 2) + "\n";
}

// ---------------------------------------------------------------------------
// Helpers on disk
// ---------------------------------------------------------------------------

export function helperDomains(root) {
  const dir = join(root, "helpers");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((d) => !d.startsWith("_") && !d.startsWith(".") && statSync(join(dir, d)).isDirectory())
    .sort();
}

export function distRelPath(domain) {
  return `helpers/${domain}/dist/index.js`;
}

// Build one helper's dist text from src + _lib. Pure: does not write.
export function buildDist(root, domain) {
  const srcFile = `helpers/${domain}/src/index.js`;
  const srcPath = join(root, srcFile);
  if (!existsSync(srcPath)) throw new BuildError(`${srcFile}: missing`);
  const src = readText(srcPath);
  const parts = src.split(MARKER);
  if (parts.length !== 2) throw new BuildError(`${srcFile}: the inline marker must appear exactly once:\n  ${MARKER}`);

  const findings = lint(src, srcFile);
  let libText = "";
  for (const f of LIB_FILES) {
    const libFile = `helpers/_lib/${f}`;
    const text = readText(join(root, libFile));
    findings.push(...lint(text, libFile));
    libText += `/* ---- begin inlined helpers/_lib/${f} (generated by tools/build.mjs, do not edit dist) ---- */\n`;
    libText += text.endsWith("\n") ? text : text + "\n";
    libText += `/* ---- end inlined helpers/_lib/${f} ---- */\n`;
  }
  if (findings.length) throw new BuildError(`lint failed (R5/R6), the build refuses these:\n${formatFindings(findings)}`);

  let dist = parts[0] + libText.replace(/\n$/, "") + parts[1];
  dist = dist.replace(/\s*$/, "\n");
  const distFile = distRelPath(domain);
  const distFindings = lint(dist, distFile);
  if (distFindings.length) throw new BuildError(`lint failed on ${distFile}:\n${formatFindings(distFindings)}`);
  checkShape(dist, distFile);
  return dist;
}

export function loadMeta(root, domain) {
  const file = `helpers/${domain}/meta.json`;
  const path = join(root, file);
  if (!existsSync(path)) throw new BuildError(`${file}: missing (each helper needs meta.json, see schema/helper-meta.schema.json)`);
  let meta;
  try {
    meta = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new BuildError(`${file}: not valid JSON: ${e.message}`);
  }
  const errors = validateSchema(meta, loadSchema(root, "helper-meta.schema.json"));
  if (errors.length) throw new BuildError(`${file}: fails helper-meta.schema.json:\n  ${errors.join("\n  ")}`);
  if (meta.domain !== domain) throw new BuildError(`${file}: domain "${meta.domain}" must equal the directory name "${domain}"`);
  if (!meta.matches.includes(domain)) throw new BuildError(`${file}: matches must include the domain itself`);
  return meta;
}

// ---------------------------------------------------------------------------
// Run a dist in a node:vm context with a faked window/location/document.
// Used by the build (to check what the helper really exposes) and by tests.
// node:vm is not a security boundary; it only runs this repo's own code.
// ---------------------------------------------------------------------------

export function makeContext({ hostname, pathname = "/", ideas, extra = {} } = {}) {
  const ctx = vm.createContext({
    location: { hostname, pathname, href: `https://${hostname}${pathname}` },
    document: { documentElement: null },
    console,
    setTimeout,
    clearTimeout,
    ...extra
  });
  ctx.window = ctx;
  if (ideas !== undefined) ctx.ideas = ideas;
  return ctx;
}

export function runDist(dist, ctx, file = "dist/index.js") {
  return vm.runInContext(dist, ctx, { filename: file });
}

// Plain-data copy across realms, for comparisons.
export function plain(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

function probeExposed(api) {
  const reads = Object.keys(api).filter((k) => k !== "__meta" && k !== "write");
  const writes = Object.keys(api.write || {}).map((k) => `write.${k}`);
  return { reads, writes };
}

function sameList(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function staticConst(src, name) {
  const m = new RegExp(`^\\s*var ${name} = (.+);\\s*$`, "m").exec(src);
  if (!m) return undefined;
  try {
    return JSON.parse(m[1]);
  } catch {
    throw new BuildError(`var ${name} must be a one-line JSON literal so the build can read it`);
  }
}

// Check that meta.json agrees with what the helper declares (static constants
// in src) and with what the built dist actually exposes and accepts (vm run).
export function checkMetaAgainstDist(root, domain, meta, dist) {
  const srcFile = `helpers/${domain}/src/index.js`;
  const src = readText(join(root, srcFile));
  const problems = [];
  const want = { DOMAIN: meta.domain, MATCHES: meta.matches, VERSION: meta.version, READS: meta.reads, WRITES: meta.writes };
  for (const [name, value] of Object.entries(want)) {
    const got = staticConst(src, name);
    if (got === undefined) problems.push(`${srcFile} does not declare var ${name}`);
    else if (!sameList(got, value)) problems.push(`${srcFile} var ${name} = ${JSON.stringify(got)} but meta.json has ${JSON.stringify(value)}`);
  }
  const prefix = staticConst(src, "PATH_PREFIX");
  if ((prefix ?? null) !== (meta.pathPrefix ?? null)) {
    problems.push(`${srcFile} var PATH_PREFIX = ${JSON.stringify(prefix)} but meta.json pathPrefix is ${JSON.stringify(meta.pathPrefix)}`);
  }

  const goodPath = meta.pathPrefix || "/";
  for (const host of meta.matches) {
    const ctx = makeContext({ hostname: host, pathname: goodPath });
    const res = plain(runDist(dist, ctx, distRelPath(domain)));
    if (!res || res.ok !== true) {
      problems.push(`dist does not install on ${host}${goodPath}: ${JSON.stringify(res)}`);
      continue;
    }
    const api = ctx.__agentHelpers && ctx.__agentHelpers[domain];
    if (!api) {
      problems.push(`dist reported ok on ${host} but nothing is at window.__agentHelpers["${domain}"]`);
      continue;
    }
    const m = api.__meta;
    if (m.domain !== meta.domain) problems.push(`__meta.domain ${m.domain} != meta.json ${meta.domain}`);
    if (m.version !== meta.version) problems.push(`__meta.version ${m.version} != meta.json ${meta.version}`);
    if (!sameList(plain(m.reads), meta.reads)) problems.push(`__meta.reads ${JSON.stringify(plain(m.reads))} != meta.json ${JSON.stringify(meta.reads)}`);
    if (!sameList(plain(m.writes), meta.writes)) problems.push(`__meta.writes ${JSON.stringify(plain(m.writes))} != meta.json ${JSON.stringify(meta.writes)}`);
    const ex = probeExposed(api);
    if (!sameList([...ex.reads].sort(), [...meta.reads].sort())) problems.push(`exposed reads ${JSON.stringify(ex.reads)} != meta.json reads`);
    if (!sameList([...ex.writes].sort(), [...meta.writes].sort())) problems.push(`exposed writes ${JSON.stringify(ex.writes)} != meta.json writes`);
    if (typeof m.help !== "function" || typeof m.help() !== "string" || !m.help().length) problems.push(`__meta.help() must return a non-empty string`);
  }

  // Behavioural guard checks: inert on a host not in matches and, when a
  // prefix is declared, on a path outside it (R4).
  const outsiders = [{ hostname: "not-a-match.invalid", pathname: goodPath }];
  if (meta.pathPrefix && meta.pathPrefix !== "/") outsiders.push({ hostname: meta.matches[0], pathname: "/" });
  for (const o of outsiders) {
    const ctx = makeContext(o);
    const res = plain(runDist(dist, ctx, distRelPath(domain)));
    if (!res || res.ok !== false || res.reason !== "wrong-host" || ctx.__agentHelpers !== undefined) {
      problems.push(`dist is not inert on ${o.hostname}${o.pathname}: returned ${JSON.stringify(res)}`);
    }
  }
  if (problems.length) throw new BuildError(`helpers/${domain}: meta.json disagrees with the helper:\n  ${problems.join("\n  ")}`);
}

// The manifest entry fields that come straight from meta.json and the dist.
export function entryFromMeta(meta, distBytes) {
  const e = {
    path: distRelPath(meta.domain),
    sha256: sha256(distBytes),
    version: meta.version,
    matches: meta.matches,
    summary: meta.summary,
    reads: meta.reads,
    writes: meta.writes,
    requiresAuth: meta.requiresAuth
  };
  if (meta.pathPrefix) e.pathPrefix = meta.pathPrefix;
  return e;
}

export function nowParts(env = process.env) {
  // SOURCE_DATE_EPOCH (seconds) pins the clock for reproducible builds.
  const d = env.SOURCE_DATE_EPOCH ? new Date(Number(env.SOURCE_DATE_EPOCH) * 1000) : new Date();
  const iso = d.toISOString().replace(/\.\d{3}Z$/, "Z");
  return { dateTime: iso, date: iso.slice(0, 10) };
}
