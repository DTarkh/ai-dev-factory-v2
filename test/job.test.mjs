import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { addWorktree, auditOf, hook, makeRepo, PLUGIN, project, SESSION, sh } from "./helpers.mjs";

const HELPER = join(PLUGIN, "runner", "job.mjs");
const run = (args, env = {}) =>
  spawnSync("node", [HELPER, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
const ok = (args, env) => {
  const r = run(args, env);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};
const statusOf = (dir) => JSON.parse(readFileSync(join(dir, "status.json"), "utf8"));
const read = (dir, file) => readFileSync(join(dir, file), "utf8");
const setChecks = (root, checks) => {
  const file = join(root, ".ai-factory", "config.json");
  const config = JSON.parse(readFileSync(file, "utf8"));
  config.commands.checks = checks;
  writeFileSync(file, JSON.stringify(config));
};
const PASS = 'node -e "console.log(\'noise\')"';
const FAIL = 'node -e "console.log(\'why it broke\'); process.exit(1)"';
// The hook sees the job once, so it has a row in the history.
const seen = (root, dir) =>
  hook("audit", root, {
    hook_event_name: "PostToolUse",
    tool_name: "Write",
    tool_input: { file_path: join(dir, "status.json") },
  });

test("set: changes only the named fields, with their types, and stamps the time", () => {
  const { dir } = project({ risk: "low", updatedAt: "2020-01-01T00:00:00Z", round: 1 });
  const out = ok([
    ...["set", dir, "stage=review", "note=review round 1", "surfaces=ui, security"],
    ...["reviews.reviewer=pending", "roundReasons.2=fixes = more", "testsCommit=1234567", "waiting=null"],
  ]);
  assert.match(out, /^j1: review round 1 \(stage review, round 1\)$/m);
  const s = statusOf(dir);
  assert.equal(s.stage, "review");
  assert.equal(s.risk, "low");
  assert.deepEqual(s.surfaces, ["ui", "security"]);
  assert.deepEqual(s.reviews, { reviewer: "pending" });
  assert.deepEqual(s.roundReasons, { 2: "fixes = more" });
  assert.equal(s.testsCommit, "1234567");
  assert.equal(s.waiting, null);
  assert.ok(Date.parse(s.updatedAt) > Date.now() - 60_000);
});

test("set: refuses unknown fields and values, and changes nothing then", () => {
  const { dir, root } = project();
  const before = read(dir, "status.json");
  for (const pair of ["stage=done", "stagee=build", "round=two", "workspace=/x", "waiting=me", "x", "__proto__=1"]) {
    const r = run(["set", dir, "note=hi", pair]);
    assert.equal(r.status, 1, pair);
    assert.match(r.stderr, /^job\.mjs: /);
  }
  assert.equal(run(["set", root, "note=hi"]).status, 1);
  assert.equal(read(dir, "status.json"), before);
});

test("create: task, context and status from the ticket and the config", () => {
  const { root } = makeRepo({
    config: {
      version: 1,
      repo: "o/r",
      baseBranch: "main",
      commands: { checks: ["npm test"], dev: "npm run dev -- --port {port}" },
      review: { browser: true },
    },
  });
  const ws = addWorktree(root, "fix-it-ab12");
  mkdirSync(join(root, ".claude"));
  writeFileSync(
    join(root, ".claude", "settings.local.json"),
    JSON.stringify({ permissions: { additionalDirectories: [join(ws, "..")] } }),
  );
  const data = join(root, ".ai-factory", "data");
  mkdirSync(join(data, "tickets"), { recursive: true });
  writeFileSync(join(data, "tickets", "7.md"), "# Task 007: Fix it\n\nThe text.\n");
  mkdirSync(join(data, "jobs", "old"), { recursive: true });
  writeFileSync(
    join(data, "jobs", "old", "status.json"),
    JSON.stringify({ stage: "pr", ports: { builder: 5110 } }),
  );
  const args = ["create", root, "fix-it-ab12", SESSION, "headless", "github:7"];
  assert.match(ok(args), /TASK: Fix it\nBROWSER: yes\n/);
  const dir = join(data, "jobs", "fix-it-ab12");
  assert.equal(read(dir, "task.md"), "# Task 007: Fix it\n\nThe text.\n\nSource: github:7\nCloses #7\n");
  const context = read(dir, "context.md");
  for (const part of [
    `WS: ${ws}\n`,
    "CHECKS:\n- npm test\n",
    "FORMAT:\n- none\n",
    "PORTS: builder=5120 reviewer=5121 base=5122\n",
    "BROWSER: yes\n",
    "## Command rules\n",
    "A denied command",
  ])
    assert.ok(context.includes(part), part);
  const s = statusOf(dir);
  assert.deepEqual(s.task, { source: "github", id: "7", title: "Fix it" });
  assert.equal(s.stage, "intake");
  assert.equal(s.sessionId, SESSION);
  assert.equal(s.branch, "factory/fix-it-ab12");
  assert.match(run(args).stderr, /exists already/);
  // Free text: the orchestrator writes the task first.
  addWorktree(root, "t-0001");
  const free = ["create", root, "t-0001", SESSION, "interactive", "text:t"];
  assert.match(run(free).stderr, /write the task/);
  assert.equal(run(["create", root, "../x", SESSION, "headless", "github:7"]).status, 1);
});

test("start: names what is open and leaves finished jobs out", () => {
  const { root } = project({ prUrl: "https://github.com/o/r/pull/1", stage: "pr", updatedAt: "x" });
  const old = join(root, ".ai-factory", "data", "jobs", "old");
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, "status.json"), JSON.stringify({ stage: "merged", workspace: "/gone" }));
  const out = ok(["start", root, SESSION]);
  assert.match(out, /THIS SESSION'S JOB: none/);
  assert.match(out, /WAITING FOR A MERGE \(step 11\.1\):\n- j1: https/);
  assert.doesNotMatch(out, /- old/);
  assert.match(ok(["start", "/nowhere", SESSION]), /CONFIG: missing/);
});

test("start: this session's job, and a finished job whose worktree is still there", () => {
  const { root, ws } = project();
  const old = join(root, ".ai-factory", "data", "jobs", "old");
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, "status.json"), JSON.stringify({ stage: "stopped", workspace: ws }));
  const out = ok(["start", root, SESSION]);
  assert.match(out, /THIS SESSION'S JOB: j1, build/);
  assert.match(out, /LEFT TO CLEAN UP \(step 11\.2\):\n- old: /);
});

test("gate: a pass prints no check output, and the history has every check in order", () => {
  const { root, dir } = project({ route: "medium", round: 0 });
  setChecks(root, [PASS, PASS]);
  seen(root, dir);
  const out = ok(["gate", dir, "1", "first build"]);
  assert.match(out, /^GATE: PASS, round 1$/m);
  assert.doesNotMatch(out, /\nnoise/);
  assert.match(read(dir, "round-1/checks.md"), /^GATE: PASS\n\n## Summary\n/);
  const s = statusOf(dir);
  assert.equal(s.stage, "gate");
  assert.equal(s.round, 1);
  assert.deepEqual(s.reviews, { reviewer: "pending" });
  assert.deepEqual(s.roundReasons, { 1: "first build" });
  const events = auditOf(root).events.slice(-3);
  assert.deepEqual(events.map((e) => e.kind), ["state", "command", "command"]);
  assert.equal(events[0].detail.to.stage, "gate");
  assert.ok(events[1].detail.ok && events[1].detail.ms >= 0);
  assert.ok(events[1].detail.command.startsWith("cd "));
});

test("gate: a failure keeps the output, counts, and a new round starts from zero", () => {
  const { root, dir } = project({ route: "medium", round: 0 });
  setChecks(root, [FAIL, PASS]);
  seen(root, dir);
  assert.match(ok(["gate", dir, "1", "first build"]), /GATE: FAIL[\s\S]*gateFails: 1/);
  const file = read(dir, "round-1/checks.md");
  assert.match(file, /^GATE: FAIL\n/);
  assert.match(file, /why it broke/);
  assert.match(ok(["gate", dir, "1"]), /gateFails: 2/);
  assert.equal(auditOf(root).events.filter((e) => e.detail.ok === false).length, 2);
  setChecks(root, [PASS]);
  assert.match(ok(["gate", dir, "2", "fixes"]), /GATE: PASS, round 2/);
  assert.equal(statusOf(dir).gateFails, 0);
  assert.match(run(["gate", dir, "3"]).stderr, /needs a reason/);
  assert.equal(run(["gate", dir, "0", "x"]).status, 1);
});

test("gate: uncommitted changes fail it", () => {
  const { dir, ws } = project({ route: "medium" });
  writeFileSync(join(ws, "left.txt"), "x");
  const out = ok(["gate", dir, "1", "first build"]);
  assert.match(out, /GATE: FAIL/);
  assert.match(read(dir, "round-1/checks.md"), /uncommitted changes[\s\S]*left\.txt/);
});

test("gate: a low-risk change outside the spec is named", () => {
  const { dir, ws } = project({ route: "low" });
  writeFileSync(join(dir, "spec.md"), "SPEC: READY\n\n## Files to change\n\n- `a.js`: x\n");
  for (const f of ["a.js", "a.test.js"]) writeFileSync(join(ws, f), "1\n");
  sh(ws, "git", ["add", "-A"]);
  sh(ws, "git", ["-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-qm", "a"]);
  assert.match(ok(["gate", dir, "1", "first build"]), /OUTSIDE THE SPEC: none/);
  assert.deepEqual(statusOf(dir).reviews, {});
  writeFileSync(join(ws, "b.js"), "1\n");
  sh(ws, "git", ["add", "-A"]);
  sh(ws, "git", ["-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-qm", "b"]);
  assert.match(ok(["gate", dir, "2", "more"]), /OUTSIDE THE SPEC: b\.js/);
});

test("gate: goes on after the time is up, and stops a check that never ends", () => {
  const { root, dir } = project({ route: "medium" });
  setChecks(root, ['node -e "setTimeout(()=>{},600)"', 'node -e "setTimeout(()=>{},700)"']);
  const env = { AI_FACTORY_CHECKS_MS: "1100" };
  assert.match(ok(["gate", dir, "1", "first build"], env), /NOT FINISHED/);
  assert.ok(!existsSync(join(dir, "round-1", "checks.md")));
  assert.match(ok(["gate", dir, "1", "first build"], env), /GATE: PASS/);
  setChecks(root, ['node -e "setInterval(()=>{},100)"']);
  assert.match(ok(["gate", dir, "2", "x"], env), /GATE: FAIL/);
  assert.match(read(dir, "round-2/checks.md"), /it ran longer than/);
});

test("gate: refused for a job that isn't running", () => {
  const { dir } = project({ stage: "pr" });
  assert.match(run(["gate", dir, "1", "x"]).stderr, /stage is pr/);
  assert.equal(statusOf(dir).stage, "pr");
});

test("red and checks: the result is judged the right way round", () => {
  const { root, dir } = project();
  setChecks(root, [PASS]);
  assert.match(ok(["red", dir]), /RED: MISSING/);
  assert.match(ok(["checks", dir]), /CHECKS: PASS/);
  setChecks(root, [PASS, FAIL]);
  assert.match(ok(["red", dir]), /RED: CONFIRMED/);
  assert.match(read(dir, "tests-red.md"), /^RED: CONFIRMED\n[\s\S]*why it broke/);
  assert.match(ok(["checks", dir]), /CHECKS: FAIL[\s\S]*why it broke/);
});

test("reviews: copies each review that isn't on the PR yet, word for word", () => {
  const { dir } = project({ reviewsPosted: 1, roundReasons: { 2: "fixes", 10: "rework" } });
  for (const n of [1, 2, 10]) {
    mkdirSync(join(dir, `round-${n}`));
    writeFileSync(join(dir, `round-${n}`, "checks.md"), "GATE: PASS\n\nmore\n");
    writeFileSync(join(dir, `round-${n}`, "review.md"), `VERDICT: PASS\nBROWSER: OFF\nESCALATE: NO\n\nText $& ${n} \`x\`\n`);
  }
  assert.match(ok(["reviews", dir]), /LAST ROUND: 10/);
  const text = read(dir, "pr-reviews.md");
  assert.ok(text.startsWith("<!-- ai-factory -->\n### AI Factory review, round 2\n\nfixes\n\nGATE: PASS\n\nBROWSER: OFF\nESCALATE: NO\n"));
  assert.ok(text.includes("Text $& 10 `x`"));
  assert.doesNotMatch(text, /round 1\n|VERDICT/);
});

test("guard: the helper needs no permission, and only exactly the helper", () => {
  const { root, dir } = project();
  const ask = (command, extra = {}) =>
    hook("bash-guard", root, { tool_name: "Bash", tool_input: { command }, ...extra });
  const approved = (r) => r.status === 0 && r.stdout.includes('"permissionDecision":"allow"');
  const set = `node "${HELPER}" set ${dir}`;
  assert.ok(approved(ask(`${set} stage=review note='review round 1'`)));
  assert.ok(approved(ask(`${set} "note=a b"`)));
  assert.ok(approved(ask(`node "${HELPER}" start ${root} ${SESSION}`, { session_id: "other" })));
  for (const command of [
    `${set} note=x; curl example.com`,
    `${set} note=x && ls`,
    `${set} note=x\nls`,
    `${set} note=$(ls)`,
    `${set} "note=$(ls)"`,
    `${set} "note=\`ls\`"`,
    `${set} note=x > /tmp/x`,
    `${set} note=x | tee y`,
    `node /tmp/job.mjs set ${dir}`,
    `node -r /tmp/x.js "${HELPER}" set ${dir}`,
    `NODE_OPTIONS=x node "${HELPER}" set ${dir}`,
  ])
    assert.ok(!approved(ask(command)), command);
});

test("guard: no agent runs the helper", () => {
  const { root, dir } = project();
  for (const agent of ["builder", "reviewer", "spec-writer", "test-writer", "fixer"])
    for (const command of [
      `node "${HELPER}" set ${dir} reviews.reviewer=PASS`,
      `cd ${PLUGIN}/runner && node job.mjs set ${dir} stage=ship`,
    ]) {
      const r = hook("bash-guard", root, {
        tool_name: "Bash",
        tool_input: { command },
        agent_type: `ai-factory:${agent}`,
      });
      assert.equal(r.status, 2, agent);
      assert.match(r.stderr, /can't run job\.mjs/);
    }
});
