import { describe, expect, it } from "vitest";
import { planCommercialAddressSync, resolveViaCepResponse } from "../cli/commercial-address-sync";

const HEADERS = [
  "Razão social",
  "CNPJ",
  "Telefone",
  "E-mail",
  "Segmento",
  "Score potencial de consumo",
  "Produtos prováveis",
  "Endereço cadastral",
  "Cidade",
  "UF",
  "CEP",
];

const COMPANY = {
  razao_social: "Empresa Exemplo Ltda",
  logradouro: "Rua das Flores",
  numero: "50",
  complemento: "Sala 2",
  bairro: "Centro",
  municipio: "Campinas",
  uf: "SP",
  cep: "13010-100",
};

describe("commercial address synchronization", () => {
  it("fills blank CEP and replaces an address without the cadastral street", () => {
    const row = [
      "Empresa Exemplo Ltda",
      "12.345.678/0001-90",
      "Telefone manual",
      "email@example.com",
      "Varejo",
      "Score manual",
      "Produto manual",
      "Centro",
      "Campinas",
      "SP",
      "",
    ];
    const plan = planCommercialAddressSync(
      HEADERS,
      [row],
      4,
      new Map([["12345678000190", COMPANY]]),
    );

    expect(plan.cepFilled).toBe(1);
    expect(plan.addressUpdated).toBe(1);
    expect(plan.writes).toContainEqual({
      range: "'Prospecção Comercial'!K4",
      values: [["13010100"]],
    });
    expect(plan.writes).toContainEqual({
      range: "'Prospecção Comercial'!H4",
      values: [["Rua das Flores, 50, Sala 2, Centro"]],
    });
    expect(plan.writes.some((write) => write.values.flat().includes("Score manual"))).toBe(false);
  });

  it("preserves an existing CEP and an address that already contains the API street", () => {
    const row = [
      "Empresa Exemplo Ltda",
      "12345678000190",
      "",
      "",
      "",
      "",
      "",
      "RUA DAS FLORES, 50, CENTRO",
      "Campinas",
      "SP",
      "13010100",
    ];
    const plan = planCommercialAddressSync(
      HEADERS,
      [row],
      4,
      new Map([["12345678000190", COMPANY]]),
    );

    expect(plan.writes).toEqual([]);
    expect(plan.cepFilled).toBe(0);
    expect(plan.addressUpdated).toBe(0);
  });

  it("extracts a CEP from the existing address even if lookup failed", () => {
    const row = [
      "Empresa Exemplo Ltda",
      "12345678000190",
      "",
      "",
      "",
      "",
      "",
      "Rua das Flores, Campinas - SP, 13010-100",
      "Campinas",
      "SP",
      "",
    ];
    const plan = planCommercialAddressSync(HEADERS, [row], 4, new Map());

    expect(plan.writes).toContainEqual({
      range: "'Prospecção Comercial'!K4",
      values: [["13010100"]],
    });
  });

  it("rejects a tab without the required CNPJ, address, and CEP columns", () => {
    expect(() =>
      planCommercialAddressSync(["Empresa"], [["Empresa Exemplo"]], 2, new Map()),
    ).toThrow("precisa ter colunas CNPJ, Endereço e CEP");
  });

  it("uses a unique ViaCEP match and leaves ambiguous street results unresolved", () => {
    const matches = [
      {
        cep: "13010-100",
        uf: "SP",
        localidade: "Campinas",
        bairro: "Centro",
      },
      {
        cep: "13020-200",
        uf: "SP",
        localidade: "Campinas",
        bairro: "Cambuí",
      },
    ];

    expect(resolveViaCepResponse(matches, "SP", "Campinas", "Cambuí")).toEqual({ cep: "13020200" });
    expect(resolveViaCepResponse(matches, "SP", "Campinas", "")).toEqual({
      error: "VIACEP_RESULTADO_AMBIGUO",
    });
    expect(resolveViaCepResponse(matches, "RJ", "Campinas", "")).toEqual({
      error: "VIACEP_NENHUM_RESULTADO",
    });
  });
});
