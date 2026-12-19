# AI Factory

A Claude Code plugin that turns tasks into reviewed pull requests. It checks each task
with you before any work starts. Then a spec writer, a test writer, a builder, a reviewer
and an approver work on it in its own git worktree. Your checks and CI are the gates, and
you approve the merge.

## Quick start

You need [Claude Code](https://claude.com/claude-code), Node 22.5 or later, git, and the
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
2. Set it up. It learns your repo, asks a few questions, writes its config and checks
   that everything works:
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
| `.ai-factory/backlog.md`, `.ai-factory/tasks/` | yes       | the task queue and shaped tasks                |
| `.ai-factory/data/`                            | no        | each job's state and every agent's output      |
| `.claude/settings.json`                        | yes       | shared permission rules for the factory        |
| `.claude/settings.local.json`                  | no        | your worktree folder and its permissions       |
| `.gitignore`                                   | yes       | one line: `.ai-factory/data/`                  |
| `CLAUDE.md`                                    | yes       | a short AI Factory block                       |

Code changes never happen in your checkout. Each job gets its own git worktree in
`~/.ai-factory/worktrees/<owner>-<repo>/<job-id>/`, on branch `factory/<job-id>`. The
worktree and branch are removed when the job is merged (also when you merge the PR on
GitHub) or stopped. `/ai-factory:job clean` removes any that are left over. Job records in
`.ai-factory/data/` stay, for the dashboard.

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
| `/ai-factory:job clean`                  | Remove leftover worktrees; list jobs that look abandoned |
| `/ai-factory:job status`                 | Table of all jobs                                    |
| `/ai-factory:job board`                  | Open the dashboard                                   |

One job runs per Claude Code session. Open more sessions to run jobs in parallel.

## Why a factory, not one agent

Giving a task to one agent is fast, but it puts every role in one place. The same agent
decides what "done" means, writes the code, writes the tests that check the code, reviews
its own work and says it's finished. Adding more agents doesn't fix that on its own: the
same model reviewing its own output tends to miss the same things. The factory's
advantage is structure, and the parts that matter are enforced by code, not by prompts.

| Risk                               | One agent                                    | AI Factory                                                                                                                   |
| ---------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Builds the wrong thing             | Guesses at open product questions            | Open decisions are settled with you before any code; you approve the spec                                                    |
| Grades its own homework            | Writes the code and the tests that check it  | A separate test writer writes the acceptance tests first; they must fail before the build, and hooks lock them from the builder |
| Weakens tests to get green         | Can skip, delete or loosen tests and config  | Hooks refuse commits that delete tests, add `skip`/`only`, add suppressions or touch check config the spec doesn't name       |
| "Tests pass" is a claim            | Reports its own results                      | The orchestrator runs your checks as the gate; CI must be green before the merge                                             |
| Anchored review                    | Reviews what it remembers writing            | A fresh reviewer each round judges spec and diff first, then reads the builder's account                                     |
| One actor holds every permission   | Can write, approve, push and merge           | Separation of duties: each agent writes only its own file; only the orchestrator pushes; a code-enforced merge gate         |
| Prompt injection from issues or CI logs | Can steer an agent that has full access | A hijacked agent still can't push, merge, force-push, read `.env` or write outside its scope                               |
| Loops or gives up quietly          | No limits                                    | Limits on every retry loop, then it escalates to you with a specific question                                                |
| "Trust me"                         | A chat transcript                            | Every handoff is a file in the job folder and every round is posted on the PR. An audit log and evals are on the roadmap     |

It costs more tokens per task than one agent, and it buys fewer wrong builds, tests that
can't be gamed and actions that can't go out of bounds.

## Capabilities

- **Works in any repo.** Setup recognises Node, Python, Go, Rust and Makefile projects:
  their checks, formatters and dev server. For anything else, you type the commands.
- **Clear tasks first.** Every job checks its task. When it's unclear, the factory asks
  you the open product decisions in short rounds before any code is written.
- **Spec before code.** Each task becomes a spec with acceptance criteria, risk and
  surfaces. You approve it, or it passes by your rule.
- **Tests before code.** A test writer turns the criteria into tests and proves they fail.
  The builder makes them pass but can't change them; it can dispute a wrong test, and the
  test writer answers.
- **One reviewer for everything.** Correctness and tests, scope, security, UX and
  accessibility, and visual design. It uses a real browser if you turn that on, and
  runs on a stronger model for risky changes.
- **Gates.** Your checks must pass before review and before the PR. CI must be green,
  and the branch must contain the latest base branch, before a merge.
- **CI fixes.** When CI fails on the PR, a fixer agent finds and fixes the cause.
- **Parallel jobs.** Each job has its own worktree, branch and ports.
- **Guardrails.** Each agent writes only its own file. Agents can't push, force-push,
  merge, or read `.env` files. Commits that delete or skip tests, add suppressions or
  loosen check config are refused unless the spec or you allow it.
- **Dashboard.** Jobs move across stages live, with each review round and every file
  an agent wrote.

## How it works

```mermaid
flowchart TD
    T[Task] --> C{Task check}
    C -- unclear --> I[Questions for you] --> C
    C -- ready --> S[Spec writer: spec.md]
    S --> SA{You approve the spec}
    SA -- change --> S
    SA -- approve --> TW[Test writer: acceptance tests]
    TW --> R{Tests fail before the build?}
    R -- no --> TW
    R -- yes, tests locked --> B[Builder: code in the worktree]
    B -- test dispute --> TW
    B --> G{Gate: your checks}
    G -- fail, max 3 --> B
    G -- pass --> RV[Reviewer: fresh each round]
    RV -- changes, max 2 rounds --> B
    RV -- pass --> A{Approver}
    A -- escalate --> H[You: approve, rework or stop]
    H -- rework --> B
    A -- approve --> P[Merge base, push, open PR]
    H -- approve --> P
    P --> CI{CI}
    CI -- red, max 3 --> F[Fixer] --> G
    CI -- green --> M{Merge gate}
    M -- you approve, or auto-merge --> D[Merged]
```

Hooks guard every step. They decide who may write which file, run which git command,
push, or merge.

| Agent       | Model                          | Writes                                                       |
| ----------- | ------------------------------ | ------------------------------------------------------------ |
| spec-writer | Opus                           | `spec.md`: acceptance criteria, files, tests, risk, surfaces |
| test-writer | Opus                           | locked acceptance tests that fail before the build, `tests.md` |
| builder     | Opus                           | code and tests on branch `factory/<job-id>`, `build.md`      |
| reviewer    | Sonnet; Opus for risky changes | `round-N/review.md`                                          |
| approver    | Opus                           | `decision.md`: approve or escalate, PR title and body        |
| fixer       | Opus                           | a CI fix, `ci-fix.md`                                        |

The orchestrator runs the workflow itself: worktrees, checks, git, PR, CI and merge.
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
| `sources`                       | task sources                                              | `[{"type":"local"}]` |
| `checkpoints.spec`              | `always`, `high-risk` or `never`                          | `always`             |
| `delivery.autoMerge`            | merge on green CI without asking                          | `false`              |
| `ci.required`, `ci.waitMinutes` | wait for the PR's CI                                      | `true`, `10`         |
| `review.browser`                | check UI changes in a browser                             | `false`              |
| `sandbox`                       | run job commands in Claude Code's sandbox (experimental)  | `false`              |
| `limits`                        | gate failures, review rounds, CI fixes, automatic reworks, test disputes | `3`, `2`, `3`, `2`, `2` |

### Safety

The factory works on your machine: installs, checks, tests and the dev server run locally
in the job's worktree. Only the finished PR goes to GitHub. Three layers protect you:

1. **Hooks** (always on) stop the factory's own mistakes: each agent writes only its own
   files, agents can't push or merge, no force push, no `rm -rf`, no `.env`, and no
   weakened tests. They match command text, so they aren't a security boundary.
2. **Branch protection on GitHub** (recommended; setup checks it). Require a pull request
   and passing status checks on your base branch, and block force pushes. Then nothing
   lands there without a PR and green CI, whatever runs on your machine. Don't require
   approving reviews unless you merge on GitHub: `/ai-factory:job approve` isn't a
   GitHub review.
3. **Claude Code's sandbox** (experimental, off by default). The OS limits job commands
   to the worktree, the package caches, GitHub and your registries, and hides `~/.ssh`
   and similar. It turns browser review off.
   Agents never run anything outside it; only the orchestrator runs `gh` and git's fetch,
   push and worktree commands outside it, and the hooks refuse anything else.

With tasks you write yourself, in your own repo, layers 1 and 2 are enough. Before
running untrusted tasks (GitHub Issues) or unattended runs, run Claude Code in a dev
container: it isolates the whole session, and worktrees and the browser work inside it.

## Roadmap

- Audit log in SQLite: every run, step, command and decision, with cost on the dashboard
- GitHub Issues as a task source; headless and scheduled runs
- Jira Cloud; several sources at once
- Evals: production scorecard and an LLM judge on every merged job
- Server mode; replay evals

## Development

```bash
npm test                     # hook and dashboard tests
claude --plugin-dir .        # run Claude Code with this checkout as the plugin
claude plugin validate .     # check the manifests
```
