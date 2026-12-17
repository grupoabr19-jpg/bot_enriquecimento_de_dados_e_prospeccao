import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { enqueueJob, getJob, getLatestJob, type ProspectingJob } from "./job-store";

export type ProspectingStage = "completo" | "descoberta" | "importacao" | "comercial";

type ServerOptions = {
  token?: string;
  enqueue?: (stage: ProspectingStage, batchSize: number) => Promise<ProspectingJob>;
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

export function createProspectingHttpServer(
  options: ServerOptions = {},
): ReturnType<typeof createServer> {
  const token = options.token ?? process.env.BOT_TRIGGER_TOKEN;
  if (!token?.trim()) {
    throw new Error("BOT_TRIGGER_TOKEN não configurado.");
  }
  const enqueue = options.enqueue ?? enqueueJob;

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

      const stageParam = url.searchParams.get("stage") ?? "completo";
      if (!["completo", "descoberta", "importacao", "comercial"].includes(stageParam)) {
        sendJson(response, 400, { error: "invalid_stage" });
        return;
      }
      const stage = stageParam as ProspectingStage;
      const batchParam = Number(url.searchParams.get("batch") ?? process.env.RECEITA_PROSPECT_LIMIT ?? "20");
      const batchSize = Number.isInteger(batchParam) && batchParam > 0 ? batchParam : 20;
      void enqueue(stage, batchSize)
        .then((job) => sendJson(response, 202, { jobId: job.id, status: job.status, stage, batchSize }))
        .catch((error: unknown) => sendJson(response, 503, { error: error instanceof Error ? error.message : String(error) }));
      return;
    }

    if (request.method !== "GET") {
      response.setHeader("Allow", "GET");
      sendJson(response, 405, { error: "method_not_allowed" });
      return;
    }
    request.resume();
    const jobId = url.searchParams.get("jobId");
    void (jobId ? getJob(jobId) : getLatestJob())
      .then((job) => sendJson(response, 200, job ?? { status: "idle" }))
      .catch((error: unknown) => sendJson(response, 503, { error: error instanceof Error ? error.message : String(error) }));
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
