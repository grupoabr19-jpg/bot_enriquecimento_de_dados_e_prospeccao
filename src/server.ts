import { randomUUID, timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { resolve } from "node:path";

type RunStatus = {
  runId: string;
  status: "running" | "succeeded" | "failed";
  stage: ProspectingStage;
  batchSize: number;
  startedAt: string;
  finishedAt?: string;
  error?: string;
};

export type ProspectingStage = "completo" | "descoberta" | "importacao" | "comercial";

type ServerOptions = {
  token?: string;
  runJob?: (stage: ProspectingStage, batchSize: number) => Promise<void>;
};

function sendJson(response: ServerResponse, statusCode: number, body: unknown): void {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(body));
}

function isAuthorized(request: IncomingMessage, token: string): boolean {
  const authorization = request.headers.authorization;
  const match = authorization?.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;

  const provided = Buffer.from(match[1]);
  const expected = Buffer.from(token);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

function runProspectingPipeline(stage: ProspectingStage, batchSize: number): Promise<void> {
  const args =
    stage === "importacao"
      ? [resolve(__dirname, "cli/import-prospects.js"), "data/prospects-varejo.csv"]
      : stage === "comercial"
        ? [resolve(__dirname, "cli/sync-commercial-prospects.js")]
        : [resolve(__dirname, "cli/run-retail-prospects.js")];
  const env = {
    ...process.env,
    PROSPECT_RUN_STAGE: stage,
    RECEITA_PROSPECT_LIMIT: String(batchSize),
  };
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, args, {
      cwd: process.cwd(),
      stdio: ["ignore", "pipe", "pipe"],
      env,
    });

    child.stdout.on("data", (chunk: Buffer) => process.stdout.write(chunk));
    child.stderr.on("data", (chunk: Buffer) => process.stderr.write(chunk));
    child.once("error", rejectRun);
    child.once("close", (code, signal) => {
      if (code === 0) {
        resolveRun();
      } else {
        rejectRun(
          new Error(
            `Prospecting process ended with ${signal ? `signal ${signal}` : `exit code ${code}`}.`,
          ),
        );
      }
    });
  });
}

export function createProspectingHttpServer(
  options: ServerOptions = {},
): ReturnType<typeof createServer> {
  const token = options.token ?? process.env.BOT_TRIGGER_TOKEN;
  if (!token?.trim()) {
    throw new Error("BOT_TRIGGER_TOKEN não configurado.");
  }
  const runJob = options.runJob ?? runProspectingPipeline;
  let latestRun: RunStatus | null = null;

  return createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const pathname = url.pathname;

    if (pathname === "/healthz") {
      if (request.method !== "GET") {
        response.setHeader("Allow", "GET");
        sendJson(response, 405, { error: "method_not_allowed" });
        return;
      }
      sendJson(response, 200, { status: "ok" });
      return;
    }

    if (pathname !== "/run" && pathname !== "/status") {
      sendJson(response, 404, { error: "not_found" });
      return;
    }

    if (!isAuthorized(request, token)) {
      request.resume();
      sendJson(response, 401, { error: "unauthorized" });
      return;
    }

    if (pathname === "/run") {
      if (request.method !== "POST") {
        response.setHeader("Allow", "POST");
        sendJson(response, 405, { error: "method_not_allowed" });
        return;
      }
      request.resume();

      if (latestRun?.status === "running") {
        sendJson(response, 409, {
          error: "run_already_in_progress",
          runId: latestRun.runId,
        });
        return;
      }

      const stageParam = url.searchParams.get("stage") ?? "completo";
      if (!["completo", "descoberta", "importacao", "comercial"].includes(stageParam)) {
        sendJson(response, 400, { error: "invalid_stage" });
        return;
      }
      const stage = stageParam as ProspectingStage;
      const batchParam = Number(url.searchParams.get("batch") ?? process.env.RECEITA_PROSPECT_LIMIT ?? "20");
      const batchSize = Number.isInteger(batchParam) && batchParam > 0 ? batchParam : 20;
      const runId = randomUUID();
      latestRun = {
        runId,
        status: "running",
        stage,
        batchSize,
        startedAt: new Date().toISOString(),
      };
      sendJson(response, 202, { runId, status: "running", stage, batchSize });

      void Promise.resolve()
        .then(() => runJob(stage, batchSize))
        .then(() => {
          latestRun = {
            runId,
            status: "succeeded",
            stage,
            batchSize,
            startedAt: latestRun?.startedAt ?? new Date().toISOString(),
            finishedAt: new Date().toISOString(),
          };
          console.info(`Prospecting run ${runId} completed.`);
        })
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          latestRun = {
            runId,
            status: "failed",
            stage,
            batchSize,
            startedAt: latestRun?.startedAt ?? new Date().toISOString(),
            finishedAt: new Date().toISOString(),
            error: message,
          };
          console.error(`Prospecting run ${runId} failed: ${message}`);
        });
      return;
    }

    if (request.method !== "GET") {
      response.setHeader("Allow", "GET");
      sendJson(response, 405, { error: "method_not_allowed" });
      return;
    }
    request.resume();
    sendJson(response, 200, latestRun ?? { status: "idle" });
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT ?? "10000");
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("PORT precisa ser um número de porta válido.");
  }

  const server = createProspectingHttpServer();
  server.listen(port, "0.0.0.0", () => {
    console.info(`Prospecting trigger listening on port ${port}.`);
  });
  server.on("error", (error: Error) => {
    console.error("Could not start the prospecting trigger server.", error);
    process.exitCode = 1;
  });
}
