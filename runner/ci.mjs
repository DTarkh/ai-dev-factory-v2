// node ci.mjs <owner/name> <commit> [minutes]. Waits for the commit's CI, then prints
// [{ name, bucket, link }] like `gh pr checks --json`, which fine-grained tokens can't use:
// they have no access to checks. This reads workflow runs and commit statuses instead.
import { spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const [repo, commit, minutes = "9"] = process.argv.slice(2);
const pollMs = Number(process.env.AI_FACTORY_CI_POLL_MS) || 20_000;

const gh = (args) => {
  const r = spawnSync("gh", args, { encoding: "utf8", timeout: 60_000 });
  if (r.status !== 0) throw new Error((r.stderr || r.error?.message || "").trim());
  return JSON.parse(r.stdout);
};
const RUN = {
  success: "pass",
  skipped: "skipping",
  neutral: "skipping",
  cancelled: "cancel",
};
const STATUS = { success: "pass", pending: "pending" };

function read() {
  const latest = new Map();
  for (const run of gh([
    "run",
    "list",
    "--repo",
    repo,
    "--commit",
    commit,
    "--limit",
    "100",
    "--json",
    "databaseId,workflowName,event,status,conclusion,createdAt,url",
  ]).sort((a, b) => a.createdAt.localeCompare(b.createdAt)))
    latest.set(`${run.workflowName} (${run.event})`, run);
  const runs = [...latest].map(([name, run]) => ({
    name,
    id: run.databaseId,
    bucket:
      run.status === "completed" ? (RUN[run.conclusion] ?? "fail") : "pending",
    link: run.url,
  }));
  const { statuses } = gh(["api", `repos/${repo}/commits/${commit}/status`]);
  return [
    ...runs,
    ...statuses.map((s) => ({
      name: s.context,
      bucket: STATUS[s.state] ?? "fail",
      link: s.target_url,
    })),
  ];
}

// The fixer needs the failed job, not just the run.
const failedJobs = (check) =>
  gh(["run", "view", String(check.id), "--repo", repo, "--json", "jobs"])
    .jobs.filter((job) => !["success", "skipped", "neutral"].includes(job.conclusion))
    .map((job) => ({
      name: `${check.name} / ${job.name}`,
      bucket: check.bucket,
      link: job.url,
    }));

try {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? "") || !/^[0-9a-f]{40}$/.test(commit ?? ""))
    throw new Error("usage: node ci.mjs <owner/name> <full commit sha> [minutes]");
  const end = Date.now() + Number(minutes) * 60_000;
  let checks = read();
  let finished = "";
  for (let look = 1; Date.now() + pollMs <= end; look++) {
    // Runs appear a little after the push and not all at once, and a commit status can be
    // green before the first run exists. So: the same finished checks twice in a row, and
    // six looks before believing that there are no runs.
    const names = checks.every((c) => c.bucket !== "pending")
      ? checks.map((c) => c.name).join("\n")
      : "";
    const hasRuns = checks.some((c) => c.id);
    if (hasRuns ? names && names === finished : names === finished && look > 6) break;
    finished = names;
    await sleep(pollMs);
    checks = read();
  }
  const out = checks.flatMap((check) => {
    const jobs =
      check.id && ["fail", "cancel"].includes(check.bucket) ? failedJobs(check) : [];
    return jobs.length
      ? jobs
      : [{ name: check.name, bucket: check.bucket, link: check.link }];
  });
  console.log(JSON.stringify(out, null, 2));
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
