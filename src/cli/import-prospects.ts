import { readFile } from "node:fs/promises";
import { loadLocalEnv, appendGoogleSheetRows, readGoogleSheetRange } from "./google-sheets";

function parseCsv(text: string): string[][] {
  return text.trim().split(/\r?\n/).map((line) => {
    const cells: string[] = [];
    let current = "";
    let quoted = false;
    for (let index = 0; index < line.length; index++) {
      const char = line[index];
      if (char === '"' && line[index + 1] === '"') { current += '"'; index++; continue; }
      if (char === '"') { quoted = !quoted; continue; }
      if (char === "," && !quoted) { cells.push(current); current = ""; continue; }
      current += char;
    }
    cells.push(current);
    return cells;
  });
}

async function main(): Promise<void> {
  await loadLocalEnv();
  const input = process.argv.slice(2).find((value) => value !== "--") ?? "data/prospects-teste-receita.csv";
  const spreadsheetId = process.env.GOOGLE_SHEET_ID;
  if (!spreadsheetId) throw new Error("GOOGLE_SHEET_ID não configurado.");
  const rawRows = parseCsv(await readFile(input, "utf8")).slice(1);
  const byCnpj = new Map<string, string[]>();
  for (const row of rawRows) {
    const cnpj = row[0] ?? "";
    const current = byCnpj.get(cnpj) ?? row.slice();
    const secondary = new Set([...(current[4] ?? "").split(","), ...(row[4] ?? "").split(",")].map((item) => item.trim()).filter(Boolean));
    current[4] = [...secondary].join(",");
    byCnpj.set(cnpj, current);
  }
  const rows = [...byCnpj.values()];
  const existing = await readGoogleSheetRange(spreadsheetId, `'${process.env.GOOGLE_PROSPECTS_SHEET_TAB ?? "Prospects"}'!C2:C`);
  const existingCnpjs = new Set(existing.map((row) => (row[0] ?? "").replace(/\D/g, "")).filter(Boolean));
  const mapped: string[][] = [];
  for (let offset = 0; offset < rows.length; offset += 5) {
    const batch = await Promise.all(rows.slice(offset, offset + 5).map(async (row) => {
    const cnpj = row[0] ?? "";
    let company: Record<string, any> = {};
    try {
      const response = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${cnpj}`);
      if (response.ok) company = await response.json() as Record<string, any>;
    } catch { /* mantém os dados públicos da Receita */ }
    return [
    "",
    "",
    cnpj,
    company.razao_social || row[1] || `CNPJ ${cnpj}`,
    company.nome_fantasia || row[1] || "",
    company.descricao_situacao_cadastral ?? "ATIVA",
    company.cnae_fiscal ?? row[3] ?? "",
    company.cnae_fiscal_descricao ?? "",
    [row[3], row[4], ...(company.cnaes_secundarios ?? []).map((item: any) => item.codigo)].filter(Boolean).join(" | "),
    "VAREJO",
    "",
    "",
    "",
    "",
    "",
    company.municipio ?? row[5] ?? "",
    company.uf ?? row[6] ?? "",
    "NOVO",
    "Receita Federal / BrasilAPI",
    new Date().toISOString(),
    [company.logradouro, company.numero, company.complemento, company.bairro, company.cep].filter(Boolean).join(", "),
    [company.ddd_telefone_1, company.ddd_telefone_2].filter(Boolean).join(" | ") || [row[7], row[8]].filter(Boolean).join(" "),
    company.email ?? row[11] ?? "",
  ];
    }));
    mapped.push(...batch);
  }
  const fresh = mapped.filter((row) => !existingCnpjs.has(row[2].replace(/\D/g, "")));
  await appendGoogleSheetRows(spreadsheetId, process.env.GOOGLE_PROSPECTS_SHEET_TAB ?? "Prospects", fresh);
  process.stdout.write(`Prospects candidatos: ${mapped.length}; novos gravados: ${fresh.length}; duplicados ignorados: ${mapped.length - fresh.length}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
