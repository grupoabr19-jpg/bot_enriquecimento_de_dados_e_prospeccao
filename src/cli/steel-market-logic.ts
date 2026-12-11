import type { GoogleSheetValueWrite } from "./google-sheets";

export type SteelMarketMunicipality = {
  key: string;
  cidade: string;
  uf: string;
  municipioIbgeId: number;
  populacao: number;
  anoPopulacao: number;
  volumeKg: number;
  valorBrl: number;
  ticketBrl: number;
  consumoAcoKgCapita: number;
  cagedCompetencia: string;
  cagedAdmissoes: number;
  cagedDesligamentos: number;
  cagedSaldo: number;
  cagedAdmissoesMetal: number;
  cagedDesligamentosMetal: number;
  cagedSaldoMetal: number;
};

export type SteelMarketSource = {
  nome: string;
  tipo: string;
  url: string;
  periodo: string;
  uso: string;
};

export type SteelMarketError = {
  cidade: string;
  uf: string;
  motivo: string;
};

export type SteelMarketEnrichment = {
  generatedAt: string;
  cagedCompetencia: string;
  populationYear: number;
  municipalities: SteelMarketMunicipality[];
  sources: SteelMarketSource[];
  errors: SteelMarketError[];
};

export type SteelMarketPlan = {
  baseWrites: GoogleSheetValueWrite[];
  municipalityRows: string[][];
  sourceRows: string[][];
  errorRows: string[][];
  updatedRows: number;
  resolvedMunicipalities: number;
  unresolvedMunicipalities: number;
};

const BASE_HEADERS = [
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

const EXTRA_HEADERS = [
  "municipio_ibge_id",
  "ano_populacao",
  "fonte_populacao",
  "caged_competencia",
  "caged_admissoes",
  "caged_desligamentos",
  "caged_saldo",
  "caged_admissoes_setor_metal",
  "caged_desligamentos_setor_metal",
  "caged_saldo_setor_metal",
  "fonte_caged",
  "data_atualizacao_mercado",
];

const MUNICIPALITY_HEADERS = [
  "cidade",
  "uf",
  "municipio_ibge_id",
  "populacao",
  "ano_populacao",
  "volume_vendido_kg",
  "valor_vendido_brl",
  "ticket_medio_brl",
  "consumo_vendido_kg_capita",
  "caged_competencia",
  "caged_admissoes",
  "caged_desligamentos",
  "caged_saldo",
  "caged_admissoes_setor_metal",
  "caged_desligamentos_setor_metal",
  "caged_saldo_setor_metal",
  "fonte_populacao",
  "fonte_caged",
  "atualizado_em",
];

const SOURCE_HEADERS = ["nome", "tipo", "url", "periodo", "uso", "consultado_em"];

const ERROR_HEADERS = ["cidade", "uf", "motivo", "consultado_em"];

function normalizeHeader(value: string): string {
  return value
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

function cityKey(city: string, uf: string): string {
  return `${city.trim().toUpperCase()}|${uf.trim().toUpperCase()}`;
}

function numberString(value: number): string {
  return Number.isFinite(value) ? String(value) : "";
}

function decimalString(value: number): string {
  return Number.isFinite(value) ? value.toFixed(6).replace(/0+$/, "").replace(/\.$/, "") : "";
}

export function buildSteelMarketPlan(
  existingRows: string[][],
  enrichment: SteelMarketEnrichment,
  sheetTitle = "BASE_COMERCIAL",
): SteelMarketPlan {
  if (existingRows.length === 0) {
    throw new Error(`A aba "${sheetTitle}" está vazia.`);
  }

  const headers = [...existingRows[0]];
  const cityColumn = headers.findIndex((header) => normalizeHeader(header) === "cidade");
  const ufColumn = headers.findIndex((header) => normalizeHeader(header) === "uf");
  const populationColumn = headers.findIndex((header) => normalizeHeader(header) === "populacao");
  const consumptionColumn = headers.findIndex(
    (header) => normalizeHeader(header) === "consumoacokgcapita",
  );
  if (cityColumn < 0 || ufColumn < 0 || populationColumn < 0 || consumptionColumn < 0) {
    throw new Error(
      `A aba "${sheetTitle}" não possui as colunas obrigatórias cidade, uf, populacao e consumo_aco_kg_capita.`,
    );
  }

  const baseWrites: GoogleSheetValueWrite[] = [];
  const existingHeaderNames = new Set(headers.map(normalizeHeader));
  const missingHeaders = EXTRA_HEADERS.filter(
    (header) => !existingHeaderNames.has(normalizeHeader(header)),
  );
  if (missingHeaders.length > 0) {
    const firstNewColumn = headers.length;
    headers.push(...missingHeaders);
    baseWrites.push({
      range: `'${sheetTitle}'!${columnName(firstNewColumn)}1`,
      values: [missingHeaders],
    });
  }

  const municipalityByKey = new Map(
    enrichment.municipalities.map((municipality) => [municipality.key, municipality]),
  );
  const extraColumns = EXTRA_HEADERS.map((header) =>
    headers.findIndex((existing) => normalizeHeader(existing) === normalizeHeader(header)),
  );
  const firstColumn = Math.min(populationColumn, consumptionColumn, ...extraColumns);
  const lastColumn = Math.max(populationColumn, consumptionColumn, ...extraColumns);
  const updatedRows = new Set<number>();
  const chunkSize = 2000;

  for (let start = 1; start < existingRows.length; start += chunkSize) {
    const end = Math.min(existingRows.length, start + chunkSize);
    const values: string[][] = [];
    for (let rowIndex = start; rowIndex < end; rowIndex++) {
      const row = existingRows[rowIndex];
      const municipality = municipalityByKey.get(
        cityKey(row[cityColumn] ?? "", row[ufColumn] ?? ""),
      );
      if (!municipality) {
        values.push(Array(lastColumn - firstColumn + 1).fill(""));
        continue;
      }

      const enriched = Array(lastColumn - firstColumn + 1).fill("");
      enriched[populationColumn - firstColumn] =
        row[populationColumn] || numberString(municipality.populacao);
      enriched[consumptionColumn - firstColumn] =
        row[consumptionColumn] || decimalString(municipality.consumoAcoKgCapita);
      extraColumns.forEach((columnIndex, extraIndex) => {
        if (columnIndex < 0) return;
        switch (normalizeHeader(EXTRA_HEADERS[extraIndex])) {
          case "municipioibgeid":
            enriched[columnIndex - firstColumn] = numberString(municipality.municipioIbgeId);
            break;
          case "anopopulacao":
            enriched[columnIndex - firstColumn] = numberString(municipality.anoPopulacao);
            break;
          case "fontepopulacao":
            enriched[columnIndex - firstColumn] = "IBGE SIDRA tabela 6579";
            break;
          case "cagedcompetencia":
            enriched[columnIndex - firstColumn] = municipality.cagedCompetencia;
            break;
          case "cagedadmissoes":
            enriched[columnIndex - firstColumn] = numberString(municipality.cagedAdmissoes);
            break;
          case "cageddesligamentos":
            enriched[columnIndex - firstColumn] = numberString(municipality.cagedDesligamentos);
            break;
          case "cagedsaldo":
            enriched[columnIndex - firstColumn] = numberString(municipality.cagedSaldo);
            break;
          case "cagedadmissoessetormetal":
            enriched[columnIndex - firstColumn] = numberString(municipality.cagedAdmissoesMetal);
            break;
          case "cageddesligamentossetormetal":
            enriched[columnIndex - firstColumn] = numberString(
              municipality.cagedDesligamentosMetal,
            );
            break;
          case "cagedsaldosetormetal":
            enriched[columnIndex - firstColumn] = numberString(municipality.cagedSaldoMetal);
            break;
          case "fontecaged":
            enriched[columnIndex - firstColumn] = "MTE Novo CAGED";
            break;
          case "dataatualizacaomercado":
            enriched[columnIndex - firstColumn] = enrichment.generatedAt;
            break;
          default:
            break;
        }
      });
      values.push(enriched);
      updatedRows.add(rowIndex + 1);
    }

    baseWrites.push({
      range: `'${sheetTitle}'!${columnName(firstColumn)}${start + 1}:${columnName(lastColumn)}${end}`,
      values,
    });
  }

  const municipalityRows = [
    MUNICIPALITY_HEADERS,
    ...enrichment.municipalities.map((municipality) => [
      municipality.cidade,
      municipality.uf,
      numberString(municipality.municipioIbgeId),
      numberString(municipality.populacao),
      numberString(municipality.anoPopulacao),
      decimalString(municipality.volumeKg),
      decimalString(municipality.valorBrl),
      decimalString(municipality.ticketBrl),
      decimalString(municipality.consumoAcoKgCapita),
      municipality.cagedCompetencia,
      numberString(municipality.cagedAdmissoes),
      numberString(municipality.cagedDesligamentos),
      numberString(municipality.cagedSaldo),
      numberString(municipality.cagedAdmissoesMetal),
      numberString(municipality.cagedDesligamentosMetal),
      numberString(municipality.cagedSaldoMetal),
      "IBGE SIDRA tabela 6579",
      "MTE Novo CAGED",
      enrichment.generatedAt,
    ]),
  ];

  const sourceRows = [
    SOURCE_HEADERS,
    ...enrichment.sources.map((source) => [
      source.nome,
      source.tipo,
      source.url,
      source.periodo,
      source.uso,
      enrichment.generatedAt,
    ]),
  ];
  const errorRows = [
    ERROR_HEADERS,
    ...enrichment.errors.map((error) => [
      error.cidade,
      error.uf,
      error.motivo,
      enrichment.generatedAt,
    ]),
  ];

  return {
    baseWrites,
    municipalityRows,
    sourceRows,
    errorRows,
    updatedRows: updatedRows.size,
    resolvedMunicipalities: enrichment.municipalities.length,
    unresolvedMunicipalities: enrichment.errors.length,
  };
}
