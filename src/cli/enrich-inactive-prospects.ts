import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  appendGoogleSheetRows,
  loadLocalEnv,
  readGoogleSheetRange,
} from "./google-sheets";
import { normalizeCnpj, serializeCsv } from "./cnpj-enrichment";
import { waitBetweenBatches } from "./batch-processing";

function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
}

function headerIndex(headers: string[], ...names: string[]): number {
  const normalized = headers.map(normalize);
  return normalized.findIndex((header) => names.includes(header));
}

function cell(row: string[], index: number): string {
  return index >= 0 ? (row[index] ?? "").trim() : "";
}

function blankProspectRow(): string[] {
  return Array.from({ length: 40 }, () => "");
}

async function main(): Promise<void> {
  await loadLocalEnv();
  const spreadsheetId = process.env.GOOGLE_SHEET_ID;
  if (!spreadsheetId) throw new Error("GOOGLE_SHEET_ID não configurado.");

  const inactiveTab = process.env.GOOGLE_INACTIVE_SHEET_TAB ?? "Base de clientes inativos";
  const enrichedTab = process.env.GOOGLE_ENRICHED_SHEET_TAB ?? "Clientes Enriquecidos";
  const prospectsTab = process.env.GOOGLE_PROSPECTS_SHEET_TAB ?? "Prospects";

  const [inactiveRows, enrichedRows, prospectRows] = await Promise.all([
    readGoogleSheetRange(spreadsheetId, `'${inactiveTab}'!A1:AZ`),
    readGoogleSheetRange(spreadsheetId, `'${enrichedTab}'!A1:AZ`),
    readGoogleSheetRange(spreadsheetId, `'${prospectsTab}'!A1:AN`),
  ]);

  const inactiveHeaders = inactiveRows[0] ?? [];
  const enrichedHeaders = enrichedRows[0] ?? [];
  const prospectHeaders = prospectRows[0] ?? [];

  const inactiveCode = headerIndex(inactiveHeaders, "COD CLIENTE", "CODIGO CLIENTE");
  const inactiveName = headerIndex(inactiveHeaders, "NOME DO CLIENTE", "CLIENTE");
  const inactiveCity = headerIndex(inactiveHeaders, "CIDADE", "MUNICIPIO");
  const inactiveUf = headerIndex(inactiveHeaders, "ESTADO", "UF");
  const inactivePhone = headerIndex(inactiveHeaders, "CELULAR", "TELEFONE");
  const inactiveEmail = headerIndex(inactiveHeaders, "E MAIL", "EMAIL");

  const enrichedCode = headerIndex(enrichedHeaders, "CODIGO DO CLIENTE", "COD CLIENTE");
  const enrichedName = headerIndex(enrichedHeaders, "CLIENTE", "NOME DO CLIENTE");
  const enrichedCnpj = headerIndex(enrichedHeaders, "CNPJ", "CNPJ COMPLETO");
  const enrichedRazao = headerIndex(enrichedHeaders, "RAZAO SOCIAL", "NOME RAZAO SOCIAL");
  const enrichedFantasy = headerIndex(enrichedHeaders, "NOME FANTASIA");
  const enrichedPhone = headerIndex(enrichedHeaders, "TELEFONE", "CELULAR");
  const enrichedEmail = headerIndex(enrichedHeaders, "E MAIL", "EMAIL");
  const enrichedAddress = headerIndex(enrichedHeaders, "ENDERECO CADASTRAL", "ENDERECO COMPLETO", "OBSERVACAO");
  const enrichedCep = headerIndex(enrichedHeaders, "CEP", "CODIGO POSTAL");
  const enrichedCity = headerIndex(enrichedHeaders, "CIDADE", "MUNICIPIO");
  const enrichedUf = headerIndex(enrichedHeaders, "UF", "ESTADO");
  const enrichedCnae = headerIndex(enrichedHeaders, "CNAE PRINCIPAL");
  const enrichedCnaeDescription = headerIndex(enrichedHeaders, "DESCRICAO CNAE PRINCIPAL");
  const existingCnpj = new Set(
    prospectRows.slice(1).map((row) => normalizeCnpj(row[2] ?? "")).filter(Boolean),
  );

  const byCode = new Map<string, string[]>();
  const byName = new Map<string, string[]>();
  for (const row of enrichedRows.slice(1)) {
    const cnpj = normalizeCnpj(cell(row, enrichedCnpj));
    if (!cnpj) continue;
    const code = cell(row, enrichedCode);
    const name = normalize(cell(row, enrichedName));
    if (code) byCode.set(code, [...(byCode.get(code) ?? []), cnpj]);
    if (name) byName.set(name, [...(byName.get(name) ?? []), cnpj]);
  }

  const additions: string[][] = [];
  const unresolved: string[][] = [["Código do Cliente", "Nome", "Cidade", "UF", "Motivo"]];
  for (const row of inactiveRows.slice(1)) {
    const code = cell(row, inactiveCode);
    const name = cell(row, inactiveName);
    const city = cell(row, inactiveCity);
    const uf = cell(row, inactiveUf).toUpperCase();
    const candidates = [
      ...(byCode.get(code) ?? []),
      ...(byName.get(normalize(name)) ?? []),
    ];
    const unique = [...new Set(candidates)];
    if (unique.length !== 1) {
      unresolved.push([code, name, city, uf, unique.length ? "CORRESPONDENCIA_AMBIGUA" : "CNPJ_NAO_ENCONTRADO"]);
      continue;
    }

    const cnpj = unique[0];
    if (existingCnpj.has(cnpj)) continue;
    const enriched = enrichedRows.slice(1).find((item) => normalizeCnpj(cell(item, enrichedCnpj)) === cnpj);
    if (!enriched) continue;

    const output = blankProspectRow();
    output[2] = cnpj;
    output[3] = cell(enriched, enrichedRazao) || name;
    output[4] = cell(enriched, enrichedFantasy);
    output[5] = cell(enriched, headerIndex(enrichedHeaders, "SITUACAO CADASTRAL"));
    output[6] = cell(enriched, enrichedCnae);
    output[7] = cell(enriched, enrichedCnaeDescription);
    output[9] = "CLIENTE_INATIVO";
    output[15] = cell(enriched, enrichedCity) || city;
    output[16] = cell(enriched, enrichedUf) || uf;
    output[17] = "NOVO";
    output[18] = "Base de clientes inativos + Clientes Enriquecidos";
    output[19] = new Date().toISOString();
    output[20] = "RECUPERACAO_CLIENTE_INATIVO";
    output[21] = cell(enriched, enrichedPhone) || cell(row, inactivePhone);
    output[22] = cell(enriched, enrichedEmail) || cell(row, inactiveEmail);
    output[24] = cnpj.slice(0, 8);
    output[25] = output[6];
    output[26] = "PRINCIPAL";
    output[31] = "PENDENTE";
    output[32] = "RECUPERADO_POR_BASE_INTERNA";
    output[34] = output[15];
    output[35] = "OK";
    additions.push(output);
    existingCnpj.add(cnpj);
  }

  const sheetBatchSize = 250;
  for (let offset = 0; offset < additions.length; offset += sheetBatchSize) {
    if (offset > 0) await waitBetweenBatches("GOOGLE_SHEETS_BATCH_DELAY_MS", 300);
    await appendGoogleSheetRows(
      spreadsheetId,
      prospectsTab,
      additions.slice(offset, offset + sheetBatchSize),
    );
  }

  const outputPath = resolve(process.env.INACTIVE_UNRESOLVED_OUTPUT ?? "data/inativos-cnpj-pendentes.csv");
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, serializeCsv(unresolved), "utf8");

  console.log(`Inativos lidos: ${inactiveRows.length - 1}`);
  console.log(`Prospects recuperados: ${additions.length}`);
  console.log(`Pendências sem correspondência única: ${unresolved.length - 1}`);
  console.log(`Relatório: ${outputPath}`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
