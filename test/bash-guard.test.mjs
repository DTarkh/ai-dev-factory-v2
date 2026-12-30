import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { FAKE_BIN, hook, makeRepo, project, SESSION, sh } from "./helpers.mjs";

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

test("checks run only in the job's worktree", () => {
  const { root, ws } = project();
  const check = 'node -e "process.exit(0)"'; // the project's configured check
  const from = (cwd, command) =>
    hook("bash-guard", root, { cwd, tool_input: { command } }).status;
  assert.equal(from(root, check), 2);
  assert.equal(from(root, `CI=1 ${check}`), 2);
  assert.equal(from(root, `cd ${root} && ${check}`), 2);
  assert.equal(from(ws, `cd ${root} && ${check}`), 2);
  assert.equal(from(root, `cd ${ws} && ${check}`), 0);
  assert.equal(from(root, `cd "${ws}" && ${check}`), 0);
  assert.equal(from(ws, check), 0);
  assert.equal(from(root, "node -v"), 0);
  assert.equal(from(root, `git -C ${ws} log --grep '${check}'`), 0);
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
  assert.equal(
    bash(root, "ai-factory:builder", `cd ${ws} && rm -r dist && rm -f a.txt`),
    0,
  );
  assert.equal(bash(root, undefined, "npm run perform -- -rf"), 0);
  assert.equal(bash(root, "ai-factory:builder", `cd ${ws} && cat .env`), 2);
  assert.equal(
    bash(root, "ai-factory:builder", `cd ${ws} && cp .env.example x`),
    0,
  );
});

test("Bash writes follow the same scope as Write and Edit", () => {
  const { root, ws, dir } = project({ lockedTests: ["test/a.test.js"] });
  mkdirSync(join(dir, "round-1"));
  writeFileSync(join(dir, "round-1", "review.md"), "VERDICT: CHANGES\n");
  const [builder, reviewer] = ["ai-factory:builder", "ai-factory:reviewer"];
  const cases = [
    [undefined, `sed -i '' 's/a/b/' ${dir}/status.json`, 0],
    [undefined, `sed -i '' 's/CHANGES/PASS/' ${dir}/round-1/review.md`, 2],
    [undefined, `rm ${dir}/round-1/*`, 2],
    [undefined, `rm -r ${dir}/round-1`, 2],
    [undefined, `echo x > ${root}/src.js`, 2],
    [builder, `cd ${ws} && sed -i '' 's/a/b/' src/a.js`, 0],
    [builder, `W=${ws}; echo x > $W/test/a.test.js`, 2],
    [builder, `rm ${ws}/test/*.js`, 2],
    [builder, `cd ${ws} && cp x.js test/b.test.js`, 0],
    [builder, `echo 'VERDICT: PASS' > ${dir}/round-1/review.md`, 2],
    [reviewer, `cat > ${dir}/round-1/review.md <<'EOF'\nVERDICT: PASS\nEOF`, 0],
    [reviewer, `cd ${ws} && echo x > src/a.js`, 2],
    [reviewer, `cp /tmp/x.png ${dir}/round-1/x.png`, 0],
    [reviewer, "echo x > /tmp/aif-notes.txt", 0],
    [reviewer, "cat list | xargs rm", 2],
  ];
  for (const [agent, command, code] of cases)
    assert.equal(bash(root, agent, command), code, `${agent}: ${command}`);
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
    bash(root, "ai-factory:reviewer", `gh pr merge ${PR} --squash`, GREEN),
    2,
  );
});

test("merge gate: autoMerge needs the latest round's review to pass without a question", () => {
  const { root, dir } = pushed();
  writeFileSync(
    join(root, ".ai-factory", "config.json"),
    JSON.stringify({
      baseBranch: "main",
      delivery: { autoMerge: true },
      commands: { checks: [] },
    }),
  );
  const merge = () => bash(root, undefined, `gh pr merge ${PR} --squash`, GREEN);
  const review = (round, text) => {
    mkdirSync(join(dir, `round-${round}`), { recursive: true });
    writeFileSync(join(dir, `round-${round}`, "review.md"), text);
  };
  assert.equal(merge(), 2, "no review: a low-risk job waits for a human");
  review(9, "VERDICT: PASS\nBROWSER: OFF\nESCALATE: NO\n");
  assert.equal(merge(), 0);
  for (const text of [
    "VERDICT: PASS\nBROWSER: OFF\nESCALATE: Is the new dependency fine?\n",
    "VERDICT: PASS\nBROWSER: OFF\nESCALATE: NO tests cover it, is that fine?\n",
    "VERDICT: CHANGES\nBROWSER: OFF\nESCALATE: NO\n",
    "VERDICT: PASS\n",
  ]) {
    review(10, text);
    assert.equal(merge(), 2, text);
  }
  mkdirSync(join(dir, "round-11"));
  review(10, "VERDICT: PASS\nBROWSER: OFF\nESCALATE: NO\n");
  assert.equal(merge(), 2, "round 11 has no review yet");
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

// Stages a change in the worktree and asks the guard about the commit.
function commitBy(p, agent, files, { remove = [], flags = "" } = {}) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(p.ws, path)), { recursive: true });
    writeFileSync(join(p.ws, path), content);
    sh(p.ws, "git", ["add", path]);
  }
  for (const path of remove) sh(p.ws, "git", ["rm", "-q", path]);
  return hook("bash-guard", p.root, {
    agent_type: agent,
    tool_input: { command: `git -C ${p.ws} commit ${flags}-m "feat: x"` },
  });
}

function withTests(extra = {}) {
  const p = project(extra);
  mkdirSync(join(p.ws, "test"), { recursive: true });
  writeFileSync(join(p.ws, "test", "a.test.js"), "test('a', () => {});\n");
  writeFileSync(join(p.ws, "test", "old.test.js"), "test('o', () => {});\n");
  sh(p.ws, "git", ["add", "test"]);
  sh(p.ws, "git", ["commit", "-qm", "test: a"]);
  return p;
}

test("commit guard: locked tests, deleted tests, skips, suppressions, config", () => {
  const cases = [
    [{ "src/a.js": "export const a = 1;\n" }, {}, 0],
    [{ "test/a.test.js": "test('a', () => { x(); });\n" }, {}, 2, /locked/],
    [{}, { remove: ["test/old.test.js"] }, 2, /deletes test file/],
    [{ "test/b.test.js": "test.skip('b', () => {});\n" }, {}, 2, /skip/],
    [{ "test/b.test.js": "it.only('b', () => {});\n" }, {}, 2, /skip/],
    [{ "src/b.ts": "// @ts-ignore\nconst b = 1;\n" }, {}, 2, /suppression/],
    [{ "tsconfig.json": '{"strict": false}\n' }, {}, 2, /config/],
    [{ ".github/workflows/ci.yml": "on: push\n" }, {}, 2, /config/],
    [{ "steiger.config.ts": "export default [];\n" }, {}, 2, /config/],
    [{ ".dependency-cruiser-known-violations.json": "[]\n" }, {}, 2, /config/],
    [{ ".importlinter": "[importlinter]\n" }, {}, 2, /config/],
    [{ "vite.config.ts": "export default {};\n" }, {}, 2, /config/],
    [{ "turbo.json": "{}\n" }, {}, 2, /config/],
    [{ "justfile": "lint:\n" }, {}, 2, /config/],
    [{ "src/vite-env.d.ts": "export {};\n" }, {}, 0],
    [{ ".ai-factory/standards.md": "# Coding standards\n" }, {}, 2, /config/],
    [{ ".ai-factory/config.json": "{}\n" }, {}, 2, /config/],
    [{ ".ai-factory/tasks/002-b.md": "# Task\n" }, {}, 0],
    [{ "src/c.ts": "// @effect-diagnostics floatingEffect:off\n" }, {}, 2, /suppression/],
    [{ "src/c.ts": "// @effect-diagnostics-next-line *:off\n" }, {}, 2, /suppression/],
    [{ "src/c.ts": "// @effect-diagnostics floatingEffect:error\n" }, {}, 0],
    [{ "src/c.rs": "#[allow(clippy::unwrap_used)]\n" }, {}, 2, /suppression/],
  ];
  for (const [files, opts, code, reason] of cases) {
    const p = withTests({ lockedTests: ["test/a.test.js"] });
    const r = commitBy(p, "ai-factory:builder", files, opts);
    assert.equal(r.status, code, JSON.stringify(files) + r.stderr);
    if (reason) assert.match(r.stderr, reason);
  }
});

test("commit guard: the spec or a human can allow it; the test-writer edits locked tests", () => {
  let p = withTests();
  writeFileSync(
    join(p.dir, "spec.md"),
    "SPEC: READY\n\n## Files to change\n\n- `tsconfig.json`: add a path alias\n- `test/old.test.js`: delete, feature removed\n",
  );
  assert.equal(
    commitBy(
      p,
      "ai-factory:builder",
      { "tsconfig.json": "{}\n" },
      { remove: ["test/old.test.js"] },
    ).status,
    0,
  );
  p = withTests();
  writeFileSync(join(p.dir, "human-notes.md"), "## allow-test-changes\nok\n");
  assert.equal(
    commitBy(p, "ai-factory:builder", { "test/b.test.js": "it.skip('b');\n" })
      .status,
    0,
  );
  p = withTests({ lockedTests: ["test/a.test.js"] });
  assert.equal(
    commitBy(p, "ai-factory:test-writer", { "test/a.test.js": "test('a2');\n" })
      .status,
    0,
  );
});

test("commit guard: package.json may change, but not the scripts the checks run", () => {
  const json = (lint, more = {}) => `${JSON.stringify({ scripts: { lint }, ...more }, null, 2)}\n`;
  const start = () => {
    const p = withTests();
    writeFileSync(
      join(p.root, ".ai-factory", "config.json"),
      JSON.stringify({ baseBranch: "main", commands: { checks: ["npm run lint"] } }),
    );
    writeFileSync(join(p.ws, "package.json"), json("eslint . && steiger ./src"));
    sh(p.ws, "git", ["add", "package.json"]);
    sh(p.ws, "git", ["commit", "-qm", "chore: package"]);
    return p;
  };
  const weaker = { "package.json": json("eslint .") };
  let r = commitBy(start(), "ai-factory:builder", {
    "package.json": json("eslint . && steiger ./src", { dependencies: { zod: "4" } }),
  });
  assert.equal(r.status, 0, r.stderr);
  r = commitBy(start(), "ai-factory:builder", weaker);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /changes what the checks run in package\.json \(script lint\)/);
  const script = { "scripts/check.mjs": "process.exit(0);\n" };
  let p = start();
  assert.equal(commitBy(p, "ai-factory:builder", script).status, 0, "no check runs it");
  p = start();
  writeFileSync(join(p.ws, "package.json"), json("node scripts/check.mjs"));
  sh(p.ws, "git", ["commit", "-qam", "chore: script"]);
  assert.match(
    commitBy(p, "ai-factory:builder", script).stderr,
    /changes scripts\/check\.mjs, which the checks run/,
  );
  p = start();
  writeFileSync(
    join(p.dir, "spec.md"),
    "SPEC: READY\n\n## Files to change\n\n- `package.json`: the lint script\n",
  );
  assert.equal(commitBy(p, "ai-factory:builder", weaker).status, 0);
});

test("commit guard: ESLint's baseline may shrink but not grow", () => {
  const file = "eslint-suppressions.json";
  const text = (counts) =>
    `${JSON.stringify(
      Object.fromEntries(
        Object.entries(counts).map(([f, count]) => [f, { "no-undef": { count } }]),
      ),
      null,
      2,
    )}\n`;
  const cases = [
    [{ "a.js": 1, "b.js": 1 }, 0],
    [{ "b.js": 1 }, 0],
    [{}, 0],
    [{ "a.js": 3, "b.js": 1 }, 2],
    [{ "a.js": 1, "c.js": 1 }, 2],
  ];
  for (const flags of ["", "-a "])
    for (const [counts, code] of cases) {
      const p = withTests();
      writeFileSync(join(p.ws, file), text({ "a.js": 2, "b.js": 1 }));
      sh(p.ws, "git", ["add", file]);
      sh(p.ws, "git", ["commit", "-qm", "chore: baseline"]);
      const r = commitBy(p, "ai-factory:builder", { [file]: text(counts) }, { flags });
      assert.equal(r.status, code, `${flags}${JSON.stringify(counts)} ${r.stderr}`);
      if (code) assert.match(r.stderr, /adds violations to the baseline/);
    }
  const p = withTests();
  assert.equal(
    commitBy(p, "ai-factory:builder", { [file]: text({ "a.js": 1 }) }).status,
    2,
    "a new baseline",
  );
  assert.equal(
    commitBy(p, "ai-factory:builder", { [file]: "not json" }).status,
    2,
    "unreadable",
  );
});

test("commit guard: -a checks the working tree, not just the index", () => {
  const p = withTests({ lockedTests: ["test/a.test.js"] });
  writeFileSync(join(p.ws, "test", "a.test.js"), "test('weaker');\n");
  assert.equal(
    commitBy(p, "ai-factory:builder", {}, { flags: "-a " }).status,
    2,
  );
  assert.equal(commitBy(p, "ai-factory:builder", {}).status, 0);
});

test("merge gate: refuses a branch that changed locked tests or weakened tests", () => {
  const p = pushed();
  approveByHuman(p.dir);
  const testsCommit = sh(p.ws, "git", ["rev-parse", "HEAD"]);
  writeFileSync(
    join(p.dir, "status.json"),
    JSON.stringify({
      id: "j1",
      sessionId: SESSION,
      stage: "ship",
      workspace: p.ws,
      branch: "factory/j1",
      baseBranch: "main",
      prUrl: PR,
      lockedTests: ["a.txt"],
      testsCommit,
    }),
  );
  writeFileSync(join(p.ws, "a.txt"), "changed\n");
  sh(p.ws, "git", ["commit", "-qam", "fix: a"]);
  sh(p.ws, "git", ["push", "-q"]);
  const r = hook(
    "bash-guard",
    p.root,
    { tool_input: { command: `gh pr merge ${PR} --squash` } },
    env(GREEN),
  );
  assert.equal(r.status, 2);
  assert.match(r.stderr, /locked acceptance tests/);
  writeFileSync(
    join(p.dir, "human-notes.md"),
    "## approve\n\n## allow-test-changes\nok\n",
  );
  assert.equal(bash(p.root, undefined, `gh pr merge ${PR} --squash`, GREEN), 0);
});

test("headless: no merge, no issue writes, no push without a job", () => {
  const { root, dir } = pushed();
  approveByHuman(dir);
  const headless = (cwd, command, agent) =>
    hook(
      "bash-guard",
      cwd,
      { agent_type: agent, tool_input: { command } },
      { ...env(GREEN), AI_FACTORY_HEADLESS: "1" },
    );
  assert.equal(bash(root, undefined, `gh pr merge ${PR} --squash`, GREEN), 0);
  assert.match(
    headless(root, `gh pr merge ${PR} --squash`).stderr,
    /never merges/,
  );
  assert.equal(headless(root, "gh issue comment 3 --body hi").status, 2);
  assert.equal(headless(root, "gh api repos/o/r/issues").status, 2);
  assert.equal(headless(root, "gh issue view 3").status, 0);

  const idle = makeRepo().root;
  assert.equal(headless(idle, `gh pr merge ${PR}`).status, 2);
  assert.equal(headless(idle, `git -C ${idle} push origin main`).status, 2);
  assert.equal(
    headless(idle, `git -C ${idle} push origin --delete factory/a-1b2c`).status,
    0,
  );
  assert.equal(
    headless(idle, `git -C ${idle} push origin --delete factory/a main`).status,
    2,
  );
});

test("agents can't write on issues; the orchestrator can", () => {
  const { root } = project();
  const edit = "gh issue edit 3 --repo o/r --add-label ai-in-progress";
  assert.equal(bash(root, "ai-factory:builder", edit), 2);
  assert.equal(bash(root, "ai-factory:builder", "gh api user"), 2);
  assert.equal(bash(root, "ai-factory:builder", "gh issue view 3"), 0);
  assert.equal(bash(root, undefined, edit), 0);
});
