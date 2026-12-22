import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { hook, makeRepo, PLUGIN, project } from "./helpers.mjs";

const write = (root, agent, path) =>
  hook("write-scope", root, {
    agent_type: agent,
    tool_input: { file_path: path },
  }).status;

test("no active job: any write is allowed", () => {
  const { root } = makeRepo();
  assert.equal(write(root, "ai-factory:builder", join(root, "x.md")), 0);
});

test("each agent writes only its own file", () => {
  const { root, ws, dir } = project();
  const cases = [
    ["ai-factory:spec-writer", join(dir, "spec.md"), 0],
    ["ai-factory:spec-writer", join(ws, "src", "a.js"), 2],
    ["ai-factory:builder", join(ws, "src", "a.js"), 0],
    ["ai-factory:builder", join(dir, "build.md"), 0],
    ["ai-factory:builder", join(dir, "spec.md"), 2],
    ["ai-factory:reviewer", join(dir, "round-1", "review.md"), 0],
    ["ai-factory:builder", join(dir, "pr-body.md"), 0],
    ["ai-factory:reviewer", join(dir, "pr-body.md"), 2],
    ["ai-factory:fixer", join(dir, "ci-fix.md"), 0],
    ["ai-factory:fixer", join(ws, "src", "a.js"), 0],
    ["Explore", join(root, "notes.md"), 2],
  ];
  for (const [agent, path, code] of cases)
    assert.equal(write(root, agent, path), code, `${agent} → ${path}`);
});

test("the orchestrator writes job files, backlog and tasks, never agent files or the worktree", () => {
  const { root, ws, dir } = project();
  const cases = [
    [join(dir, "status.json"), 0],
    [join(dir, "task.md"), 0],
    [join(dir, "round-1", "checks.md"), 0],
    [join(dir, "human-notes.md"), 0],
    [join(root, ".ai-factory", "backlog.md"), 0],
    [join(root, ".ai-factory", "tasks", "004-x.md"), 0],
    [join(dir, "before", "base.md"), 0],
    [join(dir, "spec.md"), 2],
    [join(dir, "pr-body.md"), 2],
    [join(dir, "round-1", "review.md"), 2],
    [join(ws, "src", "a.js"), 2],
    [join(root, "src", "a.js"), 2],
  ];
  for (const [path, code] of cases)
    assert.equal(write(root, undefined, path), code, path);
});

test("a session that doesn't own the job is not guarded", () => {
  const { root, ws } = project();
  const r = spawnSync("node", [join(PLUGIN, "hooks", "write-scope.mjs")], {
    input: JSON.stringify({
      session_id: "other",
      cwd: root,
      agent_type: "ai-factory:reviewer",
      tool_input: { file_path: join(ws, "a.js") },
    }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
    encoding: "utf8",
  });
  assert.equal(r.status, 0);
});

test("locked acceptance tests: only the test-writer writes them", () => {
  const { root, ws, dir } = project({ lockedTests: ["test/a.test.js"] });
  writeFileSync(
    join(dir, "spec.md"),
    "SPEC: READY\n\n## Tests to add or update\n\n- `fixtures/a.json`: data\n",
  );
  const cases = [
    ["ai-factory:builder", join(ws, "test", "a.test.js"), 2],
    ["ai-factory:fixer", join(ws, "test", "a.test.js"), 2],
    ["ai-factory:builder", join(ws, "test", "b.test.js"), 0],
    ["ai-factory:test-writer", join(ws, "test", "a.test.js"), 0],
    ["ai-factory:test-writer", join(ws, "fixtures", "a.json"), 0],
    ["ai-factory:test-writer", join(dir, "tests.md"), 0],
    ["ai-factory:test-writer", join(ws, "src", "a.js"), 2],
    ["ai-factory:builder", join(dir, "tests.md"), 2],
  ];
  for (const [agent, path, code] of cases)
    assert.equal(write(root, agent, path), code, `${agent} → ${path}`);
  assert.equal(write(root, undefined, join(dir, "tests.md")), 2);
  assert.equal(write(root, undefined, join(dir, "tests-red.md")), 0);
});
