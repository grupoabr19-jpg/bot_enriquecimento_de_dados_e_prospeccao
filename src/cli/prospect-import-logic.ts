import { isValidCnpj, normalizeCnpj, parseCsv } from "./cnpj-enrichment";

export type ReceitaProspect = {
  cnpj: string;
  nomeFantasia: string;
  situacaoCadastral: string;
  cnaePrincipal: string;
  cnaesSecundarios: string[];
  municipioCodigo: string;
  uf: string;
  telefone: string;
  email: string;
};

export type ProspectCsvResult = {
  candidates: ReceitaProspect[];
  invalidCnpjs: number;
  inactive: number;
  duplicateCnpjs: number;
};

function normalizeHeader(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function cell(row: string[], headers: Map<string, number>, name: string): string {
  const index = headers.get(name);
  return index === undefined ? "" : (row[index] ?? "").trim();
}

function uniqueValues(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function phoneFromReceita(row: string[], headers: Map<string, number>): string {
  const phones: string[] = [];
  for (const [dddField, phoneField] of [
    ["ddd1", "telefone1"],
    ["ddd2", "telefone2"],
  ]) {
    const ddd = cell(row, headers, dddField);
    const phone = cell(row, headers, phoneField);
    if (ddd && phone) phones.push(`${ddd} ${phone}`);
  }
  return uniqueValues(phones).join(" | ");
}

export function parseProspectCsv(text: string): ProspectCsvResult {
  const rows = parseCsv(text);
  if (rows.length === 0) {
    throw new Error("O arquivo de prospects está vazio.");
  }

  const headers = new Map(
    rows[0].map((header, index) => [normalizeHeader(header), index]),
  );
  if (!headers.has("cnpj")) {
    throw new Error('O arquivo de prospects precisa ter uma coluna "cnpj".');
  }

  const byCnpj = new Map<string, ReceitaProspect>();
  let invalidCnpjs = 0;
  let inactive = 0;
  let duplicateCnpjs = 0;

  for (const row of rows.slice(1)) {
    const cnpj = normalizeCnpj(cell(row, headers, "cnpj"));
    if (!isValidCnpj(cnpj)) {
      invalidCnpjs++;
      continue;
    }
    if (cell(row, headers, "situacaocadastral") !== "02") {
      inactive++;
      continue;
    }

    const secondary = cell(row, headers, "cnaesecundario")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    const current = byCnpj.get(cnpj);
    if (current) {
      duplicateCnpjs++;
      current.cnaesSecundarios = uniqueValues([
        ...current.cnaesSecundarios,
        ...secondary,
      ]);
      continue;
    }

    byCnpj.set(cnpj, {
      cnpj,
      nomeFantasia: cell(row, headers, "nomefantasia"),
      situacaoCadastral: cell(row, headers, "situacaocadastral"),
      cnaePrincipal: cell(row, headers, "cnaeprincipal"),
      cnaesSecundarios: uniqueValues(secondary),
      municipioCodigo: cell(row, headers, "municipio"),
      uf: cell(row, headers, "uf"),
      telefone: phoneFromReceita(row, headers),
      email: cell(row, headers, "email"),
    });
  }

  return {
    candidates: [...byCnpj.values()],
    invalidCnpjs,
    inactive,
    duplicateCnpjs,
  };
}

export function excludeKnownProspects(
  candidates: ReceitaProspect[],
  customerCnpjs: string[],
  existingProspectCnpjs: string[],
): {
  fresh: ReceitaProspect[];
  existingCustomers: number;
  existingProspects: number;
} {
  const customers = new Set(
    customerCnpjs.map(normalizeCnpj).filter(Boolean),
  );
  const prospects = new Set(
    existingProspectCnpjs.map(normalizeCnpj).filter(Boolean),
  );
  let existingCustomers = 0;
  let existingProspects = 0;
  const fresh: ReceitaProspect[] = [];

  for (const candidate of candidates) {
    if (customers.has(candidate.cnpj)) {
      existingCustomers++;
    } else if (prospects.has(candidate.cnpj)) {
      existingProspects++;
    } else {
      fresh.push(candidate);
    }
  }

  return { fresh, existingCustomers, existingProspects };
}
