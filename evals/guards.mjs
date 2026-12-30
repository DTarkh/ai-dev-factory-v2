// What the commit guard says about the commits a project already has. After changing a guard,
// a merged job it would refuse now is probably a false alarm.
//   node evals/guards.mjs <project folder>...
// Without a folder it takes those in evals/projects.json. Reads git and job folders only.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { jobsDir, loadConfig, readJson, testIntegrity } from "../hooks/lib.mjs";
import { readArgs } from "./scorecard.mjs";

const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

function gitIn(root) {
  return (...args) => {
    const r = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1e9 });
    return r.status === 0 ? r.stdout.trim() : null;
  };
}

// Pull request number → the job that opened it.
function jobsByPr(root) {
  const dir = jobsDir(root);
  const jobs = new Map();
  for (const id of existsSync(dir) ? readdirSync(dir) : []) {
    const pr = /\/pull\/(\d+)$/.exec(readJson(join(dir, id, "status.json"))?.prUrl ?? "")?.[1];
    if (pr) jobs.set(pr, id);
  }
  return jobs;
}

// One entry per commit: its job, if one made it, and what the guard has against it.
export function replay(root) {
  const git = gitIn(root);
  const config = loadConfig(root);
  const jobs = jobsByPr(root);
  const branch = [`origin/${config.baseBranch}`, "HEAD"].find((ref) =>
    git("rev-parse", "--verify", "--quiet", ref),
  );
  if (!branch) throw new Error(`${root} has no commits`);
  return git("log", "--no-merges", "--format=%h %s", branch)
    .split("\n")
    .map((line) => {
      const [, sha, title] = /^(\S+) (.*)$/.exec(line) ?? [null, line, ""];
      const job = jobs.get(/\(#(\d+)\)$/.exec(title)?.[1]) ?? null;
      const parent = git("rev-parse", "--verify", "--quiet", `${sha}^`) ?? EMPTY_TREE;
      const problems = testIntegrity(
        // A commit no job made has no spec, so nothing in it is allowed beforehand.
        { dir: join(jobsDir(root), job ?? "-"), workspace: root, config },
        [parent, sha],
      );
      return { sha, title, job, problems };
    });
}

export function report(root, commits) {
  const refused = commits.filter((c) => c.problems.length);
  const show = (list) =>
    list.length
      ? list.flatMap((c) => [`- ${c.sha} ${c.job ?? c.title}`, ...c.problems.map((p) => `    ${p.slice(0, 200)}`)])
      : ["- none"];
  return [
    `${root}: ${commits.length} commits, ${commits.filter((c) => c.job).length} from jobs`,
    "Refused, from a merged job (look at these):",
    ...show(refused.filter((c) => c.job)),
    "Refused, made without a job (the guard never saw them):",
    ...show(refused.filter((c) => !c.job)),
  ].join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  try {
    const { roots } = readArgs(process.argv.slice(2), "guards.mjs <project folder>...");
    for (const root of roots) console.log(`${report(root, replay(root))}\n`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
