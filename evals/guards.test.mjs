import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { makeRepo, sh } from "../test/helpers.mjs";
import { replay, report } from "./guards.mjs";

test("a job's own spec counts; commits without a job are listed apart", () => {
  const { root } = makeRepo();
  const commit = (file, text, title) => {
    writeFileSync(join(root, file), text);
    sh(root, "git", ["add", file]);
    sh(root, "git", ["commit", "-qm", title]);
  };
  const job = (id, pr, spec) => {
    const dir = join(root, ".ai-factory", "data", "jobs", id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "status.json"), JSON.stringify({ prUrl: `https://github.com/o/r/pull/${pr}` }));
    writeFileSync(join(dir, "spec.md"), spec);
  };
  job("allowed", 1, "## Files to change\n\n- `tsconfig.json`: strict\n");
  job("refused", 2, "## Files to change\n\n- `a.ts`: x\n");
  commit("tsconfig.json", "{}\n", "feat: strict (#1)");
  commit("a.ts", "// @ts-ignore\n", "feat: a (#2)");
  commit("biome.json", "{}\n", "chore: by hand");
  sh(root, "git", ["push", "-q"]);

  const commits = replay(root);
  assert.deepEqual(
    commits.map((c) => [c.job, c.problems.length]),
    [[null, 1], ["refused", 1], ["allowed", 0], [null, 0]],
  );
  const text = report(root, commits);
  assert.match(text, /4 commits, 2 from jobs/);
  assert.match(text, /look at these\):\n- \w+ refused\n {4}adds a check suppression in a\.ts/);
  assert.match(text, /never saw them\):\n- \w+ chore: by hand/);
});
