import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fetchCnpjCompany, stringValue, type CnpjCompany } from "./cnpj-api";
import { normalizeCnpj, serializeCsv } from "./cnpj-enrichment";
import { lookupCepByStreet, planCommercialAddressSync } from "./commercial-address-sync";
import { loadLocalEnv, readGoogleSheetRange, writeGoogleSheetRanges } from "./google-sheets";

const API_CONCURRENCY = 5;

type LookupResult = {
  cnpj: string;
  company?: CnpjCompany;
  error?: string;
};

function quoteSheetTitle(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

function normalizeHeader(value: string | undefined): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function findHeaderRow(rows: string[][]): number {
  return rows.findIndex((row) => {
    const headers = row.map(normalizeHeader);
    return (
      headers.some((header) => ["cnpj", "cnpjcompleto"].includes(header)) &&
      headers.some((header) => ["cep", "codigopostal"].includes(header)) &&
      headers.some((header) =>
        ["endereco", "enderecocadastral", "enderecocompleto"].includes(header),
      )
    );
  });
}

function validCep(value: unknown): string {
  const digits = stringValue(value).replace(/\D/g, "");
  return /^\d{8}$/.test(digits) ? digits : "";
}

async function lookupBatch(cnpjs: string[]): Promise<LookupResult[]> {
  const results: LookupResult[] = [];
  for (let offset = 0; offset < cnpjs.length; offset += API_CONCURRENCY) {
    const batch = cnpjs.slice(offset, offset + API_CONCURRENCY);
    results.push(
      ...(await Promise.all(
        batch.map(async (cnpj): Promise<LookupResult> => {
          const result = await fetchCnpjCompany(cnpj, "Minha Receita");
          return {
            cnpj,
            company: result.company,
            error: result.error,
          };
        }),
      )),
    );
    const processed = Math.min(offset + batch.length, cnpjs.length);
    if (processed % 100 === 0 || processed === cnpjs.length) {
      process.stdout.write(`Consultas cadastrais: ${processed}/${cnpjs.length}\n`);
    }
  }
  return results;
}

async function main(): Promise<void> {
  await loadLocalEnv();
  const spreadsheetId = process.env.GOOGLE_SHEET_ID;
  if (!spreadsheetId) {
    throw new Error("GOOGLE_SHEET_ID não configurado.");
  }
  const sheetTitle = process.env.GOOGLE_COMMERCIAL_SHEET_TAB ?? "Prospecção Comercial";
  const quotedTitle = quoteSheetTitle(sheetTitle);
  const preview = await readGoogleSheetRange(spreadsheetId, `${quotedTitle}!A1:AZ10`);
  const headerIndex = findHeaderRow(preview);
  if (headerIndex < 0) {
    throw new Error(
      `Não encontrei cabeçalho com CNPJ, Endereço e CEP na aba "${sheetTitle}". Nenhum dado foi gravado.`,
    );
  }
  const headers = preview[headerIndex];
  const firstDataRowNumber = headerIndex + 2;
  const rows = await readGoogleSheetRange(
    spreadsheetId,
    `${quotedTitle}!A${firstDataRowNumber}:AZ`,
  );
  const cnpjColumn = headers.findIndex((header) =>
    ["cnpj", "cnpjcompleto"].includes(normalizeHeader(header)),
  );
  if (cnpjColumn < 0) {
    throw new Error(`A aba "${sheetTitle}" não possui uma coluna CNPJ.`);
  }

  const cnpjs = [
    ...new Set(
      rows.map((row) => normalizeCnpj(row[cnpjColumn] ?? "")).filter((cnpj) => cnpj.length === 14),
    ),
  ];
  if (cnpjs.length === 0) {
    process.stdout.write("Nenhum CNPJ válido encontrado; nada foi alterado.\n");
    return;
  }

  const lookups = await lookupBatch(cnpjs);
  const companiesByCnpj = new Map<string, CnpjCompany>();
  const failures: Array<{ cnpj: string; error: string }> = [];
  const cepByCnpj = new Map<string, string>();

  for (const result of lookups) {
    if (!result.company) {
      failures.push({
        cnpj: result.cnpj,
        error: result.error ?? "FALHA_SEM_DETALHE",
      });
      continue;
    }
    companiesByCnpj.set(result.cnpj, result.company);
    if (validCep(result.company.cep)) continue;

    const viaCep = await lookupCepByStreet(
      stringValue(result.company.uf),
      stringValue(result.company.municipio),
      stringValue(result.company.logradouro),
      stringValue(result.company.bairro),
    );
    if (viaCep.cep) {
      cepByCnpj.set(result.cnpj, viaCep.cep);
    } else {
      failures.push({
        cnpj: result.cnpj,
        error: viaCep.error ?? "CEP_NAO_LOCALIZADO",
      });
    }
  }

  const plan = planCommercialAddressSync(
    headers,
    rows,
    firstDataRowNumber,
    companiesByCnpj,
    cepByCnpj,
    sheetTitle,
  );
  await writeGoogleSheetRanges(spreadsheetId, plan.writes);

  const failuresPath = resolve(
    process.env.COMMERCIAL_ADDRESS_FAILURES_OUTPUT ??
      "data/prospeccao-comercial-enderecos-falhas.csv",
  );
  await mkdir(dirname(failuresPath), { recursive: true });
  await writeFile(
    failuresPath,
    serializeCsv([["CNPJ", "Erro"], ...failures.map((failure) => [failure.cnpj, failure.error])]),
    "utf8",
  );

  process.stdout.write(
    [
      `CNPJs consultados: ${cnpjs.length}`,
      `encontrados em fonte cadastral: ${companiesByCnpj.size}`,
      `linhas atualizadas: ${plan.updatedRows}`,
      `endereços corrigidos/completados: ${plan.addressUpdated}`,
      `CEPs preenchidos: ${plan.cepFilled}`,
      `cidades preenchidas: ${plan.cityFilled}`,
      `UFs preenchidas: ${plan.ufFilled}`,
      `pendências/falhas registradas: ${failures.length}`,
      `relatório: ${failuresPath}`,
    ].join("; ") + "\n",
  );
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
