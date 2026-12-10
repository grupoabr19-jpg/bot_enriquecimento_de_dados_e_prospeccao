import { normalizeCnpj } from "./cnpj-enrichment";
import { stringValue, type CnpjCompany } from "./cnpj-api";
import type { GoogleSheetValueWrite } from "./google-sheets";

export type CommercialAddressPlan = {
  writes: GoogleSheetValueWrite[];
  updatedRows: number;
  cepFilled: number;
  addressUpdated: number;
  cityFilled: number;
  ufFilled: number;
};

type ViaCepEntry = {
  cep?: unknown;
  uf?: unknown;
  localidade?: unknown;
  bairro?: unknown;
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

function validCep(value: string): string {
  const digits = value.replace(/\D/g, "");
  return /^\d{8}$/.test(digits) ? digits : "";
}

function extractCep(value: string): string {
  const match = value.match(/(?:^|\D)(\d{5})-?(\d{3})(?!\d)/);
  return match ? `${match[1]}${match[2]}` : "";
}

function normalizeAddress(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function normalizeLocation(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

export function resolveViaCepResponse(
  data: unknown,
  uf: string,
  city: string,
  neighborhood: string,
): { cep?: string; error?: string } {
  if (!Array.isArray(data)) {
    return { error: "VIACEP_NENHUM_RESULTADO" };
  }

  const matches = data
    .filter((entry): entry is ViaCepEntry => Boolean(entry) && typeof entry === "object")
    .filter((entry) => {
      const cep = validCep(stringValue(entry.cep));
      const sameUf = normalizeLocation(stringValue(entry.uf)) === normalizeLocation(uf);
      const sameCity = normalizeLocation(stringValue(entry.localidade)) === normalizeLocation(city);
      return Boolean(cep) && sameUf && sameCity;
    });
  if (matches.length === 1) {
    return { cep: validCep(stringValue(matches[0].cep)) };
  }

  const normalizedNeighborhood = normalizeLocation(neighborhood);
  if (normalizedNeighborhood) {
    const neighborhoodMatches = matches.filter(
      (entry) => normalizeLocation(stringValue(entry.bairro)) === normalizedNeighborhood,
    );
    if (neighborhoodMatches.length === 1) {
      return {
        cep: validCep(stringValue(neighborhoodMatches[0].cep)),
      };
    }
  }

  return {
    error: matches.length > 1 ? "VIACEP_RESULTADO_AMBIGUO" : "VIACEP_NENHUM_RESULTADO",
  };
}

export async function lookupCepByStreet(
  uf: string,
  city: string,
  street: string,
  neighborhood: string,
): Promise<{ cep?: string; error?: string }> {
  if (!uf || !city || !street) {
    return { error: "VIACEP_DADOS_DE_ENDERECO_INSUFICIENTES" };
  }
  const path = [uf, city, street].map((part) => encodeURIComponent(part.trim())).join("/");
  try {
    const response = await fetch(`https://viacep.com.br/ws/${path}/json/`, {
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      return { error: `VIACEP_HTTP_${response.status}` };
    }
    return resolveViaCepResponse(await response.json(), uf, city, neighborhood);
  } catch (error) {
    return {
      error: `VIACEP_ERRO: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function addressFromCompany(company: CnpjCompany): string {
  return [company.logradouro, company.numero, company.complemento, company.bairro]
    .map(stringValue)
    .filter(Boolean)
    .join(", ");
}

export function planCommercialAddressSync(
  headers: string[],
  rows: string[][],
  firstDataRowNumber: number,
  companiesByCnpj: Map<string, CnpjCompany>,
  cepByCnpj: Map<string, string> = new Map(),
  sheetTitle = "Prospecção Comercial",
): CommercialAddressPlan {
  const cnpjColumn = headers.findIndex((header) =>
    ["cnpj", "cnpjcompleto"].includes(normalizeHeader(header)),
  );
  const addressColumn = headers.findIndex((header) =>
    ["endereco", "enderecocadastral", "enderecocompleto"].includes(normalizeHeader(header)),
  );
  const cepColumn = headers.findIndex((header) =>
    ["cep", "codigopostal"].includes(normalizeHeader(header)),
  );
  const cityColumn = headers.findIndex((header) =>
    ["cidade", "municipio"].includes(normalizeHeader(header)),
  );
  const ufColumn = headers.findIndex((header) =>
    ["uf", "estado"].includes(normalizeHeader(header)),
  );
  if (cnpjColumn < 0 || addressColumn < 0 || cepColumn < 0) {
    throw new Error(
      `A aba "${sheetTitle}" precisa ter colunas CNPJ, Endereço e CEP. Nenhum dado foi gravado.`,
    );
  }

  const quotedTitle = `'${sheetTitle.replace(/'/g, "''")}'`;
  const writes: GoogleSheetValueWrite[] = [];
  const updatedRows = new Set<number>();
  let cepFilled = 0;
  let addressUpdated = 0;
  let cityFilled = 0;
  let ufFilled = 0;

  const addWrite = (rowNumber: number, column: number, value: string) => {
    writes.push({
      range: `${quotedTitle}!${columnName(column)}${rowNumber}`,
      values: [[value]],
    });
    updatedRows.add(rowNumber);
  };

  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    const cnpj = normalizeCnpj(row[cnpjColumn] ?? "");
    if (!cnpj) continue;

    const rowNumber = firstDataRowNumber + index;
    const company = companiesByCnpj.get(cnpj);
    const address = row[addressColumn]?.trim() ?? "";
    const cepCell = row[cepColumn]?.trim() ?? "";

    if (!cepCell) {
      const cep =
        extractCep(address) ||
        validCep(stringValue(company?.cep)) ||
        validCep(cepByCnpj.get(cnpj) ?? "");
      if (cep) {
        addWrite(rowNumber, cepColumn, cep);
        cepFilled++;
      }
    }

    if (!company) continue;

    const proposedAddress = addressFromCompany(company);
    const logradouro = stringValue(company.logradouro);
    const currentAddressNormalized = normalizeAddress(address);
    const logradouroNormalized = normalizeAddress(logradouro);
    const alreadyHasApiStreet =
      logradouroNormalized.length >= 3 && currentAddressNormalized.includes(logradouroNormalized);
    if (
      proposedAddress &&
      (!address || (logradouroNormalized.length >= 3 && !alreadyHasApiStreet))
    ) {
      addWrite(rowNumber, addressColumn, proposedAddress);
      addressUpdated++;
    }

    if (cityColumn >= 0 && !row[cityColumn]?.trim()) {
      const city = stringValue(company.municipio);
      if (city) {
        addWrite(rowNumber, cityColumn, city);
        cityFilled++;
      }
    }
    if (ufColumn >= 0 && !row[ufColumn]?.trim()) {
      const uf = stringValue(company.uf);
      if (uf) {
        addWrite(rowNumber, ufColumn, uf);
        ufFilled++;
      }
    }
  }

  return {
    writes,
    updatedRows: updatedRows.size,
    cepFilled,
    addressUpdated,
    cityFilled,
    ufFilled,
  };
}
