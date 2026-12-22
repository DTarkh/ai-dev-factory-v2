import assert from "node:assert/strict";
import { test } from "node:test";

import { timeline, trail } from "../dashboard/timeline.mjs";

const at = (s) => new Date(Date.UTC(2026, 0, 1, 10, 0, s)).toISOString();
const state = (s, from, to, note = null) => ({
  ts: at(s),
  kind: "state",
  agent: "orchestrator",
  detail: {
    from: from && { waiting: null, round: 0, ...from },
    to: { waiting: null, round: 0, ...to },
    note,
  },
});
const human = (s, name, text) => ({
  ts: at(s),
  kind: "human_decision",
  agent: "orchestrator",
  detail: { name, text },
});
const command = (s, agent, text, ok = true) => ({
  ts: at(s),
  kind: "command",
  agent,
  detail: { command: text, ok, ms: 1 },
});
const step = (agent, from, to, verdict, round = 0) => ({
  agent,
  round,
  verdict,
  costUsd: 0.5,
  startedAt: at(from),
  endedAt: to === null ? null : at(to),
});

// One job: a refused call, a failed gate, a review with changes, then the merge.
const job = {
  steps: [
    step("spec-writer", 1, 5, "READY"),
    step("builder", 9, 15, "DONE"),
    step("builder", 18, 22, "DONE", 1),
    step("reviewer", 26, 30, "CHANGES", 1),
  ],
  events: [
    state(0, null, { stage: "spec" }, "writing spec"),
    state(6, { stage: "spec" }, { stage: "spec", waiting: "spec-approval" }),
    human(7, "spec-approval", "Approve"),
    state(8, { stage: "spec", waiting: "spec-approval" }, { stage: "build" }),
    command(10, "builder", "npm test"),
    command(11, "builder", "npm run build", false),
    {
      ts: at(12),
      kind: "denial",
      agent: "builder",
      detail: { reason: "builder doesn't push", call: "git push" },
    },
    command(13, "builder", "npm test"),
    state(16, { stage: "build" }, { stage: "gate", round: 1 }),
    command(16, "orchestrator", "npm test"),
    state(17, { stage: "gate", round: 1 }, { stage: "build", round: 1 }),
    state(23, { stage: "build", round: 1 }, { stage: "gate", round: 1 }),
    state(25, { stage: "gate", round: 1 }, { stage: "review", round: 1 }),
    state(40, { stage: "ship", round: 1 }, { stage: "pr", waiting: "merge", round: 1 }),
    human(50, "approve", ""),
    state(60, { stage: "ship", round: 1 }, { stage: "merged", round: 1 }),
  ],
};

test("timeline keeps everything in the order it happened, with its tone", () => {
  assert.deepEqual(
    timeline(job).map((i) => [
      i.tone,
      i.title ?? `${i.agent}: ${i.commands.length} commands`,
    ]),
    [
      ["active", "Writing the spec"],
      ["good", "spec-writer finished: READY"],
      ["human", "Waiting for you: approve the spec"],
      ["decision", "You answered on the spec"],
      ["active", "Building"],
      ["none", "builder: 2 commands"],
      ["bad", "Refused: builder"],
      ["none", "builder: 1 commands"],
      ["good", "builder finished: DONE"],
      ["active", "Running the checks"],
      ["none", "orchestrator: 1 commands"],
      ["warn", "Checks failed, round 1"],
      ["active", "Building"],
      ["good", "builder finished: DONE"],
      ["active", "Running the checks"],
      ["good", "Checks passed, round 1"],
      ["active", "Reviewing"],
      ["warn", "reviewer finished: CHANGES"],
      ["human", "PR ready, waiting for you to merge"],
      ["decision", "You approved"],
      ["merged", "Merged"],
    ],
  );
});

test("timeline: a running agent, a blocked one, and approval by rule", () => {
  const items = timeline({
    steps: [step("builder", 1, 2, "BLOCKED"), step("fixer", 5, null, null)],
    events: [human(3, "spec-approval (auto)", "low")],
  });
  assert.deepEqual(
    items.map((i) => [i.tone, i.title]),
    [
      ["bad", "builder finished: BLOCKED"],
      ["none", "Spec approved by your rule"],
      ["active", "fixer is working"],
    ],
  );
});

test("timeline: checks passed even when the gate stage was never written", () => {
  const items = timeline({
    steps: [],
    events: [state(1, { stage: "build" }, { stage: "review", round: 1 })],
  });
  assert.deepEqual(
    items.map((i) => i.title),
    ["Checks passed, round 1", "Reviewing"],
  );
});

test("trail leaves out the stages", () => {
  const events = job.events.filter(({ kind }) => kind !== "command");
  assert.deepEqual(
    trail({ ...job, events }).map((i) => i.tone),
    ["good", "human", "decision", "bad", "good", "warn", "good", "good", "warn", "human", "decision", "merged"],
  );
});
