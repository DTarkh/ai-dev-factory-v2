// The orchestrator's bookkeeping. It decides nothing and runs no git, gh or merge that changes
// anything: it keeps status.json, runs the configured checks and copies text between job files.
//   node job.mjs start <root> <session id>              what a run needs to know first
//   node job.mjs create <root> <job id> <session id> <mode> <source>:<task id>
//   node job.mjs set <job folder> key=value ...
//   node job.mjs gate <job folder> <round> <reason>     the checks of a round, into checks.md
//   node job.mjs red <job folder>                       the checks before the build, into tests-red.md
//   node job.mjs checks <job folder>                    the checks, printed only
//   node job.mjs reviews <job folder>                   the reviews not yet on the PR, into pr-reviews.md
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { addEvent, clip, now, withDb } from "../hooks/audit-db.mjs";
import {
  INACTIVE_STAGES,
  jobsDir,
  readJson,
  specPaths,
  TEST_FILE,
} from "../hooks/lib.mjs";

const OVER = ["merged", "stopped"];
// Below the 10 minutes a Bash call may take, so the results so far are always kept.
const BUDGET_MS = Number(process.env.AI_FACTORY_CHECKS_MS) || 570_000;

const fail = (text) => {
  throw new Error(text);
};
const readText = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");
const line = (text, n) => text.split("\n")[n - 1]?.trim() ?? "";

// --- status.json ---

const oneOf = (...values) => (v) =>
  values.includes(v) ? v : fail(`"${v}" is not one of: ${values.join(", ")}`);
const orNull = (type) => (v) => (v === "null" ? null : type(v));
const text = (v) => v;
const count = (v) =>
  /^\d+$/.test(v) ? Number(v) : fail(`"${v}" is not a whole number`);
const list = (v) =>
  ["", "none", "null"].includes(v)
    ? []
    : v
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);

const FIELDS = {
  sessionId: text,
  mode: oneOf("interactive", "headless"),
  stage: oneOf(
    ...["intake", "spec", "tests", "build", "gate", "review", "ship"],
    ...["needs-human", "pr", "merged", "stopped"],
  ),
  waiting: orNull(oneOf("intake", "spec-approval", "escalation", "merge")),
  intake: oneOf("ready", "refined"),
  risk: oneOf("low", "medium", "high"),
  surfaces: (v) => list(v).map(oneOf("ui", "security")),
  route: oneOf("low", "medium", "high"),
  reviewerModel: orNull(oneOf("sonnet", "opus")),
  lockedTests: list,
  testsCommit: orNull(text),
  testDisputes: count,
  round: count,
  gateFails: count,
  autoReworks: count,
  ciFixes: count,
  reviewsPosted: count,
  builderAgentId: orNull(text),
  prUrl: orNull(text),
  note: text,
  mergedAt: orNull((v) =>
    v === "now"
      ? now()
      : Number.isNaN(Date.parse(v))
        ? fail(`"${v}" is not a time`)
        : v,
  ),
};

function loadJob(folder) {
  const dir = resolve(folder ?? fail("name the job folder"));
  const root = resolve(dir, "..", "..", "..", "..");
  if (dirname(dir) !== jobsDir(root)) fail(`${dir} is not a job folder`);
  const status =
    readJson(join(dir, "status.json")) ?? fail(`${dir} has no readable status.json`);
  const config =
    readJson(join(root, ".ai-factory", "config.json")) ?? fail("no config.json");
  return { id: basename(dir), dir, root, status, config };
}

// A reader never sees half a file.
function writeStatus(dir, status) {
  const file = join(dir, "status.json");
  writeFileSync(`${file}.tmp`, `${JSON.stringify(status, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

function save(job, fields) {
  Object.assign(job.status, fields, { updatedAt: now() });
  writeStatus(job.dir, job.status);
}

const oneLine = ({ id, status: s }) =>
  `${id}: ${s.note} (stage ${s.stage}${s.waiting ? `, waiting ${s.waiting}` : ""}, round ${s.round})`;

function set(folder, ...pairs) {
  const job = loadJob(folder);
  if (!pairs.length) fail("name at least one key=value");
  const fields = {};
  for (const pair of pairs) {
    const [, key, value] =
      /^([\w.-]+)=([\s\S]*)$/.exec(pair) ?? fail(`"${pair}" is not key=value`);
    const round = /^roundReasons\.(\d+)$/.exec(key)?.[1];
    try {
      if (key === "reviews.reviewer")
        fields.reviews = { reviewer: oneOf("pending", "PASS", "CHANGES")(value) };
      else if (round)
        fields.roundReasons = {
          ...job.status.roundReasons,
          ...fields.roundReasons,
          [round]: value,
        };
      else if (Object.hasOwn(FIELDS, key)) fields[key] = FIELDS[key](value);
      else fail(`can't be set. Fields: ${Object.keys(FIELDS).join(", ")}, reviews.reviewer, roundReasons.<N>`);
    } catch (error) {
      fail(`${key}: ${error.message}`);
    }
  }
  save(job, fields);
  console.log(oneLine(job));
}

// --- start ---

const worktreesOf = (root) =>
  readJson(join(root, ".claude", "settings.local.json"))?.permissions
    ?.additionalDirectories?.[0];

const allJobs = (root) =>
  (existsSync(jobsDir(root)) ? readdirSync(jobsDir(root)) : [])
    .map((id) => ({ ...readJson(join(jobsDir(root), id, "status.json")), id }))
    .filter((s) => s.stage);

const holdsFiles = (dir) => dir && existsSync(dir) && readdirSync(dir).length > 0;

function start(rootArg, session) {
  const root = resolve(rootArg ?? fail("name the project root"));
  const c = readJson(join(root, ".ai-factory", "config.json"));
  if (!c) return console.log("CONFIG: missing");
  const limits = { gateFails: 3, reviewRounds: 2, ciFixes: 3, autoReworks: 2, testDisputes: 2, ...c.limits };
  const jobs = allJobs(root);
  const open = jobs.filter((j) => !OVER.includes(j.stage));
  const mine = open.find(
    (j) => j.sessionId === session && !INACTIVE_STAGES.includes(j.stage),
  );
  const row = (j) =>
    `- ${j.id}: ${j.stage}${j.waiting ? `, waiting ${j.waiting}` : ""}${j.prUrl ? `, ${j.prUrl}` : ""}, updated ${j.updatedAt}`;
  const section = (title, rows) =>
    rows.length ? [`${title}:`, ...rows] : [`${title}: none`];
  console.log(
    [
      `REPO: ${c.repo}`,
      `BASE: ${c.baseBranch}`,
      `WORKTREES: ${worktreesOf(root) ?? "missing in .claude/settings.local.json"}`,
      `INSTALL: ${c.commands?.install || "none"}`,
      `CHECKS: ${(c.commands?.checks ?? []).join(" | ") || "none"}`,
      `CHECKPOINT SPEC: ${c.checkpoints?.spec ?? "always"}; headless: ${c.headless?.spec ?? "high-risk"}`,
      `AUTO-MERGE: ${c.delivery?.autoMerge ?? false}`,
      `CI REQUIRED: ${c.ci?.required ?? true}`,
      `LIMITS: ${Object.entries(limits).map((e) => e.join(" ")).join(", ")}`,
      `THIS SESSION'S JOB: ${mine ? `${mine.id}, ${mine.stage}` : "none"}`,
      ...section("OPEN JOBS", open.map(row)),
      ...section(
        "WAITING FOR A MERGE (step 11.1)",
        open.filter((j) => j.stage === "pr" && j.prUrl).map((j) => `- ${j.id}: ${j.prUrl}`),
      ),
      ...section(
        "LEFT TO CLEAN UP (step 11.2)",
        jobs
          .filter((j) => OVER.includes(j.stage) && holdsFiles(j.workspace))
          .map((j) => `- ${j.id}: ${j.workspace}`),
      ),
    ].join("\n"),
  );
}

// --- create ---

const COMMAND_RULES = readText(
  join(import.meta.dirname, "..", "templates", "command-rules.md"),
);

function create(rootArg, id, session, mode, task) {
  const root = resolve(rootArg ?? fail("name the project root"));
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id ?? "")) fail(`"${id}" is not a job id`);
  if (!session) fail("name the session id");
  FIELDS.mode(mode);
  const [, source, taskId] =
    /^(local|github|text):([\w.-]+)$/.exec(task ?? "") ??
    fail(`"${task}" is not local:<id>, github:<n> or text:<slug>`);
  const c = readJson(join(root, ".ai-factory", "config.json")) ?? fail("no config.json");
  const worktrees = worktreesOf(root) ?? fail("no worktree folder in .claude/settings.local.json");
  const dir = join(jobsDir(root), id);
  const ws = join(worktrees, id);
  if (existsSync(join(dir, "status.json"))) fail(`job ${id} exists already`);
  if (!existsSync(ws)) fail(`${ws} doesn't exist: add the worktree first`);

  const original = {
    github: join(root, ".ai-factory", "data", "tickets", `${taskId}.md`),
    local: join(root, ".ai-factory", "tasks", `${taskId}.md`),
  }[source];
  const file = join(dir, "task.md");
  const content = (readText(file) || (original ? readText(original) : "")).trimEnd();
  if (!content) fail(`write the task to ${file} first`);
  const end = [
    `Source: ${source}:${taskId}`,
    ...(source === "github" ? [`Closes #${taskId}`] : []),
  ].filter((x) => !content.split("\n").includes(x));
  const title = (/^#\s+(.+)$/m.exec(content)?.[1] ?? line(content, 1))
    .replace(/^Task \d+:\s*/, "")
    .trim();

  const taken = allJobs(root)
    .filter((j) => !OVER.includes(j.stage))
    .map((j) => j.ports?.builder);
  let port = 5110;
  while (taken.includes(port)) port += 10;
  const ports = { builder: port, reviewer: port + 1, base: port + 2 };
  const branch = `factory/${id}`;
  const bullets = (items) => (items?.length ? items : ["none"]).map((x) => `- ${x}`);

  mkdirSync(dir, { recursive: true });
  writeFileSync(file, `${[content, ...(end.length ? ["", ...end] : [])].join("\n")}\n`);
  writeFileSync(
    join(dir, "context.md"),
    `${[
      `# Job ${id}`,
      "",
      `JOB: ${dir}`,
      `WS: ${ws}`,
      `BASE_WS: ${ws}-base`,
      `BRANCH: ${branch}`,
      `BASE: ${c.baseBranch}`,
      "CHECKS:",
      ...bullets(c.commands?.checks),
      "FORMAT:",
      ...bullets(c.commands?.format),
      `DEV: ${c.commands?.dev || "none"}`,
      `PORTS: builder=${ports.builder} reviewer=${ports.reviewer} base=${ports.base}`,
      `BROWSER: ${c.review?.browser ? "yes" : "no"}`,
      "",
      COMMAND_RULES.trimEnd(),
    ].join("\n")}\n`,
  );
  const at = now();
  writeStatus(dir, {
    id,
    sessionId: session,
    mode,
    task: { source, id: taskId, title },
    repo: c.repo,
    workspace: ws,
    branch,
    baseBranch: c.baseBranch,
    ports,
    stage: "intake",
    waiting: null,
    intake: null,
    risk: null,
    surfaces: [],
    route: null,
    reviewerModel: null,
    lockedTests: [],
    testsCommit: null,
    testDisputes: 0,
    round: 0,
    gateFails: 0,
    reviews: {},
    roundReasons: {},
    autoReworks: 0,
    ciFixes: 0,
    reviewsPosted: 0,
    builderAgentId: null,
    prUrl: null,
    note: "job created",
    createdAt: at,
    updatedAt: at,
    mergedAt: null,
  });
  console.log(`${id}: job created\nJOB: ${dir}\nWS: ${ws}\nTASK: ${title}\nBROWSER: ${c.review?.browser ? "yes" : "no"}`);
}

// --- checks ---

// Best effort, like the audit hook: a check's result never depends on the history.
function record(job, fn) {
  try {
    withDb(job.root, (db) => {
      if (db.prepare("select 1 from jobs where id = ?").get(job.id)) fn(db);
    });
  } catch {
    // the hook that runs after this command brings the job's row up to date
  }
}
const asOrchestrator = (job) => ({ session_id: job.status.sessionId, tool_name: "Bash" });

// The state change is recorded before the checks run, so the history keeps their order.
function recordState(job, before) {
  const { stage, waiting, round, note } = job.status;
  record(job, (db) => {
    db.prepare("update jobs set stage = ?, waiting = ?, round = ? where id = ?").run(
      stage,
      waiting ?? null,
      round,
      job.id,
    );
    if (before.stage !== stage || before.round !== round)
      addEvent(db, job.id, asOrchestrator(job), "state", {
        from: before,
        to: { stage, waiting: waiting ?? null, round },
        note,
      });
  });
}

function runCheck(command, cwd, ms) {
  return new Promise((done) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let late = false;
    const add = (chunk) => {
      output = (output + chunk).slice(-200_000);
    };
    child.stdout.setEncoding("utf8").on("data", add);
    child.stderr.setEncoding("utf8").on("data", add);
    const timer = setTimeout(() => {
      late = true;
      try {
        process.kill(-child.pid, "SIGKILL"); // the check and everything it started
      } catch {
        // it ended in this moment
      }
    }, ms);
    const end = (ok) => {
      clearTimeout(timer);
      done({ ok, late, output });
    };
    child.on("error", (error) => {
      add(error.message);
      end(false);
    });
    child.on("close", (code) => end(code === 0));
  });
}

const git = (ws, ...args) => {
  const r = spawnSync("git", ["-C", ws, ...args], { encoding: "utf8" });
  if (r.status !== 0) fail(`git ${args.join(" ")}: ${r.stderr.trim()}`);
  return r.stdout.trimEnd();
};
const tail = (output) => output.trimEnd().split("\n").slice(-60).join("\n");

// Runs every check in the worktree. Returns null when the time is up before the last one: the
// finished ones are kept for the next call, as long as the code is the same.
async function runChecks(job, kind) {
  const ws = job.status.workspace;
  const commands = job.config.commands?.checks ?? [];
  const full = git(ws, "rev-parse", "HEAD");
  const dirtyBefore = git(ws, "status", "--porcelain");
  const partial = join(job.dir, `.checks-${kind}.json`);
  const kept = readJson(partial);
  const results =
    kept?.commit === full && !dirtyBefore && !kept.dirty ? kept.results : [];
  const started = Date.now();
  const from = results.length;
  for (const command of commands.slice(from)) {
    const left = BUDGET_MS - (Date.now() - started);
    const first = results.length === from;
    const at = Date.now();
    const r = await runCheck(command, ws, Math.max(left, 1));
    if (r.late && !first) {
      writeFileSync(partial, JSON.stringify({ commit: full, dirty: Boolean(dirtyBefore), results }));
      return null;
    }
    const output = r.late
      ? `${tail(r.output)}\nstopped: it ran longer than ${Math.round(BUDGET_MS / 1000)} seconds`
      : tail(r.output);
    results.push({ command, ok: r.ok, output: r.ok ? "" : output });
    record(job, (db) =>
      addEvent(db, job.id, asOrchestrator(job), "command", {
        command: `cd ${ws} && ${command}`,
        ok: r.ok,
        ms: Date.now() - at,
        ...(r.ok ? {} : { error: clip(output, 500) }),
      }),
    );
  }
  rmSync(partial, { force: true });
  return { results, commit: git(ws, "rev-parse", "--short", "HEAD"), dirty: git(ws, "status", "--porcelain") };
}

const again = () =>
  console.log("NOT FINISHED: the checks need more time. Run the same command again: it goes on where it stopped.");

const report = (first, { results, commit }, extra = []) =>
  `${[
    first,
    "",
    "## Summary",
    "",
    ...results.map((r) => `- \`${r.command}\`: ${r.ok ? "pass" : "FAIL"}`),
    ...extra.map((e) => `- ${e.split("\n")[0]}`),
    `- commit ${commit}`,
    "",
    "## Failures",
    "",
    ...(results.every((r) => r.ok) && !extra.length ? ["none"] : []),
    ...results
      .filter((r) => !r.ok)
      .flatMap((r) => [`### \`${r.command}\``, "", "````text", r.output, "````", ""]),
    ...extra.flatMap((e) => ["````text", e, "````", ""]),
  ]
    .join("\n")
    .trimEnd()}\n`;

const summary = ({ results, commit }) =>
  [...results.map((r) => `- ${r.command}: ${r.ok ? "pass" : "FAIL"}`), `- commit ${commit}`].join("\n");

async function gate(folder, n, reason) {
  const job = loadJob(folder);
  const round = count(n ?? "");
  if (round < 1) fail("rounds start at 1");
  const s = job.status;
  if (INACTIVE_STAGES.includes(s.stage)) fail(`the job's stage is ${s.stage}`);
  const before = { stage: s.stage, waiting: s.waiting ?? null, round: s.round };
  const isNew = round !== s.round;
  if (isNew && !reason) fail("a new round needs a reason");
  save(job, {
    stage: "gate",
    round,
    note: `gate round ${round}`,
    ...(isNew
      ? {
          gateFails: 0,
          reviews: s.route === "low" ? {} : { reviewer: "pending" },
          roundReasons: { ...s.roundReasons, [round]: reason },
        }
      : {}),
  });
  recordState(job, before);

  const run = await runChecks(job, "gate");
  if (!run) return again();
  const dirty = run.dirty ? [`uncommitted changes\n${run.dirty}`] : [];
  const pass = run.results.every((r) => r.ok) && !dirty.length;
  mkdirSync(join(job.dir, `round-${round}`), { recursive: true });
  const file = join(job.dir, `round-${round}`, "checks.md");
  writeFileSync(file, report(`GATE: ${pass ? "PASS" : "FAIL"}`, run, dirty));
  if (!pass) save(job, { gateFails: (s.gateFails ?? 0) + 1 });

  console.log(`GATE: ${pass ? "PASS" : "FAIL"}, round ${round}\n${summary(run)}`);
  if (dirty.length) console.log(`- ${dirty[0]}`);
  if (!pass) console.log(`gateFails: ${job.status.gateFails}. Details: ${file}`);
  if (pass && s.route === "low") {
    const listed = specPaths(job.dir);
    const outside = git(s.workspace, "diff", "--name-only", `origin/${s.baseBranch}...HEAD`)
      .split("\n")
      .filter((p) => p && !listed.has(p) && !TEST_FILE.test(p));
    console.log(`OUTSIDE THE SPEC: ${outside.join(", ") || "none"}`);
  }
}

async function red(folder) {
  const job = loadJob(folder);
  const run = await runChecks(job, "red");
  if (!run) return again();
  const word = run.results.every((r) => r.ok) ? "MISSING" : "CONFIRMED";
  writeFileSync(join(job.dir, "tests-red.md"), report(`RED: ${word}`, run));
  console.log(`RED: ${word}\n${summary(run)}`);
}

async function checks(folder) {
  const run = await runChecks(loadJob(folder), "ship");
  if (!run) return again();
  const failed = run.results.filter((r) => !r.ok);
  console.log(`CHECKS: ${failed.length ? "FAIL" : "PASS"}\n${summary(run)}`);
  for (const r of failed) console.log(`\n${r.command}\n${r.output}`);
}

// --- reviews ---

function reviews(folder) {
  const job = loadJob(folder);
  const { reviewsPosted = 0, roundReasons = {} } = job.status;
  const rounds = readdirSync(job.dir)
    .map((name) => Number(/^round-(\d+)$/.exec(name)?.[1]))
    .filter((n) => n > reviewsPosted && existsSync(join(job.dir, `round-${n}`, "review.md")))
    .sort((a, b) => a - b);
  if (!rounds.length) return console.log("REVIEWS: none to post");
  const parts = rounds.map((n) => {
    const read = (name) => readText(join(job.dir, `round-${n}`, name));
    return [
      `### AI Factory review, round ${n}`,
      "",
      roundReasons[n] ?? "",
      "",
      line(read("checks.md"), 1),
      "",
      read("review.md").split("\n").slice(1).join("\n").trim(),
    ].join("\n");
  });
  const file = join(job.dir, "pr-reviews.md");
  writeFileSync(file, `<!-- ai-factory -->\n${parts.join("\n\n")}\n`);
  console.log(`REVIEWS: rounds ${rounds.join(", ")} in ${file}\nLAST ROUND: ${rounds.at(-1)}`);
}

const [verb, ...args] = process.argv.slice(2);
const VERBS = { start, create, set, gate, red, checks, reviews };
try {
  await (VERBS[verb] ?? (() => fail(`usage: node job.mjs ${Object.keys(VERBS).join(" | ")}`)))(...args);
} catch (error) {
  console.error(`job.mjs: ${error.message}`);
  process.exit(1);
}
