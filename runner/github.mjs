// Everything the runner reads from and writes to GitHub, through the gh CLI.
import { spawnSync } from "node:child_process";

export const LABELS = {
  explore: "ai-explore",
  ready: "ai-ready",
  progress: "ai-in-progress",
  human: "needs-human",
};

// First line of every comment the factory posts. On a host they come from the user's own
// account, so the author can't tell them apart from a reply.
export const MARKER = "<!-- ai-factory -->";
export const isOwn = (comment) => comment.body.trimStart().startsWith(MARKER);

const ISSUE = `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){issue(number:$n){
  number title body url state author{login} lastEditedAt editor{login}
  labels(first:50){nodes{name}}
  timelineItems(last:100,itemTypes:[LABELED_EVENT,RENAMED_TITLE_EVENT]){nodes{__typename
    ... on LabeledEvent{createdAt label{name}}
    ... on RenamedTitleEvent{createdAt actor{login}}}}
  comments(last:100){nodes{body createdAt author{login}}}}}}`;
const PR = `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){
  state mergedAt comments(last:100){nodes{body createdAt author{login}}}}}}`;

export function github(repo, cwd) {
  const [owner, name] = repo.split("/");

  function gh(args, input) {
    const r = spawnSync("gh", args, {
      cwd,
      input: input ?? "",
      encoding: "utf8",
      timeout: 60_000,
      maxBuffer: 20 * 1024 * 1024,
    });
    if (r.status === 0) return r.stdout;
    throw new Error(
      `gh ${args.slice(0, 2).join(" ")}: ${(r.stderr || r.error?.message || "failed").trim()}`,
    );
  }

  const query = (text, n) =>
    JSON.parse(
      gh([
        "api",
        "graphql",
        "-f",
        `query=${text}`,
        "-f",
        `owner=${owner}`,
        "-f",
        `name=${name}`,
        "-F",
        `n=${n}`,
      ]),
    ).data.repository;

  // Accounts with write access. Anyone else can't start or steer a run.
  const known = new Map();
  function canWrite(login) {
    if (!login) return false;
    if (!known.has(login)) {
      let permission = "none";
      try {
        permission = gh([
          "api",
          `repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`,
          "--jq",
          ".permission",
        ]).trim();
      } catch (error) {
        // 404: not a user, such as an app. Any other error must not look like "no access".
        if (!/HTTP 404/.test(error.message)) throw error;
      }
      known.set(login, ["admin", "write"].includes(permission));
    }
    return known.get(login);
  }
  const trusted = (comments) =>
    comments.filter((c) => canWrite(c.author?.login));

  return {
    // Open issues with a label, oldest first.
    withLabel: (label) =>
      JSON.parse(
        gh([
          "issue",
          "list",
          "--repo",
          repo,
          "--label",
          label,
          "--state",
          "open",
          "--limit",
          "100",
          "--json",
          "number",
        ]),
      )
        .map((issue) => issue.number)
        .sort((a, b) => a - b),

    issue(n) {
      const { issue } = query(ISSUE, n);
      if (!issue) throw new Error(`issue #${n} not found`);
      return {
        ...issue,
        labels: issue.labels.nodes.map((l) => l.name),
        events: issue.timelineItems.nodes,
        comments: trusted(issue.comments.nodes),
      };
    },

    pr(url) {
      const { pullRequest } = query(PR, Number(/\/pull\/(\d+)/.exec(url)[1]));
      return {
        state: pullRequest.state,
        mergedAt: pullRequest.mergedAt,
        comments: trusted(pullRequest.comments.nodes),
      };
    },

    // Whether someone without write access changed the issue after it got the label.
    changedByStranger(issue, label) {
      const labelled = issue.events
        .filter((e) => e.label?.name === label)
        .at(-1)?.createdAt;
      if (!labelled) return true;
      return (
        (issue.lastEditedAt >= labelled && !canWrite(issue.editor?.login)) ||
        issue.events.some(
          (e) =>
            e.__typename === "RenamedTitleEvent" &&
            e.createdAt >= labelled &&
            !canWrite(e.actor?.login),
        )
      );
    },

    // Leaves the issue with exactly these of the factory's labels.
    setLabels(n, current, wanted) {
      const add = wanted.filter((l) => !current.includes(l));
      const remove = Object.values(LABELS).filter(
        (l) => current.includes(l) && !wanted.includes(l),
      );
      if (!add.length && !remove.length) return;
      gh([
        "issue",
        "edit",
        String(n),
        "--repo",
        repo,
        ...(add.length ? ["--add-label", add.join(",")] : []),
        ...(remove.length ? ["--remove-label", remove.join(",")] : []),
      ]);
    },

    comment: (n, body) =>
      gh(
        ["issue", "comment", String(n), "--repo", repo, "--body-file", "-"],
        `${MARKER}\n${body.trim()}\n`,
      ),

    close: (n) => gh(["issue", "close", String(n), "--repo", repo]),
  };
}
