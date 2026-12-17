export function batchDelayMs(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

export async function waitBetweenBatches(name: string, fallback: number): Promise<void> {
  const milliseconds = batchDelayMs(name, fallback);
  if (milliseconds > 0) {
    await new Promise((resolve) => setTimeout(resolve, milliseconds));
  }
}
