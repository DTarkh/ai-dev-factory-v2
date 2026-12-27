// Records what happens in a job. Runs after tool calls and when agents start and stop.
// It never blocks: any error goes to .ai-factory/data/audit.log and the exit code is 0.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { addEvent, clip, now, openStep, readDb, withDb } from "./audit-db.mjs";
import {
  agentName,
  INACTIVE_STAGES,
  isInside,
  jobsDir,
  readInput,
  readJson,
  realPath,
} from "./lib.mjs";
import { lastJobCommand, readUsage, waitForMessage } from "./usage.mjs";

const PLUGIN = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ENDED = ["merged", "stopped"];

// Agent → its output file, and the protocol lines whose last match is the verdict.
const OUTPUT = {
  "spec-writer": [() => "spec.md", /^SPEC: (\w+)/gm],
  "test-writer": [() => "tests.md", /^TESTS: (\w+)/gm],
  builder: [() => "build.md", /^BUILD: (\w+)/gm],
  reviewer: [(round) => `round-${round}/review.md`, /^VERDICT: (\w+)/gm],
  fixer: [() => "ci-fix.md", /^FIX: (\w+)/gm],
};

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const readText = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");

function loadJob(root, id) {
  const dir = join(jobsDir(root), id);
  const status = readJson(join(dir, "status.json"));
  return status?.stage ? { id, root, dir, status } : null;
}

// The job this event belongs to: the one whose folder the tool wrote to; else this
// session's active job; else this session's job that ended but whose turn is still running.
function findJob(root, input) {
  const dir = jobsDir(root);
  if (!existsSync(dir)) return null;
  const target = input.tool_input?.file_path;
  if (target && isInside(target, dir)) {
    const id = relative(realPath(dir), realPath(target)).split("/")[0];
    return id ? loadJob(root, id) : null;
  }
  const own = readdirSync(dir)
    .map((id) => loadJob(root, id))
    .filter((job) => job?.status.sessionId === input.session_id);
  return (
    own.find((job) => !INACTIVE_STAGES.includes(job.status.stage)) ??
    own.find((job) =>
      readDb(root, (db) => openStep(db, job.id, input.session_id, null), null),
    ) ??
    null
  );
}

function promptsHash() {
  const files = ["agents", "skills", "templates"].flatMap((folder) =>
    readdirSync(join(PLUGIN, folder), { recursive: true })
      .filter((file) => file.endsWith(".md"))
      .map((file) => join(folder, file)),
  );
  return sha256(
    files
      .sort()
      .map((file) => `${file}\n${readText(join(PLUGIN, file))}`)
      .join("\n"),
  ).slice(0, 12);
}

function saveArtifact(db, jobId, name, content) {
  if (!content) return;
  db.prepare(
    `insert into artifacts (job_id, name, sha256, content) values (?, ?, ?, ?)
     on conflict (job_id, name) do update set sha256 = excluded.sha256, content = excluded.content`,
  ).run(jobId, name, sha256(content), content);
}

// Every markdown file of the job, plus the branch's diff while the worktree exists.
function snapshot(db, job) {
  for (const file of readdirSync(job.dir, { recursive: true }))
    if (file.endsWith(".md"))
      saveArtifact(db, job.id, file, readText(join(job.dir, file)));
  const { workspace, baseBranch } = job.status;
  if (!workspace || !existsSync(workspace)) return;
  const diff = spawnSync("git", ["diff", `origin/${baseBranch}...HEAD`], {
    cwd: workspace,
    encoding: "utf8",
    timeout: 1500,
    maxBuffer: 20 * 1024 * 1024,
  });
  if (diff.status === 0) saveArtifact(db, job.id, "diff.patch", diff.stdout);
}

function insertJob(db, job) {
  const s = job.status;
  const head = spawnSync("git", ["rev-parse", `origin/${s.baseBranch}`], {
    cwd: job.root,
    encoding: "utf8",
  });
  db.prepare(
    `insert into jobs (id, source, external_id, title, branch, base_commit,
                       plugin_version, config_hash, prompts_hash, stage, started_at)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    job.id,
    s.task?.source ?? null,
    s.task?.id ?? null,
    s.task?.title ?? null,
    s.branch ?? null,
    head.status === 0 ? head.stdout.trim() : null,
    readJson(join(PLUGIN, ".claude-plugin", "plugin.json"))?.version ?? null,
    sha256(readText(join(job.root, ".ai-factory", "config.json"))).slice(0, 12),
    promptsHash(),
    s.stage,
    s.createdAt ?? now(),
  );
  // Intake may rewrite task.md, so the first version is kept under its own name.
  saveArtifact(db, job.id, "task.original.md", readText(join(job.dir, "task.md")));
}

// Brings the job's row, state changes and human decisions up to date with its folder.
function syncJob(db, job, input) {
  const s = job.status;
  const get = () => db.prepare("select * from jobs where id = ?").get(job.id);
  const before = get();
  if (!before) insertJob(db, job);
  const to = { stage: s.stage, waiting: s.waiting ?? null, round: s.round ?? 0 };
  const changed =
    !before || Object.keys(to).some((key) => before[key] !== to[key]);
  const ended = ENDED.includes(s.stage);
  db.prepare(
    `update jobs set stage = ?, waiting = ?, round = ?, risk = ?, intake = ?, title = ?,
       pr_url = ?, merged_at = ?, ended_at = case when ? then coalesce(ended_at, ?) end
     where id = ?`,
  ).run(
    to.stage,
    to.waiting,
    to.round,
    s.risk ?? null,
    s.intake ?? null,
    s.task?.title ?? null,
    s.prUrl ?? null,
    s.mergedAt ?? null,
    ended ? 1 : 0,
    now(),
    job.id,
  );
  startOrchestrator(db, job, input);
  if (changed) {
    const from = before
      ? { stage: before.stage, waiting: before.waiting, round: before.round }
      : null;
    addEvent(db, job.id, input, "state", { from, to, note: s.note ?? null });
  }
  if (before?.stage !== s.stage && INACTIVE_STAGES.includes(s.stage))
    snapshot(db, job);

  // human-notes.md is append-only: every "## " section past the recorded count is new.
  const known = db
    .prepare(
      "select count(*) as n from events where job_id = ? and kind = 'human_decision'",
    )
    .get(job.id).n;
  const sections = `\n${readText(join(job.dir, "human-notes.md"))}`
    .split(/\n## /)
    .slice(1);
  for (const section of sections.slice(known)) {
    const [name, ...text] = section.split("\n");
    addEvent(db, job.id, input, "human_decision", {
      name: name.trim(),
      text: clip(text.join("\n").trim()),
    });
  }
}

// One orchestrator step per stretch of work: from the /ai-factory:job command until the
// turn in which the job ends or waits for its merge.
function startOrchestrator(db, job, input) {
  const { sessionId, stage } = job.status;
  if (sessionId !== input.session_id || INACTIVE_STAGES.includes(stage)) return;
  if (openStep(db, job.id, sessionId, null)) return;
  // Steps left open by a session that crashed or was replaced.
  db.prepare(
    `update steps set ended_at = coalesce(
       (select max(ts) from events where step_id = steps.id), started_at)
     where job_id = ? and session_id <> ? and ended_at is null`,
  ).run(job.id, sessionId);
  const last = db
    .prepare(
      "select max(ended_at) as at from steps where session_id = ? and agent_id is null",
    )
    .get(sessionId).at;
  const typed = lastJobCommand(input.transcript_path, now());
  const start = typed && (!last || typed > last) ? typed : now();
  db.prepare(
    `insert into steps (job_id, session_id, agent, round, transcript_path, started_at)
     values (?, ?, 'orchestrator', ?, ?, ?)`,
  ).run(
    job.id,
    sessionId,
    job.status.round ?? 0,
    input.transcript_path ?? null,
    start,
  );
}

function saveUsage(db, step) {
  const u = readUsage(step.transcript_path, step.started_at);
  if (!u.messages) return;
  db.prepare(
    `update steps set model = ?, messages = ?, tokens_in = ?, tokens_out = ?,
       cache_read = ?, cache_write = ?, cost_usd = ? where id = ?`,
  ).run(
    u.model,
    u.messages,
    u.tokensIn,
    u.tokensOut,
    u.cacheRead,
    u.cacheWrite,
    u.costUsd,
    step.id,
  );
}

const endStep = (db, step) =>
  db.prepare("update steps set ended_at = ? where id = ?").run(now(), step.id);

function startAgent(db, job, input) {
  db.prepare(
    `insert into steps (job_id, session_id, agent, agent_id, round, started_at)
     values (?, ?, ?, ?, ?, ?)`,
  ).run(
    job.id,
    input.session_id,
    agentName(input),
    input.agent_id,
    job.status.round ?? 0,
    now(),
  );
}

function stopAgent(db, job, input) {
  const step = openStep(db, job.id, input.session_id, input.agent_id);
  if (!step) return;
  const [fileOf, pattern] = OUTPUT[step.agent] ?? [];
  const file = fileOf?.(step.round) ?? null;
  const verdict = file
    ? ([...readText(join(job.dir, file)).matchAll(pattern)].at(-1)?.[1] ?? null)
    : null;
  db.prepare(
    "update steps set transcript_path = ?, output_file = ?, verdict = ? where id = ?",
  ).run(input.agent_transcript_path ?? null, file, verdict, step.id);
  saveUsage(db, { ...step, transcript_path: input.agent_transcript_path });
  endStep(db, step);
}

function record(db, job, input) {
  syncJob(db, job, input);
  const event = input.hook_event_name;
  if (event.startsWith("PostToolUse") && input.tool_name === "Bash")
    addEvent(db, job.id, input, "command", {
      command: clip(input.tool_input?.command ?? ""),
      ok: event === "PostToolUse",
      ms: input.duration_ms ?? null,
      ...(input.error ? { error: clip(input.error, 500) } : {}),
    });
  if (event === "SubagentStart") startAgent(db, job, input);
  if (event === "SubagentStop") stopAgent(db, job, input);
  if (["Stop", "SubagentStop", "SessionEnd"].includes(event)) {
    const step = openStep(db, job.id, input.session_id, null);
    if (!step) return;
    saveUsage(db, step);
    const over = INACTIVE_STAGES.includes(job.status.stage) && event === "Stop";
    if (over || event === "SessionEnd") endStep(db, step);
  }
}

const input = readInput();
const root = process.env.CLAUDE_PROJECT_DIR || input.cwd;
try {
  const job = findJob(root, input);
  // Before the transaction: other hooks must not wait for the database meanwhile.
  if (job && ["Stop", "SubagentStop"].includes(input.hook_event_name))
    waitForMessage(
      input.agent_transcript_path ?? input.transcript_path,
      input.last_assistant_message,
    );
  if (job) withDb(root, (db) => record(db, job, input));
} catch (error) {
  try {
    appendFileSync(
      join(root, ".ai-factory", "data", "audit.log"),
      `${now()} ${input.hook_event_name}: ${error.stack}\n`,
    );
  } catch {
    // nowhere to write: recording is best effort
  }
}
process.exit(0);
