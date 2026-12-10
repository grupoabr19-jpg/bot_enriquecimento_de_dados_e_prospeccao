import { createSign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  normalizeCnpj,
  type EnrichedCompanyRow,
} from "./cnpj-enrichment";

const DESTINATION_HEADERS = [
  "Código do Cliente",
  "Cliente",
  "CNPJ",
  "Razão Social",
  "Nome Fantasia",
  "Situação Cadastral",
  "CNAE Principal",
  "Descrição CNAE Principal",
  "CNAEs Secundários",
  "Segmento",
  "Produtos Comprados",
  "Quantidade Total",
  "Peso Total",
  "Faturamento Total",
  "Última Compra",
  "Cidade",
  "UF",
  "Status da Consulta",
  "Fonte",
  "Data da Consulta",
  "Observação",
  "Telefone",
  "E-mail",
  "CEP",
];

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";
const GOOGLE_SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets";
const DEFAULT_ENRICHED_SHEET_TAB = "Clientes Enriquecidos";

type ServiceAccountCredentials = {
  type: "service_account";
  client_email: string;
  private_key: string;
  private_key_id?: string;
  token_uri?: string;
};

type TokenResponse = {
  access_token?: string;
  error?: string;
  error_description?: string;
};

type SpreadsheetMetadata = {
  spreadsheetUrl?: string;
  sheets?: Array<{ properties?: { title?: string } }>;
};

type ValuesResponse = {
  values?: string[][];
};

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(
      `Configure ${name} no arquivo .env.local para usar a integração Google.`,
    );
  }
  return value;
}

async function readEnvFile(): Promise<string[]> {
  try {
    return (await readFile(".env.local", "utf8")).split(/\r?\n/);
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return [];
    }
    throw error;
  }
}

export async function loadLocalEnv(): Promise<void> {
  const lines = await readEnvFile();
  for (const line of lines) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match || process.env[match[1]] !== undefined) {
      continue;
    }
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[match[1]] = value;
  }
}

async function readServiceAccount(): Promise<ServiceAccountCredentials> {
  const filePath = process.env.GOOGLE_SERVICE_ACCOUNT_FILE
    ? resolve(process.env.GOOGLE_SERVICE_ACCOUNT_FILE)
    : "<GOOGLE_SERVICE_ACCOUNT_JSON>";
  let credentials: unknown;
  try {
    credentials = process.env.GOOGLE_SERVICE_ACCOUNT_JSON
      ? JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON)
      : (JSON.parse(await readFile(filePath, "utf8")) as unknown);
  } catch (error) {
    throw new Error(
      `Não foi possível ler o JSON da conta de serviço em ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (!credentials || typeof credentials !== "object") {
    throw new Error("O arquivo de credenciais não contém um objeto JSON.");
  }
  const parsed = credentials as Record<string, unknown>;
  if (
    parsed.type !== "service_account" ||
    typeof parsed.client_email !== "string" ||
    typeof parsed.private_key !== "string"
  ) {
    throw new Error(
      "O arquivo de credenciais não contém uma conta de serviço Google válida.",
    );
  }
  return {
    type: "service_account",
    client_email: parsed.client_email,
    private_key: parsed.private_key,
    private_key_id:
      typeof parsed.private_key_id === "string" ? parsed.private_key_id : undefined,
    token_uri: typeof parsed.token_uri === "string" ? parsed.token_uri : undefined,
  };
}

function encodeJwtPart(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function createServiceAccountAssertion(
  credentials: ServiceAccountCredentials,
  nowSeconds = Math.floor(Date.now() / 1000),
): string {
  if (credentials.token_uri && credentials.token_uri !== GOOGLE_TOKEN_URL) {
    throw new Error("O token_uri da conta de serviço não é o endpoint OAuth esperado.");
  }

  const header = encodeJwtPart({
    alg: "RS256",
    typ: "JWT",
    kid: credentials.private_key_id,
  });
  const claims = encodeJwtPart({
    iss: credentials.client_email,
    scope: GOOGLE_SHEETS_SCOPE,
    aud: GOOGLE_TOKEN_URL,
    iat: nowSeconds,
    exp: nowSeconds + 3600,
  });
  const unsignedToken = `${header}.${claims}`;
  const signer = createSign("RSA-SHA256");
  signer.update(unsignedToken);
  signer.end();
  return `${unsignedToken}.${signer.sign(credentials.private_key).toString("base64url")}`;
}

async function getAccessToken(): Promise<string> {
  const credentials = await readServiceAccount();
  const assertion = createServiceAccountAssertion(credentials);
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  const data = (await response.json()) as TokenResponse;
  if (!response.ok) {
    throw new Error(
      `Google OAuth retornou HTTP ${response.status}: ${data.error_description ?? data.error ?? "erro desconhecido"}.`,
    );
  }
  if (!data.access_token) {
    throw new Error("Google OAuth não retornou access token.");
  }
  return data.access_token;
}

async function googleRequest<T>(
  accessToken: string,
  url: string,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      ...init?.headers,
    },
  });
  const text = await response.text();
  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(text) as unknown;
  } catch {
    throw new Error(
      `Google Sheets API retornou uma resposta inválida (HTTP ${response.status}).`,
    );
  }
  if (!parsedBody || typeof parsedBody !== "object") {
    throw new Error(
      `Google Sheets API retornou uma resposta inválida (HTTP ${response.status}).`,
    );
  }
  const body = parsedBody as T & { error?: { message?: string } };
  if (!response.ok) {
    throw new Error(
      `Google Sheets API retornou HTTP ${response.status}: ${body.error?.message ?? "erro desconhecido"}.`,
    );
  }
  return body;
}

async function getSpreadsheetMetadata(
  accessToken: string,
  spreadsheetId: string,
): Promise<SpreadsheetMetadata> {
  return googleRequest<SpreadsheetMetadata>(
    accessToken,
    `${GOOGLE_SHEETS_API}/${encodeURIComponent(spreadsheetId)}?fields=spreadsheetUrl,sheets.properties.title`,
  );
}

async function readSheetValues(
  accessToken: string,
  spreadsheetId: string,
  title: string,
): Promise<string[][]> {
  return readRangeValues(
    accessToken,
    spreadsheetId,
    `'${title.replace(/'/g, "''")}'!A:AZ`,
  );
}

async function readRangeValues(
  accessToken: string,
  spreadsheetId: string,
  range: string,
): Promise<string[][]> {
  const result = await googleRequest<ValuesResponse>(
    accessToken,
    `${GOOGLE_SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`,
  );
  return result.values ?? [];
}

export async function readGoogleSheetRange(
  spreadsheetId: string,
  range: string,
): Promise<string[][]> {
  const accessToken = await getAccessToken();
  const result = await googleRequest<ValuesResponse>(
    accessToken,
    `${GOOGLE_SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`,
  );
  return result.values ?? [];
}

export async function listGoogleSheetTabs(
  spreadsheetId: string,
): Promise<string[]> {
  const accessToken = await getAccessToken();
  const metadata = await getSpreadsheetMetadata(accessToken, spreadsheetId);
  return (metadata.sheets ?? [])
    .map((sheet) => sheet.properties?.title ?? "")
    .filter(Boolean);
}

export async function appendGoogleSheetRows(
  spreadsheetId: string,
  sheetTitle: string,
  values: string[][],
): Promise<void> {
  if (values.length === 0) return;
  const accessToken = await getAccessToken();
  await googleRequest(
    accessToken,
    `${GOOGLE_SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`'${sheetTitle.replace(/'/g, "''")}'!A:Z`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
    { method: "POST", body: JSON.stringify({ majorDimension: "ROWS", values }) },
  );
}

export async function readCnpjsFromGoogleSheet(
  spreadsheetId: string,
  sheetTitle: string,
): Promise<string[]> {
  const accessToken = await getAccessToken();
  const title = quoteSheetTitle(sheetTitle);
  const headers = await readRangeValues(
    accessToken,
    spreadsheetId,
    `${title}!A1:AZ1`,
  );
  if (headers.length === 0) {
    throw new Error(`A aba "${sheetTitle}" da planilha de origem está vazia.`);
  }
  const cnpjColumn = headers[0].findIndex((header) =>
    ["cnpj", "cnpjcompleto"].includes(normalizeHeader(header)),
  );
  if (cnpjColumn < 0) {
    throw new Error(
      `A aba "${sheetTitle}" da planilha de origem não possui uma coluna CNPJ.`,
    );
  }
  const column = columnName(cnpjColumn);
  const values = await readRangeValues(
    accessToken,
    spreadsheetId,
    `${title}!${column}2:${column}`,
  );
  return values
    .map((row) => row[0]?.trim() ?? "")
    .filter(Boolean);
}

type SheetWrite = {
  range: string;
  majorDimension: "ROWS";
  values: string[][];
};

export type GoogleSheetValueWrite = {
  range: string;
  values: string[][];
};

export type GoogleSheetValueClear = {
  range: string;
};

async function writeSheetData(
  accessToken: string,
  spreadsheetId: string,
  data: SheetWrite[],
): Promise<void> {
  for (let offset = 0; offset < data.length; offset += 500) {
    await googleRequest(
      accessToken,
      `${GOOGLE_SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
      {
        method: "POST",
        body: JSON.stringify({
          valueInputOption: "RAW",
          data: data.slice(offset, offset + 500),
        }),
      },
    );
  }
}

export async function writeGoogleSheetRanges(
  spreadsheetId: string,
  writes: GoogleSheetValueWrite[],
): Promise<void> {
  if (writes.length === 0) return;
  const accessToken = await getAccessToken();
  await writeSheetData(
    accessToken,
    spreadsheetId,
    writes.map((write) => ({
      range: write.range,
      majorDimension: "ROWS",
      values: write.values,
    })),
  );
}

export async function clearGoogleSheetRanges(
  spreadsheetId: string,
  ranges: GoogleSheetValueClear[],
): Promise<void> {
  if (ranges.length === 0) return;
  const accessToken = await getAccessToken();
  for (let offset = 0; offset < ranges.length; offset += 500) {
    await googleRequest(
      accessToken,
      `${GOOGLE_SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values:batchClear`,
      {
        method: "POST",
        body: JSON.stringify({
          ranges: ranges.slice(offset, offset + 500).map(({ range }) => range),
        }),
      },
    );
  }
}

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

function extractCepFromAddress(value: string): string {
  const match = value.match(/(?:^|\D)(\d{5})-?(\d{3})(?!\d)/);
  return match ? `${match[1]}${match[2]}` : "";
}

function quoteSheetTitle(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

function companyFields(row: EnrichedCompanyRow): Map<string, string> {
  return new Map([
    ["cnpj", row[0] ?? ""],
    ["razaosocial", row[1] ?? ""],
    ["nomefantasia", row[2] ?? ""],
    ["situacaocadastral", row[3] ?? ""],
    ["cnaeprincipal", row[4] ?? ""],
    ["descricaocnaeprincipal", row[5] ?? ""],
    ["cnaessecundarios", row[6] ?? ""],
    ["todososcnaes", row[7] ?? ""],
    ["cidade", row[12] ?? ""],
    ["uf", row[13] ?? ""],
    ["statusdaconsulta", row[17] ?? ""],
    ["fonte", row[18] ?? ""],
    ["datadaconsulta", row[16] ?? ""],
    ["observacao", row[15] ?? ""],
    ["telefone", ""],
    ["email", ""],
    ["cep", row[14] ?? ""],
  ]);
}

const HEADER_FIELDS: Record<string, string> = {
  cnpj: "cnpj",
  cnpjcompleto: "cnpj",
  razaosocial: "razaosocial",
  nomefantasia: "nomefantasia",
  situacaocadastral: "situacaocadastral",
  cnaeprincipal: "cnaeprincipal",
  descricaocnaeprincipal: "descricaocnaeprincipal",
  cnaessecundarios: "cnaessecundarios",
  todososcnaes: "todososcnaes",
  cidade: "cidade",
  municipio: "cidade",
  uf: "uf",
  statusdaconsulta: "statusdaconsulta",
  fonte: "fonte",
  datadaconsulta: "datadaconsulta",
  observacao: "observacao",
  endereco: "observacao",
  enderecocompleto: "observacao",
  enderecocadastral: "observacao",
  logradouro: "observacao",
  telefone: "telefone",
  email: "email",
  cep: "cep",
  codigopostal: "cep",
};

function fieldValue(header: string, fields: Map<string, string>): string {
  const field = HEADER_FIELDS[normalizeHeader(header)];
  return field ? fields.get(field) ?? "" : "";
}

function buildRow(headers: string[], row: EnrichedCompanyRow): string[] {
  const fields = companyFields(row);
  return headers.map((header) => fieldValue(header, fields));
}

export type GoogleSheetSyncPlan = {
  writes: SheetWrite[];
  appendedRows: number;
  updatedRows: number;
  updatedCells: number;
  skippedRows: number;
};

export function planEnrichedClientSync(
  existingRows: string[][],
  rows: EnrichedCompanyRow[],
  sheetTitle = DEFAULT_ENRICHED_SHEET_TAB,
): GoogleSheetSyncPlan {
  const title = quoteSheetTitle(sheetTitle);
  const writes: SheetWrite[] = [];
  const updatedRowNumbers = new Set<number>();
  let updatedCells = 0;
  const currentRows = existingRows.map((row) => [...row]);
  let headers = currentRows[0] ? [...currentRows[0]] : [];

  if (currentRows.length === 0) {
    headers = [...DESTINATION_HEADERS];
    writes.push({
      range: `${title}!A1`,
      majorDimension: "ROWS",
      values: [headers],
    });
  } else {
    const cnpjColumn = headers.findIndex((header) =>
      ["cnpj", "cnpjcompleto"].includes(normalizeHeader(header)),
    );
    if (cnpjColumn < 0) {
      throw new Error(
        `A primeira linha da aba "${sheetTitle}" não possui uma coluna CNPJ. Nenhum dado foi gravado.`,
      );
    }
    if (!headers.some((header) => ["cep", "codigopostal"].includes(normalizeHeader(header)))) {
      const lastHeaderColumn = headers.reduce(
        (last, header, index) => (header.trim() ? index : last),
        -1,
      );
      const lastUsedColumn = currentRows.reduce(
        (last, row) => Math.max(last, row.length - 1),
        lastHeaderColumn,
      );
      const cepColumn = lastUsedColumn + 1;
      headers[cepColumn] = "CEP";
      writes.push({
        range: `${title}!${columnName(cepColumn)}1`,
        majorDimension: "ROWS",
        values: [["CEP"]],
      });
    }
  }

  const cnpjColumn = headers.findIndex((header) =>
    ["cnpj", "cnpjcompleto"].includes(normalizeHeader(header)),
  );
  const cepColumn = headers.findIndex((header) =>
    ["cep", "codigopostal"].includes(normalizeHeader(header)),
  );
  const addressColumns = headers
    .map((header, index) => ({ header: normalizeHeader(header), index }))
    .filter(({ header }) =>
      [
        "observacao",
        "endereco",
        "enderecocompleto",
        "enderecocadastral",
        "logradouro",
      ].includes(header),
    )
    .map(({ index }) => index);
  const existingByCnpj = new Map<string, number[]>();
  for (let index = 1; index < currentRows.length; index++) {
    const cnpj = normalizeCnpj(currentRows[index][cnpjColumn] ?? "");
    if (cnpj) {
      existingByCnpj.set(cnpj, [...(existingByCnpj.get(cnpj) ?? []), index]);
    }
  }

  for (let rowIndex = 1; rowIndex < currentRows.length; rowIndex++) {
    const existing = currentRows[rowIndex];
    if (existing[cepColumn]?.trim()) continue;
    const address = addressColumns
      .map((column) => existing[column] ?? "")
      .filter(Boolean)
      .join(" ");
    const cep = extractCepFromAddress(address);
    if (cep) {
      writes.push({
        range: `${title}!${columnName(cepColumn)}${rowIndex + 1}`,
        majorDimension: "ROWS",
        values: [[cep]],
      });
      existing[cepColumn] = cep;
      updatedCells++;
      updatedRowNumbers.add(rowIndex + 1);
    }
  }

  const appended: string[][] = [];
  const uniqueRows = new Map<string, EnrichedCompanyRow>();
  for (const row of rows) {
    if (row[17] === "OK" && normalizeCnpj(row[0] ?? "")) {
      uniqueRows.set(normalizeCnpj(row[0]), row);
    }
  }

  for (const [cnpj, row] of uniqueRows) {
    const rowIndexes = existingByCnpj.get(cnpj);
    if (!rowIndexes) {
      appended.push(buildRow(headers, row));
      continue;
    }

    const fields = companyFields(row);
    const statusColumn = headers.findIndex(
      (header) => normalizeHeader(header) === "statusdaconsulta",
    );
    for (const rowIndex of rowIndexes) {
      const existing = currentRows[rowIndex];
      const refreshStatus = normalizeHeader(existing[statusColumn]) !== "ok";
      const changedColumns: Array<{ index: number; value: string }> = [];
      for (let column = 0; column < headers.length; column++) {
        const proposed = fieldValue(headers[column], fields);
        if (!proposed) continue;
        const current = existing[column]?.trim() ?? "";
        const field = normalizeHeader(headers[column]);
        const isSyncMetadata = [
          "statusdaconsulta",
          "fonte",
          "datadaconsulta",
        ].includes(field);
        if (!current || (refreshStatus && isSyncMetadata)) {
          if (current !== proposed) {
            changedColumns.push({ index: column, value: proposed });
          }
        }
      }

      for (let offset = 0; offset < changedColumns.length; ) {
        const start = offset;
        while (
          offset + 1 < changedColumns.length &&
          changedColumns[offset + 1].index === changedColumns[offset].index + 1
        ) {
          offset++;
        }
        const firstColumn = changedColumns[start].index;
        const lastColumn = changedColumns[offset].index;
        writes.push({
          range: `${title}!${columnName(firstColumn)}${rowIndex + 1}:${columnName(lastColumn)}${rowIndex + 1}`,
          majorDimension: "ROWS",
          values: [
            changedColumns
              .slice(start, offset + 1)
              .map((change) => change.value),
          ],
        });
        updatedCells += offset - start + 1;
        offset++;
      }
      if (changedColumns.length > 0) {
        updatedRowNumbers.add(rowIndex + 1);
      }
    }
  }

  if (appended.length > 0) {
    writes.push({
      range: `${title}!A${currentRows.length === 0 ? 2 : currentRows.length + 1}`,
      majorDimension: "ROWS",
      values: appended,
    });
  }

  return {
    writes,
    appendedRows: appended.length,
    updatedRows: updatedRowNumbers.size,
    updatedCells,
    skippedRows: rows.filter((row) => row[17] !== "OK").length,
  };
}

export async function syncWithGoogleSheets(
  rows: EnrichedCompanyRow[],
  spreadsheetId: string,
  sheetTitle = process.env.GOOGLE_ENRICHED_SHEET_TAB ?? DEFAULT_ENRICHED_SHEET_TAB,
): Promise<{
  spreadsheetUrl: string;
  appendedRows: number;
  updatedRows: number;
  updatedCells: number;
  skippedRows: number;
}> {
  const accessToken = await getAccessToken();
  const metadata = await getSpreadsheetMetadata(accessToken, spreadsheetId);
  if (!metadata.sheets?.some((sheet) => sheet.properties?.title === sheetTitle)) {
    throw new Error(`A planilha de destino não possui a aba "${sheetTitle}".`);
  }

  const existingRows = await readSheetValues(accessToken, spreadsheetId, sheetTitle);
  const plan = planEnrichedClientSync(existingRows, rows, sheetTitle);
  await writeSheetData(accessToken, spreadsheetId, plan.writes);

  return {
    spreadsheetUrl:
      metadata.spreadsheetUrl ??
      `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
    appendedRows: plan.appendedRows,
    updatedRows: plan.updatedRows,
    updatedCells: plan.updatedCells,
    skippedRows: plan.skippedRows,
  };
}
