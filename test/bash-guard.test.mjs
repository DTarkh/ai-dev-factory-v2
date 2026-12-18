import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { FAKE_BIN, hook, makeRepo, project, sh } from "./helpers.mjs";

const PR = "https://github.com/o/r/pull/7";
const GREEN = JSON.stringify([{ name: "test", bucket: "pass" }]);
const RED = JSON.stringify([{ name: "test", bucket: "fail" }]);
const env = (checks) => ({
  PATH: `${FAKE_BIN}:${process.env.PATH}`,
  ...(checks ? { GH_CHECKS: checks } : {}),
});
const bash = (root, agent, command, checks) =>
  hook(
    "bash-guard",
    root,
    { agent_type: agent, tool_input: { command } },
    env(checks),
  ).status;

function pushed(extra = {}) {
  const p = project({ prUrl: PR, ...extra });
  writeFileSync(join(p.ws, "a.txt"), "a\n");
  sh(p.ws, "git", ["add", "a.txt"]);
  sh(p.ws, "git", ["commit", "-qm", "feat: a"]);
  sh(p.ws, "git", ["push", "-q", "-u", "origin", "factory/j1"]);
  return p;
}
const approveByHuman = (dir) =>
  writeFileSync(
    join(dir, "human-notes.md"),
    "## approve\nvia /ai-factory:job approve\n",
  );

test("no active job: anything goes", () => {
  const { root } = makeRepo();
  assert.equal(bash(root, undefined, "git push --force origin main"), 0);
});

test("git changes only through git -C <worktree>; read-only agents don't change git", () => {
  const { root, ws } = project();
  assert.equal(bash(root, "ai-factory:builder", `git -C ${ws} add a.txt`), 0);
  assert.equal(
    bash(root, "ai-factory:builder", `git -C ${ws} commit -m "feat: a"`),
    0,
  );
  assert.equal(bash(root, "ai-factory:builder", "git add a.txt"), 2);
  assert.equal(
    bash(root, "ai-factory:builder", `cd ${ws} && git commit -m x`),
    2,
  );
  assert.equal(
    bash(root, "ai-factory:builder", `git -C ${root} commit -m x`),
    2,
  );
  assert.equal(
    bash(root, "ai-factory:reviewer", `git -C ${ws} commit -m x`),
    2,
  );
  assert.equal(
    bash(root, "ai-factory:reviewer", `git -C ${ws} diff origin/main...HEAD`),
    0,
  );
  assert.equal(bash(root, undefined, "git status"), 0);
  assert.equal(
    bash(root, "ai-factory:builder", `ls .git && git -C ${ws} commit -m x`),
    0,
  );
});

test("worktrees, push and gh pr are the orchestrator's", () => {
  const { root, ws } = project();
  assert.equal(
    bash(root, undefined, `git worktree add -b factory/j2 ${ws}2 origin/main`),
    0,
  );
  assert.equal(bash(root, "ai-factory:builder", "git worktree remove x"), 2);
  assert.equal(
    bash(root, undefined, `git -C ${ws} push -u origin factory/j1`),
    0,
  );
  assert.equal(
    bash(root, undefined, `git -C ${ws} push origin --delete factory/j1`),
    0,
  );
  assert.equal(
    bash(root, "ai-factory:builder", `git -C ${ws} push -u origin factory/j1`),
    2,
  );
  assert.equal(bash(root, undefined, `git -C ${ws} push origin main`), 2);
  assert.equal(
    bash(root, undefined, `git -C ${ws} push --force origin factory/j1`),
    2,
  );
  assert.equal(
    bash(root, undefined, `git -C ${ws} push origin +factory/j1`),
    2,
  );
  assert.equal(bash(root, "ai-factory:builder", "gh pr create --title x"), 2);
  assert.equal(bash(root, "ai-factory:fixer", "gh run view 5 --log-failed"), 0);
});

test("rm -rf and .env are refused", () => {
  const { root, ws } = project();
  assert.equal(bash(root, undefined, "rm -rf node_modules"), 2);
  assert.equal(bash(root, undefined, "rm -r -f node_modules"), 2);
  assert.equal(bash(root, undefined, "ls && rm -R --force dist"), 2);
  assert.equal(bash(root, undefined, "rm --recursive --force dist"), 2);
  assert.equal(bash(root, undefined, "rm -r dist && rm -f a.txt"), 0);
  assert.equal(bash(root, undefined, "npm run perform -- -rf"), 0);
  assert.equal(bash(root, "ai-factory:builder", `cd ${ws} && cat .env`), 2);
  assert.equal(
    bash(root, "ai-factory:builder", `cd ${ws} && cp .env.example x`),
    0,
  );
});

test("merge gate: approval, CI, this PR only, no --admin", () => {
  const { root, dir } = pushed();
  assert.match(
    hook(
      "bash-guard",
      root,
      { tool_input: { command: `gh pr merge ${PR} --squash` } },
      env(GREEN),
    ).stderr,
    /human approval/,
  );
  approveByHuman(dir);
  assert.equal(bash(root, undefined, `gh pr merge ${PR} --squash`, GREEN), 0);
  assert.equal(bash(root, undefined, `gh pr merge ${PR} --squash`, RED), 2);
  assert.equal(bash(root, undefined, `gh pr merge ${PR} --squash`), 2);
  assert.equal(
    bash(root, undefined, `gh pr merge ${PR} --squash --admin`, GREEN),
    2,
  );
  assert.equal(
    bash(
      root,
      undefined,
      "gh pr merge https://github.com/o/r/pull/8 --squash",
      GREEN,
    ),
    2,
  );
  assert.equal(
    bash(root, "ai-factory:approver", `gh pr merge ${PR} --squash`, GREEN),
    2,
  );
});

test("merge gate: autoMerge lets the approver's APPROVE merge", () => {
  const { root, dir } = pushed();
  writeFileSync(
    join(root, ".ai-factory", "config.json"),
    JSON.stringify({
      baseBranch: "main",
      delivery: { autoMerge: true },
      commands: { checks: [] },
    }),
  );
  writeFileSync(join(dir, "decision.md"), "APPROVE\n");
  assert.equal(bash(root, undefined, `gh pr merge ${PR} --squash`, GREEN), 0);
});

test("merge gate: base moved, unpushed or dirty worktree", () => {
  const { root, ws, dir } = pushed();
  approveByHuman(dir);
  writeFileSync(join(ws, "b.txt"), "b\n");
  assert.match(
    hook(
      "bash-guard",
      root,
      { tool_input: { command: `gh pr merge ${PR}` } },
      env(GREEN),
    ).stderr,
    /uncommitted/,
  );
  sh(ws, "git", ["add", "b.txt"]);
  sh(ws, "git", ["commit", "-qm", "b"]);
  assert.match(
    hook(
      "bash-guard",
      root,
      { tool_input: { command: `gh pr merge ${PR}` } },
      env(GREEN),
    ).stderr,
    /push first/,
  );
  sh(ws, "git", ["push", "-q"]);
  writeFileSync(join(root, "c.txt"), "c\n");
  sh(root, "git", ["add", "c.txt"]);
  sh(root, "git", ["commit", "-qm", "c"]);
  sh(root, "git", ["push", "-q", "origin", "main"]);
  assert.match(
    hook(
      "bash-guard",
      root,
      { tool_input: { command: `gh pr merge ${PR}` } },
      env(GREEN),
    ).stderr,
    /latest main/,
  );
});

test("merge gate without CI runs the checks", () => {
  const { root, dir } = pushed();
  approveByHuman(dir);
  writeFileSync(
    join(root, ".ai-factory", "config.json"),
    JSON.stringify({
      baseBranch: "main",
      ci: { required: false },
      commands: { checks: ['node -e "process.exit(1)"'] },
    }),
  );
  assert.match(
    hook(
      "bash-guard",
      root,
      { tool_input: { command: `gh pr merge ${PR}` } },
      env(),
    ).stderr,
    /checks must pass/,
  );
});
