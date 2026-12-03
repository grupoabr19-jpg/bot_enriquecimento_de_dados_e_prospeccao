import type { Page } from "playwright-core";

export const CNPJ_CSV_HEADERS = ["CNPJ"];

export const ENRICHED_CSV_HEADERS = [
  "CNPJ",
  "Razão Social",
  "Nome Fantasia",
  "Situação Cadastral",
  "CNAE Principal",
  "Descrição CNAE Principal",
  "CNAEs Secundários",
  "Todos os CNAEs",
  "Logradouro",
  "Número",
  "Complemento",
  "Bairro",
  "Município",
  "UF",
  "CEP",
  "Endereço Completo",
  "Data da Consulta",
  "Status da Consulta",
  "Fonte",
];

export type EnrichedCompanyRow = string[];

type SecondaryCnae = {
  codigo?: number | string;
  descricao?: string;
};

type BrasilApiCompany = {
  razao_social?: string;
  nome_fantasia?: string;
  descricao_situacao_cadastral?: string;
  situacao_cadastral?: number | string;
  cnae_fiscal?: number | string;
  cnae_fiscal_descricao?: string;
  cnaes_secundarios?: SecondaryCnae[];
  descricao_tipo_logradouro?: string;
  logradouro?: string;
  numero?: string;
  complemento?: string;
  bairro?: string;
  municipio?: string;
  uf?: string;
  cep?: string;
};

const CNPJ_API_URL = "https://brasilapi.com.br/api/cnpj/v1/";
const MAX_ATTEMPTS = 3;

class HttpResponseError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

function calculateCheckDigit(values: number[]): number {
  const sum = values.reduce((total, value, index) => {
    const weightIndex = (values.length - 1 - index) % 8;
    const weight = weightIndex < 0 ? 2 : weightIndex + 2;
    return total + value * weight;
  }, 0);
  const remainder = sum % 11;
  return remainder < 2 ? 0 : 11 - remainder;
}

export function normalizeCnpj(value: string): string {
  const normalized = value.trim().replace(/[^0-9a-z]/gi, "").toUpperCase();
  return /^\d{1,14}$/.test(normalized) ? normalized.padStart(14, "0") : normalized;
}

export function isValidCnpj(value: string): boolean {
  const cnpj = normalizeCnpj(value);
  if (!/^[0-9A-Z]{12}\d{2}$/.test(cnpj) || /^(\w)\1{13}$/.test(cnpj)) {
    return false;
  }

  const digits = [...cnpj].map((character) =>
    /\d/.test(character) ? Number(character) : character.charCodeAt(0) - 48,
  );
  const firstDigit = calculateCheckDigit(digits.slice(0, 12));
  if (digits[12] !== firstDigit) {
    return false;
  }

  return digits[13] === calculateCheckDigit(digits.slice(0, 13));
}

function detectDelimiter(text: string): string {
  let commas = 0;
  let semicolons = 0;
  let inQuotes = false;

  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (character === '"') {
      if (inQuotes && text[index + 1] === '"') {
        index++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && character === "\n") {
      break;
    } else if (!inQuotes && character === ",") {
      commas++;
    } else if (!inQuotes && character === ";") {
      semicolons++;
    }
  }

  return semicolons > commas ? ";" : ",";
}

export function parseCsv(text: string): string[][] {
  const source = text.replace(/^\uFEFF/, "");
  const delimiter = detectDelimiter(source);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    if (character === '"') {
      if (inQuotes && source[index + 1] === '"') {
        field += '"';
        index++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && character === delimiter) {
      row.push(field);
      field = "";
    } else if (!inQuotes && (character === "\n" || character === "\r")) {
      if (character === "\r" && source[index + 1] === "\n") {
        index++;
      }
      row.push(field);
      if (row.some((cell) => cell.trim() !== "")) {
        rows.push(row);
      }
      row = [];
      field = "";
    } else {
      field += character;
    }
  }

  if (inQuotes) {
    throw new Error("CSV inválido: aspas sem fechamento.");
  }

  row.push(field);
  if (row.some((cell) => cell.trim() !== "")) {
    rows.push(row);
  }
  return rows;
}

export function parseCnpjInput(text: string): string[] {
  const rows = parseCsv(text);
  if (rows.length === 0) {
    throw new Error("O CSV de entrada está vazio.");
  }

  const header = rows[0].map((cell) =>
    cell.trim().toLocaleLowerCase("pt-BR").replace(/[^a-z0-9]/g, ""),
  );
  const cnpjColumn = header.indexOf("cnpj");
  if (cnpjColumn < 0) {
    throw new Error('O CSV precisa ter uma coluna chamada "CNPJ".');
  }

  return rows
    .slice(1)
    .map((row) => row[cnpjColumn] ?? "")
    .filter((cnpj) => cnpj.trim() !== "")
    .map(normalizeCnpj);
}

function csvEscape(value: string, delimiter: string): string {
  if (value.includes(delimiter) || value.includes('"') || /[\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function serializeCsv(rows: string[][]): string {
  const delimiter = ";";
  const content = rows
    .map((row) => row.map((value) => csvEscape(value, delimiter)).join(delimiter))
    .join("\r\n");
  return `\uFEFF${content}\r\n`;
}

function stringValue(value: unknown): string {
  return typeof value === "string" || typeof value === "number"
    ? String(value).trim()
    : "";
}

function formatCnae(code: unknown, description: unknown): string {
  const normalizedCode = stringValue(code);
  const normalizedDescription = stringValue(description);
  if (!normalizedCode) {
    return normalizedDescription;
  }
  return normalizedDescription
    ? `${normalizedCode.padStart(7, "0")} - ${normalizedDescription}`
    : normalizedCode.padStart(7, "0");
}

function getSecondaryCnaes(company: BrasilApiCompany): string[] {
  if (!Array.isArray(company.cnaes_secundarios)) {
    return [];
  }

  return company.cnaes_secundarios
    .filter((cnae) => cnae && typeof cnae === "object")
    .map((cnae) => formatCnae(cnae.codigo, cnae.descricao))
    .filter((cnae) => cnae !== "");
}

function mapCompanyToRow(
  cnpj: string,
  company: BrasilApiCompany,
  checkedAt: string,
): EnrichedCompanyRow {
  const primaryCnae = formatCnae(
    company.cnae_fiscal,
    company.cnae_fiscal_descricao,
  );
  const secondaryCnaes = getSecondaryCnaes(company);
  const allCnaes = [primaryCnae, ...secondaryCnaes].filter(Boolean);
  const street = [stringValue(company.descricao_tipo_logradouro), stringValue(company.logradouro)]
    .filter(Boolean)
    .join(" ");
  const addressParts = [
    street,
    stringValue(company.numero),
    stringValue(company.complemento),
    stringValue(company.bairro),
    [stringValue(company.municipio), stringValue(company.uf)].filter(Boolean).join(" - "),
    stringValue(company.cep),
  ].filter(Boolean);
  const status =
    stringValue(company.descricao_situacao_cadastral) ||
    stringValue(company.situacao_cadastral);

  return [
    cnpj,
    stringValue(company.razao_social),
    stringValue(company.nome_fantasia),
    status,
    primaryCnae.split(" - ")[0] ?? "",
    primaryCnae.includes(" - ") ? primaryCnae.slice(primaryCnae.indexOf(" - ") + 3) : "",
    secondaryCnaes.join(" | "),
    allCnaes.join(" | "),
    street,
    stringValue(company.numero),
    stringValue(company.complemento),
    stringValue(company.bairro),
    stringValue(company.municipio),
    stringValue(company.uf),
    stringValue(company.cep),
    addressParts.join(", "),
    checkedAt,
    "OK",
    `${CNPJ_API_URL}${cnpj}`,
  ];
}

function errorRow(cnpj: string, checkedAt: string, message: string): EnrichedCompanyRow {
  return [
    cnpj,
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    checkedAt,
    message,
    cnpj ? `${CNPJ_API_URL}${cnpj}` : "",
  ];
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function fetchCompany(page: Page, cnpj: string): Promise<BrasilApiCompany> {
  let lastError: Error = new Error("Falha desconhecida na consulta.");
  const url = `${CNPJ_API_URL}${encodeURIComponent(cnpj)}`;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      const response = await page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: 30_000,
      });
      if (!response) {
        throw new Error("A fonte não retornou uma resposta HTTP.");
      }

      const body = await page.locator("body").innerText();
      if (!response.ok()) {
        const canRetry = response.status() === 429 || response.status() >= 500;
        lastError = new HttpResponseError(
          `Fonte retornou HTTP ${response.status()}.`,
          canRetry,
        );
        if (canRetry && attempt + 1 < MAX_ATTEMPTS) {
          await delay(1000 * 2 ** attempt);
          continue;
        }
        throw lastError;
      }

      const result: unknown = JSON.parse(body);
      if (!result || typeof result !== "object" || Array.isArray(result)) {
        throw new Error("A fonte retornou dados em formato inesperado.");
      }
      const company = result as BrasilApiCompany;
      if (!company.razao_social) {
        throw new Error("A fonte não retornou razão social para o CNPJ consultado.");
      }
      return company;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      if (lastError instanceof HttpResponseError && !lastError.retryable) {
        throw lastError;
      }
      if (attempt + 1 < MAX_ATTEMPTS) {
        await delay(1000 * 2 ** attempt);
      }
    }
  }

  throw lastError;
}

export async function enrichCnpjs(
  page: Page,
  cnpjs: string[],
  onProgress?: (index: number, total: number, cnpj: string) => void,
): Promise<EnrichedCompanyRow[]> {
  const rows: EnrichedCompanyRow[] = [];
  const resultCache = new Map<string, EnrichedCompanyRow>();

  for (let index = 0; index < cnpjs.length; index++) {
    const cnpj = normalizeCnpj(cnpjs[index]);
    onProgress?.(index + 1, cnpjs.length, cnpj);
    const cachedRow = resultCache.get(cnpj);
    if (cachedRow) {
      rows.push([...cachedRow]);
      continue;
    }

    const checkedAt = new Date().toISOString();
    if (!isValidCnpj(cnpj)) {
      const row = errorRow(cnpj, checkedAt, "CNPJ inválido");
      rows.push(row);
      resultCache.set(cnpj, row);
      continue;
    }

    try {
      const company = await fetchCompany(page, cnpj);
      const row = mapCompanyToRow(cnpj, company, checkedAt);
      rows.push(row);
      resultCache.set(cnpj, row);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Falha na consulta.";
      const row = errorRow(cnpj, checkedAt, message);
      rows.push(row);
      resultCache.set(cnpj, row);
    }

    if (index + 1 < cnpjs.length) {
      await delay(1000);
    }
  }

  return rows;
}
