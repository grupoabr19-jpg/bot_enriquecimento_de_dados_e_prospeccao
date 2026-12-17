import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import type { ProspectingStage } from "./server";

export type JobStatus = "queued" | "claimed" | "running" | "succeeded" | "failed";
export type ProspectingJob = {
  id: string;
  stage: ProspectingStage;
  batchSize: number;
  status: JobStatus;
  attempt: number;
  worker?: string;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
};

let pool: Pool | undefined;

function getPool(): Pool {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL não configurada.");
  return (pool ??= new Pool({ connectionString: process.env.DATABASE_URL, max: 2, idleTimeoutMillis: 10_000 }));
}

function mapJob(row: Record<string, unknown>): ProspectingJob {
  return {
    id: String(row.id), stage: row.stage as ProspectingStage, batchSize: Number(row.batch_size),
    status: row.status as JobStatus, attempt: Number(row.attempt), worker: row.worker ? String(row.worker) : undefined,
    startedAt: row.started_at ? new Date(String(row.started_at)).toISOString() : undefined,
    finishedAt: row.finished_at ? new Date(String(row.finished_at)).toISOString() : undefined,
    error: row.error ? String(row.error) : undefined,
    createdAt: new Date(String(row.created_at)).toISOString(), updatedAt: new Date(String(row.updated_at)).toISOString(),
  };
}

export async function enqueueJob(stage: ProspectingStage, batchSize: number): Promise<ProspectingJob> {
  const result = await getPool().query(
    `insert into prospecting_jobs (id, stage, batch_size) values ($1, $2, $3) returning *`,
    [randomUUID(), stage, batchSize],
  );
  return mapJob(result.rows[0]);
}

export async function getJob(id: string): Promise<ProspectingJob | null> {
  const result = await getPool().query(`select * from prospecting_jobs where id = $1`, [id]);
  return result.rows[0] ? mapJob(result.rows[0]) : null;
}

export async function getLatestJob(): Promise<ProspectingJob | null> {
  const result = await getPool().query(`select * from prospecting_jobs order by created_at desc limit 1`);
  return result.rows[0] ? mapJob(result.rows[0]) : null;
}

export async function claimNextJob(worker: string): Promise<ProspectingJob | null> {
  const result = await getPool().query(
    `with next_job as (
       select id from prospecting_jobs where status = 'queued'
       order by created_at for update skip locked limit 1
     )
     update prospecting_jobs j set status = 'claimed', worker = $1, attempt = attempt + 1, updated_at = now()
     from next_job where j.id = next_job.id returning j.*`, [worker],
  );
  return result.rows[0] ? mapJob(result.rows[0]) : null;
}

export async function markJobRunning(id: string): Promise<void> {
  await getPool().query(`update prospecting_jobs set status = 'running', started_at = coalesce(started_at, now()), updated_at = now() where id = $1`, [id]);
}

export async function finishJob(id: string, status: "succeeded" | "failed", error?: string): Promise<void> {
  await getPool().query(`update prospecting_jobs set status = $2, error = $3, finished_at = now(), updated_at = now() where id = $1`, [id, status, error ?? null]);
}
