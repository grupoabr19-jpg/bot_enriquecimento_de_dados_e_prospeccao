import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createProspectingHttpServer } from "../server";

const TOKEN = "test-trigger-token";
const servers: ReturnType<typeof createProspectingHttpServer>[] = [];

async function startServer(enqueue = async (stage: "completo" | "descoberta" | "importacao" | "comercial", batchSize: number) => ({ id: "job-1", status: "queued" as const, stage, batchSize, attempt: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })) {
  const server = createProspectingHttpServer({ token: TOKEN, enqueue });
  servers.push(server);

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${address.port}` };
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        }),
    ),
  );
});

describe("prospecting trigger server", () => {
  it("allows health checks without a token and protects run requests", async () => {
    const enqueue = vi.fn(async (stage: "completo" | "descoberta" | "importacao" | "comercial", batchSize: number) => ({ id: "job-1", status: "queued" as const, stage, batchSize, attempt: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }));
    const { url } = await startServer(enqueue);

    const health = await fetch(`${url}/healthz`);
    const unauthorized = await fetch(`${url}/run`, { method: "POST" });

    expect(health.status).toBe(200);
    expect(unauthorized.status).toBe(401);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("enqueues a job and reports the persistent job status", async () => {
    const enqueue = vi.fn(async (stage: "completo" | "descoberta" | "importacao" | "comercial", batchSize: number) => ({ id: "job-1", status: "queued" as const, stage, batchSize, attempt: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }));
    const { url } = await startServer(enqueue);
    const headers = { Authorization: `Bearer ${TOKEN}` };

    const started = await fetch(`${url}/run`, { method: "POST", headers });
    const startedBody = (await started.json()) as {
      runId: string;
      status: string;
    };

    expect(started.status).toBe(202);
    expect(enqueue).toHaveBeenCalledOnce();
    expect(startedBody).toMatchObject({ jobId: "job-1", status: "queued" });
  });

  it("requires a trigger token at startup", () => {
    expect(() => createProspectingHttpServer({ token: "" })).toThrow("BOT_TRIGGER_TOKEN");
  });
});
