import { describe, expect, it } from "vitest";
import {
  isValidCnpj,
  normalizeCnpj,
  parseCnpjInput,
  parseCsv,
  serializeCsv,
} from "../cli/cnpj-enrichment";

describe("CNPJ enrichment CSV helpers", () => {
  it("normalizes and validates numeric and alphanumeric CNPJs", () => {
    expect(normalizeCnpj("00.000.000/0001-91")).toBe("00000000000191");
    expect(isValidCnpj("00.000.000/0001-91")).toBe(true);
    expect(isValidCnpj("191")).toBe(true);
    expect(isValidCnpj("12ABC34501DE35")).toBe(true);
    expect(isValidCnpj("11.111.111/1111-11")).toBe(false);
  });

  it("reads CNPJs from semicolon-delimited input with a UTF-8 BOM", () => {
    const input = "\uFEFFCNPJ;Observação\r\n00.000.000/0001-91;Empresa A\r\n";
    expect(parseCnpjInput(input)).toEqual(["00000000000191"]);
  });

  it("parses quoted delimiters and escaped quotes", () => {
    expect(parseCsv('CNPJ,Nome\r\n123,"Empresa, ""Teste"""\r\n')).toEqual([
      ["CNPJ", "Nome"],
      ["123", 'Empresa, "Teste"'],
    ]);
  });

  it("serializes rows as UTF-8, semicolon-delimited CSV", () => {
    const csv = serializeCsv([
      ["CNPJ", "Razão Social"],
      ["00000000000191", "Empresa; Exemplo"],
    ]);
    expect(csv).toBe(
      '\uFEFFCNPJ;Razão Social\r\n00000000000191;"Empresa; Exemplo"\r\n',
    );
  });

  it("rejects CSV without a CNPJ column and malformed quoting", () => {
    expect(() => parseCnpjInput("Nome;Cidade\r\nEmpresa;Brasília")).toThrow(
      'coluna chamada "CNPJ"',
    );
    expect(() => parseCsv('CNPJ;Nome\r\n123;"aberto')).toThrow(
      "aspas sem fechamento",
    );
  });
});
