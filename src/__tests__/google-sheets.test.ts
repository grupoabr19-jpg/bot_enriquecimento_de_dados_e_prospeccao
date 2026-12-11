import { afterEach, describe, expect, it, vi } from "vitest";
import {
  planEnrichedClientSync,
  readGoogleSheetRange,
  type GoogleSheetSyncPlan,
} from "../cli/google-sheets";

const CLIENT_HEADERS = [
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
];

const ENRICHED_ROW = [
  "29980141000108",
  "OCEANICA ENGENHARIA E CONSULTORIA S.A.",
  "",
  "ATIVA",
  "7112000",
  "Serviços de engenharia",
  "5030101 - Navegação de apoio marítimo",
  "7112000 - Serviços de engenharia | 5030101 - Navegação de apoio marítimo",
  "DAS AMERICAS",
  "03434",
  "BLC 01 SALAS 301 A 308",
  "BARRA DA TIJUCA",
  "RIO DE JANEIRO",
  "RJ",
  "22640102",
  "DAS AMERICAS, 03434, BLC 01 SALAS 301 A 308, BARRA DA TIJUCA, RIO DE JANEIRO - RJ, 22640102",
  "2026-12-02T19:16:46.068Z",
  "OK",
  "https://brasilapi.com.br/api/cnpj/v1/29980141000108",
];

function findWrite(plan: GoogleSheetSyncPlan, cell: string): string[][] | undefined {
  return plan.writes.find((write) => write.range.includes(cell))?.values;
}

describe("Google Sheets enriched-client synchronization", () => {
  it("fills missing fields and CEP by normalized CNPJ without replacing existing notes", () => {
    const existing = Array(CLIENT_HEADERS.length).fill("");
    existing[1] = "Cliente cadastrado";
    existing[2] = "29.980.141/0001-08";
    existing[5] = "PENDENTE";
    existing[18] = "Receita Federal";
    existing[19] = "2026-01-01";
    existing[20] = "Anotação manual";

    const plan = planEnrichedClientSync([CLIENT_HEADERS, existing], [ENRICHED_ROW]);

    expect(plan.appendedRows).toBe(0);
    expect(plan.updatedRows).toBe(1);
    expect(plan.updatedCells).toBeGreaterThan(1);
    expect(findWrite(plan, "X2")).toEqual([["22640102"]]);
    expect(plan.writes.some((write) => write.values.flat().includes("Anotação manual"))).toBe(
      false,
    );
    expect(
      plan.writes.some((write) =>
        write.values.flat().includes("OCEANICA ENGENHARIA E CONSULTORIA S.A."),
      ),
    ).toBe(true);
  });

  it("creates an explicit CEP column and appends new rows below the header", () => {
    const plan = planEnrichedClientSync([], [ENRICHED_ROW]);
    const headerWrite = plan.writes.find((write) => write.range.endsWith("!A1"));
    const rowWrite = plan.writes.find((write) => write.range.endsWith("!A2"));

    expect(plan.appendedRows).toBe(1);
    expect(plan.updatedRows).toBe(0);
    expect(headerWrite?.values[0]).toContain("CEP");
    expect(rowWrite?.values[0][headerWrite?.values[0].indexOf("CEP") ?? -1]).toBe("22640102");
    expect(rowWrite?.values[0][headerWrite?.values[0].indexOf("Segmento") ?? -1]).toBe("");
  });

  it("extracts CEPs already present in an existing address without an API result", () => {
    const existing = Array(CLIENT_HEADERS.length).fill("");
    existing[2] = "29980141000108";
    existing[20] = "DAS AMERICAS, 3434, RIO DE JANEIRO - RJ, 22640-102";

    const plan = planEnrichedClientSync([CLIENT_HEADERS, existing], []);

    expect(plan.appendedRows).toBe(0);
    expect(plan.updatedRows).toBe(1);
    expect(findWrite(plan, "X2")).toEqual([["22640102"]]);
  });

  it("rejects a populated tab without a CNPJ header", () => {
    expect(() => planEnrichedClientSync([["Cliente"], ["Empresa"]], [ENRICHED_ROW])).toThrow(
      "não possui uma coluna CNPJ",
    );
  });
});

describe("Apps Script Sheets API client", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("sends the shared token and returns the Apps Script result", async () => {
    vi.stubEnv("GOOGLE_SHEETS_API_URL", "https://script.google.com/macros/s/test/exec");
    vi.stubEnv("GOOGLE_SHEETS_API_TOKEN", "test-token");
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, result: [["CNPJ"], ["123"]] }), {
        status: 200,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(readGoogleSheetRange("destination-id", "'Prospects'!A1:A")).resolves.toEqual([
      ["CNPJ"],
      ["123"],
    ]);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://script.google.com/macros/s/test/exec",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          action: "readRange",
          token: "test-token",
          spreadsheetId: "destination-id",
          range: "'Prospects'!A1:A",
        }),
      }),
    );
  });

  it("surfaces errors returned by the Apps Script endpoint", async () => {
    vi.stubEnv("GOOGLE_SHEETS_API_URL", "https://script.google.com/macros/s/test/exec");
    vi.stubEnv("GOOGLE_SHEETS_API_TOKEN", "test-token");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
          status: 200,
        }),
      ),
    );

    await expect(readGoogleSheetRange("destination-id", "'Prospects'!A1:A")).rejects.toThrow(
      'Apps Script Sheets API rejeitou "readRange"',
    );
  });
});
