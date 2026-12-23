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
  const review = text.split("### 6. Review")[1].split("### 7. Escalate")[0];
  assert.ok(review.includes("Glob `JOB/round-N/*.png` and `JOB/before/*.png`"));
  assert.ok(review.includes("worktree add --detach <BASE_WS>"));
  assert.match(review, /`PASS` and `ESCALATE: NO` → step 8/);
  assert.match(review, /BROWSER: FAILED:/);
  assert.match(review, /Second time → step 7 /);
  const cleanUp = text.split("### 12. Clean up")[1].split("### 13.")[0];
  assert.ok(cleanUp.indexOf("`cd <ROOT>`") > 0);
  assert.ok(
    cleanUp.indexOf("`cd <ROOT>`") < cleanUp.indexOf("worktree remove"),
  );
  assert.ok(cleanUp.includes("worktree remove --force <BASE_WS>"));
  assert.ok(text.includes('branch --list "factory/*"'));
  assert.doesNotMatch(text, /approver|decision\.md|7\.3/);
  assert.doesNotMatch(text, /node scripts\/|workspaces\/|board\.json/);
  for (const pattern of HUMAN_ONLY) assert.doesNotMatch(text, pattern);
});

test("job skill: risk decides the steps", () => {
  const text = skill("job");
  const steps = (route) =>
    new RegExp(`^\\| \`${route}\`\\s*\\|([^|]*)\\|$`, "m")
      .exec(text)?.[1]
      .split("→")
      .map((step) => step.trim().split(" ")[0]);
  assert.deepEqual(steps("low"), ["4", "5", "8"]);
  assert.deepEqual(steps("medium"), ["4", "5", "6", "8"]);
  assert.deepEqual(steps("high"), ["3a", "4", "5", "6", "8"]);
  assert.match(text, /`high` or surfaces include `security`;/);
  assert.match(text, /`medium` if risk is `low` and surfaces include `ui`/);
  assert.match(text, /Already up to date/);
});

test("job skill: records the gate before the checks, updates an open PR's text", () => {
  const text = skill("job");
  const gate = text.split("### 5. Gate")[1].split("### 6. Review")[0];
  assert.match(gate, /^1\. Before any check, in a call of its own: stage `gate`/m);
  const ship = text.split("### 8. Ship")[1].split("### 9. Rework")[0];
  assert.match(ship, /gh pr edit <prUrl> --title .* --body-file JOB\/pr-body\.md/);
  assert.ok(ship.indexOf("gh pr edit") < ship.indexOf("6. Post the reviews"));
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
