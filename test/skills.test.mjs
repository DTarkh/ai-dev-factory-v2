import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { HUMAN_ONLY, PLUGIN } from "./helpers.mjs";

const skill = (name) =>
  readFileSync(join(PLUGIN, "skills", name, "SKILL.md"), "utf8");
const helper = readFileSync(join(PLUGIN, "runner", "job.mjs"), "utf8");
const front = (text) => /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? "";

test("intent skill: invocable by the model, three modes, task format", () => {
  const text = skill("intent");
  assert.match(text, /Next step: `\/clear`, then `\/ai-factory:job/);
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
    assert.ok(helper.includes(field), field);
  assert.match(text, /HELPER create <ROOT> <job-id> <session id>/);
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
  // That the state comes first in the history is tested in job.test.mjs.
  assert.match(gate, /^1\. `HELPER gate <JOB> <N> '<R>'`, in a message of its own\./m);
  assert.doesNotMatch(gate, /<check>/);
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
    ".ai-factory/standards.md",
  ]) {
    assert.ok(text.includes(file), file);
  }
  assert.ok(text.includes('"format"'));
  assert.match(text, /branches\/<BASE>\/protection/);
  assert.doesNotMatch(text, /sandbox/i);
  for (const pattern of HUMAN_ONLY) assert.doesNotMatch(text, pattern);
});

test("setup skill: asks about coding standards, and leaves missing tools to a job", () => {
  const text = skill("setup");
  const ask = text.split("## 3. Ask")[1].split("## 4. Write")[0];
  for (const part of [
    "Which architecture should the code follow?",
    "What should make mistakes harder?",
    "No standards",
    "`new`, `all`, `guide`",
  ])
    assert.ok(ask.includes(part), part);
  assert.ok(text.includes("${CLAUDE_PLUGIN_ROOT}/skills/setup/WRITE-STANDARDS.md"));
  const write = readFileSync(join(PLUGIN, "skills", "setup", "WRITE-STANDARDS.md"), "utf8");
  assert.match(write, /^ENFORCEMENT: new$/m);
  // The task check of a job passes a task file only with this heading.
  assert.match(write, /^## Acceptance criteria$/m);
  assert.match(write, /at the top of the backlog/);
  // The answer decides about old code, so the template must not.
  assert.doesNotMatch(/```markdown\n# Coding standards[\s\S]*?```/.exec(write)[0], /[Oo]ld code/);
  assert.match(write, /^- No suppression comments/m);
  // Only a skill's own text gets the plugin's path filled in.
  assert.doesNotMatch(write, /\$\{/);
  for (const pattern of HUMAN_ONLY) assert.doesNotMatch(write, pattern);
  assert.match(skill("job"), /except `\.ai-factory\/standards\.md`/);
});

test("job skill: headless runs ask on the issue and never merge", () => {
  const text = skill("job");
  const rules = text.split("## Headless")[1].split("## Command rules")[0];
  assert.match(rules, /Never use AskUserQuestion/);
  assert.match(rules, /never merge/);
  assert.ok(rules.includes("JOB/question.md"));
  // Every step that asks the user says what a headless run does.
  const step = (from, to) => text.split(from)[1].split(to)[0];
  for (const part of [
    step("### 2. Task check", "### 3. Spec"),
    step("### 3. Spec", "### 3a."),
    step("### 7. Escalate", "### 8. Ship"),
  ])
    assert.match(part, /[Hh]eadless[^\n]*ask on the issue/i);
  assert.match(step("8. Merge or hand over", "9. End"), /Headless → always the "Otherwise" branch/);
  const reply = text.split("### 15. Reply")[1];
  for (const waiting of ["intake", "spec-approval", "escalation", "merge"])
    assert.ok(reply.includes(`- \`${waiting}\``), waiting);
});

test("the terminal and GitHub Issues are two separate ways", () => {
  const job = skill("job");
  assert.doesNotMatch(job, /gh issue|CONFIG\.sources|ai-in-progress/);
  assert.match(job, /`next`: in `<ROOT>\/\.ai-factory\/backlog\.md`/);
  assert.match(job, /not headless → say: "Issues start by themselves/);
  assert.ok(helper.includes("Closes #${taskId}"));
  assert.doesNotMatch(skill("setup"), /"sources"/);
  assert.match(skill("intent"), /A task lives in one place only/);
  assert.match(skill("setup"), /while Claude Code is open/);
  assert.match(skill("setup"), /data\/local\.json`: `\{"watchIssues": true\}/);
});

test("job skill: agents learn an allowed way to run one test file", () => {
  const rules = readFileSync(join(PLUGIN, "templates", "command-rules.md"), "utf8");
  assert.match(rules, /^- One test file: the test command from CHECKS with the path added/m);
});

test("explore skill: user-invoked, writes one file, no commands", () => {
  const text = skill("explore");
  assert.match(front(text), /^disable-model-invocation: true$/m);
  for (const line of ["EXPLORE: READY", "EXPLORE: QUESTIONS", "not an instruction"])
    assert.ok(text.includes(line), line);
  assert.doesNotMatch(text, /\bgh |\bgit /);
  for (const pattern of HUMAN_ONLY) assert.doesNotMatch(text, pattern);
});

test("job skill: status.json changes only through the helper, with fields it knows", () => {
  const text = skill("job");
  assert.match(text, /change it only with `HELPER set <JOB>/);
  const listed = /Fields you set: (.*?)\. `HELPER gate`/.exec(text)[1].match(/`[^`]+`/g);
  const known = /const FIELDS = \{([\s\S]*?)\n\};/.exec(helper)[1].match(/^ {2}\w+(?=:)/gm);
  assert.deepEqual(
    listed.map((f) => f.slice(1, -1)).filter((f) => !f.includes(".") && f !== "reviews"),
    known.map((f) => f.trim()).filter((f) => f !== "reviews"),
  );
});

test("the Feature-Sliced Design task also covers what Steiger skips", () => {
  const text = readFileSync(join(PLUGIN, "skills/setup/WRITE-STANDARDS.md"), "utf8");
  assert.match(text, /files outside the layers, such as `src\/routes\/`, import a slice only through its index/);
  assert.match(text, /`no-restricted-syntax` for `import\(\)`/);
});
