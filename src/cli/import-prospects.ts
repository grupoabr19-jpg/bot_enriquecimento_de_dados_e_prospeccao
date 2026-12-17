import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  appendGoogleSheetRows,
  loadLocalEnv,
  readCnpjsFromGoogleSheet,
  readGoogleSheetRange,
} from "./google-sheets";
import {
  fetchCnpjCompany,
  stringValue,
  type CnpjCompany,
} from "./cnpj-api";
import { serializeCsv } from "./cnpj-enrichment";
import { waitBetweenBatches } from "./batch-processing";
import {
  excludeKnownProspects,
  parseProspectCsv,
  type ReceitaProspect,
} from "./prospect-import-logic";

const API_CONCURRENCY = 5;

function runCommercialSync(): Promise<void> {
  const scriptPath = resolve("dist/cli/sync-commercial-prospects.js");
  return new Promise((resolveSync, reject) => {
    const child = spawn(process.execPath, [scriptPath], { stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) {
        resolveSync();
      } else {
        reject(
          new Error(
            `Sincronização comercial terminou com ${signal ? `sinal ${signal}` : `código ${code}`}.`,
          ),
        );
      }
    });
  });
}

function uniqueValues(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function apiSecondaryCnaes(company: CnpjCompany): string[] {
  if (!Array.isArray(company.cnaes_secundarios)) return [];
  return company.cnaes_secundarios.flatMap((item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    return [stringValue((item as Record<string, unknown>).codigo)];
  });
}

function mapProspect(
  candidate: ReceitaProspect,
  company: CnpjCompany,
  source: string,
): string[] {
  const address = [
    company.logradouro,
    company.numero,
    company.complemento,
    company.bairro,
    company.cep,
  ]
    .map(stringValue)
    .filter(Boolean)
    .join(", ");
  const cnaes = uniqueValues([
    candidate.cnaePrincipal,
    ...candidate.cnaesSecundarios,
    ...apiSecondaryCnaes(company),
  ]);
  const phones = uniqueValues([
    company.ddd_telefone_1,
    company.ddd_telefone_2,
  ].map(stringValue));

  return [
    "",
    "",
    candidate.cnpj,
    stringValue(company.razao_social),
    stringValue(company.nome_fantasia) || candidate.nomeFantasia,
    stringValue(company.descricao_situacao_cadastral),
    stringValue(company.cnae_fiscal) || candidate.cnaePrincipal,
    stringValue(company.cnae_fiscal_descricao),
    cnaes.join(" | "),
    "VAREJO",
    "",
    "",
    "",
    "",
    "",
    stringValue(company.municipio),
    stringValue(company.uf) || candidate.uf,
    "NOVO",
    `Receita Federal / ${source}`,
    new Date().toISOString(),
    address,
    phones.join(" | ") || candidate.telefone,
    stringValue(company.email) || candidate.email,
  ];
}

export async function importProspects(inputPath: string): Promise<void> {
  await loadLocalEnv();
  const spreadsheetId = process.env.GOOGLE_SHEET_ID;
  const sourceSheetId = process.env.GOOGLE_SOURCE_SHEET_ID;
  if (!spreadsheetId) {
    throw new Error("GOOGLE_SHEET_ID não configurado.");
  }
  if (!sourceSheetId) {
    throw new Error("GOOGLE_SOURCE_SHEET_ID não configurado.");
  }
  if (sourceSheetId === spreadsheetId) {
    throw new Error(
      "A planilha da base de clientes deve ser diferente da planilha de destino.",
    );
  }

  const parsed = parseProspectCsv(await readFile(inputPath, "utf8"));
  const prospectsTab = process.env.GOOGLE_PROSPECTS_SHEET_TAB ?? "Prospects";
  const clientsTab =
    process.env.GOOGLE_ENRICHED_SHEET_TAB ?? "Clientes Enriquecidos";
  const [sourceCustomers, enrichedCustomers, existingProspects] =
    await Promise.all([
      readCnpjsFromGoogleSheet(
        sourceSheetId,
        process.env.GOOGLE_SOURCE_SHEET_TAB ?? "Base de clientes",
      ),
      readGoogleSheetRange(
        spreadsheetId,
        `'${clientsTab.replace(/'/g, "''")}'!C2:C`,
      ),
      readGoogleSheetRange(
        spreadsheetId,
        `'${prospectsTab.replace(/'/g, "''")}'!C2:C`,
      ),
    ]);
  const excluded = excludeKnownProspects(
    parsed.candidates,
    [
      ...sourceCustomers,
      ...enrichedCustomers.map((row) => row[0] ?? ""),
    ],
    existingProspects.map((row) => row[0] ?? ""),
  );
  const fresh: string[][] = [];
  const failed: Array<{ cnpj: string; error: string }> = [];

  for (let offset = 0; offset < excluded.fresh.length; offset += API_CONCURRENCY) {
    if (offset > 0) await waitBetweenBatches("PROSPECT_API_BATCH_DELAY_MS", 1000);
    const batch = excluded.fresh.slice(offset, offset + API_CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (candidate) => ({
        candidate,
        result: await fetchCnpjCompany(candidate.cnpj),
      })),
    );
    for (const { candidate, result } of results) {
      if (result.company) {
        fresh.push(
          mapProspect(
            candidate,
            result.company,
            result.source ?? "Fonte cadastral",
          ),
        );
      } else {
        failed.push({ cnpj: candidate.cnpj, error: result.error ?? "BRASILAPI_ERRO" });
      }
    }
  }

  if (fresh.length > 0) {
    await appendGoogleSheetRows(spreadsheetId, prospectsTab, fresh);
  }

  const failuresPath = resolve(
    process.env.PROSPECT_FAILURES_OUTPUT ?? "data/prospects-api-falhas.csv",
  );
  await mkdir(dirname(failuresPath), { recursive: true });
  const failureRows = [
    ["CNPJ", "Erro", "Data da Tentativa"],
    ...failed.map((failure) => [
      failure.cnpj,
      failure.error,
      new Date().toISOString(),
    ]),
  ];
  await writeFile(failuresPath, serializeCsv(failureRows), "utf8");

  for (const failure of failed) {
    process.stderr.write(
      `${failure.cnpj}: não publicado; ${failure.error}. Será tentado novamente na próxima execução.\n`,
    );
  }
  await runCommercialSync();
  process.stdout.write(
    [
      `Candidatos válidos: ${parsed.candidates.length}`,
      `inválidos: ${parsed.invalidCnpjs}`,
      `inativos: ${parsed.inactive}`,
      `duplicados no arquivo: ${parsed.duplicateCnpjs}`,
      `clientes já existentes: ${excluded.existingCustomers}`,
      `prospects já existentes: ${excluded.existingProspects}`,
      `enriquecidos e gravados: ${fresh.length}`,
      `falhas de enriquecimento não publicadas: ${failed.length}`,
      `relatório de falhas: ${failuresPath}`,
    ].join("; ") + "\n",
  );
}

async function main(): Promise<void> {
  const inputPath = process.argv
    .slice(2)
    .find((value) => value !== "--");
  if (!inputPath) {
    throw new Error(
      "Informe o CSV gerado pela descoberta, por exemplo: pnpm prospect:import -- data/prospects-varejo.csv",
    );
  }
  await importProspects(resolve(inputPath));
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
