import { describe, expect, it } from "vitest";
import {
  excludeKnownProspects,
  parseProspectCsv,
} from "../cli/prospect-import-logic";

const HEADER =
  "cnpj,nome_fantasia,situacao_cadastral,cnae_principal,cnae_secundario,municipio,uf,ddd1,telefone1,ddd2,telefone2,email";

describe("prospect import selection", () => {
  it("validates, filters inactive records, and merges duplicate CNPJs", () => {
    const csv = [
      HEADER,
      '29980141000108,Oceanica,02,7112000,"5030101,6201500",1234,RJ,21,33334444,,,contato@example.com',
      '29.980.141/0001-08,Oceanica,02,7112000,"6201500,7119703",1234,RJ,21,33334444,,,contato@example.com',
      "11.111.111/1111-11,Inválido,02,4711301,,6619,SP,,,,,",
      "00000000000191,Inativa,01,4711301,,6619,SP,,,,,",
    ].join("\r\n");

    const result = parseProspectCsv(`\uFEFF${csv}`);

    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].cnpj).toBe("29980141000108");
    expect(result.candidates[0].cnaesSecundarios).toEqual([
      "5030101",
      "6201500",
      "7119703",
    ]);
    expect(result.candidates[0].telefone).toBe("21 33334444");
    expect(result.invalidCnpjs).toBe(1);
    expect(result.inactive).toBe(1);
    expect(result.duplicateCnpjs).toBe(1);
  });

  it("excludes customers and prospects using normalized CNPJs", () => {
    const candidates = parseProspectCsv(
      [
        HEADER,
        "29980141000108,Cliente,02,7112000,,1234,RJ,,,,,",
        "00000000000191,Prospect existente,02,4711301,,6619,SP,,,,,",
        "12ABC34501DE35,Prospect novo,02,4711301,,6619,SP,,,,,",
      ].join("\n"),
    ).candidates;

    const result = excludeKnownProspects(
      candidates,
      ["29.980.141/0001-08"],
      ["00.000.000/0001-91"],
    );

    expect(result.fresh.map((candidate) => candidate.cnpj)).toEqual([
      "12ABC34501DE35",
    ]);
    expect(result.existingCustomers).toBe(1);
    expect(result.existingProspects).toBe(1);
  });

  it("rejects CSVs without the Receita CNPJ column", () => {
    expect(() => parseProspectCsv("nome,cidade\nEmpresa,Campinas")).toThrow(
      'coluna "cnpj"',
    );
  });
});
