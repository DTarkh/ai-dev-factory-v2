// node run.mjs once | watch [minutes] [--on-host] [--while-open]. The working directory is the
// project root. --while-open: ends when no Claude Code session is open in the project.
// Looks for replies and labelled issues, and starts Claude only when there is work.
// At most one Claude run at a time, and one per pass.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { addEvent, clip, now, withDb } from "../hooks/audit-db.mjs";
import { jobsDir, readJson } from "../hooks/lib.mjs";
import { github, isOwn, LABELS } from "./github.mjs";
import {
  anySessionOpen,
  isRunning,
  processOf,
  readWatcher,
  writeWatcher,
} from "./watcher.mjs";

const PLUGIN = resolve(fileURLToPath(import.meta.url), "..", "..");
const root = process.cwd();
const data = join(root, ".ai-factory", "data");
const lockFile = join(data, "runner.lock");
const say = (text) => console.log(`${now()} ${text}`);

const args = process.argv.slice(2);
const onHost = args.includes("--on-host");
const whileOpen = args.includes("--while-open");
const [action = "once", minutes = "5"] = args.filter((a) => !a.startsWith("--"));

const DEFAULTS = {
  jobsPerDay: 3,
  exploresPerDay: 10,
  budgetUsd: 10,
  maxTurns: 300,
  maxMinutes: 120,
};

function loadSetup() {
  const config = readJson(join(root, ".ai-factory", "config.json"));
  if (!config) throw new Error("no .ai-factory/config.json: run /ai-factory:setup");
  if (!config.headless)
    throw new Error(
      "issues don't start jobs in this project (no `headless` in config.json): run /ai-factory:setup",
    );
  return { repo: config.repo, limits: { ...DEFAULTS, ...config.headless } };
}

// --- lock ---

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};

function lock() {
  mkdirSync(data, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(lockFile, JSON.stringify(processOf(process.pid)), { flag: "wx" });
      return true;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      // Up to 0.7.1 the lock held only the process id.
      const held = readJson(lockFile);
      const pid = held?.pid ?? held;
      // A container restarts with the same process ids, so its own id is a stale lock.
      if (
        pid &&
        pid !== process.pid &&
        (held.started ? isRunning(held) : isAlive(pid))
      )
        return false;
      rmSync(lockFile, { force: true });
    }
  }
  return false;
}

// --- jobs ---

const jobDir = (id) => join(jobsDir(root), id);
const statusFile = (id) => join(jobDir(id), "status.json");
const isOver = (job) => ["merged", "stopped"].includes(job.stage);
const readText = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");

const jobs = () =>
  (existsSync(jobsDir(root)) ? readdirSync(jobsDir(root)) : [])
    .map((id) => ({ ...readJson(statusFile(id)), id }))
    .filter((job) => job.mode === "headless" && job.task?.source === "github");

function patchStatus(id, fields) {
  const status = { ...readJson(statusFile(id)), ...fields, updatedAt: now() };
  writeFileSync(statusFile(id), `${JSON.stringify(status, null, 2)}\n`);
  // No hook sees this write, so the history is brought up to date here, once per change.
  withDb(root, (db) => {
    const before = db
      .prepare("select stage, waiting, round from jobs where id = ?")
      .get(id);
    if (!before) return;
    const to = {
      stage: status.stage,
      waiting: status.waiting ?? null,
      round: status.round ?? 0,
    };
    db.prepare(
      `update jobs set stage = ?, waiting = ?, merged_at = ?,
         ended_at = case when ? then coalesce(ended_at, ?) end where id = ?`,
    ).run(
      to.stage,
      to.waiting,
      status.mergedAt ?? null,
      isOver(status) ? 1 : 0,
      now(),
      id,
    );
    if (Object.keys(to).some((key) => to[key] !== before[key]))
      addEvent(db, id, { session_id: "runner" }, "state", {
        from: { ...before },
        to,
        note: status.note ?? null,
      });
  });
}

// --- Claude ---

function runClaude(limits, { trigger, ticket, jobId = null, prompt, extra = [] }) {
  const session = randomUUID();
  const id = withDb(root, (db) =>
    Number(
      db
        .prepare(
          `insert into runs (trigger, ticket, job_id, session_id, started_at)
           values (?, ?, ?, ?, ?)`,
        )
        .run(trigger, String(ticket), jobId, session, now()).lastInsertRowid,
    ),
  );
  say(`run ${id}: ${prompt}`);
  const timeout = limits.maxMinutes * 60_000;
  const r = spawnSync(
    "claude",
    [
      "-p",
      prompt,
      "--session-id",
      session,
      "--plugin-dir",
      PLUGIN,
      "--permission-mode",
      "dontAsk",
      // Absolute: a relative rule stops matching once a check has moved the session into
      // the worktree.
      "--settings",
      JSON.stringify({
        permissions: {
          allow: [
            `Edit(/${root}/.ai-factory/**)`,
            `Bash(node "${join(PLUGIN, "runner", "ci.mjs")}" *)`,
          ],
        },
      }),
      "--permission-prompts",
      "none",
      "--max-budget-usd",
      String(limits.budgetUsd),
      "--max-turns",
      String(limits.maxTurns),
      "--output-format",
      "json",
      ...extra,
    ],
    {
      cwd: root,
      encoding: "utf8",
      input: "",
      timeout,
      maxBuffer: 100 * 1024 * 1024,
      env: {
        ...process.env,
        AI_FACTORY_HEADLESS: "1",
        CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: String(timeout),
      },
    },
  );
  mkdirSync(join(data, "runs"), { recursive: true });
  writeFileSync(
    join(data, "runs", `${id}.json`),
    JSON.stringify({ exit: r.status, stdout: r.stdout, stderr: r.stderr }),
  );
  let out = {};
  try {
    const parsed = JSON.parse(r.stdout);
    out = (Array.isArray(parsed) ? parsed.at(-1) : parsed) ?? {};
  } catch {
    // killed, or it never started: the reason is below
  }
  const ok = r.status === 0 && !out.is_error;
  const denials = out.permission_denials?.length ?? 0;
  const reason = ok
    ? denials
      ? `${denials} of its calls were refused (see .ai-factory/data/runs/${id}.json)`
      : null
    : r.error?.code === "ETIMEDOUT"
      ? `it reached the time limit of ${limits.maxMinutes} minutes`
      : ({
          error_max_budget_usd: `it reached the budget limit of $${limits.budgetUsd}`,
          error_max_turns: `it reached the limit of ${limits.maxTurns} turns`,
        }[out.subtype] ??
        clip(
          out.errors?.join("; ") ||
            out.result ||
            r.stderr?.trim() ||
            r.error?.message ||
            `Claude exited with code ${r.status}`,
          500,
        ));
  withDb(root, (db) =>
    db
      .prepare(
        "update runs set ended_at = ?, result = ?, reason = ?, cost_usd = ? where id = ?",
      )
      .run(now(), ok ? "ok" : "failed", reason, out.total_cost_usd ?? null, id),
  );
  say(`run ${id}: ${ok ? "ended" : `stopped, ${reason}`}`);
}

const startedInLastDay = (trigger) =>
  withDb(
    root,
    (db) =>
      db
        .prepare(
          "select count(*) as n from runs where trigger = ? and started_at > ?",
        )
        .get(trigger, new Date(Date.now() - 86_400_000).toISOString()).n,
  );

// --- after a run ---

const HOW_TO = {
  intake:
    "Answer in a comment. `/approve` takes the recommended answers, `/stop` ends the job.",
  "spec-approval":
    "Comment `/approve` to build it, or say what to change. `/stop` ends the job.",
  escalation:
    "Comment `/approve` to go on as it is, or say what to change. `/stop` ends the job.",
};

// Tells the issue how the run ended. Labels first, the comment last: when one of them fails
// the next pass does it all again, and the comment is never posted twice.
function settle(gh, run) {
  const finish = (jobId = run.job_id) =>
    withDb(root, (db) =>
      db
        .prepare(
          `update runs set settled = 1, job_id = ?, ended_at = coalesce(ended_at, ?),
             result = coalesce(result, 'failed'), reason = coalesce(reason, ?) where id = ?`,
        )
        .run(jobId, now(), run.result ? null : "the runner was stopped", run.id),
    );
  const n = Number(run.ticket);
  const tell = (labels, text) => {
    gh.setLabels(n, gh.issue(n).labels, labels);
    gh.comment(n, text);
  };
  const why = run.result ? run.reason : "the runner was stopped during the run";

  if (run.trigger === "explore") {
    const file = join(data, "explore", `${n}.md`);
    const [verdict, ...findings] = readText(file).split("\n");
    if (run.result === "ok" && /^EXPLORE: (READY|QUESTIONS)$/.test(verdict)) {
      const ready = verdict.endsWith("READY");
      tell(
        [ready ? LABELS.ready : LABELS.human],
        `${findings.join("\n").trim()}\n\n${
          ready
            ? `Ready to build: it now has the \`${LABELS.ready}\` label.`
            : `Answer in a comment, then add the \`${LABELS.explore}\` label again, or \`${LABELS.ready}\` to build it.`
        }`,
      );
    } else
      tell(
        [LABELS.human],
        `The check of this issue didn't finish: ${why ?? "it wrote no result"}. Add the \`${LABELS.explore}\` label to try again.`,
      );
    return finish();
  }

  const job = jobs().find((j) =>
    run.job_id ? j.id === run.job_id : j.sessionId === run.session_id,
  );
  if (!job) {
    tell(
      [LABELS.human],
      `The factory couldn't start a job: ${why ?? "the run ended without one"}. Add the \`${LABELS.ready}\` label to try again.`,
    );
    return finish();
  }

  const question = join(jobDir(job.id), "question.md");
  const askedNow =
    existsSync(question) &&
    statSync(question).mtimeMs >= Date.parse(run.started_at);
  if (HOW_TO[job.waiting] && askedNow)
    tell(
      [LABELS.human],
      `${readText(question).trim()}\n\n---\n\n${HOW_TO[job.waiting]}`,
    );
  else if (
    HOW_TO[job.waiting] ||
    (job.stage === "pr" && job.sessionId !== run.session_id)
  )
    tell(
      [LABELS.human],
      `The run ended before it handled the last reply: ${why ?? "it asked nothing new"}. Please reply again.`,
    );
  else if (job.stage === "pr")
    tell(
      [LABELS.human],
      `The pull request is ready: ${job.prUrl}\n\nMerge it on GitHub and the job finishes by itself: this issue closes and the branch is removed. Or comment \`/rework <what to change>\` or \`/stop\`.`,
    );
  else if (job.stage === "stopped") {
    // The run should have cleaned up. This makes sure, also when it was cut off.
    cleanUp(job);
    patchStatus(job.id, { waiting: null });
    tell([], `Job stopped: ${job.note}`);
  }
  else if (job.stage !== "merged") {
    if (job.waiting !== "run-stopped")
      patchStatus(job.id, { waiting: "run-stopped" });
    tell(
      [LABELS.human],
      `The run stopped at step \`${job.stage}\`: ${why ?? "it ended early"}. The work so far is kept. Comment \`/resume\` to go on, or \`/stop\` to end the job.`,
    );
  }
  finish(job.id);
}

// --- replies ---

const COMMAND = /^\/(approve|rework|stop|resume|allow-test-changes)\b[ \t]*/;
const ACCEPTS = {
  intake: ["approve", "answer", "stop"],
  "spec-approval": ["approve", "rework", "answer", "stop"],
  escalation: ["approve", "rework", "answer", "allow-test-changes", "stop"],
  "run-stopped": ["resume", "stop"],
  merge: ["rework", "stop"],
};

// The last command wins; without one, the comments together are the answer.
function readReply(comments, accepts) {
  const parsed = comments
    .map((c) => {
      const body = c.body.trim();
      const kind = COMMAND.exec(body)?.[1] ?? "answer";
      return { ...c, kind, text: body.replace(COMMAND, "").trim() };
    })
    .filter((c) => accepts.includes(c.kind));
  if (!parsed.length) return null;
  const kind = parsed.findLast((c) => c.kind !== "answer")?.kind ?? "answer";
  return {
    kind,
    at: parsed.at(-1).createdAt,
    text: parsed
      .filter((c) => c.text)
      .map((c) => `@${c.author.login}: ${c.text}`)
      .join("\n\n"),
  };
}

function findReply(gh, job) {
  const accepts = ACCEPTS[job.waiting];
  if (!accepts) return null;
  const issue = gh.issue(Number(job.task.id));
  const asked = issue.comments.filter(isOwn).at(-1)?.createdAt ?? "";
  const answered =
    /^AT: (\S+)$/m.exec(readText(join(jobDir(job.id), "reply.md")))?.[1] ?? "";
  const since = asked > answered ? asked : answered;
  const comments = [
    ...issue.comments,
    ...(job.prUrl ? gh.pr(job.prUrl).comments : []),
  ]
    .filter((c) => c.createdAt > since && !isOwn(c))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const reply = readReply(comments, accepts);
  return reply && { ...reply, issue };
}

// --- a PR merged or closed on GitHub ---

// A job that waits for a person, or one that a terminal session ended without telling the
// issue. An older job of an issue that has a newer one says nothing about the issue.
function mayBeOver(gh, job, labelled) {
  if (!job.prUrl) return false;
  if (!isOver(job)) return job.stage === "pr" || job.waiting;
  const n = Number(job.task.id);
  if (jobs().some((j) => j.task.id === job.task.id && !isOver(j))) return false;
  if (labelled.progress.includes(n)) return true;
  // `needs-human` can also be about something newer, such as a reopened issue. It is about
  // this job's PR only while that is the last thing the factory said.
  return (
    labelled.human.includes(n) &&
    !!gh.issue(n).comments.filter(isOwn).at(-1)?.body.includes(job.prUrl)
  );
}

// GitHub first and the job's own state last: when a step fails, the next pass does it again.
function finishJob(gh, job) {
  const { state, mergedAt } = gh.pr(job.prUrl);
  if (state === "OPEN") return;
  const merged = state === "MERGED";
  const n = Number(job.task.id);
  try {
    const issue = gh.issue(n);
    // "Closes #n" only works for PRs into the default branch.
    if (merged && issue.state === "OPEN") gh.close(n);
    gh.setLabels(n, issue.labels, []);
    if (!merged && !isOver(job))
      gh.comment(
        n,
        `The pull request was closed without merging, so the job is stopped. Add the \`${LABELS.ready}\` label to start again.`,
      );
  } catch (error) {
    if (!/not found|could not resolve/i.test(error.message)) throw error;
  }
  cleanUp(job);
  if (!isOver(job))
    patchStatus(job.id, {
      stage: merged ? "merged" : "stopped",
      waiting: null,
      mergedAt: mergedAt ?? null,
      note: merged ? "merged on GitHub" : "PR closed on GitHub",
    });
  say(`#${n}: ${merged ? "merged" : "closed"} on GitHub, job ${job.id} is finished`);
}

// Removes the job's branch and worktrees. A failing command is fine: it was already done.
function cleanUp({ workspace, branch }) {
  const git = (...args) =>
    spawnSync("git", args, {
      cwd: root,
      timeout: 60_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
  const own = /^factory\/[\w.-]+$/.test(branch ?? "");
  if (own) git("push", "origin", "--delete", branch);
  if (workspace)
    for (const path of [workspace, `${workspace}-base`])
      git("worktree", "remove", "--force", path);
  if (own) git("branch", "-D", branch);
  git("worktree", "prune");
}

// --- one pass ---

function ticketText(issue) {
  const comments = issue.comments.map(
    (c) =>
      `### ${isOwn(c) ? "AI Factory" : `@${c.author.login}`}, ${c.createdAt}\n\n${c.body}`,
  );
  return [
    `# ${issue.title}`,
    `Issue: ${issue.url}`,
    issue.body,
    ...(comments.length ? ["## Comments", ...comments] : []),
  ].join("\n\n");
}

// The oldest issue with the label whose text a person with write access has seen.
function take(gh, label) {
  for (const n of gh.withLabel(label)) {
    const issue = gh.issue(n);
    if (issue.labels.includes(LABELS.progress)) continue;
    const job = jobs().find(
      (j) => Number(j.task.id) === n && !isOver(j),
    );
    if (job) {
      gh.setLabels(n, issue.labels, [LABELS.human]);
      gh.comment(
        n,
        `This issue already has a job, \`${job.id}\`, waiting for a reply here. Comment \`/stop\` to end it first.`,
      );
      continue;
    }
    if (gh.changedByStranger(issue, label)) {
      gh.setLabels(n, issue.labels, [LABELS.human]);
      gh.comment(
        n,
        `This issue was changed after it got the \`${label}\` label, by someone without write access. Read it, then add the label again.`,
      );
      continue;
    }
    mkdirSync(join(data, "tickets"), { recursive: true });
    writeFileSync(join(data, "tickets", `${n}.md`), `${ticketText(issue)}\n`);
    return issue;
  }
  return null;
}

// Returns whether a Claude run started.
function pass() {
  const { repo, limits } = loadSetup();
  const gh = github(repo, root);
  const settleAll = () => {
    for (const run of withDb(root, (db) =>
      db.prepare("select * from runs where settled = 0 order by id").all(),
    ))
      try {
        settle(gh, run);
      } catch (error) {
        // A deleted issue must not hold up the others. Anything else is tried again.
        if (!/not found|could not resolve/i.test(error.message)) throw error;
        say(`run ${run.id}: ${error.message}`);
        withDb(root, (db) =>
          db.prepare("update runs set settled = 1 where id = ?").run(run.id),
        );
      }
  };
  const run = (options) => {
    runClaude(limits, options);
    settleAll();
    return true;
  };
  settleAll();

  const labelled = {
    progress: gh.withLabel(LABELS.progress),
    human: gh.withLabel(LABELS.human),
  };
  for (const job of jobs()) if (mayBeOver(gh, job, labelled)) finishJob(gh, job);

  for (const job of jobs()) {
    const reply = findReply(gh, job);
    if (!reply) continue;
    writeFileSync(
      join(jobDir(job.id), "reply.md"),
      `REPLY: ${reply.kind}\nAT: ${reply.at}\n\n${reply.text}\n`,
    );
    gh.setLabels(reply.issue.number, reply.issue.labels, [LABELS.progress]);
    const resume = reply.kind === "resume";
    return run({
      trigger: resume ? "resume" : "reply",
      ticket: job.task.id,
      jobId: job.id,
      prompt: `/ai-factory:job headless ${resume ? "resume" : "reply"} ${job.id}`,
    });
  }

  if (startedInLastDay("issue") < limits.jobsPerDay) {
    const issue = take(gh, LABELS.ready);
    if (issue) {
      gh.setLabels(issue.number, issue.labels, [LABELS.progress]);
      return run({
        trigger: "issue",
        ticket: issue.number,
        prompt: `/ai-factory:job headless github:${issue.number}`,
      });
    }
  } else if (gh.withLabel(LABELS.ready).length)
    say(`${limits.jobsPerDay} jobs started in the last 24 hours: no new ones`);

  if (startedInLastDay("explore") < limits.exploresPerDay) {
    const issue = take(gh, LABELS.explore);
    if (issue) {
      rmSync(join(data, "explore", `${issue.number}.md`), { force: true });
      return run({
        trigger: "explore",
        ticket: issue.number,
        prompt: `/ai-factory:explore ${issue.number}`,
        extra: ["--model", "sonnet", "--tools", "Read,Grep,Glob,Write"],
      });
    }
  }
  return false;
}

function lockedPass() {
  if (!lock()) {
    say("another runner is working on this project");
    return false;
  }
  try {
    return pass();
  } finally {
    rmSync(lockFile, { force: true });
  }
}

if (!onHost && process.env.AI_FACTORY_CONTAINER !== "1") {
  console.error(
    "Unattended runs belong in the container. To run on this machine anyway, add --on-host.",
  );
  process.exit(1);
}
if (action === "once") {
  try {
    lockedPass();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
} else if (action === "watch") {
  const me = {
    ...processOf(process.pid),
    version: readJson(join(PLUGIN, ".claude-plugin", "plugin.json")).version,
    problem: null,
  };
  const note = (problem) => {
    if (whileOpen && problem !== me.problem && readWatcher(root)?.pid === me.pid)
      writeWatcher(root, Object.assign(me, { problem }));
  };
  if (whileOpen) writeWatcher(root, me);
  for (;;) {
    if (whileOpen) {
      // The newest watcher is in charge.
      if (readWatcher(root)?.pid !== me.pid) break;
      if (!anySessionOpen(root)) {
        // The last problem stays, for the message at the next start. A session that opened
        // in this moment may have counted on this watcher, so look once more.
        writeWatcher(root, { problem: me.problem });
        if (!anySessionOpen(root) || readWatcher(root)?.pid) break;
        writeWatcher(root, me);
      }
    }
    let worked = false;
    try {
      worked = lockedPass();
      note(null);
    } catch (error) {
      say(`error: ${error.message}`);
      note(clip(error.message, 300));
    }
    if (!worked) await sleep(Number(minutes) * 60_000);
  }
} else {
  console.error("usage: node run.mjs once | watch [minutes] [--on-host] [--while-open]");
  process.exit(1);
}
