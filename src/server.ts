import { randomUUID, timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { resolve } from "node:path";

type RunStatus = {
  runId: string;
  status: "running" | "succeeded" | "failed";
  startedAt: string;
  finishedAt?: string;
  error?: string;
};

type ServerOptions = {
  token?: string;
  runJob?: () => Promise<void>;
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

function runProspectingPipeline(): Promise<void> {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [resolve(__dirname, "cli/run-retail-prospects.js")], {
      cwd: process.cwd(),
      stdio: ["ignore", "pipe", "pipe"],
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
    const pathname = new URL(request.url ?? "/", "http://localhost").pathname;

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

      const runId = randomUUID();
      latestRun = {
        runId,
        status: "running",
        startedAt: new Date().toISOString(),
      };
      sendJson(response, 202, { runId, status: "running" });

      void Promise.resolve()
        .then(runJob)
        .then(() => {
          latestRun = {
            runId,
            status: "succeeded",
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
