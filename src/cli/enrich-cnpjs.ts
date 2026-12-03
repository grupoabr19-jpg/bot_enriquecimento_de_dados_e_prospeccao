import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { chromium } from "playwright-core";
import {
  CNPJ_CSV_HEADERS,
  ENRICHED_CSV_HEADERS,
  enrichCnpjs,
  normalizeCnpj,
  parseCnpjInput,
  serializeCsv,
  type EnrichedCompanyRow,
} from "./cnpj-enrichment";
import { loadLocalEnv, readCnpjsFromGoogleSheet, syncWithGoogleSheets } from "./google-sheets";

type CliOptions = {
  input?: string;
  output?: string;
  sheetId?: string;
  templatePath?: string;
  sourceSheetId?: string;
  batchSize?: number;
};

function usage(): string {
  return [
    "Uso:",
    "  pnpm enrich:cnpj -- --template [arquivo.csv]",
    "  pnpm enrich:cnpj -- --input data/cnpjs.csv [--output data/enriquecidos.csv]",
    "  pnpm enrich:cnpj -- --source-sheet-id ID_DA_BASE",
    "  pnpm enrich:cnpj -- --source-sheet-id ID_DA_BASE --batch-size 50",
    "  pnpm enrich:cnpj -- --input data/cnpjs.csv --sheet-id ID_DA_PLANILHA",
  ].join("\n");
}

function parseArgs(args: string[]): CliOptions {
  const options: CliOptions = {};
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    const next = args[index + 1];
    if (argument === "--") {
      continue;
    } else if (argument === "--template") {
      options.templatePath = next && !next.startsWith("--") ? args[++index] : "data/cnpjs.csv";
    } else if (argument === "--input" && next) {
      options.input = args[++index];
    } else if (argument === "--output" && next) {
      options.output = args[++index];
    } else if (argument === "--sheet-id" && next) {
      options.sheetId = args[++index];
    } else if (argument === "--source-sheet-id" && next) {
      options.sourceSheetId = args[++index];
    } else if (argument === "--batch-size" && next) {
      const batchSize = Number(args[++index]);
      if (!Number.isInteger(batchSize) || batchSize < 1) {
        throw new Error("--batch-size deve ser um número inteiro maior que zero.");
      }
      options.batchSize = batchSize;
    } else {
      throw new Error(`Argumento inválido: ${argument}\n${usage()}`);
    }
  }
  if (options.templatePath && (options.input || options.output || options.sourceSheetId || options.batchSize)) {
    throw new Error("--template não pode ser combinado com --input ou --output.");
  }
  return options;
}

async function writeTemplate(path: string): Promise<void> {
  const outputPath = resolve(path);
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, serializeCsv([CNPJ_CSV_HEADERS]), "utf8");
  process.stdout.write(`Modelo criado: ${outputPath}\n`);
}

async function run(options: CliOptions): Promise<void> {
  await loadLocalEnv();

  if (options.templatePath) {
    await writeTemplate(options.templatePath);
    return;
  }

  if (!options.input && !options.sourceSheetId) {
    throw new Error(`Informe --input, --source-sheet-id ou --template.\n${usage()}`);
  }

  const inputPath = options.input ? resolve(options.input) : undefined;
  const outputPath = resolve(options.output ?? "data/cnpjs-enriquecidos.csv");
  const cnpjs = options.sourceSheetId
    ? await readCnpjsFromGoogleSheet(
        options.sourceSheetId,
        process.env.GOOGLE_SOURCE_SHEET_TAB ?? "Base de clientes",
      )
    : parseCnpjInput(await readFile(inputPath!, "utf8"));
  const uniqueCnpjs = [...new Set(cnpjs.map(normalizeCnpj).filter(Boolean))];
  if (uniqueCnpjs.length === 0) {
    throw new Error("Nenhum CNPJ foi encontrado no CSV de entrada.");
  }

  const batchSize = options.batchSize ?? Number(process.env.CNPJ_BATCH_SIZE ?? 50);
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new Error("CNPJ_BATCH_SIZE deve ser um número inteiro maior que zero.");
  }

  const browser = await chromium.launch({ headless: true });
  const rows: EnrichedCompanyRow[] = [];
  try {
    const page = await browser.newPage();
    const totalBatches = Math.ceil(uniqueCnpjs.length / batchSize);
    for (let offset = 0; offset < uniqueCnpjs.length; offset += batchSize) {
      const batchNumber = Math.floor(offset / batchSize) + 1;
      const batch = uniqueCnpjs.slice(offset, offset + batchSize);
      process.stdout.write(`\nLote ${batchNumber}/${totalBatches}: ${batch.length} CNPJ(s)\n`);
      const batchRows = await enrichCnpjs(page, batch, (index, total, cnpj) => {
        process.stdout.write(`[${offset + index + 1}/${uniqueCnpjs.length}] Consultando ${cnpj}\n`);
      });
      rows.push(...batchRows);

      await mkdir(dirname(outputPath), { recursive: true });
      await writeFile(outputPath, serializeCsv([ENRICHED_CSV_HEADERS, ...rows]), "utf8");

      const spreadsheetId = options.sheetId ?? process.env.GOOGLE_SHEET_ID;
      if (spreadsheetId) {
        const result = await syncWithGoogleSheets(batchRows, spreadsheetId);
        process.stdout.write(
          `Lote ${batchNumber} gravado: ${result.appendedRows} nova(s) linha(s) em ${result.spreadsheetUrl}\n`,
        );
      }
    }
  } finally {
    await browser.close();
  }

  process.stdout.write(`CSV salvo: ${outputPath}\n`);
  process.stdout.write(
    `Consultas OK: ${rows.filter((row) => row[17] === "OK").length}; com erro: ${rows.filter((row) => row[17] !== "OK").length}.\n`,
  );

  const spreadsheetId = options.sheetId ?? process.env.GOOGLE_SHEET_ID;
  if (options.sheetId || process.env.GOOGLE_SHEET_ID) {
    if (!spreadsheetId) {
      throw new Error("Informe --sheet-id ou configure GOOGLE_SHEET_ID.");
    }
    const result = await syncWithGoogleSheets(rows, spreadsheetId);
    process.stdout.write(
      `Google Sheets: ${result.appendedRows} novas linhas gravadas em ${result.spreadsheetUrl}\n`,
    );
  }
}

const options = parseArgs(process.argv.slice(2));
run(options).catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
