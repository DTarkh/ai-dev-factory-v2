// How well the factory's finished jobs went, from the audit log of one or more projects.
//   node evals/scorecard.mjs <project folder>... [--since <version>] [--json]
// Without a folder it takes those in evals/projects.json.
// --since compares the jobs before a version with those from it on, risk by risk.
// Reads a copy of each database and changes nothing.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { dbPath, readDb } from "../hooks/audit-db.mjs";
import { loadConfig } from "../hooks/lib.mjs";
import { readResult } from "./judge.mjs";

export const FEW = 5; // fewer jobs than this say little

const parse = (text) => {
  try {
    return JSON.parse(text) ?? {};
  } catch {
    return {};
  }
};
const sum = (list) => list.reduce((total, n) => total + n, 0);
export function median(list) {
  const sorted = list.filter((n) => n !== null).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}
export function compareVersions(a, b) {
  const [x, y] = [a, b].map((v) => (v ?? "0").split(".").map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

// Minutes in which the job didn't wait for a person.
function workingMinutes(states, endedAt) {
  let ms = 0;
  states.forEach((state, i) => {
    const { stage, waiting } = state.to ?? {};
    if (waiting || ["merged", "stopped"].includes(stage)) return;
    const end = states[i + 1]?.ts ?? endedAt;
    if (end) ms += Math.max(0, Date.parse(end) - Date.parse(state.ts));
  });
  return ms / 60000;
}

export function scoreJob(job, steps, events, reverts = []) {
  const of = (kind) =>
    events.filter((e) => e.kind === kind).map((e) => ({ ts: e.ts, ...parse(e.detail_json) }));
  const states = of("state");
  const moves = (from, to) =>
    states.filter((s) => s.from?.stage === from && s.to?.stage === to).length;
  const reworks = of("human_decision").filter((d) => d.name === "rework");
  const reviews = steps.filter((s) => s.agent === "reviewer" && s.verdict);
  const cost = (list) => sum(list.map((s) => s.cost_usd ?? 0));
  const result = {
    id: job.id,
    title: job.title,
    prUrl: job.pr_url,
    startedAt: job.started_at,
    version: job.plugin_version,
    prompts: job.prompts_hash,
    risk: job.risk ?? "none",
    outcome: ["merged", "stopped"].includes(job.stage) ? job.stage : "open",
    reworks: reworks.length,
    // The last review before the rework had passed: the reviewer missed what you wanted.
    overrides: reworks.filter(
      (r) => reviews.filter((s) => s.started_at < r.ts).at(-1)?.verdict === "PASS",
    ).length,
    failedChecks: moves("gate", "build"),
    reviewChanges: reviews.filter((s) => s.verdict === "CHANGES").length,
    ciFixes: steps.filter((s) => s.agent === "fixer").length,
    refusals: of("denial").length,
    reverted: reverts.some((r) => new RegExp(`#${prNumber(job.pr_url)}\\b`).test(r)),
    cost: cost(steps),
    orchestrator: cost(steps.filter((s) => s.agent === "orchestrator")),
    costIncomplete: steps.some((s) => s.cost_usd === null),
    minutes: workingMinutes(states, job.ended_at),
  };
  result.firstPass =
    result.outcome === "merged" &&
    !(result.reworks || result.failedChecks || result.reviewChanges || result.ciFixes || result.reverted);
  return result;
}

export const prNumber = (url) => /\/pull\/(\d+)$/.exec(url ?? "")?.[1] ?? "none";

// Revert commits on the base branch, as last fetched.
function revertsOf(root) {
  const base = loadConfig(root)?.baseBranch ?? "main";
  const r = spawnSync(
    "git",
    ["-C", root, "log", `origin/${base}`, "-i", "--grep=^revert", "--format=%B%x00"],
    { encoding: "utf8" },
  );
  return r.status === 0 ? r.stdout.split("\0").filter((m) => /^\s*revert/i.test(m)) : [];
}

// Runs fn on a copy of the project's audit log.
export function readLog(root, fn) {
  if (!existsSync(dbPath(root))) throw new Error(`no audit log in ${root}`);
  const copy = mkdtempSync(join(tmpdir(), "aif-evals-"));
  try {
    const target = dbPath(copy);
    mkdirSync(join(target, ".."), { recursive: true });
    for (const end of ["", "-wal"])
      if (existsSync(dbPath(root) + end)) copyFileSync(dbPath(root) + end, target + end);
    const result = readDb(copy, fn, null);
    if (!result) throw new Error(`can't read the audit log in ${root}`);
    return result;
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

export function loadJobs(root) {
  const reverts = revertsOf(root);
  return readLog(root, (db) =>
    db
      .prepare("select * from jobs order by started_at")
      .all()
      .map((job) => ({
        ...scoreJob(
          job,
          db.prepare("select * from steps where job_id = ? order by id").all(job.id),
          db.prepare("select * from events where job_id = ? order by id").all(job.id),
          reverts,
        ),
        judge: readResult(root, job.id),
      })),
  );
}

// Costs and time count merged jobs only: a stopped one ends anywhere.
export function summarize(jobs) {
  const ended = jobs.filter((j) => j.outcome !== "open");
  const merged = ended.filter((j) => j.outcome === "merged");
  const priced = merged.filter((j) => !j.costIncomplete);
  return {
    jobs: jobs.length,
    ended: ended.length,
    merged: merged.length,
    firstPass: merged.filter((j) => j.firstPass).length,
    ...Object.fromEntries(
      ["reworks", "overrides", "failedChecks", "reviewChanges", "ciFixes", "refusals"].map((key) => [
        key,
        sum(jobs.map((j) => j[key])),
      ]),
    ),
    reverted: merged.filter((j) => j.reverted).length,
    priced: priced.length,
    cost: median(priced.map((j) => j.cost)),
    orchestrator: median(priced.map((j) => j.orchestrator)),
    minutes: median(merged.map((j) => j.minutes)),
  };
}

export function groups(jobs, since) {
  const by = new Map();
  const add = (name, job) => by.set(name, [...(by.get(name) ?? []), job]);
  if (!since)
    for (const job of [...jobs].sort((a, b) => compareVersions(a.version, b.version)))
      add(job.version ?? "unknown", job);
  else {
    const side = (job) => (compareVersions(job.version, since) < 0 ? `before ${since}` : `${since} on`);
    const sides = [`before ${since}`, `${since} on`];
    for (const name of sides) by.set(name, jobs.filter((j) => side(j) === name));
    for (const risk of ["low", "medium", "high"])
      for (const name of sides) {
        const list = jobs.filter((j) => j.risk === risk && side(j) === name);
        if (list.length) by.set(`${risk}, ${name}`, list);
      }
  }
  by.set("all", jobs);
  return [...by].map(([name, list]) => ({ name, ...summarize(list) }));
}

export const troubles = (j) =>
  [
    [j.reworks, "rework"],
    [j.failedChecks, "failed checks"],
    [j.reviewChanges, "review changes"],
    [j.ciFixes, "CI fix"],
    [j.refusals, "refused by hooks"],
    [Number(j.reverted), "reverted"],
  ]
    .filter(([n]) => n)
    .map(([n, name]) => `${n} ${name}`);
export const usd = (n) => (n === null ? "-" : `$${n.toFixed(2)}`);
// "7/9 2? 1!": criteria met, how many reading can't settle, other problems above low.
const judged = (r) => {
  if (!r) return "-";
  const count = (verdict) => r.criteria.filter((c) => c.verdict === verdict).length;
  const problems = r.problems.filter((p) => p.severity !== "low").length;
  return [`${count("met")}/${r.criteria.length}`, count("can't tell") && `${count("can't tell")}?`, problems && `${problems}!`]
    .filter(Boolean)
    .join(" ");
};
export const min = (n) => (n === null ? "-" : n.toFixed(1));
function table(head, rows) {
  const width = head.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const line = (r) => r.map((c, i) => String(c).padEnd(width[i])).join("  ").trimEnd();
  return [line(head), line(width.map((w) => "-".repeat(w))), ...rows.map(line)].join("\n");
}

export function report(jobs, since) {
  const all = groups(jobs, since);
  const out = [
    "JOBS",
    table(
      ["job", "version", "risk", "outcome", "first pass", "what went wrong", "judge", "cost", "orch.", "min"],
      jobs.map((j) => [
        j.id.slice(0, 40),
        j.version ?? "-",
        j.risk,
        j.outcome,
        j.outcome === "merged" ? (j.firstPass ? "yes" : "no") : "-",
        troubles(j).join(", ") || "-",
        judged(j.judge),
        usd(j.cost) + (j.costIncomplete ? "+" : ""),
        usd(j.orchestrator),
        min(j.minutes),
      ]),
    ),
    "",
    "QUALITY",
    table(
      ["group", "jobs", "merged", "first pass", "reworks", "after review pass", "failed checks", "review changes", "CI fixes", "reverted"],
      all.map((g) => [
        g.name,
        g.jobs,
        `${g.merged} of ${g.ended}`,
        `${g.firstPass} of ${g.merged}`,
        g.reworks,
        g.overrides,
        g.failedChecks,
        g.reviewChanges,
        g.ciFixes,
        g.reverted,
      ]),
    ),
    "",
    "COST AND TIME, the middle merged job",
    table(
      ["group", "jobs counted", "whole job", "orchestrator", "minutes working"],
      all.map((g) => [g.name, g.priced, usd(g.cost), usd(g.orchestrator), min(g.minutes)]),
    ),
    "",
  ];
  if (jobs.some((j) => j.judge))
    out.push('Judge: criteria met, "?" can\'t be settled by reading code, "!" other problems. Details: evals/results/.');
  if (jobs.some((j) => j.costIncomplete))
    out.push('"+": an agent was cut off before its cost was recorded. Left out of the middle cost.');
  const few = all.filter((g) => g.merged < FEW).map((g) => g.name);
  if (few.length) out.push(`Fewer than ${FEW} merged jobs, so treat as a hint: ${few.join("; ")}.`);
  return out.join("\n");
}

// The projects in evals/projects.json, used when the command names none.
export function savedProjects() {
  const file = process.env.EVALS_PROJECTS ?? fileURLToPath(new URL("projects.json", import.meta.url));
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
}

// Project folders and --since from the command line.
export function readArgs(args, usage) {
  const at = args.indexOf("--since");
  const since = at < 0 ? null : args[at + 1];
  if (at >= 0 && !/^\d+\.\d+\.\d+$/.test(since ?? "")) throw new Error("--since needs a version like 0.9.0");
  const named = args.filter((a, i) => !a.startsWith("--") && (at < 0 || i !== at + 1));
  const roots = (named.length ? named : savedProjects()).map((a) => resolve(a));
  if (!roots.length) throw new Error(`usage: ${usage}`);
  return { roots, since };
}

function main(args) {
  const { roots, since } = readArgs(args, "scorecard.mjs <project folder>... [--since <version>] [--json]");
  const jobs = roots.flatMap(loadJobs);
  console.log(
    args.includes("--json")
      ? JSON.stringify({ groups: groups(jobs, since), jobs }, null, 2)
      : report(jobs, since),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
