// Issues whose job has an open pull request. Apart from runner.test.mjs, so both run at once.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { readDb, withDb } from "../hooks/audit-db.mjs";
import { tmpDir } from "./helpers.mjs";
import { at, issue, PR, setup, task } from "./runner-helpers.mjs";

test("an open PR: only commands count; a merge closes the issue", () => {
  const p = setup({ 3: issue("ai-ready") });
  const open = { id: "footer-1a2b", task, stage: "pr", waiting: "merge", prUrl: PR };
  p.once({ status: open });
  const onPr = (body) =>
    p.change((s) => {
      s.prs[7] = {
        state: "OPEN",
        comments: [{ body, createdAt: at(9), author: { login: "owner" } }],
      };
    });
  onPr("Looks nice");
  p.once();
  assert.equal(p.prompts().length, 1);
  onPr("/rework softer colour");
  p.once({ status: open });
  assert.match(p.job("footer-1a2b", "reply.md"), /^REPLY: rework\n[\s\S]*softer colour/);
  assert.equal(p.prompts().length, 2);

  p.change((s) => (s.prs[7].state = "MERGED"));
  p.once();
  const closed = p.state().issues[3];
  assert.deepEqual([closed.state, closed.labels], ["CLOSED", []]);
  assert.equal(p.prompts().length, 2);
});

// A job with an open PR, a real repo with its branch and worktrees, and a history row.
function withPr() {
  const p = setup({ 3: issue("ai-ready") });
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: p.root, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const branch = "factory/footer-1a2b";
  const workspace = join(tmpDir(), "footer-1a2b");
  const origin = tmpDir();
  git("init", "-q", "--bare", origin);
  git("init", "-q", "-b", "main");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x");
  git("remote", "add", "origin", origin);
  git("worktree", "add", "-q", "-b", branch, workspace);
  git("worktree", "add", "-q", "--detach", `${workspace}-base`);
  git("push", "-q", "origin", "main", branch);
  p.change((s) => (s.prs[7] = { state: "OPEN", comments: [] }));
  p.once({
    status: {
      id: "footer-1a2b", task, stage: "pr", waiting: "merge", prUrl: PR, branch, workspace,
    },
  });
  withDb(p.root, (db) =>
    db
      .prepare("insert into jobs (id, stage, waiting, started_at) values (?, 'pr', 'merge', ?)")
      .run("footer-1a2b", at(0)),
  );
  const status = () => JSON.parse(p.job("footer-1a2b", "status.json"));
  const row = () => readDb(p.root, (db) => db.prepare("select * from jobs").get());
  return {
    ...p,
    status,
    row,
    // Every way a job can end leaves all of these in agreement.
    ended(stage, issueState) {
      assert.deepEqual([status().stage, status().waiting], [stage, null]);
      assert.deepEqual([row().stage, row().waiting], [stage, null]);
      assert.ok(row().ended_at, "the history has an end");
      const { state, labels } = p.state().issues[3];
      assert.deepEqual([state, labels], [issueState, []]);
      assert.deepEqual(this.left(), ["", "", false, false], "branches and worktrees");
    },
    events: () =>
      readDb(p.root, (db) => db.prepare("select * from events where kind = 'state'").all()),
    left: () => [
      git("branch", "--list", "factory/*").trim(),
      git("ls-remote", "--heads", "origin", "factory/*").trim(),
      existsSync(workspace),
      existsSync(`${workspace}-base`),
    ],
  };
}

test("merged on GitHub: the job, its history, branch and worktrees are finished", () => {
  const p = withPr();
  p.once();
  assert.equal(p.status().stage, "pr", "an open PR changes nothing");
  assert.equal(p.left()[2], true);

  const mergedAt = "2026-12-25T04:38:16Z";
  p.change((s) => Object.assign(s.prs[7], { state: "MERGED", mergedAt }));
  // GitHub fails: nothing is half done, and the next pass finishes it.
  p.change((s) => (s.down = true));
  assert.equal(p.once().status, 1);
  assert.equal(p.status().stage, "pr");
  p.change((s) => (s.down = false));
  p.once();
  p.ended("merged", "CLOSED");
  assert.equal(p.status().note, "merged on GitHub");
  assert.deepEqual([p.status().mergedAt, p.row().merged_at], [mergedAt, mergedAt]);
  p.once();
  assert.equal(p.events().length, 1);
  assert.equal(p.prompts().length, 1, "Claude isn't started for it");
});

test("merged while the issue is already closed: the job still finishes", () => {
  const p = withPr();
  p.change((s) => {
    s.prs[7].state = "MERGED";
    Object.assign(s.issues[3], { state: "CLOSED", labels: [] });
  });
  p.once();
  p.ended("merged", "CLOSED");
});

test("merged from a terminal: the issue closes, but not after it was reopened", () => {
  const p = withPr();
  p.change((s) => (s.prs[7].state = "MERGED"));
  const file = join(p.root, ".ai-factory/data/jobs/footer-1a2b/status.json");
  writeFileSync(file, JSON.stringify({ ...p.status(), stage: "merged", waiting: null }));
  p.once();
  const { state, labels } = p.state().issues[3];
  assert.deepEqual([state, labels], ["CLOSED", []]);

  // Reopened, and the factory asked about something else since.
  p.change((s) => Object.assign(s.issues[3], { state: "OPEN", labels: ["needs-human"] }));
  p.reply(3, "<!-- ai-factory -->\nThe factory couldn't start a job.");
  p.once();
  assert.deepEqual(
    [p.state().issues[3].state, p.state().issues[3].labels],
    ["OPEN", ["needs-human"]],
  );
});

test("closed without merging: the job stops and the issue says so, once", () => {
  const p = withPr();
  p.change((s) => (s.prs[7].state = "CLOSED"));
  p.once();
  p.once();
  p.ended("stopped", "OPEN");
  const { comments } = p.state().issues[3];
  assert.equal(comments.filter((c) => /closed without merging/.test(c.body)).length, 1);
});

test("/stop: the job ends completely, even when the run cleaned up nothing", () => {
  const p = withPr();
  p.reply(3, "/stop");
  p.once({ status: { id: "footer-1a2b", stage: "stopped", note: "not needed" } });
  assert.equal(p.prompts().at(-1), "/ai-factory:job headless reply footer-1a2b");
  p.ended("stopped", "OPEN");
  assert.match(p.says(3), /Job stopped: not needed/);
  p.once();
  assert.equal(p.events().length, 1);
});
