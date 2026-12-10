import { describe, expect, it } from "vitest";
import {
  extractCep,
  isCommercialProspectComplete,
  missingCommercialFields,
  normalizeCep,
  streetFromAddress,
  type CommercialProspectRecord,
} from "../cli/commercial-prospect-sync-logic";

const COMPLETE_RECORD: CommercialProspectRecord = {
  cnpj: "29980141000108",
  razaoSocial: "Empresa Exemplo Ltda",
  telefone: "",
  email: "",
  segmento: "",
  score: "",
  produtos: "",
  endereco: "Rua das Flores, 50, Centro",
  cidade: "Campinas",
  uf: "SP",
  cep: "13010-100",
};

describe("commercial prospect completion rules", () => {
  it("allows publication when all required geolocation fields exist", () => {
    expect(isCommercialProspectComplete(COMPLETE_RECORD)).toBe(true);
    expect(missingCommercialFields(COMPLETE_RECORD)).toEqual([]);
  });

  it("does not require optional contact or sales-scoring fields", () => {
    expect(
      isCommercialProspectComplete({
        ...COMPLETE_RECORD,
        telefone: "",
        email: "",
        segmento: "",
        score: "",
        produtos: "",
      }),
    ).toBe(true);
  });

  it("rejects records with missing or malformed required fields", () => {
    expect(
      missingCommercialFields({
        ...COMPLETE_RECORD,
        endereco: "",
        cep: "123",
      }),
    ).toEqual(["ENDERECO", "CEP"]);
  });

  it("normalizes and extracts only valid eight-digit CEPs", () => {
    expect(normalizeCep("13010-100")).toBe("13010100");
    expect(normalizeCep("12345")).toBe("");
    expect(extractCep("Centro, Campinas - SP, 13010-100")).toBe("13010100");
    expect(extractCep("Centro, Campinas - SP")).toBe("");
    expect(streetFromAddress("Rua das Flores, 50, Centro")).toBe("Rua das Flores");
  });
});
