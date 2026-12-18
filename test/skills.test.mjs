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

test("job skill: user-invoked, uses the agents and intent refine, no diagrams", () => {
  const text = skill("job");
  assert.match(front(text), /^name: job$/m);
  assert.match(front(text), /^disable-model-invocation: true$/m);
  for (const agent of [
    "spec-writer",
    "builder",
    "reviewer",
    "approver",
    "fixer",
  ])
    assert.ok(text.includes(`ai-factory:${agent}`), agent);
  assert.ok(text.includes("ai-factory:intent"));
  assert.ok(text.includes("refine <job-id>"));
  for (const field of [
    "WS:",
    "BRANCH:",
    "BASE:",
    "CHECKS:",
    "FORMAT:",
    "DEV:",
    "PORTS:",
    "BROWSER:",
  ])
    assert.ok(text.includes(field), field);
  assert.doesNotMatch(text, /node scripts\/|workspaces\/|board\.json/);
  for (const pattern of HUMAN_ONLY) assert.doesNotMatch(text, pattern);
});
