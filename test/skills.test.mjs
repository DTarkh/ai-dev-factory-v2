import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { HUMAN_ONLY, PLUGIN } from "./helpers.mjs";

const skill = (name) =>
  readFileSync(join(PLUGIN, "skills", name, "SKILL.md"), "utf8");
const front = (text) => /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? "";

test("intent skill: invocable by the model, three modes, task format", () => {
  const text = skill("intent");
  assert.match(front(text), /^name: intent$/m);
  assert.doesNotMatch(front(text), /disable-model-invocation/);
  for (const mode of ["next", "refine <job-id>"])
    assert.ok(text.includes(mode), mode);
  for (const heading of [
    "## Objective",
    "## Requirements",
    "## Acceptance criteria",
    "## Restrictions",
  ])
    assert.ok(text.includes(heading), heading);
  assert.match(text, /INTAKE: READY/);
  for (const pattern of HUMAN_ONLY) assert.doesNotMatch(text, pattern);
});
