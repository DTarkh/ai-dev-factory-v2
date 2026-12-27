---
name: intent
description: AI Factory intake. Shapes tasks with the user before any work. `next` proposes and drafts the next tasks; `<feature idea>` drafts one task; `refine <job-id>` sharpens a running job's JOB/task.md (invoked by the /ai-factory:job orchestrator). Asks product decisions; never writes code or starts jobs.
argument-hint: next | <feature idea> | refine <job-id>
---

Arguments: `$ARGUMENTS`

Output: task files and backlog lines, or `JOB/task.md` in refine mode. Never code, specs, branches or jobs.

Paths: `.ai-factory/` is in the project root, never in a job worktree. Give file tools absolute paths under the project root.

## Inputs

- `.ai-factory/config.json`, `.ai-factory/backlog.md`, `.ai-factory/tasks/*.md`
- Active jobs: `.ai-factory/data/jobs/*/status.json` with stage not `merged` or `stopped`
- The project code in the working directory. Read only: never commit, branch or push.
- Open issues, if `gh` works: `gh issue list --repo <config.repo> --limit 30`

## Mode: next

1. Read the inputs, the README and the main code paths.
2. Propose 3–6 candidate tasks, one line each: what, why, size S/M/L, overlap with queued or running work. Leave out anything queued or running.
3. AskUserQuestion with multiSelect: which to take, in what order, what to drop.
4. Draft each chosen task, one at a time.
5. `headless` is in `config.json` → place the tasks, see Placing.
6. End: list the task files written and the backlog order. Next step: `/clear`, then `/ai-factory:job <NNN>-<slug>` or `/ai-factory:job next`. Say why: the tasks are saved in files, and a job that starts in this conversation re-reads all of it on every step, which costs more.

## Mode: <feature idea>

Draft it. End as in `next` steps 5–6.

## Mode: refine <job-id>

1. JOB = `.ai-factory/data/jobs/<job-id>`. Read `JOB/task.md` and `JOB/status.json`. Read code from `status.workspace`.
2. Draft with `JOB/task.md` as the idea. Replace Draft step 6 with:
   - Write the task in task-file format to `JOB/task.md`. Keep its `Source:` line at the end.
   - Write the same content to `.ai-factory/tasks/<NNN>-<slug>.md`. Don't add a backlog line; the job holds the task.
   - Split: the first part goes to `JOB/task.md`. Each other part becomes a task file plus a backlog line.
3. The user stops the intake → write nothing.
4. Last line of your reply: `INTAKE: READY` or `INTAKE: STOPPED`.

## Draft

1. Size.
   - No decision worth asking → no rounds. Write the task directly and say so.
   - Too large for one job (one PR, at most two review rounds) → the first question is how to split.
2. Read the code the task touches. Look up anything the code answers; never ask it.
3. Map the decisions:
   - audience and goal
   - scope and out of scope
   - edge-case behaviour
   - data
   - how "done" is checked

   Product level only: files and design belong to the spec-writer. A decision is ready when everything it depends on is settled.

4. Ask in rounds. A round holds every ready decision, and none that depends on another open one. Use AskUserQuestion, in as many dialogs as needed. For each question:
   - one decision whose answers lead to different work
   - one plain sentence, with 2–4 real alternatives
   - the first option recommended, with its reason, its cost and evidence from the code in its preview

   A choice that doesn't change the work: decide it yourself and list it in the summary.
   Between rounds:
   - look up what the answers require
   - an answer that contradicts an earlier one or the code becomes the next round's first question

   Stop when no open decision would change the task. Never pad a round.

5. Summary, then wait for one yes. Include:
   - the goal in one sentence
   - each decision with its answer
   - your own choices
   - what is out of scope
   - the acceptance criteria
   - anything still open, and who decides it
6. On yes:
   - NNN = the highest number in `.ai-factory/tasks/` plus 1, three digits (001 if there are none). Slug: kebab-case title, at most 40 characters.
   - Write `.ai-factory/tasks/<NNN>-<slug>.md`:

     ```markdown
     # Task NNN: <title>

     ## Objective

     <one paragraph>

     ## Requirements

     1. ...

     ## Acceptance criteria

     1. <action> → <observable result>

     ## Restrictions

     - out of scope, limits, what must not change
     ```

   - Append `- [ ] <NNN>-<slug>` to `.ai-factory/backlog.md`, in the agreed order.
   - Never write an open question into a task file: get it answered, or the task waits.

## Placing

A task lives in one place only: the project or GitHub. In both, it would be built twice.

1. Ask once for all drafted tasks:
   - "Keep them in the project" (recommended): you start each with `/ai-factory:job`. Nothing more to do.
   - "Make them GitHub issues": each starts when you label it `ai-ready`.
2. GitHub → for each task: `gh issue create --repo <config.repo> --title "<title>" --body-file <the task file>`. No label. It worked → remove its line from `.ai-factory/backlog.md` and delete its task file. It failed → keep both and say so.

Never create an issue without this answer.

## Rules

- Commit only if the user asks: one line, `docs: add task <NNN>-<slug>`.
