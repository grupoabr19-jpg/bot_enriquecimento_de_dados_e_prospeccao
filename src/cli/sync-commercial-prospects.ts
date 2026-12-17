import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fetchCnpjCompany, stringValue, type CnpjCompany } from "./cnpj-api";
import {
  extractCep,
  missingCommercialFields,
  normalizeCep,
  streetFromAddress,
  type CommercialProspectRecord,
} from "./commercial-prospect-sync-logic";
import { lookupCepByStreet } from "./commercial-address-sync";
import { applyCnaeClassification, classifyCustomerType } from "./cnae-segment-logic";
import { geocodeAddress } from "./geocoding";
import { waitBetweenBatches } from "./batch-processing";
import { isValidCnpj, normalizeCnpj, serializeCsv } from "./cnpj-enrichment";
import {
  appendGoogleSheetRows,
  clearGoogleSheetRanges,
  loadLocalEnv,
  readCnpjsFromGoogleSheet,
  readGoogleSheetRange,
  writeGoogleSheetRanges,
  type GoogleSheetValueWrite,
} from "./google-sheets";

const API_CONCURRENCY = 5;

type SheetRow = {
  rowNumber: number;
  values: string[];
};

type SyncCandidate = {
  cnpj: string;
  raw?: SheetRow;
  commercial?: SheetRow;
};

type RawStatusUpdate = {
  rowNumber: number;
  decision: string;
  reason: string;
};

function normalizeHeader(value: string | undefined): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function columnName(index: number): string {
  let column = "";
  let value = index + 1;
  while (value > 0) {
    const remainder = (value - 1) % 26;
    column = String.fromCharCode(65 + remainder) + column;
    value = Math.floor((value - 1) / 26);
  }
  return column;
}

function quoteSheetTitle(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

function findHeaderRow(rows: string[][], requiredHeaders: string[][]): number {
  return rows.findIndex((row) => {
    const normalized = row.map(normalizeHeader);
    return requiredHeaders.every((aliases) =>
      normalized.some((header) => aliases.includes(header)),
    );
  });
}

function findColumn(headers: string[], ...aliases: string[]): number {
  return headers.findIndex((header) => aliases.includes(normalizeHeader(header)));
}

function value(row: string[], column: number): string {
  return column < 0 ? "" : (row[column] ?? "").trim();
}

function fieldsFromRaw(headers: string[], row: string[], cnpj: string): CommercialProspectRecord {
  const addressColumn = findColumn(
    headers,
    "observacao",
    "enderecocadastral",
    "endereco",
    "enderecocompleto",
  );
  const endereco = value(row, addressColumn);
  return {
    cnpj,
    cnaePrincipal: value(row, findColumn(headers, "cnaeprincipal")),
    razaoSocial: value(row, findColumn(headers, "razaosocial", "nomerazaosocial")),
    telefone: value(row, findColumn(headers, "telefone")),
    email: value(row, findColumn(headers, "email")),
    segmento:
      value(row, findColumn(headers, "segmentoprovavel")) ||
      value(row, findColumn(headers, "segmento")),
    score: "",
    produtos:
      value(row, findColumn(headers, "familiassugeridas", "produtosprovaveis")) ||
      value(row, findColumn(headers, "produtoscomprados")),
    endereco,
    cidade:
      value(row, findColumn(headers, "cidaderesolvida")) ||
      value(row, findColumn(headers, "cidade", "municipio")),
    uf: value(row, findColumn(headers, "uf", "estado")).toUpperCase(),
    cep:
      normalizeCep(value(row, findColumn(headers, "cep", "codigopostal"))) || extractCep(endereco),
    tipoCliente: value(row, findColumn(headers, "tipodecliente", "tipocliente")),
    latitude: value(row, findColumn(headers, "latitude", "lat")),
    longitude: value(row, findColumn(headers, "longitude", "lon", "lng")),
  };
}

function fieldsFromCommercial(
  headers: string[],
  row: string[],
  cnpj: string,
): CommercialProspectRecord {
  return {
    cnpj,
    cnaePrincipal: "",
    razaoSocial: value(row, findColumn(headers, "razaosocial", "nomerazaosocial")),
    telefone: value(row, findColumn(headers, "telefone")),
    email: value(row, findColumn(headers, "email")),
    segmento: value(row, findColumn(headers, "segmento")),
    score: value(row, findColumn(headers, "scorepotencialdeconsumo", "score")),
    produtos: value(row, findColumn(headers, "produtosprovaveis", "familiassugeridas")),
    endereco: value(row, findColumn(headers, "enderecocadastral", "endereco", "enderecocompleto")),
    cidade: value(row, findColumn(headers, "cidade", "municipio")),
    uf: value(row, findColumn(headers, "uf", "estado")).toUpperCase(),
    cep:
      normalizeCep(value(row, findColumn(headers, "cep", "codigopostal"))) ||
      extractCep(
        value(row, findColumn(headers, "enderecocadastral", "endereco", "enderecocompleto")),
      ),
    tipoCliente: value(row, findColumn(headers, "tipodecliente", "tipocliente")),
    latitude: value(row, findColumn(headers, "latitude", "lat")),
    longitude: value(row, findColumn(headers, "longitude", "lon", "lng")),
  };
}

function mergeRecords(
  raw: CommercialProspectRecord | undefined,
  commercial: CommercialProspectRecord | undefined,
): CommercialProspectRecord {
  return {
    cnpj: raw?.cnpj ?? commercial?.cnpj ?? "",
    cnaePrincipal: raw?.cnaePrincipal || commercial?.cnaePrincipal || "",
    razaoSocial: commercial?.razaoSocial || raw?.razaoSocial || "",
    telefone: commercial?.telefone || raw?.telefone || "",
    email: commercial?.email || raw?.email || "",
    segmento: commercial?.segmento || raw?.segmento || "",
    score: commercial?.score || raw?.score || "",
    produtos: commercial?.produtos || raw?.produtos || "",
    endereco: commercial?.endereco || raw?.endereco || "",
    cidade: commercial?.cidade || raw?.cidade || "",
    uf: commercial?.uf || raw?.uf || "",
    cep:
      normalizeCep(commercial?.cep ?? "") ||
      normalizeCep(raw?.cep ?? "") ||
      extractCep(commercial?.endereco ?? "") ||
      extractCep(raw?.endereco ?? ""),
    tipoCliente: commercial?.tipoCliente || raw?.tipoCliente || "",
    latitude: commercial?.latitude || raw?.latitude || "",
    longitude: commercial?.longitude || raw?.longitude || "",
  };
}

function officialAddress(company: CnpjCompany): string {
  return [company.logradouro, company.numero, company.complemento, company.bairro]
    .map(stringValue)
    .filter(Boolean)
    .join(", ");
}

function normalizedAddress(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function enrichRecord(
  record: CommercialProspectRecord,
  company: CnpjCompany,
): CommercialProspectRecord {
  const streetAddress = officialAddress(company);
  const street = stringValue(company.logradouro);
  const addressHasStreet =
    street.length >= 3 && normalizedAddress(record.endereco).includes(normalizedAddress(street));

  return {
    ...record,
    razaoSocial: stringValue(company.razao_social) || record.razaoSocial,
    telefone:
      record.telefone ||
      [company.ddd_telefone_1, company.ddd_telefone_2].map(stringValue).filter(Boolean).join(" | "),
    email: record.email || stringValue(company.email),
    endereco:
      streetAddress && (!record.endereco || !addressHasStreet) ? streetAddress : record.endereco,
    cidade: record.cidade || stringValue(company.municipio),
    uf: record.uf || stringValue(company.uf).toUpperCase(),
    cep: normalizeCep(record.cep) || normalizeCep(stringValue(company.cep)),
  };
}

function buildCommercialRow(headers: string[], record: CommercialProspectRecord): string[] {
  const fields = new Map<string, string>([
    ["razaosocial", record.razaoSocial],
    ["nomerazaosocial", record.razaoSocial],
    ["cnpj", record.cnpj],
    ["cnpjcompleto", record.cnpj],
    ["telefone", record.telefone],
    ["email", record.email],
    ["segmento", record.segmento],
    ["scorepotencialdeconsumo", record.score],
    ["score", record.score],
    ["produtosprovaveis", record.produtos],
    ["familiassugeridas", record.produtos],
    ["endereco", record.endereco],
    ["enderecocadastral", record.endereco],
    ["enderecocompleto", record.endereco],
    ["cidade", record.cidade],
    ["municipio", record.cidade],
    ["uf", record.uf],
    ["estado", record.uf],
    ["cep", record.cep],
    ["codigopostal", record.cep],
    ["tipodecliente", record.tipoCliente ?? ""],
    ["tipocliente", record.tipoCliente ?? ""],
    ["latitude", record.latitude ?? ""],
    ["longitude", record.longitude ?? ""],
  ]);
  return headers.map((header) => fields.get(normalizeHeader(header)) ?? "");
}

function planExistingRowWrites(
  headers: string[],
  row: string[],
  rowNumber: number,
  record: CommercialProspectRecord,
  sheetTitle: string,
): GoogleSheetValueWrite[] {
  const fields = buildCommercialRow(headers, record);
  const title = quoteSheetTitle(sheetTitle);
  const writes: GoogleSheetValueWrite[] = [];
  for (let column = 0; column < headers.length; column++) {
    const proposed = fields[column];
    if (!proposed || proposed === (row[column] ?? "").trim()) continue;
    writes.push({
      range: `${title}!${columnName(column)}${rowNumber}`,
      values: [[proposed]],
    });
  }
  return writes;
}

async function lookupRecord(
  record: CommercialProspectRecord,
): Promise<{ record: CommercialProspectRecord; error?: string }> {
  const lookup = await fetchCnpjCompany(record.cnpj, "Minha Receita");
  if (!lookup.company) {
    const viaCep = await lookupCepByStreet(
      record.uf,
      record.cidade,
      streetFromAddress(record.endereco),
      "",
    );
    if (viaCep.cep) {
      return {
        record: { ...record, cep: normalizeCep(viaCep.cep) },
      };
    }
    return {
      record,
      error: [lookup.error ?? "FONTE_CADASTRAL_SEM_DADOS", viaCep.error].filter(Boolean).join("; "),
    };
  }

  let enriched = enrichRecord(record, lookup.company);
  if (!normalizeCep(enriched.cep)) {
    const viaCep = await lookupCepByStreet(
      stringValue(lookup.company.uf) || enriched.uf,
      stringValue(lookup.company.municipio) || enriched.cidade,
      stringValue(lookup.company.logradouro) || streetFromAddress(enriched.endereco),
      stringValue(lookup.company.bairro),
    );
    if (viaCep.cep) {
      enriched = { ...enriched, cep: normalizeCep(viaCep.cep) };
    } else {
      return {
        record: enriched,
        error: viaCep.error ?? "CEP_NAO_LOCALIZADO",
      };
    }
  }
  return { record: enriched };
}

async function lookupIncomplete(
  candidates: Array<{ cnpj: string; record: CommercialProspectRecord }>,
): Promise<Map<string, { record: CommercialProspectRecord; error?: string }>> {
  const results = new Map<string, { record: CommercialProspectRecord; error?: string }>();
  for (let offset = 0; offset < candidates.length; offset += API_CONCURRENCY) {
    if (offset > 0) await waitBetweenBatches("PROSPECT_API_BATCH_DELAY_MS", 1000);
    const batch = candidates.slice(offset, offset + API_CONCURRENCY);
    const batchResults = await Promise.all(
      batch.map(async ({ cnpj, record }) => ({
        cnpj,
        result: await lookupRecord(record),
      })),
    );
    for (const { cnpj, result } of batchResults) {
      results.set(cnpj, result);
    }
    const processed = Math.min(offset + batch.length, candidates.length);
    if (processed % 100 === 0 || processed === candidates.length) {
      process.stdout.write(`Enriquecimentos comerciais: ${processed}/${candidates.length}\n`);
    }
  }
  return results;
}

async function main(): Promise<void> {
  await loadLocalEnv();
  const spreadsheetId = process.env.GOOGLE_SHEET_ID;
  const sourceSheetId = process.env.GOOGLE_SOURCE_SHEET_ID;
  if (!spreadsheetId || !sourceSheetId) {
    throw new Error("GOOGLE_SHEET_ID e GOOGLE_SOURCE_SHEET_ID precisam estar configurados.");
  }
  if (spreadsheetId === sourceSheetId) {
    throw new Error("A planilha da base de clientes deve ser diferente da planilha de destino.");
  }

  const prospectsTab = process.env.GOOGLE_PROSPECTS_SHEET_TAB ?? "Prospects";
  const enrichedTab = process.env.GOOGLE_ENRICHED_SHEET_TAB ?? "Clientes Enriquecidos";
  const sourceTab = process.env.GOOGLE_SOURCE_SHEET_TAB ?? "Base de clientes";
  const commercialTab = process.env.GOOGLE_COMMERCIAL_SHEET_TAB ?? "Prospecção Comercial";
  const prospectsTitle = quoteSheetTitle(prospectsTab);
  const commercialTitle = quoteSheetTitle(commercialTab);

  const [prospectsRows, sourceCnpjs, enrichedCnpjs, commercialPreview] = await Promise.all([
    readGoogleSheetRange(spreadsheetId, `${prospectsTitle}!A1:AZ`),
    readCnpjsFromGoogleSheet(sourceSheetId, sourceTab),
    readCnpjsFromGoogleSheet(spreadsheetId, enrichedTab),
    readGoogleSheetRange(spreadsheetId, `${commercialTitle}!A1:AZ10`),
  ]);

  const prospectsHeaderIndex = findHeaderRow(prospectsRows.slice(0, 10), [
    ["cnpj", "cnpjcompleto"],
  ]);
  if (prospectsHeaderIndex < 0) {
    throw new Error(`A aba "${prospectsTab}" não possui uma coluna CNPJ.`);
  }
  const prospectsHeaders = prospectsRows[prospectsHeaderIndex];
  const prospectsCnpjColumn = findColumn(prospectsHeaders, "cnpj", "cnpjcompleto");
  const decisionColumn = findColumn(prospectsHeaders, "decisao");
  const reasonColumn = findColumn(prospectsHeaders, "motivo");
  if (decisionColumn < 0 || reasonColumn < 0) {
    throw new Error(
      `A aba "${prospectsTab}" precisa ter colunas Decisão e Motivo para registrar exclusões com auditoria.`,
    );
  }

  const commercialHeaderIndex = findHeaderRow(commercialPreview, [
    ["cnpj", "cnpjcompleto"],
    ["cep", "codigopostal"],
    ["endereco", "enderecocadastral", "enderecocompleto"],
  ]);
  if (commercialHeaderIndex < 0) {
    throw new Error(`A aba "${commercialTab}" precisa ter cabeçalhos CNPJ, Endereço e CEP.`);
  }
  const commercialHeaders = commercialPreview[commercialHeaderIndex];
  const commercialFirstDataRow = commercialHeaderIndex + 2;
  const commercialRows = await readGoogleSheetRange(
    spreadsheetId,
    `${commercialTitle}!A${commercialFirstDataRow}:AZ`,
  );
  const cnpjCommercialColumn = findColumn(commercialHeaders, "cnpj", "cnpjcompleto");
  const requiredCommercialColumns = [
    findColumn(commercialHeaders, "razaosocial", "nomerazaosocial"),
    findColumn(commercialHeaders, "enderecocadastral", "endereco", "enderecocompleto"),
    findColumn(commercialHeaders, "cidade", "municipio"),
    findColumn(commercialHeaders, "uf", "estado"),
    findColumn(commercialHeaders, "cep", "codigopostal"),
  ];
  if (cnpjCommercialColumn < 0 || requiredCommercialColumns.some((index) => index < 0)) {
    throw new Error(`A aba "${commercialTab}" não possui todas as colunas obrigatórias.`);
  }

  const customers = new Set([...sourceCnpjs, ...enrichedCnpjs].map(normalizeCnpj).filter(Boolean));
  const targetRowsByCnpj = new Map<string, SheetRow[]>();
  for (let index = 0; index < commercialRows.length; index++) {
    const row = commercialRows[index];
    const cnpj = normalizeCnpj(row[cnpjCommercialColumn] ?? "");
    if (!cnpj) continue;
    const entry = {
      rowNumber: commercialFirstDataRow + index,
      values: row,
    };
    targetRowsByCnpj.set(cnpj, [...(targetRowsByCnpj.get(cnpj) ?? []), entry]);
  }

  const rawByCnpj = new Map<string, { sheetRow: SheetRow; fields: CommercialProspectRecord }>();
  const statusUpdates = new Map<number, RawStatusUpdate>();
  let duplicateCustomers = 0;
  let invalidRaw = 0;

  for (let index = prospectsHeaderIndex + 1; index < prospectsRows.length; index++) {
    const row = prospectsRows[index];
    const cnpj = normalizeCnpj(row[prospectsCnpjColumn] ?? "");
    if (!cnpj) continue;
    const rowNumber = index + 1;
    if (!isValidCnpj(cnpj)) {
      invalidRaw++;
      statusUpdates.set(rowNumber, {
        rowNumber,
        decision: "EXCLUIDO_INCOMPLETO",
        reason: "CNPJ_INVALIDO",
      });
      continue;
    }
    if (rawByCnpj.has(cnpj)) {
      statusUpdates.set(rowNumber, {
        rowNumber,
        decision: "EXCLUIDO_DUPLICADO",
        reason: "CNPJ_DUPLICADO_NA_ABA_PROSPECTS",
      });
      continue;
    }

    const sheetRow = { rowNumber, values: row };
    const fields = fieldsFromRaw(prospectsHeaders, row, cnpj);
    rawByCnpj.set(cnpj, { sheetRow, fields });
    if (customers.has(cnpj)) {
      duplicateCustomers++;
      statusUpdates.set(rowNumber, {
        rowNumber,
        decision: "EXCLUIDO_DUPLICADO",
        reason: "CLIENTE_EXISTENTE",
      });
    }
  }

  const clearRowNumbers = new Set<number>();
  const targetByCnpj = new Map<string, SheetRow>();
  for (const [cnpj, targetRows] of targetRowsByCnpj) {
    if (customers.has(cnpj) || !isValidCnpj(cnpj)) {
      for (const target of targetRows) clearRowNumbers.add(target.rowNumber);
      continue;
    }
    targetByCnpj.set(cnpj, targetRows[0]);
    for (const duplicate of targetRows.slice(1)) {
      clearRowNumbers.add(duplicate.rowNumber);
    }
  }

  const candidates: SyncCandidate[] = [];
  for (const [cnpj, raw] of rawByCnpj) {
    if (customers.has(cnpj)) {
      for (const target of targetRowsByCnpj.get(cnpj) ?? []) {
        clearRowNumbers.add(target.rowNumber);
      }
      continue;
    }
    candidates.push({
      cnpj,
      raw: raw.sheetRow,
      commercial: targetByCnpj.get(cnpj),
    });
  }
  for (const [cnpj, commercial] of targetByCnpj) {
    if (rawByCnpj.has(cnpj) || customers.has(cnpj)) continue;
    candidates.push({ cnpj, commercial });
  }

  const pendingLookups: Array<{
    cnpj: string;
    record: CommercialProspectRecord;
  }> = [];
  const candidateRecords = new Map<
    string,
    { candidate: SyncCandidate; record: CommercialProspectRecord }
  >();
  for (const candidate of candidates) {
    const raw = candidate.raw ? rawByCnpj.get(candidate.cnpj)?.fields : undefined;
    const commercial = candidate.commercial
      ? fieldsFromCommercial(commercialHeaders, candidate.commercial.values, candidate.cnpj)
      : undefined;
    let record = applyCnaeClassification(mergeRecords(raw, commercial));
    if (!record.tipoCliente || record.tipoCliente === "REVISAO") {
      record = {
        ...record,
        tipoCliente: classifyCustomerType(record.segmento, record.cnaePrincipal ?? ""),
      };
    }
    if (!record.latitude || !record.longitude) {
      const coordinates = await geocodeAddress(
        record.endereco,
        record.cidade,
        record.uf,
        record.cep,
      );
      if (coordinates) {
        record = { ...record, ...coordinates };
      }
    }
    candidateRecords.set(candidate.cnpj, { candidate, record });
    if (missingCommercialFields(record).length > 0) {
      pendingLookups.push({ cnpj: candidate.cnpj, record });
    }
  }

  const lookupResults = await lookupIncomplete(pendingLookups);
  const writes: GoogleSheetValueWrite[] = [];
  const appendRows: string[][] = [];
  const failures: Array<{ cnpj: string; motivo: string }> = [];
  let completedCount = 0;
  let removedIncomplete = 0;
  let appendedCount = 0;
  let updatedCount = 0;

  for (const [cnpj, { candidate, record: initialRecord }] of candidateRecords) {
    const result = lookupResults.get(cnpj);
    const record = result?.record ?? initialRecord;
    const missing = missingCommercialFields(record);
    if (missing.length > 0) {
      if (candidate.commercial) {
        clearRowNumbers.add(candidate.commercial.rowNumber);
        removedIncomplete++;
      }
      failures.push({
        cnpj,
        motivo: [result?.error, ...missing].filter(Boolean).join(" | "),
      });
      if (candidate.raw) {
        statusUpdates.set(candidate.raw.rowNumber, {
          rowNumber: candidate.raw.rowNumber,
          decision: "EXCLUIDO_INCOMPLETO",
          reason: missing.join(","),
        });
      }
      continue;
    }

    completedCount++;
    if (candidate.commercial) {
      const rowWrites = planExistingRowWrites(
        commercialHeaders,
        candidate.commercial.values,
        candidate.commercial.rowNumber,
        record,
        commercialTab,
      );
      if (rowWrites.length > 0) {
        writes.push(...rowWrites);
        updatedCount++;
      }
    } else {
      appendRows.push(buildCommercialRow(commercialHeaders, record));
      appendedCount++;
    }
    if (candidate.raw) {
      const currentDecision = value(candidate.raw.values, decisionColumn);
      if (
        !currentDecision ||
        ["excluido", "excluidoincompleto"].includes(normalizeHeader(currentDecision))
      ) {
        statusUpdates.set(candidate.raw.rowNumber, {
          rowNumber: candidate.raw.rowNumber,
          decision: "PUBLICADO",
          reason: "DADOS_OBRIGATORIOS_COMPLETOS",
        });
      }
    }
  }

  const rawStatusWrites: GoogleSheetValueWrite[] = [];
  const rawTitle = quoteSheetTitle(prospectsTab);
  const decisionColumnLetter = columnName(decisionColumn);
  const reasonColumnLetter = columnName(reasonColumn);
  for (const status of statusUpdates.values()) {
    const currentRawRow = prospectsRows[status.rowNumber - 1] ?? [];
    if (value(currentRawRow, decisionColumn) !== status.decision) {
      rawStatusWrites.push({
        range: `${rawTitle}!${decisionColumnLetter}${status.rowNumber}`,
        values: [[status.decision]],
      });
    }
    if (value(currentRawRow, reasonColumn) !== status.reason) {
      rawStatusWrites.push({
        range: `${rawTitle}!${reasonColumnLetter}${status.rowNumber}`,
        values: [[status.reason]],
      });
    }
  }

  const failuresPath = resolve(
    process.env.COMMERCIAL_SYNC_FAILURES_OUTPUT ?? "data/prospeccao-comercial-incompletos.csv",
  );
  await mkdir(dirname(failuresPath), { recursive: true });
  await writeFile(
    failuresPath,
    serializeCsv([
      ["CNPJ", "Campos ausentes/erro"],
      ...failures.map((failure) => [failure.cnpj, failure.motivo]),
    ]),
    "utf8",
  );

  await writeGoogleSheetRanges(spreadsheetId, [...writes, ...rawStatusWrites]);
  const lastColumn = columnName(commercialHeaders.length - 1);
  await clearGoogleSheetRanges(
    spreadsheetId,
    [...clearRowNumbers].map((rowNumber) => ({
      range: `${commercialTitle}!A${rowNumber}:${lastColumn}${rowNumber}`,
    })),
  );
  await appendGoogleSheetRows(spreadsheetId, commercialTab, appendRows);

  process.stdout.write(
    [
      `Prospects brutos lidos: ${rawByCnpj.size}`,
      `CNPJs já clientes marcados: ${duplicateCustomers}`,
      `CNPJs inválidos: ${invalidRaw}`,
      `prospects completos: ${completedCount}`,
      `novos publicados na aba comercial: ${appendedCount}`,
      `linhas existentes completadas: ${updatedCount}`,
      `linhas removidas por incompletude: ${removedIncomplete}`,
      `linhas removidas por incompletude/duplicidade: ${clearRowNumbers.size}`,
      `pendências sem publicação: ${failures.length}`,
      `relatório: ${failuresPath}`,
    ].join("; ") + "\n",
  );
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
