import { isValidCnpj, normalizeCnpj } from "./cnpj-enrichment";

export type CommercialProspectRecord = {
  cnpj: string;
  cnaePrincipal?: string;
  razaoSocial: string;
  telefone: string;
  email: string;
  segmento: string;
  score: string;
  produtos: string;
  endereco: string;
  cidade: string;
  uf: string;
  cep: string;
  latitude?: string;
  longitude?: string;
  tipoCliente?: string;
};

export function normalizeCep(value: string): string {
  const digits = value.replace(/\D/g, "");
  return /^\d{8}$/.test(digits) ? digits : "";
}

export function extractCep(value: string): string {
  const match = value.match(/(?:^|\D)(\d{5})-?(\d{3})(?!\d)/);
  return match ? `${match[1]}${match[2]}` : "";
}

export function streetFromAddress(value: string): string {
  const firstPart = value.split(",")[0]?.trim() ?? "";
  return firstPart.replace(/\s+\d+[A-Z]?$/i, "").trim() || firstPart;
}

export function missingCommercialFields(record: CommercialProspectRecord): string[] {
  const missing: string[] = [];
  if (!isValidCnpj(normalizeCnpj(record.cnpj))) missing.push("CNPJ");
  if (!record.razaoSocial.trim()) missing.push("RAZAO_SOCIAL");
  if (!record.endereco.trim()) missing.push("ENDERECO");
  if (!record.cidade.trim()) missing.push("CIDADE");
  if (!/^[A-Z]{2}$/.test(record.uf.trim().toUpperCase())) missing.push("UF");
  if (!normalizeCep(record.cep)) missing.push("CEP");
  return missing;
}

export function isCommercialProspectComplete(record: CommercialProspectRecord): boolean {
  return missingCommercialFields(record).length === 0;
}
