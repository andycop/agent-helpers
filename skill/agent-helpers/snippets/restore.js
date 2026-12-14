(async (d, list) => {
  const o = { restored: [], missing: [], mismatched: [], failed: [] };
  for (const [u, h] of list) {
    const s = sessionStorage.getItem("__agentHelpers:" + d + ":" + u);
    const b = s != null && await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
    let r;
    if (!b) o.missing.push(u);
    else if ([...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("") != h) o.mismatched.push(u);
    else { try { r = (0, eval)(s); } catch (e) {} (r && r.ok ? o.restored : o.failed).push(u); }
  }
  return { ok: o.restored.length == list.length, ...o };
})("<DOMAIN>", [["core", "<SHA256>"], ["<MODULE>", "<SHA256>"], ["<MODULE>", "<SHA256>"]])
