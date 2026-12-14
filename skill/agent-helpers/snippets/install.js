(async (domain, unit, sha256, text) => {
  text = text.replace(/\n*$/, "\n");
  const bytes = new TextEncoder().encode(text);
  const got = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (got !== sha256) return { ok: false, reason: "typed-copy-mismatch", bytes: bytes.length, got };
  let result;
  try {
    result = (0, eval)(text);
  } catch (e) {
    return { ok: false, reason: e instanceof EvalError ? "eval-blocked" : "eval-error", error: String(e).slice(0, 200) };
  }
  let stored = false;
  if (result && result.ok) {
    try {
      sessionStorage.setItem("__agentHelpers:" + domain + ":" + unit, text);
      stored = true;
    } catch (e) {}
  }
  return { ok: !!(result && result.ok), unit, stored, result };
})("<DOMAIN>", "<UNIT>", "<SHA256>", String.raw`<SOURCE>`)
