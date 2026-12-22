import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { HUMAN_ONLY, PLUGIN } from "./helpers.mjs";

const AGENTS = [
  "spec-writer",
  "test-writer",
  "builder",
  "reviewer",
  "approver",
  "fixer",
];
const read = (name) =>
  readFileSync(join(PLUGIN, "agents", `${name}.md`), "utf8");

test("agents: exactly six, with valid frontmatter", () => {
  assert.deepEqual(
    readdirSync(join(PLUGIN, "agents")).sort(),
    AGENTS.map((a) => `${a}.md`).sort(),
  );
  for (const name of AGENTS) {
    const front = /^---\n([\s\S]*?)\n---\n/.exec(read(name))?.[1] ?? "";
    assert.match(front, new RegExp(`^name: ${name}$`, "m"), name);
    assert.match(front, /^description: .*\/ai-factory:job/m, name);
    assert.match(front, /^model: (opus|sonnet)$/m, name);
    assert.match(front, /^tools: /m, name);
    assert.doesNotMatch(front, /^(hooks|permissionMode|mcpServers):/m, name);
  }
});

test("agents: context.md first, no old paths, no diagrams", () => {
  const old = [
    /node scripts\//,
    /workspaces\//,
    /(^|[^-.])factory\/config\.json/,
    /shell rules in CLAUDE\.md/,
    /reviewer-(code|ux|ui|security)/,
  ];
  for (const name of AGENTS) {
    const text = read(name);
    assert.match(text, /JOB\/context\.md/, name);
    for (const pattern of [...old, ...HUMAN_ONLY])
      assert.doesNotMatch(text, pattern, `${name}: ${pattern}`);
  }
});

test("builder runs formatters and linters before handing over", () => {
  assert.match(read("builder"), /FORMAT/);
});

test("reviewer reports the browser check; the approver passes on a failed one", () => {
  const text = read("reviewer");
  assert.match(text, /^VERDICT: PASS\nBROWSER: DONE$/m);
  for (const line of ["BROWSER: FAILED: <the command>", "BROWSER: OFF"])
    assert.ok(text.includes(line), line);
  assert.match(read("approver"), /BROWSER: FAILED/);
});

test("agents that start a dev server can stop it", () => {
  for (const name of ["builder", "reviewer"])
    assert.match(read(name), /^tools: .*\bTaskStop\b/m, name);
});
