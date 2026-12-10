import { writeFile } from "node:fs/promises";
import { loadLocalEnv, readGoogleSheetRange } from "./google-sheets";

const HEADERS = [
  "CNPJ",
  "Razão Social",
  "Nome Fantasia",
  "Situação Cadastral",
  "CNAE Principal",
  "Descrição CNAE Principal",
  "CNAEs Secundários",
  "Segmento",
  "Telefone",
  "E-mail",
  "Cidade",
  "UF",
  "Endereço",
  "CEP",
  "Fonte Endereço",
  "Observação",
];

function csv(value: string): string {
  return /[;,"\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function normalizeHeader(value: string | undefined): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

async function main(): Promise<void> {
  await loadLocalEnv();
  const spreadsheetId = process.env.GOOGLE_SHEET_ID;
  if (!spreadsheetId) throw new Error("GOOGLE_SHEET_ID não configurado.");
  const sheetTitle = process.env.GOOGLE_ENRICHED_SHEET_TAB ?? "Clientes Enriquecidos";
  const quotedTitle = `'${sheetTitle.replace(/'/g, "''")}'`;
  const [headerRows, rows] = await Promise.all([
    readGoogleSheetRange(spreadsheetId, `${quotedTitle}!A1:AZ1`),
    readGoogleSheetRange(spreadsheetId, `${quotedTitle}!A2:AZ`),
  ]);
  const headers = headerRows[0] ?? [];
  const column = (...names: string[]) =>
    headers.findIndex((header) => names.includes(normalizeHeader(header)));
  const columns = {
    cnpj: column("cnpj", "cnpjcompleto"),
    razaoSocial: column("razaosocial", "nome/razaosocial"),
    nomeFantasia: column("nomefantasia"),
    situacao: column("situacaocadastral"),
    cnaePrincipal: column("cnaeprincipal"),
    descricaoCnae: column("descricaocnaeprincipal"),
    cnaesSecundarios: column("cnaessecundarios"),
    segmento: column("segmento"),
    telefone: column("telefone"),
    email: column("email"),
    cidade: column("cidade", "municipio"),
    uf: column("uf"),
    endereco: column("enderecocadastral", "endereco", "enderecocompleto"),
    cep: column("cep", "codigopostal"),
    fonteEndereco: column("fonteendereco"),
    observacao: column("observacao"),
  };
  if (columns.cnpj < 0) {
    throw new Error(`A aba "${sheetTitle}" não possui uma coluna CNPJ; exportação cancelada.`);
  }
  const output = process.env.ENRICHED_CLIENTS_OUTPUT ?? "data/clientes-enriquecidos-export.csv";
  const lines = [HEADERS.join(";")];
  for (const row of rows) {
    const get = (index: number) => (index < 0 ? "" : (row[index] ?? ""));
    const address = get(columns.endereco) || get(columns.observacao);
    const values = [
      get(columns.cnpj),
      get(columns.razaoSocial),
      get(columns.nomeFantasia),
      get(columns.situacao),
      get(columns.cnaePrincipal),
      get(columns.descricaoCnae),
      get(columns.cnaesSecundarios),
      get(columns.segmento),
      get(columns.telefone),
      get(columns.email),
      get(columns.cidade),
      get(columns.uf),
      address,
      get(columns.cep),
      get(columns.fonteEndereco),
      get(columns.observacao),
    ];
    if (values[0].trim()) {
      lines.push(values.map((value) => csv(String(value))).join(";"));
    }
  }
  await writeFile(output, `\uFEFF${lines.join("\r\n")}\r\n`, "utf8");
  process.stdout.write(`Clientes exportados: ${lines.length - 1}; arquivo: ${output}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
