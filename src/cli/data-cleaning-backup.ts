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