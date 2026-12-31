# AI Factory

A Claude Code plugin that turns tasks into reviewed pull requests. It checks each task
with you before any work starts. Then a spec writer and a builder work on it in its own git
worktree, with a reviewer and a test writer added when the risk calls for them. Your checks
and CI are the gates, and you approve the merge.

## Quick start

You need [Claude Code](https://claude.com/claude-code), Node 22.13 or later, git, and the
[GitHub CLI](https://cli.github.com) logged in (`gh auth login`). Your repo needs an
`origin` remote on GitHub.

1. In Claude Code, inside your repo, add the marketplace, then install the plugin. Run
   each command on its own:
   ```text
   /plugin marketplace add DTarkh/ai-dev-factory-v2
   ```
   ```text
   /plugin install ai-factory@ai-factory
   ```
2. Set it up. It learns your repo, asks a few questions, including which
   [coding standards](#coding-standards) to follow, writes its config and checks that
   everything works:
   ```text
   /ai-factory:setup
   ```
3. Shape your first tasks:
   ```text
   /ai-factory:intent next
   ```
4. Commit the files setup created. Open a new Claude Code session in the repo, then run:
   ```text
   /ai-factory:job next
   ```

You get a pull request. Merge it on GitHub, or run `/ai-factory:job approve <job-id>`.

There are two separate ways to start a job:

| | In your terminal | From GitHub Issues |
| --- | --- | --- |
| Task | a task in the project, or text you type | an issue |
| Start | `/ai-factory:job next` or `/ai-factory:job <task>` | label the issue `ai-ready` |
| Questions | in the session | in comments on the issue |
| Needs | an open Claude Code session | an open Claude Code session, or a [container](container/README.md) |

### Jobs from GitHub Issues

1. In `/ai-factory:setup`, answer "Yes, while Claude Code is open" to the question about
   GitHub issues. Commit and push the files it changes.
2. Open Claude Code in the repo. It says "watching GitHub issues". You can use the session
   for anything else.
3. Label an issue `ai-ready`. Within a minute or so it becomes `ai-in-progress`, and
   `needs-human` when it is your turn.
   Not sure about an issue? Label it `ai-explore`: the factory checks it against the code and
   posts what it found, without building anything.
4. Answer its questions in comments on the issue, and merge the pull request on GitHub.
   The issue then closes and the branch is removed.

Watching stops when you close the last session in the repo. A run that is under way still
finishes, and labels and replies are picked up the next time you open one. Your answer counts
for your computer only, so teammates decide for themselves. It uses your Claude and GitHub
logins, within the limits per day and per run you set. All labels and replies:
[container/README.md](container/README.md#labels).

To run without your computer, or for issues other people wrote, use the
[container](container/README.md).

Jobs start from the base branch on GitHub, not your local copy. Push your commits before
starting a job, and run `git pull` after a merge. A job checks this and asks before it
starts if you have unpushed or uncommitted work.

## What it adds to your repo

The plugin's code (skills, agents, hooks, dashboard) installs once per machine, into
Claude Code's plugin folder (`~/.claude/plugins/`). None of it is copied into your repo.
Setup adds only configuration and job data:

| Path                                           | Committed | Contents                                       |
| ---------------------------------------------- | --------- | ---------------------------------------------- |
| `.ai-factory/config.json`                      | yes       | checks, base branch, delivery and review rules |
| `.ai-factory/standards.md`                     | yes       | the rules your code follows, if you choose any |
| `.ai-factory/backlog.md`, `.ai-factory/tasks/` | yes       | the task queue and shaped tasks                |
| `.ai-factory/data/`                            | no        | each job's state, every agent's output, the audit log |
| `.claude/settings.json`                        | yes       | shared permission rules for the factory        |
| `.claude/settings.local.json`                  | no        | your worktree folder and its permissions       |
| `.gitignore`                                   | yes       | one line: `.ai-factory/data/`                  |
| `CLAUDE.md`                                    | yes       | a short AI Factory block                       |

Code changes never happen in your checkout. Each job gets its own git worktree in
`~/.ai-factory/worktrees/<owner>-<repo>/<job-id>/`, on branch `factory/<job-id>`. The
worktree and branch are removed when the job is merged (also when you merge the PR on
GitHub) or stopped. `/ai-factory:job clean` removes any that are left over. Job records in
`.ai-factory/data/` stay, for the dashboard.

## Coding standards

Setup looks at how your code is written and asks three things: which architecture the code
follows, what should make mistakes harder, and how strictly the rules hold. You can skip it.

1. Your answers become `.ai-factory/standards.md`, a short file you can edit. The agents
   follow it in every job, and the reviewer checks each rule.
2. For each tool that is missing, setup puts a task at the top of your backlog. Run it with
   `/ai-factory:job next`, merge its pull request and run `git pull`. From then on, code that
   breaks the rule fails your checks.

What setup suggests depends on your stack. For a React and TypeScript app:

| To prevent | Tool |
| --- | --- |
| Missing values, `any`, forgotten promises | strict TypeScript and typescript-eslint |
| Effects and state used wrongly | the React Hooks lint rules |
| Bad data from APIs, forms and storage | Zod |
| Tangled imports | Feature-Sliced Design, checked by Steiger and your linter |
| Errors nobody handles | Effect, if your team wants that style |

How strictly the rules hold:

- **Block new violations only** (default): old code stays as it is and doesn't block jobs.
- **Block all**: the rules hold for the whole codebase. The first tasks fix the old code, and
  later jobs bring every file they change in line.
- **Guide only**: the reviewer points out what breaks a rule, but nothing is blocked.

Low-risk jobs get no reviewer, so there only the tools check the rules.

## Joining a repo that already uses it

The committed files are shared, but `.claude/settings.local.json` is per person. Each
teammate:

1. Installs the plugin (Quick start, step 1).
2. Runs `/ai-factory:setup`. It uses the committed config as its defaults, so you
   confirm instead of answering again, and it adds your own `.claude/settings.local.json`.
3. Opens a new Claude Code session in the repo and runs `/ai-factory:job next`.

## Updating

Claude Code doesn't update plugins from this marketplace on its own. Either:

- turn on auto-update once: `/plugin` → **Marketplaces** → `ai-factory` → enable
  auto-update. New versions then install within a few minutes of starting a session.
- or update by hand, then run `/reload-plugins` (or open a new session):
  ```text
  /plugin marketplace update ai-factory
  ```

After an update, rerun `/ai-factory:setup` to see new options. Your current answers are
the defaults, so you only answer what's new.

## Commands

| Command                                  | What it does                                         |
| ---------------------------------------- | ---------------------------------------------------- |
| `/ai-factory:setup`                      | Set up the plugin for this repo, or change the setup |
| `/ai-factory:intent next`                | Propose the next tasks and shape the ones you pick   |
| `/ai-factory:intent <idea>`              | Shape one task                                       |
| `/ai-factory:job next`                   | Start a job from the next task in the backlog        |
| `/ai-factory:job <task>`                 | Start a job from a task id or a line of text         |
| `/ai-factory:job approve <job-id>`       | Approve what a job waits for: spec, escalation, merge |
| `/ai-factory:job rework <job-id> <note>` | Send a job back to the builder with your note        |
| `/ai-factory:job resume <job-id>`        | Continue a job in this session                       |
| `/ai-factory:job fix-ci <job-id>`        | Fix red CI on a job's PR                             |
| `/ai-factory:job stop <job-id>`          | Stop a job: close its PR, remove its worktree and branch |
| `/ai-factory:job clean`                  | Remove leftover worktrees and branches; list jobs that look abandoned |
| `/ai-factory:job status`                 | Table of all jobs                                    |
| `/ai-factory:job board`                  | Open the dashboard                                   |

One job runs per Claude Code session. Open more sessions to run jobs in parallel.

Run `/clear` before you start a job in a session you already used, for example after
`/ai-factory:intent`. The job re-reads the whole conversation on every step, so a long one
makes it cost more. Your tasks are saved in files, so nothing is lost.

## Why a factory, not one agent

Giving a task to one agent is fast, but it puts every role in one place. The same agent
decides what "done" means, writes the code, writes the tests that check the code, reviews
its own work and says it's finished. Adding more agents doesn't fix that on its own: the
same model reviewing its own output tends to miss the same things. The factory's
advantage is structure, and the parts that matter are enforced by code, not by prompts.

| Risk                               | One agent                                    | AI Factory                                                                                                                   |
| ---------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Builds the wrong thing             | Guesses at open product questions            | Open decisions are settled with you before any code; you approve the spec                                                    |
| Grades its own homework            | Writes the code and the tests that check it  | From medium risk, a separate reviewer checks code and tests. At high risk, a test writer also writes the acceptance tests first; they must fail before the build, and hooks lock them from the builder |
| Weakens tests to get green         | Can skip, delete or loosen tests and config  | Hooks refuse commits that delete tests, add `skip`/`only`, add suppressions or touch check config the spec doesn't name       |
| "Tests pass" is a claim            | Reports its own results                      | The orchestrator runs your checks as the gate; CI must be green before the merge                                             |
| Anchored review                    | Reviews what it remembers writing            | From medium risk, a fresh reviewer each round judges spec and diff first, then reads the builder's account                                     |
| One actor holds every permission   | Can write, approve, push and merge           | Separation of duties: each agent writes only its own file; only the orchestrator pushes; a code-enforced merge gate         |
| Prompt injection from issues or CI logs | Can steer an agent that has full access | A hijacked agent still can't push, merge, force-push, read `.env` or write outside its scope                               |
| Loops or gives up quietly          | No limits                                    | Limits on every retry loop, then it escalates to you with a specific question                                                |
| "Trust me"                         | A chat transcript                            | Every handoff is a file in the job folder and every round is posted on the PR. An audit log records every command, refusal and decision |

It costs more tokens per task than one agent, so the steps follow the risk: a small change
gets a spec, a build and your checks, and only risky work gets every step.

## Capabilities

- **Works in any repo.** Setup recognises Node, Python, Go, Rust and Makefile projects:
  their checks, formatters and dev server. For anything else, you type the commands.
- **Clear tasks first.** Every job checks its task. When it's unclear, the factory asks
  you the open product decisions in short rounds before any code is written.
- **Spec before code.** Each task becomes a spec with acceptance criteria, risk and
  surfaces. You approve it, or it passes by your rule.
- **Steps by risk.** The spec rates each task. Low risk: build, checks, PR. Medium: a
  reviewer too. High risk or security: acceptance tests before the build as well, and a
  stronger reviewer. A low-risk change that touches the UI or goes past its spec gets a review anyway.
- **Tests before code, for high risk.** A test writer turns the criteria into tests and proves they fail.
  The builder makes them pass but can't change them; it can dispute a wrong test, and the
  test writer answers.
- **One reviewer for everything.** Correctness and tests, scope, security, UX and
  accessibility, and visual design. If you turn the browser on, it compares each changed
  screen with the one before the change. It sends you what only a person should decide,
  such as auth changes, new dependencies and data migrations.
- **Your coding standards.** Code follows the architecture and rules you choose in setup.
  Tools check what they can, and the reviewer checks the rest. [How it works](#coding-standards).
- **Gates.** Your checks must pass before review, and again when the base branch has moved. CI must be green,
  and the branch must contain the latest base branch, before a merge.
- **CI fixes.** When CI fails on the PR, a fixer agent finds and fixes the cause.
- **GitHub Issues, unattended.** Label an issue `ai-ready` and it gets built while Claude Code is open, or in a container. A run
  never waits: it asks on the issue and ends, and your reply starts the next one. It has
  limits per day and per run, and it never merges.
  [How to start it](#jobs-from-github-issues).
- **Parallel jobs.** Each job has its own worktree, branch and ports.
- **Guardrails.** Each agent writes only its own file, with the file tools or from Bash. Agents can't push, force-push,
  merge, or read `.env` files. Commits that delete or skip tests, add suppressions, or change
  check config, the scripts your checks run or your standards are refused unless the spec or
  you allow it.
- **Dashboard.** Jobs move across stages live, with each review round and every file
  an agent wrote. Each job has a timeline in the order things happened: green for finished
  work, orange for another try, red for a refused call, pink when it waits for you, yellow
  for your decisions. Each project gets its own port, from 4173 up. The board stops by itself
  15 minutes after its last tab closes.
- **Audit log.** Hooks record every job in SQLite, `.ai-factory/data/factory.db`: each
  agent's run with its tokens and estimated cost, each command, each refused call with the
  reason, each stage change and each of your decisions. The dashboard shows it per job,
  and you can [query it](#look-inside-the-audit-log) with any SQLite tool.
  Costs are estimates at Claude API list prices; a subscription is billed differently.

## How it works

```mermaid
flowchart TD
    T[Task] --> C{Task check}
    C -- unclear --> I[Questions for you] --> C
    C -- ready --> S[Spec writer: spec.md]
    S --> SA{You approve the spec}
    SA -- change --> S
    SA -- approve, low or medium risk --> B[Builder: code in the worktree]
    SA -- approve, high risk --> TW[Test writer: acceptance tests]
    TW --> R{Tests fail before the build?}
    R -- no --> TW
    R -- yes, tests locked --> B
    B -- test dispute --> TW
    B --> G{Gate: your checks}
    G -- fail, max 3 --> B
    G -- pass, low risk, no UI change --> P[Merge base, push, open PR]
    G -- pass, medium or high risk, or a UI change --> RV[Reviewer: fresh each round]
    RV -- changes, max 2 rounds --> B
    RV -- needs your decision --> H[You: approve, rework or stop]
    H -- rework --> B
    RV -- pass --> P
    H -- approve --> P
    P --> CI{CI}
    CI -- red, max 3 --> F[Fixer] --> G
    CI -- green --> M{Merge gate}
    M -- you approve, or auto-merge after a review --> D[Merged]
```

Hooks guard every step. They decide who may write which file, run which git command,
push, or merge.

| Agent       | Model                          | Writes                                                       |
| ----------- | ------------------------------ | ------------------------------------------------------------ |
| spec-writer | Opus                           | `spec.md`: acceptance criteria, files, tests, risk, surfaces |
| test-writer | Opus                           | high risk only: locked acceptance tests that fail before the build, `tests.md` |
| builder     | Opus                           | code and tests on branch `factory/<job-id>`, `build.md`, PR text |
| reviewer    | Sonnet; Opus for high risk     | medium and high risk, and every UI change: `round-N/review.md`, with what you must decide |
| fixer       | Opus                           | a CI fix, `ci-fix.md`                                        |

The orchestrator runs the workflow itself: worktrees, checks, git, PR, CI and merge. A small
script does its bookkeeping: it keeps the job's status, runs your checks and copies reviews to
the PR. Only the orchestrator may run it.
Hooks stop it, and every agent, from anything unsafe. Each handoff is a markdown file in
the job folder.

### Configuration

`.ai-factory/config.json` is written by setup. Rerun `/ai-factory:setup` to change it,
or edit the file.

| Key                             | Meaning                                                   | Default              |
| ------------------------------- | --------------------------------------------------------- | -------------------- |
| `baseBranch`                    | branch PRs target                                         | detected             |
| `commands.checks`               | commands that must all pass                               | detected             |
| `commands.format`               | formatters and linters in fix mode, run on changed files  | detected             |
| `commands.install`              | runs in each new worktree                                 | detected             |
| `commands.dev`                  | dev server, with `{port}`                                 | detected or none     |
| `checkpoints.spec`              | `always`, `high-risk` or `never`                          | `always`             |
| `delivery.autoMerge`            | merge reviewed jobs on green CI without asking; low-risk jobs without UI changes wait for you | `false`              |
| `ci.required`, `ci.waitMinutes` | wait for the PR's CI                                      | `true`, `10`         |
| `review.browser`                | compare UI changes with the old version in a browser      | `false`              |
| `headless`                      | jobs from GitHub Issues: spec approval (`always`, `high-risk`, `never`), `jobsPerDay`, `exploresPerDay`, and `budgetUsd`, `maxTurns`, `maxMinutes` per run | none: off |
| `limits`                        | gate failures, review rounds, CI fixes, automatic reworks, test disputes | `3`, `2`, `3`, `2`, `2` |

### Look inside the audit log

The database is a plain SQLite file in your project. Run these in the project's root, or
open the file in any SQLite viewer. Only read it: the hooks write it.

```bash
# What each agent cost, per job
sqlite3 -box .ai-factory/data/factory.db "select job_id, agent, round, verdict, round(cost_usd, 2) cost from steps order by id"

# Everything that happened in the latest job, in order
sqlite3 -box .ai-factory/data/factory.db "select ts, kind, substr(detail_json, 1, 100) detail from events where job_id = (select id from jobs order by started_at desc limit 1) order by id"

# Every refused call
sqlite3 -box .ai-factory/data/factory.db "select ts, job_id, detail_json from events where kind = 'denial'"
```

| Table       | One row per                                                                  |
| ----------- | ---------------------------------------------------------------------------- |
| `jobs`      | job: title, risk, stage, PR, times                                           |
| `steps`     | agent run: model, tokens, cost, verdict                                      |
| `events`    | command, refused call, stage change or decision of yours                     |
| `runs`      | unattended run: what started it, result, cost, why it stopped                |
| `artifacts` | file kept when a job reaches its PR or ends: task, spec, reviews, the diff   |

### Safety

The factory works on your machine: installs, checks, tests and the dev server run locally
in the job's worktree. Only the finished PR goes to GitHub. Two layers protect you:

1. **Hooks** (always on) stop the factory's own mistakes: each agent writes only its own
   files, agents can't push or merge, no force push, no `rm -rf`, no `.env`, and no
   weakened tests. They match command text, so they aren't a security boundary.
2. **Branch protection on GitHub** (recommended; setup checks it). Require a pull request
   and passing status checks on your base branch, and block force pushes. Then nothing
   lands there without a PR and green CI, whatever runs on your machine. Don't require
   approving reviews unless you merge on GitHub: `/ai-factory:job approve` isn't a
   GitHub review.

With tasks you write yourself, in your own repo, these two are enough. Issues other people
wrote, and runs on a server, belong in the [container](container/README.md): it isolates the
whole session and limits which hosts it can reach.

## Roadmap

- Jira Cloud, next to GitHub Issues
- Evals: production scorecard and an LLM judge on every merged job
- Server mode; replay evals

## Development

```bash
npm test                     # hook and dashboard tests
claude --plugin-dir .        # run Claude Code with this checkout as the plugin
claude plugin validate .     # check the manifests
```
