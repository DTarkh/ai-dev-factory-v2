// The scorecard and the judge's verdicts as one local web page. Free: it only reads.
//   node evals/page.mjs <project folder>... [--since <version>] [--open]
// Writes evals/report.html. Without a folder it takes those in evals/projects.json.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { FEW, groups, loadJobs, min, readArgs, summarize, troubles, usd } from "./scorecard.mjs";

const esc = (text) =>
  String(text ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const count = (r, verdict) => r.criteria.filter((c) => c.verdict === verdict).length;
const TONE = { met: "good", partly: "warn", "not met": "bad", "can't tell": "unknown" };
const pill = (tone, text) => `<span class="pill ${tone}">${esc(text)}</span>`;

const tile = (name, value, note) =>
  `<div class="tile"><dt>${esc(name)}</dt><dd><b>${esc(value)}</b><span>${esc(note)}</span></dd></div>`;

function tiles(jobs) {
  const all = summarize(jobs);
  const judged = jobs.map((j) => j.judge).filter(Boolean);
  const total = (verdict) => judged.reduce((n, r) => n + count(r, verdict), 0);
  const criteria = judged.reduce((n, r) => n + r.criteria.length, 0);
  const problems = judged.reduce((n, r) => n + r.problems.length, 0);
  return `<dl class="tiles">${[
    tile("Merged", `${all.merged} of ${all.ended}`, `${all.ended - all.merged} stopped, ${jobs.length - all.ended} still open`),
    tile("No second try needed", `${all.firstPass} of ${all.merged}`, "merged jobs without a rework, failed check, review change, CI fix or revert"),
    criteria
      ? tile("Criteria met", `${total("met")} of ${criteria}`,
          `${total("partly") + total("not met")} missed, ${total("can't tell")} can't be settled by reading code, ${problems} other problems`)
      : tile("Criteria met", "-", "no job judged yet"),
    tile("Typical merged job", usd(all.cost), `orchestrator ${usd(all.orchestrator)}, ${min(all.minutes)} minutes of work`),
  ].join("")}</dl>`;
}

function comparison(jobs, since) {
  const all = groups(jobs, since);
  const row = (g) =>
    `<tr${g.name === "all" ? ' class="all"' : ""}><th scope="row">${esc(g.name)}${g.merged < FEW ? ' <span class="few">few jobs</span>' : ""}</th>${[
      `${g.merged} of ${g.ended}`, `${g.firstPass} of ${g.merged}`, g.reworks, g.overrides, g.failedChecks,
      g.reviewChanges, g.ciFixes, g.reverted, usd(g.cost), usd(g.orchestrator), min(g.minutes),
    ].map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`;
  return `<h2 id="compare">${since ? `Before and after ${esc(since)}` : "By plugin version"}</h2>
<div class="scroll" tabindex="0" role="region" aria-labelledby="compare"><table class="numbers"><thead><tr>${[
    "Jobs", "Merged", "No second try", "Reworks", "After review pass", "Failed checks", "Review changes",
    "CI fixes", "Reverted", "Whole job", "Orchestrator", "Minutes",
  ].map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${all.map(row).join("")}</tbody></table></div>
<p class="note">Cost and minutes are those of the middle merged job. "Few jobs" means under ${FEW} merged: treat it as a hint.</p>`;
}

function verdicts(r) {
  if (!r) return '<p class="note">Not judged.</p>';
  const problems = r.problems.map(
    (p) => `<li>${pill({ high: "bad", medium: "warn" }[p.severity] ?? "unknown", p.severity)} ${esc(p.problem)}
<span class="why">${esc(p.trigger)} (${esc(p.place)})</span></li>`,
  );
  const criteria = r.criteria.map(
    (c) => `<li value="${Number(c.number)}">${pill(TONE[c.verdict], c.verdict)} ${esc(c.criterion)}${
      c.verdict === "met" && !c.tested ? ' <span class="few">no test guards it</span>' : ""
    }<span class="why">${esc(c.evidence)}</span></li>`,
  );
  return `${problems.length ? `<h4>Other problems</h4><ul>${problems.join("")}</ul>` : ""}
<h4>Acceptance criteria</h4><ol>${criteria.join("")}</ol>
<p class="note">Judged ${esc(r.judgedAt?.slice(0, 10))} by ${esc(r.model)}, commit ${esc(r.commit?.slice(0, 7))}, ${usd(r.cost)}. Other problems: ${r.problems.length || "none"}.</p>`;
}

function jobItem(j) {
  const r = j.judge;
  const missed = r ? count(r, "partly") + count(r, "not met") : 0;
  const serious = r ? r.problems.filter((p) => p.severity !== "low").length : 0;
  const judge = r
    ? pill(missed || serious ? "bad" : "good", `${count(r, "met")}/${r.criteria.length} met`) +
      (count(r, "can't tell") ? ` ${pill("unknown", `${count(r, "can't tell")} can't tell`)}` : "")
    : '<span class="dim">not judged</span>';
  const link = /^https:\/\//.test(j.prUrl ?? "") ? `<a href="${esc(j.prUrl)}">Pull request</a> · ` : "";
  return `<details class="job"><summary>
<span class="title">${esc(j.title || j.id)}</span>
<span>${pill(j.outcome === "merged" ? "merged" : "unknown", j.outcome)}</span>
<span>${judge}</span>
<span>${troubles(j).map((t) => pill("warn", t)).join(" ")}</span>
<span class="figure">${usd(j.cost)}${j.costIncomplete ? "+" : ""}</span>
<span class="figure">${min(j.minutes)} min</span></summary>
<div class="body"><p class="note">${link}${esc(j.startedAt?.slice(0, 10))} · version ${esc(j.version)} · ${esc(j.risk)} risk · orchestrator ${usd(j.orchestrator)}${
    j.costIncomplete ? " · an agent was cut off before its cost was recorded" : ""
  }</p>${verdicts(r)}</div></details>`;
}

const EXPLAIN = `<details class="about"><summary>What is checked, and how</summary><div class="body">
<p><b>Scorecard: how did the job go?</b> Counted from the audit log the factory's hooks write during each job
(SQLite, <code>.ai-factory/data/factory.db</code> in the project). No AI, so it costs nothing.</p>
<ul><li><b>Merged</b>: jobs that ended in a merge, not stopped.</li>
<li><b>No second try</b>: merged without a rework, failed check, review change, CI fix or revert.</li>
<li><b>After review pass</b>: reworks you asked for although the reviewer had passed the job.</li>
<li><b>Whole job, orchestrator</b>: tokens at API list prices.</li>
<li><b>Minutes</b>: working time, without waiting for you.</li></ul>
<p><b>Judge: is the code right?</b> A fresh Claude reads the task, the spec and the merged code, never the factory's own review,
and decides for each acceptance criterion. It can't run code or see the page, so it can't settle everything.</p>
<ul><li>${pill("good", "met")} the code does it in every case the criterion names</li>
<li>${pill("warn", "partly")} only in some of those cases</li>
<li>${pill("bad", "not met")} it doesn't</li>
<li>${pill("unknown", "can't tell")} reading code can't settle it, such as looks or a test run</li></ul></div></details>`;

const STYLE = `
:root{color-scheme:dark;--bg:#14151b;--card:#20222c;--hover:#252835;--line:#2b2e3b;--text:#e4e5ea;--muted:#a0a5b8;
--good:#50fa7b;--warn:#ffb86c;--bad:#ff6e6e;--merged:#bd93f9;--active:#8be9fd;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
*{box-sizing:border-box}
body{margin:0 auto;max-width:1240px;padding:28px 32px 60px;background:var(--bg);color:var(--text);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
h1{margin:0;font-size:18px}h2{margin:32px 0 10px;font-size:15px}h4{margin:16px 0 6px;font-size:13px}
a{color:var(--active)}code{font-family:var(--mono);font-size:12px}
.note,.why,.dim{color:var(--muted);font-size:12.5px}.why{display:block}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin:20px 0}
.tile{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px}
.tile dt{color:var(--muted);font-size:12.5px}.tile dd{margin:0}.tile b{display:block;font-size:24px;font-weight:600}
.tile span{color:var(--muted);font-size:12px}
.pill{display:inline-block;padding:1px 8px;border-radius:99px;font-size:11.5px;white-space:nowrap;--c:var(--muted);color:var(--c);background:color-mix(in srgb,var(--c) 15%,transparent)}
.pill.good{--c:var(--good)}.pill.warn{--c:var(--warn)}.pill.bad{--c:var(--bad)}.pill.merged{--c:var(--merged)}
.few{color:var(--muted);font-size:11px;font-weight:400;font-style:italic}
.scroll{overflow:auto;max-block-size:80vh;border:1px solid var(--line);border-radius:10px}
.scroll:focus-visible,summary:focus-visible{outline:2px solid var(--active);outline-offset:2px}
table{border-collapse:separate;border-spacing:0;width:100%;font-size:13px}
th,td{padding:8px 12px;text-align:right;white-space:nowrap;border-bottom:1px solid var(--line);font-variant-numeric:tabular-nums}
thead{position:sticky;inset-block-start:0;z-index:2}thead th{background:var(--card);color:var(--muted);font-weight:500;font-size:12px}
th:first-child{text-align:left;position:sticky;inset-inline-start:0;background:var(--bg)}thead th:first-child{background:var(--card)}
tbody th{font-weight:500}tr.all>*{font-weight:600}tbody tr:last-child>*{border-bottom:0}
details{background:var(--card);border:1px solid var(--line);border-radius:10px;margin-bottom:8px}
summary{cursor:pointer;padding:10px 14px;border-radius:10px}summary:hover{background:var(--hover)}
.job summary{display:grid;grid-template-columns:minmax(200px,1fr) 80px 170px 190px 70px 70px;gap:12px;align-items:center}
.job .title{padding-inline-start:16px;text-indent:-16px}.job .title::before{text-indent:0;content:"›" / "";display:inline-block;width:16px;color:var(--muted)}.job[open] .title::before{rotate:90deg;width:10px;margin-right:6px}
.figure{text-align:right;font-variant-numeric:tabular-nums}
.body{padding:4px 18px 14px;border-top:1px solid var(--line)}.body li{margin:7px 0}
@media (width < 900px){body{padding:20px 16px}.job summary{display:flex;flex-wrap:wrap;gap:6px 12px}.job .title{flex-basis:100%}}
`;

export function page(jobs, { since, projects = [], created = new Date() } = {}) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>AI Factory evals</title><style>${STYLE}</style></head><body>
<header><h1>AI Factory evals</h1><div class="note">${esc(projects.join(", "))} · ${jobs.length} jobs · made ${esc(created.toISOString().slice(0, 16).replace("T", " "))} UTC</div></header>
<main>${tiles(jobs)}${EXPLAIN}
<section aria-labelledby="jobs"><h2 id="jobs">Jobs, newest first</h2>${[...jobs]
    .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))
    .map(jobItem)
    .join("\n")}</section>
${comparison(jobs, since)}</main></body></html>
`;
}

function main(args) {
  const { roots, since } = readArgs(args, "page.mjs <project folder>... [--since <version>] [--open]");
  const file = process.env.EVALS_PAGE ?? resolve(dirname(fileURLToPath(import.meta.url)), "report.html");
  writeFileSync(file, page(roots.flatMap(loadJobs), { since, projects: roots.map((r) => basename(r)) }));
  console.log(file);
  if (args.includes("--open"))
    spawn(process.platform === "darwin" ? "open" : "xdg-open", [file], { stdio: "ignore", detached: true }).unref();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
