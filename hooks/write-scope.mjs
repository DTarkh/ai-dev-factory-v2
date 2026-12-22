import { resolve } from "node:path";

import { activeJob, agentName, allow, block, readInput } from "./lib.mjs";
import { scopeProblem } from "./scope.mjs";

const input = readInput();
const job = activeJob(input);
if (!job) allow();

const target = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
if (!target) allow();

const problem = scopeProblem(
  job,
  agentName(input),
  resolve(input.cwd ?? job.root, target),
);
if (problem) block(problem);
allow();
