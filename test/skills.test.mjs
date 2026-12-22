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
    "test-writer",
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
  assert.match(text, /rev-list --count origin\/<BASE>\.\.<BASE>/);
  assert.match(text, /gh pr view <prUrl> --json state,mergedAt/);
  assert.match(front(text), /stop <job-id> \| clean/);
  for (const step of ["### 12. Clean up", "### 13. Stop", "### 14. Clean"])
    assert.ok(text.includes(step), step);
  const review = text.split("### 6. Review")[1].split("### 7. Decision")[0];
  assert.ok(review.includes("Glob `JOB/round-N/*.png`"));
  assert.match(review, /BROWSER: FAILED:/);
  assert.match(review, /Second time → step 7\.3/);
  const cleanUp = text.split("### 12. Clean up")[1].split("### 13.")[0];
  assert.ok(cleanUp.indexOf("`cd <ROOT>`") > 0);
  assert.ok(
    cleanUp.indexOf("`cd <ROOT>`") < cleanUp.indexOf("worktree remove"),
  );
  assert.ok(text.includes('branch --list "factory/*"'));
  assert.doesNotMatch(text, /node scripts\/|workspaces\/|board\.json/);
  for (const pattern of HUMAN_ONLY) assert.doesNotMatch(text, pattern);
});

test("setup skill: invocable by the model, writes every file, no diagrams", () => {
  const text = skill("setup");
  assert.match(front(text), /^name: setup$/m);
  assert.doesNotMatch(front(text), /disable-model-invocation/);
  for (const file of [
    ".ai-factory/config.json",
    ".claude/settings.json",
    ".claude/settings.local.json",
    ".gitignore",
    "CLAUDE.md",
    ".ai-factory/backlog.md",
  ]) {
    assert.ok(text.includes(file), file);
  }
  assert.ok(text.includes('"format"'));
  assert.match(text, /branches\/<BASE>\/protection/);
  assert.doesNotMatch(text, /sandbox/i);
  for (const pattern of HUMAN_ONLY) assert.doesNotMatch(text, pattern);
});
