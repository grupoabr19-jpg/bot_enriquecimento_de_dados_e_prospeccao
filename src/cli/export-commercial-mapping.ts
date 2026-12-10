import { writeFile } from "node:fs/promises";
import { loadLocalEnv, readGoogleSheetRange } from "./google-sheets";

function escapeCsv(value: string): string {
  return /[;,\"\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

async function main(): Promise<void> {
  await loadLocalEnv();
  const spreadsheetId = process.env.GOOGLE_SOURCE_SHEET_ID ?? process.env.GOOGLE_SHEET_ID;
  if (!spreadsheetId) throw new Error("GOOGLE_SOURCE_SHEET_ID ou GOOGLE_SHEET_ID não configurado.");
  const rows = await readGoogleSheetRange(
    spreadsheetId,
    `'${process.env.GOOGLE_SOURCE_SHEET_TAB ?? "Base de clientes"}'!A2:C`,
  );
  const output = process.env.COMMERCIAL_MAPPING_OUTPUT ?? "data/cliente-cnpj.csv";
  const lines = ["Cliente,CNPJ,CodigoCliente"];
  for (const row of rows) {
    const code = String(row[0] ?? "").trim();
    const name = String(row[1] ?? "").trim();
    const cnpj = String(row[2] ?? "").trim();
    if (name && cnpj) lines.push([name, cnpj, code].map(escapeCsv).join(","));
  }
  await writeFile(output, `\uFEFF${lines.join("\r\n")}\r\n`, "utf8");
  process.stdout.write(`Mapeamentos exportados: ${lines.length - 1}; arquivo: ${output}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
