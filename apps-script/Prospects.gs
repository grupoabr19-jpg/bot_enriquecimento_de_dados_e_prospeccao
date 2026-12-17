/**
 * Consolida a aba Prospects por CNPJ.
 * Coluna C = CNPJ; coluna I = CNAEs secundários.
 * Execute consolidarProspects() no Apps Script vinculado à planilha.
 */
function consolidarProspects() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = spreadsheet.getSheetByName("Prospects");

  if (!sheet || sheet.getLastRow() < 2) return;

  const lastRow = sheet.getLastRow();
  const lastColumn = sheet.getLastColumn();
  const range = sheet.getRange(2, 1, lastRow - 1, lastColumn);
  const values = range.getValues();
  const grouped = new Map();

  values.forEach((row) => {
    const cnpj = String(row[2] || "").replace(/\D/g, "");
    if (!cnpj) return;

    const current = grouped.get(cnpj) || row.slice();
    const cnaes = new Set(
      String(current[8] || "")
        .split("|")
        .map((value) => value.trim())
        .filter(Boolean)
    );

    String(row[8] || "")
      .split("|")
      .map((value) => value.trim())
      .filter(Boolean)
      .forEach((cnae) => cnaes.add(cnae));

    current[8] = Array.from(cnaes).join(" | ");

    for (let column = 0; column < row.length; column++) {
      if (!current[column] && row[column]) {
        current[column] = row[column];
      }
    }

    // Coluna AF: Decisão. A validação aceita apenas os estados padronizados.
    current[31] = normalizarDecisao_(current[31]);
    grouped.set(cnpj, current);
  });

  range.clearContent();

  const rows = Array.from(grouped.values()).map((row) =>
    Array.from({ length: lastColumn }, (_, index) => row[index] ?? "")
  );

  if (rows.length) {
    sheet.getRange(2, 1, rows.length, lastColumn).setValues(rows);
  }
}

function normalizarDecisao_(value) {
  const decision = String(value || "")
    .trim()
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  if (decision === "PUBLICADO") return "PUBLICADO";
  if (decision === "REVISAO" || decision === "REVISAO_MANUAL") return "REVISAO";
  if (decision.startsWith("EXCLUIDO")) return "EXCLUIDO";
  if (decision === "PENDENTE" || decision === "PENDENTE_TRIAGEM" || decision === "NOVO" || decision === "") {
    return "PENDENTE";
  }

  return "REVISAO";
}
