// Turns a job's recorded steps and events into one list, in the order things happened.
// tone: good (done), warn (needs another try), bad (refused or blocked), human (your turn),
// decision (what you decided), active (in progress), merged, stopped, none.

const GOOD = ["READY", "DONE", "PASS"];
const WARN = ["CHANGES", "QUESTIONS"];

const STAGES = {
  intake: "Checking the task",
  spec: "Writing the spec",
  tests: "Writing the acceptance tests",
  build: "Building",
  gate: "Running the checks",
  review: "Reviewing",
  ship: "Shipping",
};
// Notes that only repeat the stage.
const ROUTINE =
  /^(shaping the task|writing (spec|acceptance tests)|building|(gate|review) round \d+)$/;
const WAITING = {
  "spec-approval": "Waiting for you: approve the spec",
  escalation: "Waiting for you: decide how to go on",
  intake: "Waiting for you: open questions about the task",
  "run-stopped": "The run stopped: reply /resume or /stop on the issue",
  merge: "PR ready, waiting for you to merge",
};
const DECISIONS = {
  "spec-approval": "You answered on the spec",
  "spec-approval (auto)": "Spec approved by your rule",
  approve: "You approved",
  rework: "You asked for a rework",
  escalation: "You decided",
  "allow-test-changes": "You allowed test changes",
};

const agentItem = (step) => {
  const { agent, round, verdict, costUsd, startedAt, endedAt } = step;
  const tone = !endedAt
    ? "active"
    : GOOD.includes(verdict)
      ? "good"
      : WARN.includes(verdict)
        ? "warn"
        : verdict
          ? "bad"
          : "none";
  return {
    ts: endedAt ?? startedAt,
    kind: "agent",
    tone,
    title: endedAt
      ? `${agent} finished${verdict ? `: ${verdict}` : ""}`
      : `${agent} is working`,
    startedAt,
    endedAt,
    round,
    costUsd,
  };
};

function stateItems({ ts, detail: { from, to, note } }) {
  const items = [];
  const add = (kind, tone, title, text = null) =>
    items.push({ ts, kind, tone, title, text });
  // A job reaches the review or the PR only after its checks passed. The orchestrator
  // sometimes goes there from "build", without writing the "gate" stage in between.
  const passed =
    ["build", "gate"].includes(from?.stage) && ["review", "ship"].includes(to.stage);
  if (passed) add("checks", "good", `Checks passed, round ${to.round}`);
  else if (from?.stage === "gate" && to.stage !== "gate")
    add("checks", "warn", `Checks failed, round ${from.round}`);
  if (to.waiting)
    add(
      "waiting",
      "human",
      WAITING[to.waiting] ?? to.waiting,
      to.waiting === "spec-approval" ? null : note?.replace(/^PR ready: /, ""),
    );
  else if (to.stage === "merged") add("end", "merged", "Merged", note);
  else if (to.stage === "stopped") add("end", "stopped", "Stopped", note);
  else if (from?.stage !== to.stage || from.round !== to.round)
    add("stage", "active", STAGES[to.stage] ?? to.stage, ROUTINE.test(note) ? null : note);
  return items;
}

const eventItems = (event) => {
  const { ts, kind, agent, detail } = event;
  if (kind === "state") return stateItems(event);
  if (kind === "denial")
    return [
      {
        ts,
        kind: "refused",
        tone: "bad",
        title: `Refused: ${agent ?? "orchestrator"}`,
        text: detail.reason,
        code: detail.call,
      },
    ];
  if (kind === "human_decision")
    return [
      {
        ts,
        kind: "human",
        tone: detail.name.endsWith("(auto)") ? "none" : "decision",
        title: DECISIONS[detail.name] ?? `You: ${detail.name}`,
        text: detail.text,
      },
    ];
  return [{ ts, kind: "command", agent: agent ?? "orchestrator", ...detail }];
};

export function timeline({ steps, events }) {
  // sort() is stable, so at the same millisecond events keep their recorded order, and an
  // agent's end comes after the state change the same hook recorded first.
  const items = [...events.flatMap(eventItems), ...steps.map(agentItem)].sort(
    (a, b) => Date.parse(a.ts) - Date.parse(b.ts),
  );
  // Commands in a row by the same agent become one entry.
  const list = [];
  for (const item of items) {
    if (item.kind !== "command") {
      list.push(item);
      continue;
    }
    const { ts, agent, command, ok, error } = item;
    let group = list.at(-1);
    if (group?.kind !== "commands" || group.agent !== agent) {
      group = { ts, kind: "commands", tone: "none", agent, commands: [] };
      list.push(group);
    }
    group.commands.push({ ts, command, ok, error });
  }
  return list;
}

// The short form on a card: finished work, decisions and refusals, without the stages.
export const trail = (history) =>
  timeline(history)
    .filter(({ kind }) => kind !== "stage")
    .map(({ tone, kind, title }) => ({ tone, kind, title }));
