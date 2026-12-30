// The audit database: <repo>/.ai-factory/data/factory.db. Only the hooks and the runner write to it.
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

export const dbPath = (root) => join(root, ".ai-factory", "data", "factory.db");
const BUSY_MS = 2000;
const SQLITE_BUSY = 5;
export const now = () => new Date().toISOString();

// Entry N upgrades a database from version N to N+1. Append only; never edit an entry.
const MIGRATIONS = [
  `create table jobs (
     id text primary key,
     source text, external_id text, title text,
     branch text, base_commit text,
     plugin_version text, config_hash text, prompts_hash text,
     stage text not null, waiting text, round integer not null default 0,
     risk text, intake text, pr_url text,
     started_at text not null, ended_at text, merged_at text
   ) strict;
   create table steps (
     id integer primary key,
     job_id text not null references jobs(id),
     session_id text not null,
     agent text not null,
     agent_id text,
     round integer not null default 0,
     model text, messages integer not null default 0,
     tokens_in integer not null default 0, tokens_out integer not null default 0,
     cache_read integer not null default 0, cache_write integer not null default 0,
     cost_usd real,
     verdict text, output_file text, transcript_path text,
     started_at text not null, ended_at text
   ) strict;
   create index steps_job on steps(job_id);
   create table events (
     id integer primary key,
     job_id text not null references jobs(id),
     step_id integer references steps(id),
     ts text not null,
     kind text not null check (kind in ('command','denial','state','human_decision')),
     tool text,
     detail_json text not null
   ) strict;
   create index events_job on events(job_id);
   create table artifacts (
     job_id text not null references jobs(id),
     name text not null,
     sha256 text not null,
     content text not null,
     primary key (job_id, name)
   ) strict;`,
  // One row per unattended Claude run. The runner writes these.
  `create table runs (
     id integer primary key,
     trigger text not null check (trigger in ('issue','reply','resume','explore')),
     ticket text not null, job_id text, session_id text not null,
     started_at text not null, ended_at text,
     result text, reason text, cost_usd real,
     settled integer not null default 0
   ) strict;`,
];

// Loaded on first use. Node 22 and 24 print an ExperimentalWarning to stderr on load, and a
// guard's stderr is the reason the agent reads, so the warning is held back.
function loadSqlite() {
  const emitWarning = process.emitWarning;
  process.emitWarning = () => {};
  try {
    const sqlite = process.getBuiltinModule("node:sqlite");
    if (!sqlite) throw new Error("the audit log needs Node 22.13 or later");
    return sqlite.Database ?? sqlite.DatabaseSync;
  } finally {
    process.emitWarning = emitWarning;
  }
}

export function openDb(path) {
  const Database = loadSqlite();
  return new Database(path);
}

function open(root) {
  const db = openDb(dbPath(root));
  db.exec(`pragma busy_timeout = ${BUSY_MS}; pragma foreign_keys = on`);
  useWal(db);
  return db;
}

// SQLite refuses this switch at once, without the busy timeout, while another process creates
// the database. WAL only makes parallel work faster, so after the wait it goes on without it.
function useWal(db) {
  const end = Date.now() + BUSY_MS;
  while (true)
    try {
      return db.exec("pragma journal_mode = wal");
    } catch (error) {
      if ((error.errcode & 0xff) !== SQLITE_BUSY) throw error;
      if (Date.now() > end) return;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
}

function migrate(db) {
  const version = db.prepare("pragma user_version").get().user_version;
  for (const sql of MIGRATIONS.slice(version)) db.exec(sql);
  if (version < MIGRATIONS.length)
    db.exec(`pragma user_version = ${MIGRATIONS.length}`);
}

// Runs fn(db) in one write transaction, so parallel hooks and sessions take turns.
export function withDb(root, fn) {
  mkdirSync(dirname(dbPath(root)), { recursive: true });
  const db = open(root);
  try {
    db.exec("begin immediate");
    try {
      migrate(db);
      const result = fn(db);
      db.exec("commit");
      return result;
    } catch (error) {
      db.exec("rollback");
      throw error;
    }
  } finally {
    db.close();
  }
}

// Runs fn(db) to read. Returns `fallback` when there is no database, or it can't be read.
export function readDb(root, fn, fallback) {
  if (!existsSync(dbPath(root))) return fallback;
  try {
    const db = open(root);
    try {
      return fn(db);
    } finally {
      db.close();
    }
  } catch {
    return fallback;
  }
}

// The running step of an agent, or of the orchestrator when agentId is null.
export const openStep = (db, jobId, sessionId, agentId) =>
  db
    .prepare(
      `select * from steps where job_id = ? and session_id = ? and agent_id is ?
       and ended_at is null order by id desc limit 1`,
    )
    .get(jobId, sessionId, agentId ?? null);

export function addEvent(db, jobId, input, kind, detail) {
  const step = openStep(db, jobId, input.session_id, input.agent_id);
  db.prepare(
    `insert into events (job_id, step_id, ts, kind, tool, detail_json)
     values (?, ?, ?, ?, ?, ?)`,
  ).run(
    jobId,
    step?.id ?? null,
    now(),
    kind,
    input.tool_name ?? null,
    JSON.stringify(detail),
  );
}

export const clip = (text, max = 2000) =>
  text.length > max ? `${text.slice(0, max)}…` : text;

// A refused call never reaches PostToolUse, so the guard that refuses it records it.
export function recordDenial(root, jobId, input, reason) {
  withDb(root, (db) => {
    // Unknown until the audit hook has seen the job's status.json.
    if (!db.prepare("select 1 from jobs where id = ?").get(jobId)) return;
    const call = input.tool_input ?? {};
    addEvent(db, jobId, input, "denial", {
      reason: clip(reason),
      call: clip(call.command ?? call.file_path ?? call.notebook_path ?? ""),
    });
  });
}

const agentRows = (db, jobId) =>
  db
    .prepare(
      `select agent, model, round, verdict, messages, tokens_in as input,
              tokens_out as output, cache_read as cacheRead, cache_write as cacheWrite,
              cost_usd as costUsd, started_at as firstAt, ended_at as endedAt
       from steps where job_id = ? and messages > 0 order by id`,
    )
    .all(jobId);

const history = (db, jobId, commands) => ({
  steps: db
    .prepare(
      `select agent, round, verdict, cost_usd as costUsd, started_at as startedAt,
              ended_at as endedAt
       from steps where job_id = ? and agent <> 'orchestrator' order by id`,
    )
    .all(jobId),
  events: db
    .prepare(
      `select e.ts, e.kind, e.detail_json, s.agent from events e
       left join steps s on s.id = e.step_id
       where e.job_id = ? and (? or e.kind <> 'command') order by e.id`,
    )
    .all(jobId, commands ? 1 : 0)
    .map(({ detail_json, ...event }) => ({
      ...event,
      detail: JSON.parse(detail_json),
    })),
});

// Everything recorded for one job.
export const jobAudit = (root, jobId) =>
  readDb(
    root,
    (db) => ({ agents: agentRows(db, jobId), ...history(db, jobId, true) }),
    { agents: [], steps: [], events: [] },
  );

// Map of job id → its steps and events without the commands, for the board's cards.
export const jobHistories = (root) =>
  readDb(
    root,
    (db) =>
      new Map(
        db
          .prepare("select id from jobs")
          .all()
          .map(({ id }) => [id, history(db, id, false)]),
      ),
    new Map(),
  );

// Map of job id → { costUsd, partial }. partial: some step used a model with no known price.
export const jobCosts = (root) =>
  readDb(
    root,
    (db) =>
      new Map(
        db
          .prepare(
            `select job_id, sum(cost_usd) as costUsd,
                    max(cost_usd is null) as partial
             from steps where messages > 0 group by job_id`,
          )
          .all()
          .map((r) => [
            r.job_id,
            { costUsd: r.costUsd, partial: Boolean(r.partial) },
          ]),
      ),
    new Map(),
  );
