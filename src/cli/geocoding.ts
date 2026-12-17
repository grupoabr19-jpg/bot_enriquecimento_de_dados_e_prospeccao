import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

export type Coordinates = { latitude: string; longitude: string };

type Cache = Record<string, Coordinates>;

let cachePromise: Promise<Cache> | undefined;
let lastRequestAt = 0;
let requestsThisRun = 0;

function cachePath(): string {
  return resolve(process.env.GEOCODING_CACHE_PATH ?? "data/geocoding-cache.json");
}

async function loadCache(): Promise<Cache> {
  try {
    return JSON.parse(await readFile(cachePath(), "utf8")) as Cache;
  } catch {
    return {};
  }
}

async function cache(): Promise<Cache> {
  cachePromise ??= loadCache();
  return cachePromise;
}

function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
}

function queryKey(address: string, city: string, uf: string, cep: string): string {
  return normalize([address, city, uf, cep].join(" | "));
}

async function waitRateLimit(): Promise<void> {
  const interval = Number(process.env.GEOCODING_MIN_INTERVAL_MS ?? "1100");
  const wait = Math.max(0, interval - (Date.now() - lastRequestAt));
  if (wait > 0) await new Promise((resolveWait) => setTimeout(resolveWait, wait));
  lastRequestAt = Date.now();
}

export async function geocodeAddress(
  address: string,
  city: string,
  uf: string,
  cep: string,
): Promise<Coordinates | undefined> {
  const key = queryKey(address, city, uf, cep);
  if (!key) return undefined;

  const stored = (await cache())[key];
  if (stored) return stored;

  const maxPerRun = Number(process.env.GEOCODING_MAX_PER_RUN ?? "100");
  if (Number.isFinite(maxPerRun) && maxPerRun >= 0 && requestsThisRun >= maxPerRun) {
    return undefined;
  }

  await waitRateLimit();
  requestsThisRun++;
  const params = new URLSearchParams({
    q: [address, city, uf, "Brasil"].filter(Boolean).join(", "),
    format: "jsonv2",
    limit: "1",
    countrycodes: "br",
  });
  const url = process.env.GEOCODING_API_URL?.trim() || "https://nominatim.openstreetmap.org/search";
  const response = await fetch(`${url}?${params}`, {
    headers: { "User-Agent": "grupo-abr-prospeccao/1.0 (contato comercial)" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) return undefined;

  const result: unknown = await response.json();
  if (!Array.isArray(result) || !result[0] || typeof result[0] !== "object") {
    return undefined;
  }
  const item = result[0] as { lat?: string; lon?: string };
  if (!item.lat || !item.lon) return undefined;

  const coordinates = { latitude: item.lat, longitude: item.lon };
  const current = await cache();
  current[key] = coordinates;
  await mkdir(dirname(cachePath()), { recursive: true });
  await writeFile(cachePath(), JSON.stringify(current, null, 2), "utf8");
  return coordinates;
}
