// Comment and whitespace stripper for dist files. Zero dependencies.
//
// Why: an agent passes the dist to the browser as text on every install, at
// roughly one token per 3 to 4 bytes, so comments in the dist are pure cost.
// The authored src and _lib keep their comments; only the generated dist is
// stripped, and the hash is taken over the stripped bytes.
//
// What it does, and nothing more:
//   - removes // and /* */ comments (a block comment that spans lines becomes
//     a newline, one that does not becomes a space, so ASI and token
//     boundaries are unchanged)
//   - removes indentation, trailing whitespace and blank lines
//   - drops spaces between tokens unless they are needed to keep two tokens
//     apart (see spaceNeeded), and collapses the ones it keeps to one space
//   - drops a line break only where it cannot matter to automatic semicolon
//     insertion (see lineBreakNeeded): after ; { , ( [ : = & | ? and before
//     } ) ] . , ; : ? =. Every other line break is kept, so a statement that
//     relies on ASI still ends where it did.
// It never renames identifiers and never touches the inside of a string,
// template or regex literal.
//
// How: a small scanner that tracks string literals, template literals
// (including nested ${ } expressions), regex literals and comments. A slash
// starts a regex when the previous significant token cannot end an expression
// (an operator, an opening bracket, a keyword such as return, or the start of
// input). After ")" and "]" and identifiers it is division. After "}" it is
// treated as a regex: when that guess is wrong the scan fails loudly with an
// unterminated regex error rather than silently miscompiling, and the build
// also recompiles the result.

export class StripError extends Error {}

const REGEX_KEYWORDS = new Set([
  "return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw",
  "case", "do", "else", "yield", "await"
]);

const SPACE = /[ \t\f\v\u00a0\ufeff]/;
// U+2028 and U+2029 are line terminators in JavaScript, so they count as newlines.
const LINE_SEP = /[\u2028\u2029]/;
const WORD_CHAR = /[A-Za-z0-9_$\u0080-\uffff]/;
// Unicode space separators (U+1680, U+2000-U+200A, U+202F, U+205F, U+3000) are
// whitespace in JavaScript; they and the line separators are not word characters.
const UNICODE_SPACE = /[\u1680\u2000-\u200a\u202f\u205f\u3000]/;
const WORD = { test: (ch) => WORD_CHAR.test(ch) && !SPACE.test(ch) && !LINE_SEP.test(ch) && !UNICODE_SPACE.test(ch) };

// Whether the space between two tokens must stay. It does between two word
// characters (keywords, identifiers, numbers, and a backslash, which can start
// a unicode escape inside an identifier), and where joining would form a
// different token: "+ +" and "- -" (would become ++ or --), "/ /" and "/ *"
// (would start a comment), "< !" (would start an HTML-like comment, which
// classic scripts honour anywhere) and a digit before "." (1 .x is not 1.x).
// Everywhere else, for example around = ( ) { } , ; : and string literals,
// the space carries no meaning and is dropped.
function spaceNeeded(a, b) {
  const word = (ch) => ch === "\\" || WORD.test(ch);
  if (word(a) && word(b)) return true;
  if ((a === "+" || a === "-") && b === a) return true;
  if (a === "/" && (b === "/" || b === "*")) return true;
  if (a === "<" && b === "!") return true;
  if (/[0-9]/.test(a) && b === ".") return true;
  return false;
}

// Whether the line break between two tokens must stay. ASI only ever inserts
// a semicolon at a line break when the next token cannot continue the
// statement, or after return, break, continue, throw, yield and a postfix
// ++ or --. After ; { , ( [ : = & | ? the statement is visibly unfinished or
// already ended, so no semicolon is ever inserted there. Before } a semicolon
// is inserted with or without the break, and before ) ] . , ; : ? = the next
// token always continues (or the code is invalid either way). Everything else
// keeps its line break, including after words (return) and before + - ( [
// and template or regex literals.
const JOIN_AFTER = new Set([";", "{", ",", "(", "[", ":", "=", "&", "|", "?"]);
const JOIN_BEFORE = new Set(["}", ")", "]", ".", ",", ";", ":", "?", "="]);
function lineBreakNeeded(a, b) {
  return !JOIN_AFTER.has(a) && !JOIN_BEFORE.has(b);
}

function lineOf(src, i) {
  let n = 1;
  for (let k = 0; k < i; k++) if (src.charCodeAt(k) === 10) n++;
  return n;
}

export function stripJs(input) {
  const src = String(input).replace(/\r\n?/g, "\n");
  const n = src.length;
  let out = "";
  let pendingSpace = false;
  let pendingBreak = false;
  // Previous significant token, for the regex-or-division decision.
  let prevType = "start"; // start | word | punct | close | literal | incdec
  let prevWord = "";
  // Template nesting: each entry is the brace depth at which a ${ opened.
  const templateStack = [];
  let braceDepth = 0;
  let i = 0;

  const atLineStart = () => out.length === 0 || out.charCodeAt(out.length - 1) === 10;
  // Whitespace is decided when the next token arrives, because whether a
  // line break or space is needed depends on both neighbours.
  function emit(text) {
    if (!atLineStart()) {
      const a = out[out.length - 1];
      if (pendingBreak && lineBreakNeeded(a, text[0])) out += "\n";
      else if ((pendingBreak || pendingSpace) && spaceNeeded(a, text[0])) out += " ";
    }
    pendingSpace = false;
    pendingBreak = false;
    out += text;
  }
  function newline() {
    pendingSpace = false;
    pendingBreak = true;
  }
  function fail(msg, at) {
    throw new StripError(`${msg} at line ${lineOf(src, at)}`);
  }

  // Scan a template literal body starting just after a backtick or after the
  // closing } of a ${ } expression. Returns the index after the terminator.
  // Copies the text verbatim. Ends at a closing backtick, or at "${", in which
  // case the template stack is pushed and code scanning resumes.
  function scanTemplate(start) {
    let j = start;
    while (j < n) {
      const c = src[j];
      if (c === "\\") { j += 2; continue; }
      if (c === "`") {
        out += src.slice(start, j + 1);
        prevType = "literal";
        return j + 1;
      }
      if (c === "$" && src[j + 1] === "{") {
        out += src.slice(start, j + 2);
        templateStack.push(braceDepth);
        braceDepth++;
        prevType = "punct";
        prevWord = "{";
        return j + 2;
      }
      j++;
    }
    return fail("unterminated template literal", start);
  }

  while (i < n) {
    const c = src[i];
    const next = src[i + 1];

    if (c === "\n" || LINE_SEP.test(c)) { newline(); i++; continue; }
    if (SPACE.test(c) || UNICODE_SPACE.test(c)) { pendingSpace = true; i++; continue; }

    if (c === "/" && next === "/") {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && next === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end === -1) fail("unterminated block comment", i);
      if (src.slice(i, end).includes("\n")) newline();
      else pendingSpace = true;
      i = end + 2;
      continue;
    }

    if (c === "\"" || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c) {
        if (src[j] === "\\") j++; // escape, including a line continuation
        else if (src[j] === "\n") fail("unterminated string literal", i);
        j++;
      }
      if (j >= n) fail("unterminated string literal", i);
      emit(src.slice(i, j + 1));
      prevType = "literal";
      i = j + 1;
      continue;
    }

    if (c === "`") {
      emit("`");
      i = scanTemplate(i + 1);
      continue;
    }

    if (c === "/") {
      const regexAllowed =
        prevType === "start" ||
        (prevType === "punct") ||
        (prevType === "word" && REGEX_KEYWORDS.has(prevWord));
      if (regexAllowed) {
        let j = i + 1;
        let inClass = false;
        while (j < n) {
          const d = src[j];
          if (d === "\n") fail("unterminated regex literal", i);
          if (d === "\\") { j += 2; continue; }
          if (inClass) { if (d === "]") inClass = false; }
          else if (d === "[") inClass = true;
          else if (d === "/") break;
          j++;
        }
        if (j >= n) fail("unterminated regex literal", i);
        j++;
        while (j < n && WORD.test(src[j])) j++; // flags
        emit(src.slice(i, j));
        prevType = "literal";
        i = j;
        continue;
      }
      emit("/");
      prevType = "punct";
      prevWord = "/";
      i++;
      continue;
    }

    if (WORD.test(c)) {
      let j = i + 1;
      while (j < n && WORD.test(src[j])) j++;
      const w = src.slice(i, j);
      emit(w);
      prevType = "word";
      prevWord = w;
      i = j;
      continue;
    }

    // Punctuation, one character at a time, except ++ and -- which end an
    // expression when postfix (a++ / 2) and are never followed by a regex.
    if ((c === "+" || c === "-") && next === c) {
      emit(c + c);
      prevType = "incdec";
      i += 2;
      continue;
    }
    if (c === "{") braceDepth++;
    if (c === "}") {
      if (templateStack.length && templateStack[templateStack.length - 1] === braceDepth - 1) {
        templateStack.pop();
        braceDepth--;
        emit("}");
        i = scanTemplate(i + 1);
        continue;
      }
      braceDepth--;
    }
    emit(c);
    if (c === ")" || c === "]") prevType = "close";
    else { prevType = "punct"; prevWord = c; }
    i++;
  }
  if (templateStack.length) fail("unterminated template expression", n);
  return atLineStart() ? out : out + "\n";
}
