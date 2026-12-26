# Unattended runs in a container

To try jobs from issues on your own computer you don't need this: say yes to it in
`/ai-factory:setup` and keep Claude Code open in the repo.

The container watches the issues of one repo. It starts a job for an issue labelled
`ai-ready`, asks its questions on the issue, and opens a pull request. It never merges: you do, on
GitHub. It then finishes the job by itself: closes the issue and removes the branch.

## Start it

1. In the repo, run `/ai-factory:setup`, choose the container for GitHub issues, and push
   the files it wrote.
2. In this folder, copy `factory.env.example` to `factory.env` and fill it in. For Claude,
   run `claude setup-token` and paste the token.
3. Start it:
   ```bash
   docker compose up --build --detach
   docker compose logs --follow
   ```

`docker compose stop` pauses it. The jobs live in the `work` volume, and a job that waits for
your reply needs it: don't delete the volume.

## Labels

| Label            | Meaning                                                    |
| ---------------- | ---------------------------------------------------------- |
| `ai-explore`     | only check the issue against the code and post the findings |
| `ai-ready`       | start a job                                                |
| `ai-in-progress` | a job works on it                                          |
| `needs-human`    | your turn: answer its question, or merge its pull request  |

## Replies

Only comments from people with write access to the repo count.

| Comment                     | When                                                             |
| --------------------------- | ---------------------------------------------------------------- |
| plain text                  | answers a question, or says what to change                       |
| `/approve`                  | takes the recommended answers, the spec, or the work as it is    |
| `/rework <what to change>`  | also on an open pull request                                     |
| `/allow-test-changes <why>` | when a job stopped because it wanted to change tests or config   |
| `/resume`                   | goes on after a run hit a limit or crashed                       |
| `/stop`                     | ends the job and closes its pull request                         |

## Limits

`headless` in `.ai-factory/config.json`: new jobs and explores per 24 hours, and dollars,
turns and minutes per run. Claude checks the budget between answers, so a run can end a
little above it.

## What protects you

- Only Anthropic, GitHub, the npm registry and the hosts in `FACTORY_ALLOW` can be reached.
- Everything after the firewall runs as a normal user without any special rights.
- Text from people without write access never reaches the factory. When one of them edits an
  issue after it was labelled, the label comes off.
- A headless run can't merge and can't write on issues.

What it doesn't stop: your repo's own code runs in the container, for example its tests, and
can read the two tokens there and reach GitHub. So use a token for this one repo only, and
protect the base branch on GitHub.

## Not in the container yet

A browser. With `review.browser` on, the reviewer says it couldn't use one and judges UI
changes from the code.

## Without the container

With "while Claude Code is open" chosen in setup, a watcher starts with each session in the
repo. Hooks stop mistakes there, but nothing isolates the run. Use it only for issues you
wrote or read yourself. Its log is `.ai-factory/data/watcher.log`.

Use one of the two for a repo, not both: they don't know about each other's jobs.
