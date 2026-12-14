((domain) => {
  const prefix = "__agentHelpers:" + domain + ":";
  const removed = Object.keys(sessionStorage).filter((k) => k.startsWith(prefix));
  removed.forEach((k) => sessionStorage.removeItem(k));
  return { ok: true, removed: removed.map((k) => k.slice(prefix.length)) };
})("<DOMAIN>")
