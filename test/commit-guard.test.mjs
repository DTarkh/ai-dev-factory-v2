// What bash-guard.mjs says about a commit. Apart from bash-guard.test.mjs, so both run at once.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { hook, project, sh } from "./helpers.mjs";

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
    [{ "CLAUDE.md": "Never add `eslint-disable` or `it.skip(`.\n" }, {}, 0],
    [{ "test/README.md": "No `it.skip(` here.\n" }, {}, 0],
    [{ "src/b.mdx": "{/* eslint-disable */}\n" }, {}, 2, /suppression/],
    [{ "src/md.ts": "// eslint-disable-next-line\n" }, {}, 2, /suppression/],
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
