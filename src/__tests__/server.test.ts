import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createProspectingHttpServer } from "../server";

const TOKEN = "test-trigger-token";
const servers: ReturnType<typeof createProspectingHttpServer>[] = [];

async function startServer(runJob: () => Promise<void> = async () => {}) {
  const server = createProspectingHttpServer({ token: TOKEN, runJob });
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
    const runJob = vi.fn(async () => {});
    const { url } = await startServer(runJob);

    const health = await fetch(`${url}/healthz`);
    const unauthorized = await fetch(`${url}/run`, { method: "POST" });

    expect(health.status).toBe(200);
    expect(unauthorized.status).toBe(401);
    expect(runJob).not.toHaveBeenCalled();
  });

  it("accepts one run at a time and reports its completion", async () => {
    let finishRun!: () => void;
    const runJob = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishRun = resolve;
        }),
    );
    const { url } = await startServer(runJob);
    const headers = { Authorization: `Bearer ${TOKEN}` };

    const started = await fetch(`${url}/run`, { method: "POST", headers });
    const startedBody = (await started.json()) as {
      runId: string;
      status: string;
    };
    const duplicate = await fetch(`${url}/run`, { method: "POST", headers });
    const runningStatus = await fetch(`${url}/status`, { headers });

    expect(started.status).toBe(202);
    expect(duplicate.status).toBe(409);
    expect(runJob).toHaveBeenCalledOnce();
    expect(await runningStatus.json()).toMatchObject({
      runId: startedBody.runId,
      status: "running",
    });

    finishRun();
    await vi.waitFor(async () => {
      const completedStatus = await fetch(`${url}/status`, { headers });
      expect(await completedStatus.json()).toMatchObject({
        runId: startedBody.runId,
        status: "succeeded",
      });
    });
  });

  it("requires a trigger token at startup", () => {
    expect(() => createProspectingHttpServer({ token: "" })).toThrow("BOT_TRIGGER_TOKEN");
  });
});
