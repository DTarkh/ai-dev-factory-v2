import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { jobAudit, jobCosts, jobHistories } from "../hooks/audit-db.mjs";
import { timeline, trail } from "./timeline.mjs";

const PAGE = join(dirname(fileURLToPath(import.meta.url)), "index.html");
const FINAL = ["merged", "stopped", "pr"];
const TYPES = {
  ".md": "text/markdown; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};
// Every response names its project, so `serve.mjs start` can tell its own board from others.
export const ROOT_HEADER = "x-ai-factory-root";
const jobsDir = (root) => join(root, ".ai-factory", "data", "jobs");

const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
};

function markdownFiles(dir, root = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return markdownFiles(path, root);
    return entry.name.endsWith(".md") ? [relative(root, path)] : [];
  });
}

function roundsOf(dir, files, status) {
  const rounds = new Map();
  const roundOf = (n) => {
    if (!rounds.has(n)) rounds.set(n, { gate: null, reviews: {} });
    return rounds.get(n);
  };
  for (const path of files) {
    const review = /^round-(\d+)\/review\.md$/.exec(path);
    const gate = /^round-(\d+)\/checks\.md$/.exec(path);
    if (!review && !gate) continue;
    const text = readFileSync(join(dir, path), "utf8");
    if (gate)
      roundOf(Number(gate[1])).gate =
        /^GATE:\s*(PASS|FAIL)/m.exec(text)?.[1] ?? "pending";
    else
      roundOf(Number(review[1])).reviews.reviewer =
        /VERDICT:\s*(PASS|CHANGES)/.exec(text)?.[1] ?? "pending";
  }
  if (["gate", "review"].includes(status.stage) && status.round) {
    const current = roundOf(status.round);
    for (const [name, verdict] of Object.entries(status.reviews ?? {}))
      current.reviews[name] ??= verdict;
  }
  const reasons = status.roundReasons ?? {};
  return [...rounds.entries()]
    .sort(([a], [b]) => a - b)
    .map(([round, { gate, reviews }]) => ({
      round,
      gate,
      reviews,
      reason: reasons[round] ?? null,
    }));
}

function readJob(root, id, cost, history) {
  const dir = join(jobsDir(root), id);
  const status = readJson(join(dir, "status.json"));
  if (!status?.stage) return null;
  const files = markdownFiles(dir);
  const updatedAt = statSync(join(dir, "status.json")).mtime;
  return {
    id,
    title: status.task?.title ?? null,
    sessionId: status.sessionId ?? null,
    mode: status.mode ?? "interactive",
    issue: status.task?.source === "github" ? status.task.id : null,
    stage: status.stage,
    waiting: status.waiting ?? null,
    round: status.round ?? 0,
    reviews: status.reviews ?? {},
    gateFails: status.gateFails ?? 0,
    // {}: a low-risk job, which has no reviewer.
    reviewers: status.reviewerModel
      ? { reviewer: status.reviewerModel }
      : status.route === "low"
        ? {}
        : null,
    risk: status.risk ?? null,
    surfaces: status.surfaces ?? [],
    rounds: roundsOf(dir, files, status),
    note: status.note ?? null,
    repo: status.repo ?? null,
    branch: status.branch ?? null,
    baseBranch: status.baseBranch ?? null,
    prUrl: status.prUrl ?? null,
    createdAt: status.createdAt ?? updatedAt,
    updatedAt,
    finishedAt: FINAL.includes(status.stage) ? updatedAt : null,
    costUsd: cost?.costUsd ?? null,
    costPartial: cost?.partial ?? false,
    trail: history ? trail(history) : [],
    files: files.map((path) => ({
      path,
      updatedAt: statSync(join(dir, path)).mtime,
    })),
  };
}

export function buildBoard(root) {
  const ids = existsSync(jobsDir(root)) ? readdirSync(jobsDir(root)) : [];
  const costs = jobCosts(root);
  const histories = jobHistories(root);
  const jobs = ids
    .map((id) => readJob(root, id, costs.get(id), histories.get(id)))
    .filter(Boolean)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return { updatedAt: new Date(), jobs };
}

export function handler(root) {
  return (req, res) => {
    const send = (code, type, body) => {
      res.writeHead(code, {
        "content-type": type,
        [ROOT_HEADER]: encodeURIComponent(root),
        "cache-control": "no-store",
      });
      res.end(body);
    };
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (path === "/" || path === "/dashboard.html")
      return send(200, "text/html; charset=utf-8", readFileSync(PAGE));
    if (path === "/board.json")
      return send(200, TYPES[".json"], JSON.stringify(buildBoard(root)));
    const audit = /^\/jobs\/([^/]+)\/audit\.json$/.exec(path);
    if (audit) {
      const record = jobAudit(root, audit[1]);
      return send(
        200,
        TYPES[".json"],
        JSON.stringify({ agents: record.agents, timeline: timeline(record) }),
      );
    }
    const m = /^\/jobs\/([^/]+)\/(.+)$/.exec(path);
    if (m) {
      const dir = resolve(jobsDir(root), m[1]);
      const file = resolve(dir, m[2]);
      const type = TYPES[file.slice(file.lastIndexOf("."))];
      if (
        dir.startsWith(`${jobsDir(root)}/`) &&
        file.startsWith(`${dir}/`) &&
        type &&
        existsSync(file)
      )
        return send(200, type, readFileSync(file));
    }
    return send(404, "text/plain", "not found");
  };
}

export const serveBoard = (root, port) =>
  createServer(handler(root)).listen(port, "127.0.0.1");
