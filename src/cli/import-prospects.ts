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
  const rows = parseCsv(await readFile(input, "utf8")).slice(1);
  const existing = await readGoogleSheetRange(spreadsheetId, `'${process.env.GOOGLE_PROSPECTS_SHEET_TAB ?? "Prospects"}'!C2:C`);
  const existingCnpjs = new Set(existing.map((row) => (row[0] ?? "").replace(/\D/g, "")).filter(Boolean));
  const mapped = rows.map((row) => [
    "",
    row[1] ?? "",
    row[0] ?? "",
    "",
    row[1] ?? "",
    "ATIVA",
    row[3] ?? "",
    "",
    row[4] ?? "",
    "VAREJO",
    "",
    "Receita Federal / CNPJ Aberto",
    "NOVO",
  ]);
  const fresh = mapped.filter((row) => !existingCnpjs.has(row[2].replace(/\D/g, "")));
  await appendGoogleSheetRows(spreadsheetId, process.env.GOOGLE_PROSPECTS_SHEET_TAB ?? "Prospects", fresh);
  process.stdout.write(`Prospects candidatos: ${mapped.length}; novos gravados: ${fresh.length}; duplicados ignorados: ${mapped.length - fresh.length}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
