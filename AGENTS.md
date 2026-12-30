# AI Factory

A Claude Code plugin that turns tasks into reviewed pull requests. Read `README.md` first.

## Responses

Short and straight to the point.

## Commits

One subject line under 60 characters with a type prefix that fits the change (`feat:`,
`fix:`, `docs:`, `test:`, `refactor:`, `chore:`). No body.

## Writing skills and agents

Skills (`skills/*/SKILL.md`) and agents (`agents/*.md`) are read only by agents. Write
them for the agent: imperative steps, explicit conditions, exact commands. No diagrams,
no explanations for humans. Human-facing docs go in `README.md`.

## Code

Code is limited to hooks (`hooks/`), the dashboard server (`dashboard/`), the runner of
unattended runs (`runner/`), its container (`container/`), the orchestrator's bookkeeping
(`runner/job.mjs`) and the evals (`evals/`). The bookkeeping script decides nothing and changes
nothing in git or on GitHub. The evals are for maintainers: they only read finished jobs, and
no skill or hook uses them. Node ≥ 22.13,
ESM `.mjs`, no npm dependencies. `npm test` runs the tests (`node --test`); they never use
the network or real GitHub.

Every change to a guard in `hooks/` gets two kinds of tests: one that tries to get around it,
and one that shows normal work still passes. Then run `npm run evals:guards`: it shows which
commits of real projects the guard would refuse.

## Changes a user will notice

Before building, write down every step of a new user, from install to the finished result.
Build the shortest version of that list, and end with `README.md` describing it.

Before adding a new kind of task, follow one through every step of its route in
`skills/job/SKILL.md`: what does each agent do when the task gives it nothing to work on?
