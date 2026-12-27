import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  activeJob,
  agentName,
  allow,
  block,
  humanAllowsTestChanges,
  isHeadless,
  isInside,
  readInput,
  realPath,
  testIntegrity,
} from "./lib.mjs";
import { shellScopeProblem } from "./scope.mjs";
import { shellWrites } from "./shell-writes.mjs";

const input = readInput();
const job = activeJob(input);
const command = input.tool_input?.command ?? "";
const GH_WRITE =
  /\bgh\s+(?:issue\s+(?!view\b|list\b|status\b)[\w-]+|label\s+(?!list\b)[\w-]+|api\b)/;

// The bookkeeping helper is the orchestrator's: agents may not touch the job's state. Exactly
// this script with plain words needs no permission rule, which couldn't name the plugin's
// folder: it changes with every version.
const HELPER = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "runner",
  "job.mjs",
);
if (/\bjob\.mjs\b/.test(command)) {
  if (job && agentName(input))
    block(`${agentName(input)} can't run job.mjs; the orchestrator keeps the job's state`);
  const [, quoted, plain, args] =
    /^node +(?:"([^"$`\\\n]+)"|([\w@%+=:,./-]+))((?: +(?:'[^'\n]*'|"[^"$`\\\n]*"|[\w@%+=:,./-])+)*) *$/.exec(
      command,
    ) ?? [];
  if (args !== undefined && realPath(quoted ?? plain) === realPath(HELPER)) {
    console.log(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "allow",
        },
      }),
    );
    allow();
  }
}

// Nobody watches a headless run, so these hold before its job exists too.
if (isHeadless()) {
  if (/\bgh\s+pr\s+merge\b/.test(command))
    block("a headless run never merges: a human merges the PR on GitHub");
  if (GH_WRITE.test(command))
    block("a headless run doesn't write on issues; the runner does");
  if (
    !job &&
    /\bgit\b.*\bpush\b/.test(command) &&
    !/^git -C ("[^"]+"|'[^']+'|\S+) push origin --delete factory\/[\w-]+$/.test(
      command.trim(),
    )
  )
    block("without an active job, a headless run only deletes factory/ branches");
}
if (!job) allow();

const agent = agentName(input);
const { status, config } = job;
const ws = job.workspace;
const base = status.baseBranch || config.baseBranch;
const branch = status.branch;
const READ_ONLY = ["spec-writer", "reviewer"];
const CODE_WRITERS = ["builder", "fixer", "test-writer"];
const locked = status.lockedTests ?? [];
const ESCAPE =
  "Undo it and fix the cause instead. If the change is truly needed, commit the rest and write BLOCKED in your report with the reason: a human decides.";

const GIT_C = /\bgit\s+-C\s+("[^"]*"|'[^']*'|\S+)/g;
const gitDirs = [...command.matchAll(GIT_C)].map((m) =>
  m[1].replace(/^["']|["']$/g, ""),
);
const normalized = command.replace(GIT_C, "git");
const has = (re) => re.test(normalized);
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const run = (cmd, args, cwd = ws) =>
  spawnSync(cmd, args, { cwd, encoding: "utf8", timeout: 120_000 });
const read = (file) =>
  existsSync(join(job.dir, file))
    ? readFileSync(join(job.dir, file), "utf8")
    : "";

// The latest round has a review that passes the job without a question for a human.
// A low-risk job has no review, so it always waits for one.
function reviewApproves() {
  const latest = Math.max(
    0,
    ...readdirSync(job.dir).map((name) =>
      Number(/^round-(\d+)$/.exec(name)?.[1] ?? 0),
    ),
  );
  const [verdict, , escalate] = read(`round-${latest}/review.md`).split("\n");
  return (
    /^VERDICT:\s*PASS\s*$/.test(verdict) &&
    /^ESCALATE:\s*NO\s*$/.test(escalate ?? "")
  );
}

const changesGit =
  has(
    /\bgit\s+(commit|push|add|switch|checkout|reset|restore|stash|rebase|merge|cherry-pick|rm|clean|tag|mv|am|apply)\b/,
  ) || has(/\bgit\s+branch\s+(-[dDmMf]\b|--delete|--move|--force)/);

if (has(/\bgit\s+worktree\b/) && agent)
  block(`${agent} can't run git worktree; the orchestrator manages worktrees`);

if (changesGit) {
  const bareGitCalls = (command.match(/(?<![\w./-])git\s+(?!-C\b)/g) ?? [])
    .length;
  if (bareGitCalls > 0)
    block(`during job ${job.id}, git changes run only as \`git -C ${ws} ...\``);
  for (const dir of gitDirs) {
    if (realPath(resolve(job.root, dir)) !== realPath(ws))
      block(`git -C must point at this job's worktree (${ws}), not ${dir}`);
  }
  if (agent && READ_ONLY.includes(agent))
    block(`${agent} is read-only: no git changes`);
}

if (agent && CODE_WRITERS.includes(agent) && has(/\bgit\s+commit\b/)) {
  const all = has(/\bgit\s+commit\b.*\s(-[a-zA-Z]*a[a-zA-Z]*|--all)(\s|$)/);
  const problems = testIntegrity(
    job,
    all ? ["HEAD"] : ["--cached"],
    agent === "test-writer" ? [] : locked,
  );
  if (problems.length)
    block(`commit refused: it ${problems.join("; it ")}. ${ESCAPE}`);
}

if (has(/\bgit\s+push\b/)) {
  if (agent) block(`${agent} doesn't push; the orchestrator pushes`);
  if (has(/\s(--force(-with-lease)?|-f|--mirror)(\s|=|$)/) || has(/\s\+\S/))
    block("force push is not allowed");
  if (
    new RegExp(`(\\s|:)(refs/heads/)?${escape(base)}(\\s|$)`).test(normalized)
  )
    block(`no push to ${base}; push ${branch}`);
}

// A check that runs outside the worktree tests the wrong code and may pass by mistake.
for (const check of ws ? config.checks : []) {
  const at = new RegExp(
    `(?:^|&&|\\|\\||;)\\s*(?:\\w+=\\S+\\s+)*${escape(check)}(?=\\s|$|[;&|])`,
  ).exec(command);
  if (!at) continue;
  let dir = input.cwd ?? job.root;
  const before = command.slice(0, at.index);
  for (const [, to] of before.matchAll(
    /(?:^|&&|;)\s*cd\s+("[^"]*"|'[^']*'|[^\s;&|]+)/g,
  ))
    dir = resolve(dir, to.replace(/^["']|["']$/g, ""));
  if (!isInside(dir, ws))
    block(
      `\`${check}\` would run in ${dir}, not in this job's worktree: use \`cd ${ws} && ${check}\``,
    );
}

const ghPr =
  /\bgh\s+pr\s+(create|merge|close|comment|edit|ready|review)\b/.exec(command);
if (ghPr && agent)
  block(`${agent} can't run gh pr ${ghPr[1]}; only the orchestrator does`);

if (agent && GH_WRITE.test(command))
  block(`${agent} can't change issues, labels or call gh api`);

if (/\bgh\s+pr\s+merge\b/.test(command)) {
  if (/\s--admin\b/.test(command)) block("merging with --admin is not allowed");
  if (!status.prUrl) block("status.json has no prUrl: open the PR first");
  if (!new RegExp(`${escape(status.prUrl)}(?!\\d)`).test(command))
    block(`merge only this job's PR: gh pr merge ${status.prUrl} --squash`);

  const human = /^##\s+approve\b/im.test(read("human-notes.md"));
  if (!(human || (config.autoMerge && reviewApproves()))) {
    block(
      config.autoMerge
        ? "merge needs a human approval, or VERDICT: PASS and ESCALATE: NO in the latest round's review.md"
        : "delivery is PR only: merge needs a human approval (## approve in human-notes.md, from /ai-factory:job approve)",
    );
  }
  if (run("git", ["fetch", "--quiet", "origin", base]).status !== 0)
    block(`could not fetch origin/${base}`);
  const problems = testIntegrity(job, [`origin/${base}...HEAD`]);
  if (status.testsCommit && locked.length && !humanAllowsTestChanges(job.dir)) {
    const touched = run("git", [
      "log",
      "--no-merges",
      "--format=%h",
      `${status.testsCommit}..HEAD`,
      "--",
      ...locked,
    ]).stdout.trim();
    if (touched)
      problems.push(
        `changes locked acceptance tests in ${touched.split("\n").join(", ")}`,
      );
  }
  if (problems.length)
    block(
      `the branch ${problems.join("; it ")}. A human must allow it (## allow-test-changes in human-notes.md) or it must be reworked`,
    );
  if (run("git", ["status", "--porcelain"]).stdout.trim())
    block("uncommitted changes in the worktree: commit or discard them");
  if (
    run("git", ["merge-base", "--is-ancestor", `origin/${base}`, "HEAD"])
      .status !== 0
  ) {
    block(
      `${branch} doesn't contain the latest ${base}: merge origin/${base} in, run the checks, push, wait for CI`,
    );
  }
  const remote = run("git", [
    "ls-remote",
    "origin",
    `refs/heads/${branch}`,
  ]).stdout.split(/\s/)[0];
  if (remote !== run("git", ["rev-parse", "HEAD"]).stdout.trim())
    block(`origin/${branch} is not the worktree's HEAD: push first`);

  if (config.ciRequired) {
    const r = run(
      "gh",
      ["pr", "checks", status.prUrl, "--json", "name,bucket"],
      job.root,
    );
    let checks = [];
    try {
      checks = JSON.parse(r.stdout || "[]");
    } catch {
      checks = [];
    }
    const green =
      checks.length > 0 &&
      checks.every((c) => ["pass", "skipping"].includes(c.bucket));
    if (!green)
      block(
        `CI is not green on ${status.prUrl}: ${checks.map((c) => `${c.name}=${c.bucket}`).join(", ") || "no checks reported"}`,
      );
  } else {
    for (const check of config.checks) {
      const r = spawnSync(check, {
        cwd: ws,
        shell: true,
        encoding: "utf8",
        timeout: 10 * 60_000,
      });
      if (r.status !== 0)
        block(
          `the repo has no CI, so the checks must pass before merging; \`${check}\` failed`,
        );
    }
  }
}

// Flags may be split (`rm -r -f`) or long (`--recursive --force`).
for (const [, args] of command.matchAll(/(?<![\w./-])rm\s+([^;&|]*)/g)) {
  const flags = args.split(/\s+/).filter((a) => a.startsWith("-"));
  const short = flags.filter((f) => !f.startsWith("--")).join("");
  const recursive = /[rR]/.test(short) || flags.includes("--recursive");
  const force = short.includes("f") || flags.includes("--force");
  if (recursive && force) block("rm -rf is not allowed");
}
if (/(^|[\s'"=/<])\.env(?!\.example)(\.[\w-]+)?(\s|$|['"])/.test(command))
  block(".env files may contain secrets and are off limits");

// The file tools' rule also holds for Bash: sed -i, redirects, cp, rm and the like.
for (const target of shellWrites(command, input.cwd ?? job.root)) {
  if (target === null)
    block(
      "this command writes files the hook can't identify: name each file in full, without command substitution, xargs or find -exec",
    );
  const problem = shellScopeProblem(job, agent, target);
  if (problem) block(`${problem}. Bash follows the same rule as Write and Edit`);
}

allow();
