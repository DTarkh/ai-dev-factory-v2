import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { dbPath, openDb, withDb } from "../hooks/audit-db.mjs";
import {
  answer,
  auditOf,
  hook,
  makeRepo,
  PLUGIN,
  project,
  SESSION,
  sh,
  transcript,
} from "./helpers.mjs";

const audit = (root, event, input = {}) => {
  const r = hook("audit", root, { hook_event_name: event, ...input });
  assert.equal(r.status, 0);
  assert.equal(r.stderr, "");
  assert.ok(!existsSync(join(root, ".ai-factory/data/audit.log")), "audit.log");
};
const setStatus = (dir, fields) => {
  const file = join(dir, "status.json");
  const status = { ...JSON.parse(readFileSync(file, "utf8")), ...fields };
  writeFileSync(file, JSON.stringify(status));
  return { tool_name: "Write", tool_input: { file_path: file } };
};
const soon = (ms = 1000) => new Date(Date.now() + ms).toISOString();
const kinds = (root, kind) =>
  auditOf(root).events.filter((e) => e.kind === kind);

test("no job in this session: nothing is created", () => {
  const { root } = makeRepo();
  audit(root, "Stop");
  assert.equal(auditOf(root), null);
  const other = project({ sessionId: "someone-else" });
  audit(other.root, "PostToolUse", {
    tool_name: "Bash",
    tool_input: { command: "ls" },
  });
  assert.equal(auditOf(other.root), null);
});

test("a job row, its original task, and one event per state change", () => {
  const { root, dir } = project({ stage: "intake", task: { title: "T" } });
  writeFileSync(join(dir, "task.md"), "# first\n");
  audit(root, "PostToolUse", setStatus(dir, {}));
  writeFileSync(join(dir, "task.md"), "# refined\n");
  audit(root, "PostToolUse", setStatus(dir, { note: "same stage" }));
  audit(
    root,
    "PostToolUse",
    setStatus(dir, { stage: "spec", waiting: "spec-approval" }),
  );
  const { jobs, artifacts } = auditOf(root);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].stage, "spec");
  assert.equal(jobs[0].title, "T");
  assert.match(jobs[0].plugin_version, /^\d+\.\d+\.\d+$/);
  assert.match(jobs[0].prompts_hash, /^[0-9a-f]{12}$/);
  assert.equal(
    jobs[0].base_commit,
    sh(root, "git", ["rev-parse", "origin/main"]),
  );
  assert.deepEqual(
    artifacts.map((a) => [a.name, a.content]),
    [["task.original.md", "# first\n"]],
  );
  assert.deepEqual(
    kinds(root, "state").map((e) => e.detail.to),
    [
      { stage: "intake", waiting: null, round: 0 },
      { stage: "spec", waiting: "spec-approval", round: 0 },
    ],
  );
});

test("commands: success, failure, and who ran them", () => {
  const { root } = project();
  const bash = { tool_name: "Bash", tool_input: { command: "npm test" } };
  const builder = { agent_id: "a1", agent_type: "ai-factory:builder" };
  audit(root, "PostToolUse", { ...bash, duration_ms: 12 });
  audit(root, "SubagentStart", builder);
  audit(root, "PostToolUseFailure", {
    ...bash,
    ...builder,
    error: "Exit code 1",
  });
  const { steps } = auditOf(root);
  const agentOf = (e) => steps.find((s) => s.id === e.step_id)?.agent;
  const [ok, failed] = kinds(root, "command");
  assert.deepEqual(ok.detail, { command: "npm test", ok: true, ms: 12 });
  assert.equal(agentOf(ok), "orchestrator");
  assert.deepEqual(
    [failed.detail.ok, failed.detail.error],
    [false, "Exit code 1"],
  );
  assert.equal(agentOf(failed), "builder");
});

test("refused calls are recorded by the guards, with a clean reason", () => {
  const { root, dir } = project();
  audit(root, "Stop");
  const push = hook("bash-guard", root, {
    tool_name: "Bash",
    tool_input: { command: "git push --force origin factory/j1" },
  });
  const write = hook("write-scope", root, {
    tool_name: "Write",
    tool_input: { file_path: join(dir, "spec.md") },
  });
  assert.deepEqual([push.status, write.status], [2, 2]);
  assert.match(push.stderr, /^\[ai-factory\] [^\n]+\n$/);
  const denials = kinds(root, "denial");
  assert.equal(denials.length, 2);
  assert.match(denials[0].detail.reason, /git changes run only|force push/);
  assert.match(denials[0].detail.call, /--force/);
  assert.equal(denials[1].detail.call, join(dir, "spec.md"));
});

test("a guard still refuses when the database is broken", () => {
  const { root } = project();
  writeFileSync(join(root, ".ai-factory/data/factory.db"), "not a database");
  const r = hook("bash-guard", root, {
    tool_input: { command: "rm -rf /tmp/x" },
  });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^\[ai-factory\] rm -rf is not allowed\n$/);
});

test("a broken database never fails the audit hook; the error is logged", () => {
  const { root } = project();
  writeFileSync(join(root, ".ai-factory/data/factory.db"), "not a database");
  assert.equal(hook("audit", root, { hook_event_name: "Stop" }).status, 0);
  assert.match(
    readFileSync(join(root, ".ai-factory/data/audit.log"), "utf8"),
    /Stop: .*not a database/,
  );
});

test("agent steps: usage, verdict, and a resumed agent as a new step", () => {
  const { root, dir } = project({ round: 1 });
  const agent = { agent_id: "a1", agent_type: "ai-factory:builder" };
  const first = answer("m1", soon(), { output_tokens: 100 });
  const file = transcript([first]);
  const stop = { ...agent, agent_transcript_path: file };
  audit(root, "SubagentStart", agent);
  writeFileSync(join(dir, "build.md"), "## Round 1\n\nBUILD: DONE\n");
  audit(root, "SubagentStop", stop);
  withDb(root, (db) =>
    // The first run happened a minute ago.
    db.exec("update steps set started_at = '2020-01-01T00:00:00.000Z'"),
  );
  writeFileSync(
    join(dir, "build.md"),
    "## Round 1\n\nBUILD: DONE\n\n## Round 2\n\nBUILD: BLOCKED\n",
  );
  transcript(
    [
      answer("m1", "2020-01-01T00:00:01.000Z", { output_tokens: 100 }),
      answer("m2", soon(), { output_tokens: 7 }),
    ],
    file,
  );
  audit(root, "SubagentStart", agent);
  audit(root, "SubagentStop", stop);
  const steps = auditOf(root).steps.filter((s) => s.agent === "builder");
  assert.deepEqual(
    steps.map((s) => [s.tokens_out, s.verdict, s.output_file]),
    [
      [100, "DONE", "build.md"],
      [7, "BLOCKED", "build.md"],
    ],
  );
  assert.ok(steps.every((s) => s.ended_at && s.cost_usd > 0));
});

test("the orchestrator's step runs from the command to the end of the turn", () => {
  const { root, dir } = project();
  const typed = new Date(Date.now() - 60_000).toISOString();
  const file = transcript([
    answer("old", "2020-01-01T00:00:00.000Z", { output_tokens: 999 }),
    {
      type: "user",
      timestamp: typed,
      message: { content: "<command-name>/ai-factory:job</command-name>" },
    },
    answer("m1", soon(-30_000), { output_tokens: 10 }),
    answer("m2", soon(), { output_tokens: 5 }),
  ]);
  const session = { transcript_path: file };
  const orchestrator = () =>
    auditOf(root).steps.filter((s) => s.agent === "orchestrator");
  audit(root, "PostToolUse", { ...session, ...setStatus(dir, {}) });
  audit(root, "Stop", session);
  assert.equal(orchestrator()[0].started_at, typed);
  assert.equal(orchestrator()[0].tokens_out, 15);
  assert.equal(orchestrator()[0].ended_at, null);

  audit(root, "PostToolUse", {
    ...session,
    ...setStatus(dir, { stage: "pr", waiting: "merge" }),
  });
  assert.equal(orchestrator()[0].ended_at, null);
  audit(root, "Stop", session);
  assert.ok(orchestrator()[0].ended_at);

  // Later turns of this session are not the job's.
  audit(root, "PostToolUse", {
    ...session,
    tool_name: "Bash",
    tool_input: { command: "ls" },
  });
  assert.equal(kinds(root, "command").length, 0);

  // Approving it opens a second stretch.
  audit(root, "PostToolUse", {
    ...session,
    ...setStatus(dir, { stage: "ship", waiting: null }),
  });
  assert.equal(orchestrator().length, 2);
  assert.ok(orchestrator()[1].started_at > orchestrator()[0].ended_at);
});

test("the last message counts even when it reaches the transcript after Stop fires", () => {
  const { root, dir } = project();
  const file = transcript([answer("m1", soon(), { output_tokens: 10 })]);
  const session = { transcript_path: file };
  audit(root, "PostToolUse", { ...session, ...setStatus(dir, {}) });
  audit(root, "PostToolUse", {
    ...session,
    ...setStatus(dir, { stage: "pr", waiting: "merge" }),
  });
  const last = answer("m2", soon(), { output_tokens: 5 });
  last.message.content = [{ type: "text", text: "PR ready." }];
  spawn("node", [
    "-e",
    "setTimeout(() => fs.appendFileSync(process.argv[1], process.argv[2]), 200)",
    file,
    `\n${JSON.stringify(last)}\n`,
  ]);
  audit(root, "Stop", { ...session, last_assistant_message: "PR ready.\n" });
  const [step] = auditOf(root).steps;
  assert.ok(step.ended_at);
  assert.equal(step.tokens_out, 15);
});

test("human decisions are recorded once each", () => {
  const { root, dir } = project();
  const notes = join(dir, "human-notes.md");
  const write = { tool_name: "Write", tool_input: { file_path: notes } };
  writeFileSync(notes, "## spec-approval\n\napprove, but keep it small\n");
  audit(root, "PostToolUse", write);
  audit(root, "PostToolUse", write);
  writeFileSync(
    notes,
    "## spec-approval\n\napprove, but keep it small\n\n## approve\n\nvia command\n",
  );
  audit(root, "PostToolUse", write);
  assert.deepEqual(
    kinds(root, "human_decision").map((e) => e.detail),
    [
      { name: "spec-approval", text: "approve, but keep it small" },
      { name: "approve", text: "via command" },
    ],
  );
});

test("a finished job is snapshotted, with its diff; another session can finish it", () => {
  const { root, dir, ws } = project({ stage: "pr", sessionId: "earlier" });
  writeFileSync(join(ws, "a.txt"), "hello\n");
  sh(ws, "git", ["add", "a.txt"]);
  sh(ws, "git", ["commit", "-qm", "feat: a"]);
  writeFileSync(join(dir, "spec.md"), "SPEC: READY\n");
  audit(root, "PostToolUse", setStatus(dir, { stage: "merged" }));
  const { jobs, artifacts, steps } = auditOf(root);
  assert.equal(jobs[0].stage, "merged");
  assert.ok(jobs[0].ended_at);
  assert.deepEqual(
    artifacts.map((a) => a.name),
    ["diff.patch", "spec.md"],
  );
  assert.match(artifacts[0].content, /\+hello/);
  assert.equal(steps.length, 0); // SESSION isn't the job's session

  // The worktree is gone later: the saved diff stays.
  rmSync(ws, { recursive: true });
  audit(root, "PostToolUse", setStatus(dir, { stage: "stopped" }));
  assert.ok(auditOf(root).artifacts.some((a) => a.name === "diff.patch"));
});

test("parallel hooks don't lose or repeat events", async () => {
  const { root } = project();
  const run = (command) =>
    new Promise((done) => {
      const child = spawn("node", [join(PLUGIN, "hooks", "audit.mjs")], {
        env: { ...process.env, CLAUDE_PROJECT_DIR: root },
      });
      child.on("close", done);
      child.stdin.end(
        JSON.stringify({
          session_id: SESSION,
          hook_event_name: "PostToolUse",
          tool_name: "Bash",
          tool_input: { command },
        }),
      );
    });
  await Promise.all(Array.from({ length: 12 }, (_, i) => run(`echo ${i}`)));
  assert.equal(kinds(root, "command").length, 12);
  assert.equal(kinds(root, "state").length, 1);
  assert.equal(auditOf(root).steps.length, 1);
});

// Another hook is just creating the database. SQLite then refuses the switch to WAL at once,
// without waiting for the busy timeout.
test("a hook waits while another one creates the database", async () => {
  const { root } = project();
  mkdirSync(dirname(dbPath(root)), { recursive: true });
  const other = openDb(dbPath(root));
  other.exec("create table other (x); begin immediate; insert into other values (1)");
  const child = spawn("node", [join(PLUGIN, "hooks", "audit.mjs")], {
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
  });
  const closed = new Promise((done) => child.on("close", done));
  child.stdin.end(
    JSON.stringify({
      session_id: SESSION,
      hook_event_name: "PostToolUse",
      tool_name: "Bash",
      tool_input: { command: "echo 1" },
    }),
  );
  await new Promise((done) => setTimeout(done, 700));
  other.exec("commit");
  other.close();
  await closed;
  assert.equal(kinds(root, "command").length, 1);
});

test("hooks.json sends every audited event to the audit hook", () => {
  const { hooks } = JSON.parse(
    readFileSync(join(PLUGIN, "hooks", "hooks.json"), "utf8"),
  );
  for (const event of [
    "PostToolUse",
    "PostToolUseFailure",
    "SubagentStart",
    "SubagentStop",
    "Stop",
    "SessionEnd",
  ])
    assert.match(hooks[event][0].hooks[0].command, /audit\.mjs/, event);
});
