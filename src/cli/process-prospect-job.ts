import { spawn } from "node:child_process";
import { hostname } from "node:os";
import { resolve } from "node:path";
import { claimNextJob, finishJob, markJobRunning, type ProspectingJob } from "../job-store";

function run(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, { cwd: process.cwd(), env, stdio: "inherit" });
    child.once("error", rejectRun);
    child.once("close", (code, signal) => code === 0 ? resolveRun() : rejectRun(new Error(`${command} terminou com ${signal ?? `exit code ${code}`}`)));
  });
}

async function execute(job: ProspectingJob): Promise<void> {
  const env = { ...process.env, PROSPECT_RUN_STAGE: job.stage, RECEITA_PROSPECT_LIMIT: String(job.batchSize) };
  if (job.stage === "importacao") return run(process.execPath, [resolve("dist/cli/import-prospects.js"), "data/prospects-varejo.csv"], env);
  if (job.stage === "comercial") return run(process.execPath, [resolve("dist/cli/sync-commercial-prospects.js")], env);
  await run(process.execPath, [resolve("dist/cli/run-retail-prospects.js")], env);
  if (job.stage === "completo") await run(process.execPath, [resolve("dist/cli/import-prospects.js"), "data/prospects-varejo.csv"], env);
}

async function main(): Promise<void> {
  const job = await claimNextJob(process.env.GITHUB_RUN_ID ?? hostname());
  if (!job) {
    console.info("Nenhum job de prospecção pendente.");
    return;
  }
  await markJobRunning(job.id);
  try {
    await execute(job);
    await finishJob(job.id, "succeeded");
    console.info(`Job ${job.id} concluído.`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await finishJob(job.id, "failed", message);
    console.error(`Job ${job.id} falhou: ${message}`);
    process.exitCode = 1;
  }
}

void main();
