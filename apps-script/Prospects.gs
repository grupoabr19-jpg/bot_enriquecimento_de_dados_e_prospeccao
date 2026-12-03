/**
 * Consolida a aba Prospects por CNPJ.
 * Coluna C = CNPJ; coluna I = CNAEs secundários.
 * Execute consolidarProspects() no Apps Script vinculado à planilha.
 */
function consolidarProspects() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName('Prospects');
  if (!sheet || sheet.getLastRow() < 2) return;
  const range = sheet.getRange(2, 1, sheet.getLastRow() - 1, 23);
  const values = range.getValues();
  const grouped = new Map();
  values.forEach((row) => {
    const cnpj = String(row[2] || '').replace(/\D/g, '');
    if (!cnpj) return;
    const current = grouped.get(cnpj) || row.slice();
    const cnaes = new Set(String(current[8] || '').split('|').map(s => s.trim()).filter(Boolean));
    String(row[8] || '').split('|').map(s => s.trim()).filter(Boolean).forEach(cnae => cnaes.add(cnae));
    current[8] = Array.from(cnaes).join(' | ');
    if (!current[3] && row[3]) current[3] = row[3];
    if (!current[4] && row[4]) current[4] = row[4];
    if (!current[10] && row[10]) current[10] = row[10];
    if (!current[21] && row[21]) current[21] = row[21];
    if (!current[22] && row[22]) current[22] = row[22];
    grouped.set(cnpj, current);
  });
  range.clearContent();
  const rows = Array.from(grouped.values());
  if (rows.length) sheet.getRange(2, 1, rows.length, 23).setValues(rows);
}
