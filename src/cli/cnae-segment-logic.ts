export type CnaeClassification = {
  segmento: string;
  produtos: string;
  score: "ALTO" | "MEDIO" | "BAIXO" | "REVISAO";
};

type Rule = CnaeClassification & { prefixes: string[] };

const RULES: Rule[] = [
  {
    prefixes: ["2511000", "2599301"],
    segmento: "ESTRUTURAS METALICAS",
    produtos: "PERFIL ESTRUTURAL | CHAPA | TUBO | METALON",
    score: "ALTO",
  },
  {
    prefixes: ["2513600", "2521700", "2522500"],
    segmento: "CALDEIRARIA E EQUIPAMENTOS",
    produtos: "CHAPA | PERFIL ESTRUTURAL | TUBO | LAMINADO",
    score: "ALTO",
  },
  {
    prefixes: ["2539001", "2539002", "2599302"],
    segmento: "USINAGEM E TRANSFORMACAO DE METAIS",
    produtos: "CHAPA | BARRA | TUBO | ACO ESPECIAL",
    score: "ALTO",
  },
  {
    prefixes: ["2421100", "2422901", "2422902", "2423702", "2424502", "2431800", "2439300", "2451200", "2452100"],
    segmento: "SIDERURGIA E METALURGIA",
    produtos: "BOBINA | CHAPA | PERFIL | TUBO | ACO LONGO",
    score: "ALTO",
  },
  {
    prefixes: ["2542000", "2591800", "2592601", "2592602", "2599399"],
    segmento: "PRODUTOS DE METAL",
    produtos: "CHAPA | TUBO | CANTONEIRA | PERFIL",
    score: "ALTO",
  },
  {
    prefixes: ["2822401", "2822402", "2829199", "2832100", "2833000", "2840200", "2854200", "2861500", "2869100"],
    segmento: "MAQUINAS E EQUIPAMENTOS",
    produtos: "CHAPA | PERFIL ESTRUTURAL | TUBO | LAMINADO",
    score: "ALTO",
  },
  {
    prefixes: ["2910701", "2930101", "2930102", "2930103", "2941700", "2943300", "2944100", "2949299"],
    segmento: "VEICULOS E IMPLEMENTOS",
    produtos: "CHAPA | PERFIL | TUBO | ACO LONGO",
    score: "ALTO",
  },
  {
    prefixes: ["2330301", "2330302", "2330305", "2330399", "2391502", "2391503"],
    segmento: "MATERIAIS PARA CONSTRUCAO",
    produtos: "CHAPA | PERFIL | TUBO | TELHA",
    score: "MEDIO",
  },
  {
    prefixes: ["101", "105", "106", "107", "108", "109", "201", "202", "205", "206", "207", "212"],
    segmento: "INDUSTRIA DE TRANSFORMACAO",
    produtos: "MANUTENCAO INDUSTRIAL | ESTRUTURA METALICA | CHAPA",
    score: "MEDIO",
  },
];

function normalizeCnae(value: string): string {
  return value.replace(/\D/g, "");
}

export function classifyCnae(cnae: string): CnaeClassification | undefined {
  const normalized = normalizeCnae(cnae);
  if (!normalized) return undefined;

  return RULES.find((rule) => rule.prefixes.some((prefix) => normalized.startsWith(prefix)));
}

export function applyCnaeClassification<T extends { cnaePrincipal?: string; segmento: string; produtos: string; score: string }>(record: T): T {
  const classification = classifyCnae(record.cnaePrincipal ?? "");
  if (!classification) return record;

  return {
    ...record,
    segmento: record.segmento || classification.segmento,
    produtos: record.produtos || classification.produtos,
    score: ["", "SEM BASE PARA PONTUAR", "A CLASSIFICAR"].includes(record.score.trim().toUpperCase())
      ? classification.score
      : record.score,
  };
}

export function classifyCustomerType(segmento: string, cnae: string): string {
  const text = `${segmento} ${cnae}`.toUpperCase();
  if (text.includes("ESTRUTUR")) return "ESTRUTURISTA";
  if (text.includes("CALDEIR") || text.includes("TANQUE")) return "CALDEIREIRO";
  if (text.includes("USINAGEM") || text.includes("METALURG")) return "INDUSTRIA_METALMECANICA";
  if (text.includes("MAQUINA") || text.includes("EQUIPAMENTO")) return "FABRICANTE_DE_MAQUINAS";
  if (text.includes("VEICULO") || text.includes("IMPLEMENTO")) return "FABRICANTE_DE_IMPLEMENTOS";
  if (text.includes("CONSTRUCAO") || text.includes("MATERIAL")) return "CONSTRUCAO_CIVIL";
  if (text.includes("INDUSTRIA")) return "INDUSTRIA";
  if (text.includes("ATACADO") || text.includes("DISTRIB")) return "ATACADO";
  if (text.includes("VAREJO") || text.includes("COMERC")) return "VAREJO";
  return "REVISAO";
}
