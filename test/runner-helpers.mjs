// The fake GitHub and Claude that the runner's tests share.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { readDb } from "../hooks/audit-db.mjs";
import { FAKE_BIN, PLUGIN, tmpDir } from "./helpers.mjs";

export const PR = "https://github.com/o/r/pull/7";
export const at = (s) => new Date(Date.now() + s * 1000).toISOString();
export const labelled = (name, s = -60) => ({
  __typename: "LabeledEvent",
  createdAt: at(s),
  label: { name },
});
export const issue = (label, extra = {}) => ({
  title: "Add a footer",
  body: "Show the year.",
  state: "OPEN",
  author: { login: "owner" },
  lastEditedAt: null,
  editor: null,
  labels: label ? [label] : [],
  events: label ? [labelled(label)] : [],
  comments: [],
  ...extra,
});

// A project whose config reads tasks from GitHub, with a fake GitHub and a fake Claude.
export function setup(issues, headless = {}) {
  const root = tmpDir();
  mkdirSync(join(root, ".ai-factory"));
  writeFileSync(
    join(root, ".ai-factory", "config.json"),
    JSON.stringify({ repo: "o/r", headless }),
  );
  const stateFile = join(root, "gh.json");
  const log = join(root, "claude.log");
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const change = (fn) => {
    const s = state();
    fn(s);
    writeFileSync(stateFile, JSON.stringify(s));
  };
  writeFileSync(
    stateFile,
    JSON.stringify({ issues, prs: {}, writers: ["owner"] }),
  );
  return {
    root,
    state,
    change,
    once: (play = {}, args = ["--on-host"], env = {}) =>
      spawnSync("node", [join(PLUGIN, "runner", "run.mjs"), "once", ...args], {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          AI_FACTORY_CONTAINER: "",
          PATH: `${FAKE_BIN}:${process.env.PATH}`,
          GH_STATE: stateFile,
          CLAUDE_LOG: log,
          CLAUDE_PLAY: JSON.stringify(play),
          ...env,
        },
      }),
    prompts: () =>
      existsSync(log)
        ? readFileSync(log, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line).args[1])
        : [],
    calls: () =>
      readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    runs: () => readDb(root, (db) => db.prepare("select * from runs").all(), []),
    says: (n) => state().issues[n].comments.at(-1)?.body ?? "",
    reply: (n, body, login = "owner", s = 5) =>
      change((st) =>
        st.issues[n].comments.push({ body, createdAt: at(s), author: { login } }),
      ),
    job: (id, file) =>
      readFileSync(join(root, ".ai-factory/data/jobs", id, file), "utf8"),
  };
}
export const task = { source: "github", id: "3", title: "Add a footer" };
export const asks = (waiting, text = "Which year?") => ({
  status: { id: "footer-1a2b", task, stage: "needs-human", waiting },
  files: { "jobs/footer-1a2b/question.md": text },
});
