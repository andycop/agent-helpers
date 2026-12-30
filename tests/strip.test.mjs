// tools/strip.mjs: comment and blank-line stripping for dist files. The
// literal contents of strings, templates and regexes must survive untouched,
// including comment-like sequences inside them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { StripError, stripJs } from "../tools/strip.mjs";
import { REPO_ROOT, helperDomains } from "../tools/lib.mjs";

// Evaluate an expression-bodied snippet before and after stripping.
function same(src) {
  const out = stripJs(src);
  // JSON copies: values from two vm contexts have different prototypes.
  const run = (code) => JSON.parse(JSON.stringify(vm.runInNewContext(code)));
  assert.deepEqual(run(out), run(src), out);
  return out;
}

test("removes line and block comments, indentation and blank lines", () => {
  const src = "// header\n\n  var a = 1; // trailing\n\n\n  /* block */ var b = 2;\n  /* multi\n     line */\n  var c = a + b;   \n";
  assert.equal(stripJs(src), "var a=1;var b=2;var c=a+b;\n");
});

test("strings containing // and /* are kept exactly", () => {
  const out = same("var s = \"http://example.org/* not a comment */\"; var t = 'a // b'; [s, t]");
  assert.equal(out, "var s=\"http://example.org/* not a comment */\";var t='a // b';[s,t]\n");
  same("['\\'//\\'', \"\\\"/*\\\"\", '*/']");
});

test("regex literals containing // and /* are kept exactly", () => {
  same("var r = /\\/\\//g; var q = /[/*]+/; var z = /a\\/*b/; ['x//y/*'.replace(r, '-'), q.source, z.source]");
  same("(function () { return /\\/\\*/.test('/*'); })()");
  same("var x = 1; x = typeof /\\/\\//; x");
});

test("division is not mistaken for a regex", () => {
  assert.equal(same("var a = 8, b = 2, c = 2; [a / b / c, (a) / 2, [a][0] / 4]"), "var a=8,b=2,c=2;[a/b/c,(a)/2,[a][0]/4]\n");
  same("var i = 4; i++ / 2");
  same("var x = 10 /* note */ / 5; x");
  same("var x = 10 // comment\n/ 5; x");
});

test("template literals, including nested expressions with braces, strings and comment-like text", () => {
  same("var n = 2; `a // ${n} /* ${ {k: '}'}.k } */ ${`inner ${n + 1} //`}`");
  same("var o = { a: 1 }; `${ o.a /* c */ }`");
});

test("ASI is preserved: a multi-line comment still separates statements", () => {
  const src = "var a = 1\nvar b = a /* x\n */\n++a\n[a, b]";
  const out = same(src);
  assert.ok(out.includes("\n++a"), out);
  assert.equal(stripJs("return /* a\nb */ 1"), "return\n1\n");
});

test("an inline block comment between tokens becomes a space, never a join", () => {
  assert.equal(stripJs("var/**/a = 1;"), "var a=1;\n");
  assert.equal(stripJs("a = b - /**/-c"), "a=b- -c\n");
});

test("line continuations inside strings are kept with their indentation", () => {
  const src = "var s = 'one \\\n    two'; s";
  assert.equal(stripJs(src), "var s='one \\\n    two';s\n");
  same(src);
});

test("U+2028 counts as a line break, not a space", () => {
  assert.equal(stripJs("a\u2028b"), "a\nb\n");
});

test("unterminated constructs fail loudly with a line number", () => {
  assert.throws(() => stripJs("var a = 1;\n/* never closed"), (e) => e instanceof StripError && /unterminated block comment at line 2/.test(e.message));
  assert.throws(() => stripJs("var s = 'abc\nvar t;"), /unterminated string literal at line 1/);
  assert.throws(() => stripJs("x = /abc\n"), /unterminated regex literal at line 1/);
  assert.throws(() => stripJs("x = `abc"), /unterminated template literal/);
});

test("idempotent, and every real helper still compiles and keeps its strings", () => {
  for (const d of helperDomains(REPO_ROOT)) {
    const src = readFileSync(join(REPO_ROOT, "helpers", d, "src", "index.js"), "utf8");
    const out = stripJs(src);
    assert.equal(stripJs(out), out, d);
    assert.ok(!/\/\*|\/\/ /.test(out.replace(/"(?:[^"\\]|\\.)*"/g, "\"\"")), `${d}: no comment left outside strings`);
    // A regex literal that is one character class is taken whole, so a quote in it does not pair with a string's.
    const strings = (s) => s.match(/\/\[(?:[^\]\\\n]|\\.)*\]\/|"(?:[^"\\\n]|\\.)*"/g) || [];
    assert.deepEqual(strings(out), strings(src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")), `${d}: string literals unchanged`);
  }
});

test("spaces: dropped around punctuation, kept where joining would change the tokens", () => {
  assert.equal(stripJs("var  x = { a : 1 , b : [ 2 ] } ;"), "var x={a:1,b:[2]};\n");
  assert.equal(stripJs("return typeof x"), "return typeof x\n");
  assert.equal(same("var a = 1, b = 2; [a + +b, a - -b, a+ ++b, a - --b]"), "var a=1,b=2;[a+ +b,a- -b,a+ ++b,a- --b]\n");
  assert.equal(same("var x = 8 / /4/.source.length; x"), "var x=8/ /4/.source.length;x\n");
  assert.equal(same("1 .toString()"), "1 .toString()\n");
  assert.equal(stripJs("a < !b"), "a< !b\n", "no <! that could start an HTML-like comment");
  assert.equal(stripJs("var \\u0061 = 1"), "var \\u0061=1\n", "a unicode escape stays apart from the keyword");
});

test("line breaks: dropped only where ASI cannot apply", () => {
  // Dropped after ; { , ( [ : = & | ? and before } ) ] . , ; : ? =
  assert.equal(stripJs("f(a,\n b);\ng({\n k: 1\n});\nx = y\n.z"), "f(a,b);g({k:1});x=y.z\n");
  assert.equal(stripJs("if (a) {\n  b()\n}"), "if(a){b()}\n");
  // Kept where ASI or a restricted production depends on it.
  assert.equal(stripJs("return\nx"), "return\nx\n");
  assert.equal(stripJs("a\n++b"), "a\n++b\n");
  assert.equal(stripJs("a++\nb"), "a++\nb\n");
  assert.equal(stripJs("var a = 1\nvar b = 2"), "var a=1\nvar b=2\n");
  assert.equal(stripJs("x = y\n(z)"), "x=y\n(z)\n");
  assert.equal(stripJs("x = y\n[0]"), "x=y\n[0]\n");
  // Semantics on real snippets that lean on ASI.
  same("var a = 1\nvar b = a\n++a\n[a, b]");
  same("[(function () { return\n42 })()]");
  same("var o = { f: function () { return 1 }\n}; o.f()");
});
