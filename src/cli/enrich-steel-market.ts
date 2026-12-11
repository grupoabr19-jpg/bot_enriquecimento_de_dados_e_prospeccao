import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadLocalEnv, readGoogleSheetRange, writeGoogleSheetRanges } from "./google-sheets";
import { buildSteelMarketPlan, type SteelMarketEnrichment } from "./steel-market-logic";

const BASE_TAB = "BASE_COMERCIAL";
const MUNICIPALITY_TAB = "MERCADO_ACO_MUNICIPIOS";
const SOURCE_TAB = "FONTES_MERCADO_ACO";
const ERROR_TAB = "ERROS_ENRIQUECIMENTO_MERCADO";

function runPython(args: string[]): Promise<void> {
  return new Promise((resolveRun, reject) => {
    const child = spawn("python", args, { stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) {
        resolveRun();
      } else {
        reject(
          new Error(
            `Enriquecimento de mercado terminou com ${signal ? `sinal ${signal}` : `código ${code}`}.`,
          ),
        );
      }
    });
  });
}

async function ensureSheet(spreadsheetId: string, sheetTitle: string): Promise<void> {
  const apiUrl = process.env.GOOGLE_SHEETS_API_URL?.trim();
  const token = process.env.GOOGLE_SHEETS_API_TOKEN?.trim();
  if (!apiUrl || !token) {
    throw new Error("Configure GOOGLE_SHEETS_API_URL e GOOGLE_SHEETS_API_TOKEN.");
  }
  const response = await fetch(apiUrl.replace(/\/+$/, ""), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "ensureSheet",
      token,
      spreadsheetId,
      sheetTitle,
    }),
    signal: AbortSignal.timeout(90_000),
  });
  const body = (await response.json()) as { ok?: boolean; error?: string };
  if (!response.ok || body.ok !== true) {
    throw new Error(
      `Não foi possível criar/verificar a aba "${sheetTitle}": ${body.error ?? "erro desconhecido"}.`,
    );
  }
}

async function replaceSheet(
  spreadsheetId: string,
  sheetTitle: string,
  rows: string[][],
): Promise<void> {
  await ensureSheet(spreadsheetId, sheetTitle);
  await writeGoogleSheetRanges(spreadsheetId, [
    {
      range: `'${sheetTitle}'!A1`,
      values: rows,
    },
  ]);
}

export async function enrichSteelMarket(): Promise<void> {
  await loadLocalEnv();
  const spreadsheetId =
    process.env.GOOGLE_STEEL_SHEET_ID?.trim() ?? process.env.GOOGLE_SHEET_ID?.trim();
  if (!spreadsheetId) {
    throw new Error("GOOGLE_STEEL_SHEET_ID ou GOOGLE_SHEET_ID não configurado.");
  }
  const baseTab = process.env.GOOGLE_STEEL_BASE_TAB ?? BASE_TAB;
  const baseRows = await readGoogleSheetRange(
    spreadsheetId,
    `'${baseTab.replace(/'/g, "''")}'!A1:AZ`,
  );
  if (baseRows.length === 0) {
    throw new Error(`A aba "${baseTab}" está vazia.`);
  }

  const temporaryDirectory = await mkdtemp(join(tmpdir(), "steel-market-enrichment-"));
  const inputPath = join(temporaryDirectory, "base-comercial.csv");
  const outputPath = join(temporaryDirectory, "enrichment.json");
  try {
    const csv = [
      baseRows[0].join(";"),
      ...baseRows
        .slice(1)
        .map((row) => row.map((value) => `"${value.replace(/"/g, '""')}"`).join(";")),
    ].join("\n");
    await writeFile(inputPath, `\uFEFF${csv}`, "utf8");
    await runPython([
      resolve("scripts/steel_market_enrichment.py"),
      "--base-csv",
      inputPath,
      "--output",
      outputPath,
      "--caged-competence",
      process.env.CAGED_COMPETENCE ?? "202610",
      "--population-year",
      process.env.IBGE_POPULATION_YEAR ?? "2025",
    ]);

    const enrichment = JSON.parse(await readFile(outputPath, "utf8")) as SteelMarketEnrichment;
    const plan = buildSteelMarketPlan(baseRows, enrichment, baseTab);
    await writeGoogleSheetRanges(spreadsheetId, plan.baseWrites);
    await replaceSheet(
      spreadsheetId,
      process.env.GOOGLE_STEEL_MUNICIPALITY_TAB ?? MUNICIPALITY_TAB,
      plan.municipalityRows,
    );
    await replaceSheet(
      spreadsheetId,
      process.env.GOOGLE_STEEL_SOURCES_TAB ?? SOURCE_TAB,
      plan.sourceRows,
    );
    await replaceSheet(
      spreadsheetId,
      process.env.GOOGLE_STEEL_ERRORS_TAB ?? ERROR_TAB,
      plan.errorRows,
    );

    process.stdout.write(
      `Mercado de aço atualizado: ${plan.updatedRows} linhas comerciais, ${plan.resolvedMunicipalities} municípios resolvidos, ${plan.unresolvedMunicipalities} pendências.\n`,
    );
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

enrichSteelMarket().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
