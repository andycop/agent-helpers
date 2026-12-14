// The skill bundles its own copy of agent-fetch.sh so it works when installed
// outside a checkout. The copy must never drift from tools/agent-fetch.sh.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (p) => readFileSync(root + p, "utf8");

test("skill copy of agent-fetch.sh matches tools/agent-fetch.sh", () => {
  assert.equal(read("skill/agent-helpers/scripts/agent-fetch.sh"), read("tools/agent-fetch.sh"));
});

test("skill pin is a repo and a full commit SHA", () => {
  const pin = read("skill/agent-helpers/pin.env");
  assert.match(pin, /^AGENT_HELPERS_REPO=[\w.-]+\/[\w.-]+$/m);
  assert.match(pin, /^AGENT_HELPERS_SHA=[0-9a-f]{40}$/m);
});

test("SKILL.md points at files that exist", () => {
  for (const p of ["references/using.md", "references/building.md", "snippets/install.js", "snippets/restore.js", "snippets/clear.js", "scripts/agent-fetch.sh", "pin.env"]) {
    assert.ok(read("skill/agent-helpers/" + p).length > 0, p);
  }
});
