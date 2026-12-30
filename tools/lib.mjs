// Shared logic for tools/build.mjs and tools/verify.mjs. Zero dependencies.
// Every function takes the repository root explicitly so tests can run the
// same code against a scratch copy of the repo.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { StripError, stripJs } from "./strip.mjs";

export { stripJs };

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// The inline marker from the spec skeleton (section 5). It must appear once,
// and it names the _lib files the helper needs, which are inlined in the
// order given. The spec's own wording, which inlines both, is:
export const MARKER = "/* _lib/guard.js and _lib/dom.js are inlined here by the build */";
// A helper that needs only the guard writes:
//   /* _lib/guard.js is inlined here by the build */
// guard.js is always required in a core (R4, R10); a core that has modules
// also names _lib/register.js. A module (src/tools/<name>.js) writes:
//   /* _lib/module.js is inlined here by the build */
export const MARKER_RE = /\/\* (_lib\/[a-z0-9_-]+\.js(?:(?:, | and )_lib\/[a-z0-9_-]+\.js)*) (?:is|are) inlined here by the build \*\//g;
export const LIB_FILES = ["guard.js", "dom.js", "sameorigin.js", "register.js", "module.js", "fields.js", "local.js"];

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
// One explicit allowlist (LINT_ALLOW below): R5 permits "an allowlisted
// same-origin wrapper", and that wrapper is helpers/_lib/sameorigin.js. Only
// that exact file may use the network identifier, and only that one rule is
// lifted for it. A helper's own src that uses the same identifier still fails.
// Any change to the allowlist is a reviewed change here, never a comment-based
// opt-out inside a helper.
// ---------------------------------------------------------------------------

export const LINT_RULES = [
  // R5: no network or code loading
  // (?!-): the hyphenated word "fetch-failed", a result reason, is not a use.
  { rule: "R5", key: "fetch", re: /\bfetch\b(?!-)/, why: "fetch (network access)" },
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

// The allowlist: repository-relative file path -> rule keys lifted for that
// file alone. Keep it this narrow.
export const LINT_ALLOW = Object.freeze({
  "helpers/_lib/sameorigin.js": Object.freeze(["fetch"])
});

function allowed(file, rule) {
  const keys = Object.prototype.hasOwnProperty.call(LINT_ALLOW, file) ? LINT_ALLOW[file] : null;
  return !!(keys && rule.key && keys.includes(rule.key));
}

// Returns a list of { file, line, rule, why, text } findings. `file` is the
// repository-relative path; it selects the allowlist entry, if any.
export function lint(source, file) {
  const findings = [];
  const lines = source.split("\n");
  lines.forEach((text, i) => {
    for (const r of LINT_RULES) {
      if (r.re.test(text) && !allowed(file, r)) findings.push({ file, line: i + 1, rule: r.rule, key: r.key, why: r.why, text: text.trim().slice(0, 120) });
    }
  });
  return findings;
}

// The dist is linted again after inlining and stripping. The allowlisted lib
// text is part of the dist, so its allowed identifier shows up there too. A
// dist finding for an allowlisted rule is excused only while the dist holds
// no more occurrences of that rule's pattern than the allowlisted lib files
// themselves do (counted on their stripped text). The authored inputs were
// already linted file by file, so this only stops the allowance from
// covering anything beyond the lib's own uses.
const count = (re, text) => (text.match(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g")) || []).length;

export function lintDist(dist, distFile, libs) {
  const allowedCount = new Map();
  for (const { file, text } of libs) {
    const stripped = stripJs(text);
    for (const r of LINT_RULES) {
      if (allowed(file, r)) allowedCount.set(r.key, (allowedCount.get(r.key) || 0) + count(r.re, stripped));
    }
  }
  const excused = new Set();
  for (const r of LINT_RULES) {
    if (r.key && allowedCount.has(r.key) && count(r.re, dist) <= allowedCount.get(r.key)) excused.add(r.key);
  }
  return lint(dist, distFile).filter((f) => !(f.key && excused.has(f.key)));
}

export function formatFindings(findings) {
  return findings.map((f) => `  ${f.file}:${f.line}  [${f.rule}] ${f.why}\n      ${f.text}`).join("\n");
}

// ---------------------------------------------------------------------------
// Shape check: the dist must be one IIFE expression, with no import/export
// and no top-level await. Compiles without running.
// ---------------------------------------------------------------------------

// The one-line header comment the build puts at the top of every dist.
export const HEADER_RE = /^\/\* [^\n]*?\*\/\n/;

export function distHeader(domain, version, module) {
  const what = module ? `${domain} ${version} module ${module}` : `${domain} ${version}`;
  return `/* agent-helpers ${what}: generated by tools/build.mjs from src and _lib, do not edit */\n`;
}

export function checkShape(dist, file) {
  const body = dist.replace(HEADER_RE, "").trim();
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
  "enum", "const", "pattern", "minLength", "maxLength", "minItems", "uniqueItems", "minimum", "$ref"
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
  if ((t === "integer" || t === "number") && schema.minimum !== undefined && value < schema.minimum) errors.push(`${at}: less than ${schema.minimum}`);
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
//
// A helper is either one file (src/index.js -> dist/index.js) or a core plus
// named tool modules: src/index.js is the core and src/tools/<name>.js are
// the modules, built to dist/index.js and dist/tools/<name>.js. meta.json
// declares the modules (name, summary, reads, writes); its own reads and
// writes are the core's. Every rule that applies to a dist (lint, shape,
// template safety, printable escapes, maxDistBytes) applies to each file on
// its own, because each is typed into the page on its own.
// ---------------------------------------------------------------------------

// A site helper is named by its hostname. A generic helper works on any site,
// so it is named by an id that starts with an underscore: an underscore can
// never appear in a hostname, so an id cannot collide with a site. The one
// other underscore directory is _lib, the shared source files.
export const LIB_DIR = "_lib";
export const isGeneric = (domain) => domain.startsWith("_");

// Two unrelated hosts the build installs a generic helper on. It has no
// matches list to take a host from, and no foreign host to be inert on.
export const PROBE_HOSTS = Object.freeze(["www.first-site.example", "intranet.other.test"]);
export const hostsFor = (meta) => (meta.anyHost ? PROBE_HOSTS : meta.matches);

// Local addresses. A site helper with "local": true in meta.json also runs on
// them (at any path), through _lib/local.js; every other site helper must be
// inert there. The build checks both on these.
export const LOCAL_HOSTS = Object.freeze(["localhost", "app.localhost", "127.0.0.1", "192.168.1.20", "[::1]"]);

export function helperDomains(root) {
  const dir = join(root, "helpers");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((d) => d !== LIB_DIR && !d.startsWith(".") && statSync(join(dir, d)).isDirectory())
    .sort();
}

// The unit name the agent-side snippets use for a core. No module may take it.
export const CORE_UNIT = "core";
export const MODULE_NAME_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

export function distRelPath(domain, module) {
  return module ? `helpers/${domain}/dist/tools/${module}.js` : `helpers/${domain}/dist/index.js`;
}

export function srcRelPath(domain, module) {
  return module ? `helpers/${domain}/src/tools/${module}.js` : `helpers/${domain}/src/index.js`;
}

// The module names a helper declares, in meta.json order.
export function moduleNames(meta) {
  return (meta.modules || []).map((m) => m.name);
}

// Module files present on disk under src/tools or dist/tools (names, sorted).
export function moduleFilesOnDisk(root, domain, where) {
  const dir = join(root, "helpers", domain, where, "tools");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".js")).map((f) => f.slice(0, -3)).sort();
}

// Which _lib files a marker asks for, and where the marker is. A core must
// inline _lib/guard.js (R4, R10). A module must inline _lib/module.js (its
// own host assertion and the core lookup) and must not inline the core-only
// files guard.js and register.js.
export function parseMarker(src, srcFile, kind = "core") {
  const hits = [...src.matchAll(MARKER_RE)];
  if (hits.length !== 1) {
    throw new BuildError(`${srcFile}: the inline marker must appear exactly once (found ${hits.length}), for example:\n  ${kind === "module" ? "/* _lib/module.js is inlined here by the build */" : MARKER}`);
  }
  const files = hits[0][1].split(/, | and /).map((f) => f.replace(/^_lib\//, ""));
  for (const f of files) {
    if (!LIB_FILES.includes(f)) throw new BuildError(`${srcFile}: the marker names _lib/${f}, which is not one of ${LIB_FILES.map((x) => "_lib/" + x).join(", ")}`);
  }
  if (new Set(files).size !== files.length) throw new BuildError(`${srcFile}: the marker names a _lib file twice`);
  if (kind === "module") {
    if (!files.includes("module.js")) throw new BuildError(`${srcFile}: a module's marker must include _lib/module.js (R4 for every injected file)`);
    for (const f of ["guard.js", "register.js"]) if (files.includes(f)) throw new BuildError(`${srcFile}: a module must not inline _lib/${f}; it is core-only`);
  } else {
    if (!files.includes("guard.js")) throw new BuildError(`${srcFile}: the marker must include _lib/guard.js (R4, R10)`);
    if (files.includes("module.js")) throw new BuildError(`${srcFile}: a core must not inline _lib/module.js; it is for src/tools/<module>.js`);
  }
  return { files, index: hits[0].index, length: hits[0][0].length };
}

// Agents wrap each dist in a String.raw template literal to hash-check their
// own transcription before evaluating it, so a backtick or "${" anywhere in
// the dist would end or interpolate that literal.
export function checkTemplateSafe(dist, file) {
  const lines = dist.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const col = lines[i].search(/`|\$\{/);
    if (col !== -1) {
      throw new BuildError(
        `${file}:${i + 1}: the dist contains a backtick or "\${" (column ${col + 1}). Agents wrap the dist in a String.raw template ` +
          `literal to hash-check it, so neither may appear anywhere in it. Use quoted strings and + concatenation in src, ` +
          `or build the character at run time (for example String.fromCharCode(96) for a backtick, "$" + "{" for the other).\n      ${lines[i].trim().slice(0, 120)}`
      );
    }
  }
}

// Escapes for printable characters. Measured in a real agent session: a
// "\u" escape for a printable character is decoded to the literal character
// somewhere between the agent and the page, so the text the agent typed no
// longer hashes to the verified file and the in-page hash check refuses it.
// Escapes for control characters (below U+0020, and U+007F) arrive intact and
// stay allowed. The check also covers the "\u{...}" and "\x.." forms, which
// spell the same characters. It looks at the raw text, strings, regexes and
// all, and does not try to tell an escape from an escaped backslash: either
// way the six characters are what the agent has to type.
export const ESCAPE_RE = /\\(?:u([0-9a-fA-F]{4})|u\{([0-9a-fA-F]{1,6})\}|x([0-9a-fA-F]{2}))/g;

export function checkPrintableEscapes(dist, file) {
  const lines = dist.split("\n");
  for (let i = 0; i < lines.length; i++) {
    for (const m of lines[i].matchAll(ESCAPE_RE)) {
      const cp = parseInt(m[1] || m[2] || m[3], 16);
      if (cp >= 0x20 && cp !== 0x7f) {
        throw new BuildError(
          `${file}:${i + 1}: the dist contains the escape ${m[0]} for a printable character (column ${m.index + 1}). Such escapes are ` +
            `decoded to the literal character between the agent and the page, which breaks the agent's hash check of its typed copy. ` +
            `Build the character at run time instead (for example String.fromCharCode(0x${cp.toString(16)})); escapes for control ` +
            `characters below \\u0020 and \\u007f are fine.\n      ${lines[i].trim().slice(0, 120)}`
        );
      }
    }
  }
}

// Build one dist file (the core when module is undefined) from its src and
// the _lib files its marker names. Pure: does not write.
// Steps: inline the named _lib files at the marker, lint the authored inputs
// (comments included), strip comments and blank lines, add the header line,
// then lint the result again and check it is template-safe, free of printable
// escapes and one IIFE.
export function buildDist(root, domain, module) {
  const srcFile = srcRelPath(domain, module);
  const srcPath = join(root, srcFile);
  if (!existsSync(srcPath)) throw new BuildError(`${srcFile}: missing`);
  const src = readText(srcPath);
  const marker = parseMarker(src, srcFile, module ? "module" : "core");
  if (isGeneric(domain) && marker.files.includes("sameorigin.js")) {
    throw new BuildError(`${srcFile}: a generic helper must not inline _lib/sameorigin.js: it runs on any site, so it makes no network request at all`);
  }

  const findings = lint(src, srcFile);
  let libText = "";
  const libs = [];
  for (const f of marker.files) {
    const libFile = `helpers/_lib/${f}`;
    const text = readText(join(root, libFile));
    findings.push(...lint(text, libFile));
    libs.push({ file: libFile, text });
    libText += text.endsWith("\n") ? text : text + "\n";
  }
  if (findings.length) throw new BuildError(`lint failed (R5/R6), the build refuses these:\n${formatFindings(findings)}`);

  const joined = src.slice(0, marker.index) + libText + src.slice(marker.index + marker.length);
  let body;
  try {
    body = stripJs(joined);
  } catch (e) {
    if (e instanceof StripError) throw new BuildError(`${srcFile} (with _lib inlined): cannot strip comments: ${e.message}`);
    throw e;
  }
  const version = staticConst(src, "VERSION");
  if (typeof version !== "string") throw new BuildError(`${srcFile}: var VERSION must be a one-line JSON string literal`);
  const dist = distHeader(domain, version, module) + body;
  const distFile = distRelPath(domain, module);
  const distFindings = lintDist(dist, distFile, libs);
  if (distFindings.length) throw new BuildError(`lint failed on ${distFile}:\n${formatFindings(distFindings)}`);
  checkTemplateSafe(dist, distFile);
  checkPrintableEscapes(dist, distFile);
  checkShape(dist, distFile);
  return dist;
}

// Every dist file of a helper: { core, modules: { name: text } }.
export function buildHelper(root, domain, meta) {
  const modules = {};
  for (const name of moduleNames(meta)) modules[name] = buildDist(root, domain, name);
  return { core: buildDist(root, domain), modules };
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
  if (isGeneric(domain)) {
    if (meta.anyHost !== true) throw new BuildError(`${file}: "${domain}" starts with an underscore, so it is a generic helper and needs "anyHost": true`);
    if (meta.matches.length) throw new BuildError(`${file}: a generic helper works on any host, so matches must be []`);
    if (meta.pathPrefix !== undefined) throw new BuildError(`${file}: a generic helper cannot have a pathPrefix`);
    if (meta.local !== undefined) throw new BuildError(`${file}: a generic helper works on any host already, so it cannot set local`);
  } else if (meta.anyHost !== undefined) {
    throw new BuildError(`${file}: only a generic helper (an id that starts with an underscore) may set anyHost`);
  } else if (!meta.matches.includes(domain)) throw new BuildError(`${file}: matches must include the domain itself`);

  // Modules: unique names, not the reserved core unit name, tools that no
  // other module or the core already declares, and exactly one src file each.
  const names = moduleNames(meta);
  if (new Set(names).size !== names.length) throw new BuildError(`${file}: a module name appears twice`);
  if (names.includes(CORE_UNIT)) throw new BuildError(`${file}: "${CORE_UNIT}" is reserved for the core and cannot name a module`);
  const owner = new Map();
  for (const t of [...meta.reads, ...meta.writes]) owner.set(t, "the core");
  for (const m of meta.modules || []) {
    for (const t of [...m.reads, ...m.writes]) {
      if (owner.has(t)) throw new BuildError(`${file}: module ${m.name} declares ${t}, which ${owner.get(t)} already declares`);
      owner.set(t, `module ${m.name}`);
    }
  }
  const onDisk = moduleFilesOnDisk(root, domain, "src");
  for (const n of onDisk) if (!names.includes(n)) throw new BuildError(`${srcRelPath(domain, n)}: not declared in ${file} modules`);
  for (const n of names) if (!onDisk.includes(n)) throw new BuildError(`${file}: module ${n} has no ${srcRelPath(domain, n)}`);
  return meta;
}

// The whole helper as meta.json describes it: core tools then each module's,
// in meta.json order. This is the order __meta.reads has once every module
// is loaded in that order.
export function unionTools(meta) {
  const reads = [...meta.reads];
  const writes = [...meta.writes];
  for (const m of meta.modules || []) {
    reads.push(...m.reads);
    writes.push(...m.writes);
  }
  return { reads, writes };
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

// Optional per-helper size budget (meta.json maxDistBytes), applied to every
// dist file of the helper on its own: an agent types each file it needs into
// the page, so for some helpers size is part of the contract and going over
// it fails the build rather than shipping.
export function checkDistSize(domain, meta, dist, module) {
  if (meta.maxDistBytes === undefined) return;
  const bytes = Buffer.byteLength(dist, "utf8");
  if (bytes > meta.maxDistBytes) {
    throw new BuildError(
      `${distRelPath(domain, module)} is ${bytes} bytes, over the maxDistBytes budget of ${meta.maxDistBytes} in helpers/${domain}/meta.json ` +
        `(${bytes - meta.maxDistBytes} bytes too many; the budget applies to each dist file). Make that file smaller (help text, inlined ` +
        `_lib files, code, or move tools into a module); raising the budget is a reviewed decision.`
    );
  }
}

// Check the API one install exposes against an expected tool list.
function checkApi(api, reads, writes, at, problems) {
  const m = api.__meta;
  if (!sameList(plain(m.reads), reads)) problems.push(`${at}: __meta.reads ${JSON.stringify(plain(m.reads))} != ${JSON.stringify(reads)}`);
  if (!sameList(plain(m.writes), writes)) problems.push(`${at}: __meta.writes ${JSON.stringify(plain(m.writes))} != ${JSON.stringify(writes)}`);
  const ex = probeExposed(api);
  if (!sameList([...ex.reads].sort(), [...reads].sort())) problems.push(`${at}: exposed reads ${JSON.stringify(ex.reads)} != ${JSON.stringify(reads)}`);
  if (!sameList([...ex.writes].sort(), [...writes].sort())) problems.push(`${at}: exposed writes ${JSON.stringify(ex.writes)} != ${JSON.stringify(writes)}`);
  if (typeof m.help !== "function" || typeof m.help() !== "string" || !m.help().length) problems.push(`${at}: __meta.help() must return a non-empty string`);
}

// Check that meta.json agrees with what the helper declares (static constants
// in each src) and with what the built dist files actually expose and accept
// (vm run). files is { core, modules: { name: text } }.
export function checkMetaAgainstDist(root, domain, meta, files) {
  const { core: dist, modules: modDists = {} } = typeof files === "string" ? { core: files } : files;
  const mods = meta.modules || [];
  checkDistSize(domain, meta, dist);
  for (const m of mods) {
    if (typeof modDists[m.name] !== "string") throw new BuildError(`${distRelPath(domain, m.name)}: missing`);
    checkDistSize(domain, meta, modDists[m.name], m.name);
  }
  const problems = [];

  const constants = (file, want) => {
    const src = readText(join(root, file));
    for (const [name, value] of Object.entries(want)) {
      const got = staticConst(src, name);
      if (got === undefined) problems.push(`${file} does not declare var ${name}`);
      else if (!sameList(got, value)) problems.push(`${file} var ${name} = ${JSON.stringify(got)} but meta.json has ${JSON.stringify(value)}`);
    }
    // A generic helper says so in its own source; a site helper must not.
    if ((staticConst(src, "ANY_HOST") ?? false) !== (meta.anyHost ?? false)) {
      problems.push(meta.anyHost ? `${file} must declare var ANY_HOST = true (meta.json has anyHost)` : `${file} declares var ANY_HOST but meta.json has no anyHost`);
    }
    // local in meta.json and _lib/local.js in the file go together.
    if (parseMarker(src, file, want.MODULE ? "module" : "core").files.includes("local.js") !== (meta.local ?? false)) {
      problems.push(meta.local ? `${file} must inline _lib/local.js (meta.json has local)` : `${file} inlines _lib/local.js but meta.json has no local`);
    }
    const prefix = staticConst(src, "PATH_PREFIX");
    if ((prefix ?? null) !== (meta.pathPrefix ?? null)) {
      problems.push(`${file} var PATH_PREFIX = ${JSON.stringify(prefix)} but meta.json pathPrefix is ${JSON.stringify(meta.pathPrefix)}`);
    }
  };
  const shared = { DOMAIN: meta.domain, MATCHES: meta.matches, VERSION: meta.version };
  constants(srcRelPath(domain), { ...shared, READS: meta.reads, WRITES: meta.writes });
  for (const m of mods) constants(srcRelPath(domain, m.name), { ...shared, MODULE: m.name, READS: m.reads, WRITES: m.writes });

  // A dist that throws while it installs is a problem to report, not a crash.
  const run = (text, ctx, module) => {
    try {
      return plain(runDist(text, ctx, distRelPath(domain, module)));
    } catch (e) {
      return { threw: String((e && e.message) || e) };
    }
  };
  const goodPath = meta.pathPrefix || "/";
  const hosts = hostsFor(meta);
  const sites = [...hosts.map((h) => [h, goodPath]), ...(meta.local ? LOCAL_HOSTS.map((h) => [h, "/"]) : [])];
  for (const [host, path] of sites) {
    const ctx = makeContext({ hostname: host, pathname: path });
    const res = run(dist, ctx);
    if (!res || res.ok !== true) {
      problems.push(`dist does not install on ${host}${path}: ${JSON.stringify(res)}`);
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
    checkApi(api, meta.reads, meta.writes, `core on ${host}`, problems);
    if (!mods.length) continue;

    // Modules, loaded one by one in meta.json order: each adds exactly its
    // own tools, and __meta and help() follow.
    if (typeof api.__register !== "function" || !api.__core) problems.push(`core on ${host}: a helper with modules must expose __register and __core (inline _lib/register.js)`);
    const reads = [...meta.reads];
    const writes = [...meta.writes];
    const loaded = [];
    let help = m.help();
    for (const mod of mods) {
      const r = run(modDists[mod.name], ctx, mod.name);
      const added = [...mod.reads, ...mod.writes];
      if (!r || r.ok !== true || r.module !== mod.name || !sameList(r.added, added)) {
        problems.push(`module ${mod.name} on ${host}: expected { ok: true, module: "${mod.name}", added: ${JSON.stringify(added)} }, got ${JSON.stringify(r)}`);
        continue;
      }
      reads.push(...mod.reads);
      writes.push(...mod.writes);
      loaded.push(mod.name);
      checkApi(api, reads, writes, `after module ${mod.name} on ${host}`, problems);
      if (!sameList(plain(api.__meta.modules), loaded)) problems.push(`after module ${mod.name}: __meta.modules is ${JSON.stringify(plain(api.__meta.modules))}`);
      const h = api.__meta.help();
      if (!(h.length > help.length && h.startsWith(help))) problems.push(`module ${mod.name}: help() must grow by the module's own lines`);
      help = h;
    }
    // Evaluating a module again replaces it: nothing changes.
    const again = run(modDists[mods[0].name], ctx, mods[0].name);
    if (!again || again.ok !== true) problems.push(`module ${mods[0].name}: a second evaluation failed: ${JSON.stringify(again)}`);
    checkApi(api, reads, writes, `after evaluating module ${mods[0].name} twice on ${host}`, problems);
    if (api.__meta.help() !== help) problems.push(`module ${mods[0].name}: a second evaluation changed help()`);
    const union = unionTools(meta);
    if (!sameList(reads, union.reads) || !sameList(writes, union.writes)) problems.push(`all modules loaded: tools ${JSON.stringify([reads, writes])} != the union ${JSON.stringify([union.reads, union.writes])}`);
  }

  // Behavioural guard checks: every file is inert on a host not in matches,
  // on a local address unless meta.json says local, and, when a prefix is
  // declared, on a path outside it (R4). A generic helper has no foreign
  // host: the loop above installed it on two instead.
  const outsiders = meta.anyHost ? [] : [{ hostname: "not-a-match.invalid", pathname: goodPath }];
  if (!meta.anyHost && !meta.local) outsiders.push(...LOCAL_HOSTS.map((h) => ({ hostname: h, pathname: goodPath })));
  if (meta.pathPrefix && meta.pathPrefix !== "/") outsiders.push({ hostname: meta.matches[0], pathname: "/" });
  for (const o of outsiders) {
    for (const [name, text] of [[undefined, dist], ...mods.map((m) => [m.name, modDists[m.name]])]) {
      const ctx = makeContext(o);
      const res = run(text, ctx, name);
      if (!res || res.ok !== false || res.reason !== "wrong-host" || ctx.__agentHelpers !== undefined) {
        problems.push(`${distRelPath(domain, name)} is not inert on ${o.hostname}${o.pathname}: returned ${JSON.stringify(res)}`);
      }
    }
  }
  // A module without its core, or with a core of another version, refuses
  // and leaves the page as it was.
  for (const mod of mods) {
    const ctx = makeContext({ hostname: hosts[0], pathname: goodPath });
    const res = run(modDists[mod.name], ctx, mod.name);
    if (!res || res.reason !== "no-core" || ctx.__agentHelpers !== undefined) problems.push(`module ${mod.name} without the core: expected no-core, got ${JSON.stringify(res)}`);
    const ctx2 = makeContext({ hostname: hosts[0], pathname: goodPath });
    const other = { __meta: { domain, version: "0.0.0-other", reads: [], writes: [], help: () => "x" } };
    Object.defineProperty(other, "__core", { value: {} });
    Object.defineProperty(other, "__register", { value: () => ({ ok: true }) });
    ctx2.__agentHelpers = { [domain]: other };
    const res2 = run(modDists[mod.name], ctx2, mod.name);
    if (!res2 || res2.reason !== "core-version") problems.push(`module ${mod.name} with a core of another version: expected core-version, got ${JSON.stringify(res2)}`);
  }
  if (problems.length) throw new BuildError(`helpers/${domain}: meta.json disagrees with the helper:\n  ${problems.join("\n  ")}`);
}

// Each unit's tool reference, taken from the built files: the core's
// __meta.help() after installing the core alone, and for each module the
// lines that module adds to help() when it is loaded on top of a fresh core.
// Recorded in the manifest so tools/agent-fetch.sh can print the reference
// in the shell (some browser tools block __meta.help() output). files is
// { core, modules: { name: text } }; run after checkMetaAgainstDist.
export function helpTexts(domain, meta, files) {
  const fresh = () => {
    const ctx = makeContext({ hostname: hostsFor(meta)[0], pathname: meta.pathPrefix || "/" });
    runDist(files.core, ctx, distRelPath(domain));
    const api = ctx.__agentHelpers && ctx.__agentHelpers[domain];
    if (!api) throw new BuildError(`${distRelPath(domain)}: does not install, so its help cannot be read`);
    return { ctx, api };
  };
  const core = String(fresh().api.__meta.help());
  const modules = {};
  for (const m of meta.modules || []) {
    const { ctx, api } = fresh();
    runDist(files.modules[m.name], ctx, distRelPath(domain, m.name));
    const h = String(api.__meta.help());
    if (!h.startsWith(core + "\n") || h.length <= core.length + 1) throw new BuildError(`${distRelPath(domain, m.name)}: help() does not add the module's own lines after the core's`);
    modules[m.name] = h.slice(core.length + 1);
  }
  return { core, modules };
}

// The manifest entry fields that come straight from meta.json and the dist
// files. path/sha256/bytes describe the core; reads/writes are the union of
// the core and every module (what the helper can do at most); coreReads is
// what the core alone installs; modules lists each module file. help (from
// helpTexts) is each unit's tool reference.
export function entryFromMeta(meta, coreBytes, moduleBytes = {}, help = { core: "", modules: {} }) {
  const union = unionTools(meta);
  const modules = {};
  for (const m of meta.modules || []) {
    const b = moduleBytes[m.name];
    modules[m.name] = { path: distRelPath(meta.domain, m.name), sha256: sha256(b), bytes: b.length, summary: m.summary, reads: m.reads, writes: m.writes, help: help.modules[m.name] };
  }
  const e = {
    path: distRelPath(meta.domain),
    sha256: sha256(coreBytes),
    bytes: coreBytes.length,
    version: meta.version,
    matches: meta.matches,
    summary: meta.summary,
    reads: union.reads,
    writes: union.writes,
    coreReads: meta.reads,
    help: help.core,
    modules,
    requiresAuth: meta.requiresAuth
  };
  if (meta.anyHost) e.anyHost = true;
  if (meta.local) e.local = true;
  if (meta.pathPrefix) e.pathPrefix = meta.pathPrefix;
  return e;
}

export function nowParts(env = process.env) {
  // SOURCE_DATE_EPOCH (seconds) pins the clock for reproducible builds.
  const d = env.SOURCE_DATE_EPOCH ? new Date(Number(env.SOURCE_DATE_EPOCH) * 1000) : new Date();
  const iso = d.toISOString().replace(/\.\d{3}Z$/, "Z");
  return { dateTime: iso, date: iso.slice(0, 10) };
}
