import { createSign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  ENRICHED_CSV_HEADERS,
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
];

function toDestinationRow(row: EnrichedCompanyRow): string[] {
  return [
    "",
    "",
    row[0] ?? "",
    row[1] ?? "",
    row[2] ?? "",
    row[3] ?? "",
    row[4] ?? "",
    row[5] ?? "",
    row[6] ?? "",
    row[7] ?? "",
    "",
    "",
    "",
    "",
    "",
    row[12] ?? "",
    row[13] ?? "",
    row[17] ?? "",
    row[18] ?? "",
    row[16] ?? "",
    row[15] ?? "",
  ];
}

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";
const GOOGLE_SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets";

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
  const range = `'${title.replace(/'/g, "''")}'!A:U`;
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
  endRow = 23289,
): Promise<string[]> {
  const accessToken = await getAccessToken();
  const range = `'${sheetTitle.replace(/'/g, "''")}'!C2:C${endRow}`;
  const result = await googleRequest<ValuesResponse>(
    accessToken,
    `${GOOGLE_SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`,
  );
  return (result.values ?? [])
    .map((row) => row[0]?.trim() ?? "")
    .filter(Boolean);
}

async function writeSheetValues(
  accessToken: string,
  spreadsheetId: string,
  range: string,
  values: string[][],
): Promise<void> {
  await googleRequest(
    accessToken,
    `${GOOGLE_SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
    {
      method: "POST",
      body: JSON.stringify({
        valueInputOption: "RAW",
        data: [{ range, majorDimension: "ROWS", values }],
      }),
    },
  );
}

function sameHeaders(actual: string[]): boolean {
  return DESTINATION_HEADERS.every(
    (header, index) => actual[index]?.trim() === header,
  );
}

export async function syncWithGoogleSheets(
  rows: EnrichedCompanyRow[],
  spreadsheetId: string,
): Promise<{ spreadsheetUrl: string; appendedRows: number }> {
  const accessToken = await getAccessToken();
  const metadata = await getSpreadsheetMetadata(accessToken, spreadsheetId);
  const sheetTitle = metadata.sheets?.[0]?.properties?.title;
  if (!sheetTitle) {
    throw new Error("A planilha não possui uma aba disponível para escrita.");
  }

  const existingRows = await readSheetValues(accessToken, spreadsheetId, sheetTitle);
  const uniqueRows = new Map<string, EnrichedCompanyRow>();
  for (const row of rows) {
    if (row[17] === "OK") {
      uniqueRows.set(normalizeCnpj(row[0]), row);
    }
  }
  const dataRows = [...uniqueRows.values()].map(toDestinationRow);
  let startRow = 1;
  let rowsToWrite: string[][];

  if (existingRows.length === 0) {
    rowsToWrite = [DESTINATION_HEADERS, ...dataRows];
  } else {
    if (!sameHeaders(existingRows[0])) {
      throw new Error(
        "A primeira linha da aba não corresponde às colunas do enriquecimento. Nenhum dado foi gravado.",
      );
    }
    const existingCnpjs = new Set(
      existingRows.slice(1).map((row) => normalizeCnpj(row[2] ?? "")),
    );
    rowsToWrite = dataRows.filter((row) => !existingCnpjs.has(normalizeCnpj(row[2])));
    startRow = existingRows.length + 1;
  }

  if (rowsToWrite.length > 0) {
    const range = `'${sheetTitle.replace(/'/g, "''")}'!A${startRow}`;
    await writeSheetValues(accessToken, spreadsheetId, range, rowsToWrite);
  }

  return {
    spreadsheetUrl:
      metadata.spreadsheetUrl ??
      `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
    appendedRows: existingRows.length === 0 ? dataRows.length : rowsToWrite.length,
  };
}
