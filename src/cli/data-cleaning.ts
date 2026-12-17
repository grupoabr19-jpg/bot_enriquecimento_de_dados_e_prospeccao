import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  appendGoogleSheetRows,
  clearGoogleSheetRanges,
  loadLocalEnv,
  readGoogleSheetRange,
  writeGoogleSheetRanges,
  type GoogleSheetValueWrite,
} from "./google-sheets";
import { isValidCnpj, normalizeCnpj, serializeCsv } from "./cnpj-enrichment";
import { waitBetweenBatches } from "./batch-processing";

const CONFIG_SHEET_TAB = "Configuração da Prospecção";
const AUDIT_SHEET_TAB = "Auditoria Limpeza";
const EXECUTIONS_SHEET_TAB = "Execuções";
const PENDENCIAS_SHEET_TAB = "Pendências";

const CONFIG_HEADERS = [
  "Campo",
  "Valor",
  "Descrição",
  "Obrigatório",
];

const AUDIT_HEADERS = [
  "Data/Hora",
  "Aba Origem",
  "Linha Original",
  "CNPJ",
  "Motivo",
  "Ação Realizada",
  "Valor Anterior",
  "Valor Novo",
  "Executado Por",
];

const EXECUTION_HEADERS = [
  "ID Execução",
  "Iniciado Em",
  "Finalizado Em",
  "Status",
  "Segmento",
  "CNAEs",
  "UF",
  "Cidades",
  "Raio (km)",
  "Limite",
  "Geocodificar",
  "Recuperar Inativos",
  "Registros Lidos",
  "Registros Limpos",
  "Registros Novos",
  "Registros Atualizados",
  "Pendências",
  "Mensagem",
];

const PENDENCIAS_HEADERS = [
  "Data/Hora",
  "Aba Origem",
  "Linha Original",
  "CNPJ",
  "Razão Social",
  "Cidade",
  "UF",
  "Tipo Pendência",
  "Detalhes",
  "Status",
  "Responsável",
  "Resolução",
];

type CleaningRule = {
  field: string;
  normalize: (value: string, row?: string[], headers?: string[]) => string;
  description: string;
};

type CleaningResult = {
  cleanedRows: string[][];
  auditEntries: string[][];
  pendingEntries: string[][];
  stats: {
    totalRead: number;
    totalCleaned: number;
    duplicatesRemoved: number;
    invalidsRemoved: number;
    normalizedFields: number;
    movedToPending: number;
  };
};

function normalizeHeader(value: string | undefined): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function findColumn(headers: string[], ...aliases: string[]): number {
  return headers.findIndex((header) => aliases.includes(normalizeHeader(header)));
}

function value(row: string[], column: number): string {
  return column < 0 ? "" : (row[column] ?? "").trim();
}

function columnName(index: number): string {
  let column = "";
  let val = index + 1;
  while (val > 0) {
    const remainder = (val - 1) % 26;
    column = String.fromCharCode(65 + remainder) + column;
    val = Math.floor((val - 1) / 26);
  }
  return column;
}

function quoteSheetTitle(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

function normalizeCep(value: string): string {
  return value.trim().replace(/[^0-9]/g, "").padStart(8, "0");
}

function normalizePhone(value: string): string {
  const digits = value.trim().replace(/[^0-9]/g, "");
  if (digits.length === 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  if (digits.length === 11) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  }
  return value.trim();
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .replace(/\s+/g, " ");
}

function normalizeUf(value: string): string {
  const uf = value.trim().toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const validUfs = [
    "AC", "AL", "AP", "AM", "BA", "CE", "DF", "ES", "GO", "MA", "MT", "MS", "MG",
    "PA", "PB", "PR", "PE", "PI", "RJ", "RN", "RS", "RO", "RR", "SC", "SP", "SE", "TO"
  ];
  return validUfs.includes(uf) ? uf : value.trim().toUpperCase();
}

function normalizeCity(value: string, uf: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toUpperCase();
}

function extractCepFromAddress(address: string): string {
  const match = address.match(/(?:^|\D)(\d{5})-?(\d{3})(?!\d)/);
  return match ? `${match[1]}${match[2]}` : "";
}

const CLEANING_RULES: CleaningRule[] = [
  { field: "cnpj", normalize: (v) => normalizeCnpj(v), description: "Normaliza CNPJ" },
  { field: "cep", normalize: (v) => normalizeCep(v), description: "Normaliza CEP" },
  { field: "telefone", normalize: (v) => normalizePhone(v), description: "Normaliza telefone" },
  { field: "email", normalize: (v) => normalizeEmail(v), description: "Normaliza e-mail" },
  { field: "uf", normalize: (v) => normalizeUf(v), description: "Normaliza UF" },
  {
    field: "cidade",
    normalize: (v, row, headers) => {
      const ufColumn = findColumn(headers ?? [], "uf", "estado");
      const uf = ufColumn >= 0 && row ? value(row, ufColumn) : "";
      return normalizeCity(v, uf);
    },
    description: "Normaliza cidade",
  },
  { field: "razaosocial", normalize: (v) => normalizeText(v).toUpperCase(), description: "Normaliza razão social" },
  { field: "nomefantasia", normalize: (v) => normalizeText(v), description: "Normaliza nome fantasia" },
  { field: "endereco", normalize: (v) => normalizeText(v), description: "Normaliza endereço" },
  { field: "enderecocadastral", normalize: (v) => normalizeText(v), description: "Normaliza endereço cadastral" },
  { field: "enderecocompleto", normalize: (v) => normalizeText(v), description: "Normaliza endereço completo" },
  { field: "segmento", normalize: (v) => normalizeText(v).toUpperCase(), description: "Normaliza segmento" },
  { field: "produtos", normalize: (v) => normalizeText(v), description: "Normaliza produtos" },
];

async function ensureConfigSheet(
  spreadsheetId: string,
): Promise<void> {
  await writeGoogleSheetRanges(spreadsheetId, [
    {
      range: `${quoteSheetTitle(CONFIG_SHEET_TAB)}!A1:D1`,
      majorDimension: "ROWS",
      values: [CONFIG_HEADERS],
    },
  ]);

  const defaultConfig = [
    ["Executar pesquisa", "SIM", "SIM ou NÃO - Controla se a prospecção deve rodar", "SIM"],
    ["Tipo de pesquisa", "NOVOS CLIENTES", "NOVOS CLIENTES, RECUPERAR INATIVOS, COMPLETO", "SIM"],
    ["Segmento", "ESTRUTURAS METÁLICAS", "Segmento alvo da prospecção", "NÃO"],
    ["CNAEs", "2511000, 2513600", "CNAEs alvo separados por vírgula", "NÃO"],
    ["UF", "SP", "Estado(s) alvo", "NÃO"],
    ["Cidades", "Campinas, Jundiaí", "Cidades alvo separadas por vírgula", "NÃO"],
    ["Raio em km", "100", "Raio de busca em km", "NÃO"],
    ["Situação cadastral", "ATIVA", "ATIVA, BAIXADA, NULA, SUSPENSA", "NÃO"],
    ["Porte mínimo", "MÉDIO", "MICRO, PEQUENO, MÉDIO, GRANDE", "NÃO"],
    ["Limite por execução", "100", "Máximo de registros por execução", "SIM"],
    ["Geocodificar", "SIM", "SIM ou NÃO", "NÃO"],
    ["Recuperar inativos", "SIM", "SIM ou NÃO", "NÃO"],
    ["Vendedor padrão", "Automático", "Nome do vendedor ou Automático", "NÃO"],
    ["Status", "AGUARDANDO", "AGUARDANDO, EXECUTANDO, CONCLUIDO, ERRO", "SIM"],
    ["Mensagem", "", "Mensagem de status da execução", "NÃO"],
  ];

  await appendGoogleSheetRows(spreadsheetId, CONFIG_SHEET_TAB, defaultConfig);
}

async function ensureAuditSheet(
  spreadsheetId: string,
): Promise<void> {
  await writeGoogleSheetRanges(spreadsheetId, [
    {
      range: `${quoteSheetTitle(AUDIT_SHEET_TAB)}!A1:I1`,
      majorDimension: "ROWS",
      values: [AUDIT_HEADERS],
    },
  ]);
}

async function ensureExecutionsSheet(
  spreadsheetId: string,
): Promise<void> {
  await writeGoogleSheetRanges(spreadsheetId, [
    {
      range: `${quoteSheetTitle(EXECUTIONS_SHEET_TAB)}!A1:R1`,
      majorDimension: "ROWS",
      values: [EXECUTION_HEADERS],
    },
  ]);
}

async function ensurePendenciasSheet(
  spreadsheetId: string,
): Promise<void> {
  await writeGoogleSheetRanges(spreadsheetId, [
    {
      range: `${quoteSheetTitle(PENDENCIAS_SHEET_TAB)}!A1:L1`,
      majorDimension: "ROWS",
      values: [PENDENCIAS_HEADERS],
    },
  ]);
}

async function ensureAllSheets(spreadsheetId: string): Promise<void> {
  await Promise.all([
    ensureConfigSheet(spreadsheetId),
    ensureAuditSheet(spreadsheetId),
    ensureExecutionsSheet(spreadsheetId),
    ensurePendenciasSheet(spreadsheetId),
  ]);
}

function buildAuditEntry(
  sheetName: string,
  rowNumber: number,
  cnpj: string,
  motivo: string,
  acao: string,
  valorAnterior: string,
  valorNovo: string,
): string[] {
  return [
    new Date().toISOString(),
    sheetName,
    String(rowNumber),
    cnpj,
    motivo,
    acao,
    valorAnterior,
    valorNovo,
    "BOT_LIMPEZA",
  ];
}

function buildPendingEntry(
  sheetName: string,
  rowNumber: number,
  cnpj: string,
  razaoSocial: string,
  cidade: string,
  uf: string,
  tipoPendencia: string,
  detalhes: string,
): string[] {
  return [
    new Date().toISOString(),
    sheetName,
    String(rowNumber),
    cnpj,
    razaoSocial,
    cidade,
    uf,
    tipoPendencia,
    detalhes,
    "ABERTA",
    "",
    "",
  ];
}
async function cleanSheet(
  spreadsheetId: string,
  sheetTitle: string,
  cnpjColumnAlias: string[],
): Promise<CleaningResult> {
  const title = quoteSheetTitle(sheetTitle);
  const allRows = await readGoogleSheetRange(spreadsheetId, `${title}!A:AZ`);

  if (allRows.length < 2) {
    return {
      cleanedRows: [],
      auditEntries: [],
      pendingEntries: [],
      stats: {
        totalRead: 0,
        totalCleaned: 0,
        duplicatesRemoved: 0,
        invalidsRemoved: 0,
        normalizedFields: 0,
        movedToPending: 0,
      },
    };
  }

  const headers = allRows[0];
  const dataRows = allRows.slice(1);

  const cnpjColumn = findColumn(headers, ...cnpjColumnAlias);
  if (cnpjColumn < 0) {
    throw new Error(`Aba "${sheetTitle}" não possui coluna CNPJ`);
  }

  const auditEntries: string[][] = [];
  const pendingEntries: string[][] = [];
  const cleanedRows: string[][] = [];
  const seenCnpjs = new Map<string, number>();
  const stats = {
    totalRead: dataRows.length,
    totalCleaned: 0,
    duplicatesRemoved: 0,
    invalidsRemoved: 0,
    normalizedFields: 0,
    movedToPending: 0,
  };

  for (let i = 0; i < dataRows.length; i++) {
    const row = [...dataRows[i]];
    const rowNumber = i + 2;
    const rawCnpj = value(row, cnpjColumn);
    const cnpj = normalizeCnpj(rawCnpj);

    if (!cnpj || !isValidCnpj(cnpj)) {
      stats.invalidsRemoved++;
      const razaoSocial = value(row, findColumn(headers, "razaosocial", "nomerazaosocial"));
      const cidade = value(row, findColumn(headers, "cidade", "municipio"));
      const uf = value(row, findColumn(headers, "uf", "estado"));
      auditEntries.push(buildAuditEntry(sheetTitle, rowNumber, rawCnpj, "CNPJ_INVALIDO", "REMOVIDO", rawCnpj, ""));
      pendingEntries.push(buildPendingEntry(sheetTitle, rowNumber, rawCnpj, razaoSocial, cidade, uf, "CNPJ_INVALIDO", `CNPJ inválido: ${rawCnpj}`));
      stats.movedToPending++;
      continue;
    }

    if (seenCnpjs.has(cnpj)) {
      stats.duplicatesRemoved++;
      const firstRow = seenCnpjs.get(cnpj)!;
      const razaoSocial = value(row, findColumn(headers, "razaosocial", "nomerazaosocial"));
      const cidade = value(row, findColumn(headers, "cidade", "municipio"));
      const uf = value(row, findColumn(headers, "uf", "estado"));
      auditEntries.push(buildAuditEntry(sheetTitle, rowNumber, cnpj, "CNPJ_DUPLICADO", "REMOVIDO_DUPLICADO", `Linha ${rowNumber}`, `Mantido na linha ${firstRow + 1}`));
      pendingEntries.push(buildPendingEntry(sheetTitle, rowNumber, cnpj, razaoSocial, cidade, uf, "CNPJ_DUPLICADO", `Duplicado da linha ${firstRow + 1}`));
      stats.movedToPending++;
      continue;
    }

    seenCnpjs.set(cnpj, i);

    let normalizedCount = 0;
    for (const rule of CLEANING_RULES) {
      const colIndex = findColumn(headers, rule.field);
      if (colIndex >= 0) {
        const oldValue = value(row, colIndex);
        const newValue = rule.field === "cidade"
          ? rule.normalize(oldValue, row, headers)
          : rule.normalize(oldValue);
        if (oldValue !== newValue) {
          row[colIndex] = newValue;
          normalizedCount++;
          auditEntries.push(buildAuditEntry(sheetTitle, rowNumber, cnpj, `NORMALIZACAO_${rule.field.toUpperCase()}`, "NORMALIZADO", oldValue, newValue));
        }
      }
    }

    if (!value(row, findColumn(headers, "cep", "codigopostal"))) {
      const addressColumns = ["endereco", "enderecocadastral", "enderecocompleto", "observacao", "logradouro"]
        .map((alias) => findColumn(headers, alias))
        .filter((idx) => idx >= 0);
      for (const addrCol of addressColumns) {
        const addr = value(row, addrCol);
        const cep = extractCepFromAddress(addr);
        if (cep) {
          const cepCol = findColumn(headers, "cep", "codigopostal");
          if (cepCol >= 0) {
            row[cepCol] = normalizeCep(cep);
            normalizedCount++;
            auditEntries.push(buildAuditEntry(sheetTitle, rowNumber, cnpj, "CEP_EXTRAIDO_ENDERECO", "PREENCHIDO", "", cep));
            break;
          }
        }
      }
    }

    stats.normalizedFields += normalizedCount;
    cleanedRows.push(row);
    stats.totalCleaned++;
  }

  return { cleanedRows, auditEntries, pendingEntries, stats };
}

async function writeAuditEntries(spreadsheetId: string, entries: string[][]): Promise<void> {
  if (entries.length === 0) return;
  const BATCH_SIZE = 500;
  for (let offset = 0; offset < entries.length; offset += BATCH_SIZE) {
    if (offset > 0) await waitBetweenBatches("GOOGLE_SHEETS_BATCH_DELAY_MS", 300);
    const batch = entries.slice(offset, offset + BATCH_SIZE);
    await appendGoogleSheetRows(spreadsheetId, AUDIT_SHEET_TAB, batch);
  }
}

async function writePendingEntries(spreadsheetId: string, entries: string[][]): Promise<void> {
  if (entries.length === 0) return;
  const BATCH_SIZE = 500;
  for (let offset = 0; offset < entries.length; offset += BATCH_SIZE) {
    if (offset > 0) await waitBetweenBatches("GOOGLE_SHEETS_BATCH_DELAY_MS", 300);
    const batch = entries.slice(offset, offset + BATCH_SIZE);
    await appendGoogleSheetRows(spreadsheetId, PENDENCIAS_SHEET_TAB, batch);
  }
}
async function writeCleanedData(
  spreadsheetId: string,
  sheetTitle: string,
  headers: string[],
  cleanedRows: string[][],
): Promise<void> {
  const title = quoteSheetTitle(sheetTitle);
  const writes: GoogleSheetValueWrite[] = [
    {
      range: `${title}!A1`,
      majorDimension: "ROWS",
      values: [headers],
    },
  ];

  const BATCH_SIZE = 500;
  for (let offset = 0; offset < cleanedRows.length; offset += BATCH_SIZE) {
    const batch = cleanedRows.slice(offset, offset + BATCH_SIZE);
    const startRow = offset === 0 ? 2 : offset + 2;
    writes.push({
      range: `${title}!A${startRow}`,
      majorDimension: "ROWS",
      values: batch,
    });
  }

  await writeGoogleSheetRanges(spreadsheetId, writes);
}

async function readConfig(spreadsheetId: string): Promise<Map<string, string>> {
  const title = quoteSheetTitle(CONFIG_SHEET_TAB);
  const rows = await readGoogleSheetRange(spreadsheetId, `${title}!A2:B`);
  const config = new Map<string, string>();
  for (const row of rows) {
    if (row[0] && row[1] !== undefined) {
      config.set(row[0].trim(), row[1].trim());
    }
  }
  return config;
}

async function updateConfigStatus(
  spreadsheetId: string,
  status: string,
  message: string = "",
): Promise<void> {
  const title = quoteSheetTitle(CONFIG_SHEET_TAB);
  const rows = await readGoogleSheetRange(spreadsheetId, `${title}!A2:B`);
  for (let i = 0; i < rows.length; i++) {
    if (rows[i][0] === "Status") {
      await writeGoogleSheetRanges(spreadsheetId, [
        { range: `${title}!B${i + 2}`, majorDimension: "ROWS", values: [[status]] },
      ]);
      break;
    }
  }
  if (message) {
    for (let i = 0; i < rows.length; i++) {
      if (rows[i][0] === "Mensagem") {
        await writeGoogleSheetRanges(spreadsheetId, [
          { range: `${title}!B${i + 2}`, majorDimension: "ROWS", values: [[message]] },
        ]);
        break;
      }
    }
  }
}

async function logExecution(
  spreadsheetId: string,
  execution: {
    id: string;
    startedAt: string;
    finishedAt?: string;
    status: string;
    config: Map<string, string>;
    stats: {
      totalRead: number;
      totalCleaned: number;
      duplicatesRemoved: number;
      invalidsRemoved: number;
      normalizedFields: number;
      movedToPending: number;
    };
    message: string;
  },
): Promise<void> {
  const row = [
    execution.id,
    execution.startedAt,
    execution.finishedAt || "",
    execution.status,
    execution.config.get("Segmento") || "",
    execution.config.get("CNAEs") || "",
    execution.config.get("UF") || "",
    execution.config.get("Cidades") || "",
    execution.config.get("Raio em km") || "",
    execution.config.get("Limite por execução") || "",
    execution.config.get("Geocodificar") || "",
    execution.config.get("Recuperar inativos") || "",
    String(execution.stats.totalRead),
    String(execution.stats.totalCleaned),
    "0",
    "0",
    String(execution.stats.movedToPending),
    execution.message,
  ];
  await appendGoogleSheetRows(spreadsheetId, EXECUTIONS_SHEET_TAB, [row]);
}

export async function runDataCleaning(spreadsheetId: string): Promise<{
  totalCleaned: number;
  totalRemoved: number;
  totalPending: number;
  sheetsProcessed: string[];
}> {
  const startedAt = new Date().toISOString();
  const executionId = `EXEC_${Date.now()}`;

  await ensureAllSheets(spreadsheetId);

  const config = await readConfig(spreadsheetId);
  await updateConfigStatus(spreadsheetId, "EXECUTANDO", "Iniciando limpeza das bases...");

  const sheetsToClean = [
    { title: process.env.GOOGLE_SOURCE_SHEET_TAB ?? "Base de clientes", cnpjAlias: ["cnpj", "cnpjcompleto"] },
    { title: process.env.GOOGLE_ENRICHED_SHEET_TAB ?? "Clientes Enriquecidos", cnpjAlias: ["cnpj", "cnpjcompleto"] },
    { title: process.env.GOOGLE_PROSPECTS_SHEET_TAB ?? "Prospects", cnpjAlias: ["cnpj", "cnpjcompleto"] },
    { title: process.env.GOOGLE_COMMERCIAL_SHEET_TAB ?? "Prospecção Comercial", cnpjAlias: ["cnpj", "cnpjcompleto"] },
  ];

  let totalCleaned = 0;
  let totalRemoved = 0;
  let totalPending = 0;
  const sheetsProcessed: string[] = [];

  for (const sheet of sheetsToClean) {
    try {
      const title = quoteSheetTitle(sheet.title);
      const allRows = await readGoogleSheetRange(spreadsheetId, `${title}!A:AZ`);
      if (allRows.length < 2) continue;

      const headers = allRows[0];
      const result = await cleanSheet(spreadsheetId, sheet.title, sheet.cnpjAlias);

      await writeCleanedData(spreadsheetId, sheet.title, headers, result.cleanedRows);
      await writeAuditEntries(spreadsheetId, result.auditEntries);
      await writePendingEntries(spreadsheetId, result.pendingEntries);

      totalCleaned += result.stats.totalCleaned;
      totalRemoved += result.stats.duplicatesRemoved + result.stats.invalidsRemoved;
      totalPending += result.stats.movedToPending;
      sheetsProcessed.push(sheet.title);

      process.stdout.write(`Limpeza "${sheet.title}": ${result.stats.totalCleaned} limpos, ${result.stats.duplicatesRemoved} duplicados, ${result.stats.invalidsRemoved} inválidos, ${result.stats.normalizedFields} campos normalizados, ${result.stats.movedToPending} pendências\n`);
    } catch (error) {
      process.stderr.write(`Erro ao limpar "${sheet.title}": ${error instanceof Error ? error.message : String(error)}\n`);
    }
  }

  const finishedAt = new Date().toISOString();
  await updateConfigStatus(spreadsheetId, "CONCLUIDO", `Limpeza finalizada: ${totalCleaned} limpos, ${totalRemoved} removidos, ${totalPending} pendências`);

  await logExecution(spreadsheetId, {
    id: executionId,
    startedAt,
    finishedAt,
    status: "CONCLUIDO",
    config,
    stats: {
      totalRead: totalCleaned + totalRemoved + totalPending,
      totalCleaned,
      duplicatesRemoved: 0,
      invalidsRemoved: 0,
      normalizedFields: 0,
      movedToPending: totalPending,
    },
    message: `Limpeza concluída: ${sheetsProcessed.length} abas processadas`,
  });

  return { totalCleaned, totalRemoved, totalPending, sheetsProcessed };
}

export async function initProspectionSheets(spreadsheetId: string): Promise<void> {
  await ensureAllSheets(spreadsheetId);
  process.stdout.write("Abas de configuração, auditoria, execuções e pendências criadas/verificadas.\n");
}

export {
  CONFIG_SHEET_TAB,
  AUDIT_SHEET_TAB,
  EXECUTIONS_SHEET_TAB,
  PENDENCIAS_SHEET_TAB,
  CONFIG_HEADERS,
  AUDIT_HEADERS,
  EXECUTION_HEADERS,
  PENDENCIAS_HEADERS,
};