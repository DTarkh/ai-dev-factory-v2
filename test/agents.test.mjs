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
  "fixer",
];
const read = (name) =>
  readFileSync(join(PLUGIN, "agents", `${name}.md`), "utf8");

test("agents: exactly five, with valid frontmatter", () => {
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

// The rule must be here and not only in context.md: agents read that file with their first
// call, and that call used to be a refused `cat` of everything.
test("agents with Bash are told not to read files with it", () => {
  for (const name of AGENTS.filter((a) => /^tools: .*\bBash\b/m.test(read(a))))
    assert.match(read(name), /Read files only with the Read tool, from your first call on/, name);
});

test("every agent reads the repo's coding standards; the reviewer enforces them", () => {
  for (const name of AGENTS)
    assert.match(read(name), /^- `WS\/\.ai-factory\/standards\.md` if present/m, name);
  for (const name of ["spec-writer", "builder", "reviewer"])
    assert.match(read(name), /`(ENFORCEMENT: )?all` → /, name);
  assert.match(read("reviewer"), /`\[nit\]` when the file says `ENFORCEMENT: guide`/);
});

test("a tool for checks alone gets a reviewer, not the security route", () => {
  const spec = read("spec-writer");
  assert.match(spec, /a new dependency the app runs with/);
  assert.match(spec, /isn't `security`: rate RISK at least `medium`/);
  assert.match(read("reviewer"), /^- changes deploy, CI, build or hosting config, or adds a dependency$/m);
});

test("builder runs formatters and linters before handing over", () => {
  assert.match(read("builder"), /FORMAT/);
});

test("reviewer: three protocol lines, a before/after comparison, escalation rules", () => {
  const text = read("reviewer");
  assert.match(text, /^VERDICT: PASS\nBROWSER: DONE\nESCALATE: NO$/m);
  for (const part of [
    "BROWSER: FAILED: <the command>",
    "BROWSER: OFF",
    "ESCALATE: <question>",
    "JOB/before/<screen>-<width>.png",
    "PORTS.base",
    "## Before and after",
    "touches auth, permissions, payments or identity",
  ])
    assert.ok(text.includes(part), part);
});

test("builder writes the PR text, and its own tests when there are no locked ones", () => {
  const text = read("builder");
  assert.match(text, /^## `JOB\/pr-body\.md`$/m);
  assert.match(text, /^### PR title$/m);
  assert.match(text, /No `JOB\/tests\.md` → write the tests yourself/);
});

test("agents that start a dev server can stop it", () => {
  for (const name of ["builder", "reviewer"])
    assert.match(read(name), /^tools: .*\bTaskStop\b/m, name);
});

test("reviewer: error states from the criteria are checked in the browser", () => {
  assert.match(read("reviewer"), /every state an acceptance criterion names, such as an error/);
});
