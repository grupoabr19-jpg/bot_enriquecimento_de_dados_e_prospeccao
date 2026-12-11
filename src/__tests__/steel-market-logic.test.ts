import { describe, expect, it } from "vitest";
import { buildSteelMarketPlan, type SteelMarketEnrichment } from "../cli/steel-market-logic";

const enrichment: SteelMarketEnrichment = {
  generatedAt: "2026-12-11T12:00:00.000Z",
  cagedCompetencia: "202610",
  populationYear: 2025,
  municipalities: [
    {
      key: "CAMPINAS|SP",
      cidade: "CAMPINAS",
      uf: "SP",
      municipioIbgeId: 3509502,
      populacao: 1200000,
      anoPopulacao: 2025,
      volumeKg: 12000,
      valorBrl: 75000,
      ticketBrl: 6.25,
      consumoAcoKgCapita: 0.01,
      cagedCompetencia: "202610",
      cagedAdmissoes: 120,
      cagedDesligamentos: 90,
      cagedSaldo: 30,
      cagedAdmissoesMetal: 12,
      cagedDesligamentosMetal: 8,
      cagedSaldoMetal: 4,
    },
  ],
  sources: [
    {
      nome: "IBGE SIDRA",
      tipo: "API oficial",
      url: "https://example.test/ibge",
      periodo: "2025",
      uso: "População",
    },
  ],
  errors: [{ cidade: "SANTA RITA", uf: "MG", motivo: "Sem correspondência" }],
};

describe("steel market enrichment plan", () => {
  it("fills population and CAGED fields without changing original commercial fields", () => {
    const headers = [
      "competencia",
      "data_venda",
      "canal",
      "tipo_vendedor",
      "vendedor",
      "regiao",
      "cidade",
      "uf",
      "cliente",
      "volume_kg",
      "valor_brl",
      "margin1_brl",
      "margin2_brl",
      "previous_year_value_brl",
      "meta_kg",
      "meta_brl",
      "ticket_brl",
      "populacao",
      "consumo_aco_kg_capita",
      "fonte_arquivo",
      "fonte_aba",
      "fonte_linha",
      "importado_em",
    ];
    const existingRow = Array(23).fill("");
    existingRow[6] = "CAMPINAS";
    existingRow[7] = "SP";
    const plan = buildSteelMarketPlan([headers, existingRow], enrichment);
    const write = plan.baseWrites.find((item) => item.range.endsWith("!R2:AI2"));

    expect(plan.updatedRows).toBe(1);
    expect(plan.resolvedMunicipalities).toBe(1);
    expect(plan.unresolvedMunicipalities).toBe(1);
    expect(write?.values[0][0]).toBe("1200000");
    expect(write?.values[0][1]).toBe("0.01");
    expect(plan.municipalityRows[1]).toContain("1200000");
    expect(plan.errorRows[1]).toContain("Sem correspondência");
  });

  it("adds missing market columns at the end of the commercial sheet", () => {
    const plan = buildSteelMarketPlan(
      [
        ["cidade", "uf", "populacao", "consumo_aco_kg_capita"],
        ["CAMPINAS", "SP", "", ""],
      ],
      enrichment,
    );

    expect(plan.baseWrites[0].range).toContain("!E1");
    expect(plan.baseWrites[0].values[0]).toContain("caged_saldo_setor_metal");
    expect(plan.baseWrites[1].values[0][0]).toBe("1200000");
  });
});
