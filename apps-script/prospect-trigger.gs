function doGet() {
  return jsonOutput_({ ok: true, service: "spreadsheet-api" });
}

function doPost(event) {
  try {
    const request = JSON.parse(event.postData.contents);
    const apiToken = getRequiredProperty_("SPREADSHEET_API_TOKEN");
    if (request.token !== apiToken) {
      return jsonOutput_({ ok: false, error: "unauthorized" });
    }

    const result = dispatchSpreadsheetAction_(request);
    SpreadsheetApp.flush();
    return jsonOutput_({ ok: true, result: result === undefined ? null : result });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return jsonOutput_({ ok: false, error: message });
  }
}

function dispatchSpreadsheetAction_(request) {
  switch (request.action) {
    case "readRange":
      return readRange_(request.spreadsheetId, request.range);
    case "listTabs":
      return openAllowedSpreadsheet_(request.spreadsheetId)
        .getSheets()
        .map((sheet) => sheet.getName());
    case "appendRows":
      appendRows_(request.spreadsheetId, request.sheetTitle, request.values);
      return null;
    case "batchUpdate":
      batchUpdate_(request.spreadsheetId, request.writes);
      return null;
    case "batchClear":
      batchClear_(request.spreadsheetId, request.ranges);
      return null;
    case "ensureSheet":
      ensureSheet_(request.spreadsheetId, request.sheetTitle);
      return null;
    default:
      throw new Error("Ação da API de planilhas não reconhecida.");
  }
}

function readRange_(spreadsheetId, rangeA1) {
  const parsed = parseSheetRange_(spreadsheetId, rangeA1);
  const boundedRange = boundOpenEndedRange_(parsed.sheet, parsed.range);
  return boundedRange ? parsed.sheet.getRange(boundedRange).getDisplayValues() : [];
}

function appendRows_(spreadsheetId, sheetTitle, values) {
  const sheet = getAllowedSheet_(spreadsheetId, sheetTitle, true);
  const rows = normalizeRows_(values);
  if (rows.length === 0) return;
  sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
}

function batchUpdate_(spreadsheetId, writes) {
  if (!Array.isArray(writes)) {
    throw new Error("A API recebeu uma lista de gravações inválida.");
  }
  writes.forEach((write) => {
    const parsed = parseSheetRange_(spreadsheetId, write.range, true);
    const values = normalizeRows_(write.values);
    if (values.length > 0) {
      writeValues_(parsed.sheet, parsed.range, values);
    }
  });
}

function writeValues_(sheet, rangeA1, values) {
  const anchor = rangeA1.match(/^([A-Z]+)(\d+)$/i);
  if (!anchor) {
    sheet.getRange(rangeA1).setValues(values);
    return;
  }

  sheet
    .getRange(Number(anchor[2]), columnNumber_(anchor[1]), values.length, values[0].length)
    .setValues(values);
}

function columnNumber_(letters) {
  return letters
    .toUpperCase()
    .split("")
    .reduce((number, character) => number * 26 + character.charCodeAt(0) - 64, 0);
}

function batchClear_(spreadsheetId, ranges) {
  if (!Array.isArray(ranges)) {
    throw new Error("A API recebeu uma lista de intervalos inválida.");
  }
  ranges.forEach((rangeA1) => {
    const parsed = parseSheetRange_(spreadsheetId, rangeA1, true);
    parsed.sheet.getRange(parsed.range).clearContent();
  });
}

function ensureSheet_(spreadsheetId, sheetTitle) {
  const title = String(sheetTitle || "").trim();
  if (!title) throw new Error("O nome da aba da planilha está vazio.");
  const spreadsheet = openAllowedSpreadsheet_(spreadsheetId, true);
  if (!spreadsheet.getSheetByName(title)) {
    spreadsheet.insertSheet(title);
  }
}

function parseSheetRange_(spreadsheetId, rangeA1, writeAccess) {
  if (typeof rangeA1 !== "string") {
    throw new Error("O intervalo da planilha precisa ser texto.");
  }

  let quoted = false;
  let separator = -1;
  for (let index = 0; index < rangeA1.length; index += 1) {
    if (rangeA1[index] === "'") {
      if (quoted && rangeA1[index + 1] === "'") {
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (rangeA1[index] === "!" && !quoted) {
      separator = index;
      break;
    }
  }

  if (separator <= 0 || separator === rangeA1.length - 1) {
    throw new Error("O intervalo precisa incluir o nome da aba e as células.");
  }

  let sheetTitle = rangeA1.slice(0, separator).trim();
  if (sheetTitle.startsWith("'") && sheetTitle.endsWith("'")) {
    sheetTitle = sheetTitle.slice(1, -1).replace(/''/g, "'");
  }
  const sheet = getAllowedSheet_(spreadsheetId, sheetTitle, writeAccess);
  return { sheet: sheet, range: rangeA1.slice(separator + 1).trim() };
}

function boundOpenEndedRange_(sheet, rangeA1) {
  const match = rangeA1.match(/^([A-Z]+)(\d+):([A-Z]+)$/i);
  if (!match) return rangeA1;

  const startRow = Number(match[2]);
  const lastRow = sheet.getLastRow();
  if (lastRow < startRow) return "";
  return match[1] + startRow + ":" + match[3] + lastRow;
}

function normalizeRows_(values) {
  if (!Array.isArray(values)) {
    throw new Error("Os valores da planilha precisam ser uma lista de linhas.");
  }
  if (values.some((row) => !Array.isArray(row))) {
    throw new Error("Cada linha da planilha precisa ser uma lista.");
  }
  if (values.length === 0) return [];

  const width = Math.max(...values.map((row) => row.length));
  if (width === 0) return [];
  return values.map((row) =>
    Array.from({ length: width }, (_, index) => {
      const value = row[index];
      if (value === null || value === undefined) return "";
      if (["string", "number", "boolean"].includes(typeof value)) return value;
      throw new Error("A API recebeu um valor de célula inválido.");
    }),
  );
}

function openAllowedSpreadsheet_(spreadsheetId, writeAccess) {
  const id = String(spreadsheetId || "").trim();
  const properties = PropertiesService.getScriptProperties();
  const allowedIds = [
    properties.getProperty("GOOGLE_SHEET_ID"),
    properties.getProperty("GOOGLE_SOURCE_SHEET_ID"),
    properties.getProperty("GOOGLE_CNAE_SHEET_ID"),
  ].filter(Boolean);

  if (!id || !allowedIds.includes(id)) {
    throw new Error("A planilha solicitada não está autorizada para esta API.");
  }
  if (writeAccess && id !== properties.getProperty("GOOGLE_SHEET_ID")) {
    throw new Error("A API não permite gravar na planilha de origem.");
  }
  return SpreadsheetApp.openById(id);
}

function getAllowedSheet_(spreadsheetId, sheetTitle, writeAccess) {
  const title = String(sheetTitle || "").trim();
  if (!title) throw new Error("O nome da aba da planilha está vazio.");
  const sheet = openAllowedSpreadsheet_(spreadsheetId, writeAccess).getSheetByName(title);
  if (!sheet) throw new Error('A planilha não possui a aba "' + title + '".');
  return sheet;
}

function getRequiredProperty_(name) {
  const value = PropertiesService.getScriptProperties().getProperty(name);
  if (!value || !value.trim()) {
    throw new Error("Configure a propriedade " + name + " no Apps Script.");
  }
  return value.trim();
}

function jsonOutput_(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(
    ContentService.MimeType.JSON,
  );
}

function autorizarAcessoPlanilhas() {
  const properties = PropertiesService.getScriptProperties();
  [
    properties.getProperty("GOOGLE_SHEET_ID"),
    properties.getProperty("GOOGLE_SOURCE_SHEET_ID"),
    properties.getProperty("GOOGLE_CNAE_SHEET_ID"),
  ]
    .filter(Boolean)
    .forEach((spreadsheetId) => SpreadsheetApp.openById(spreadsheetId).getSheets());
}

function iniciarProspeccao() {
  return iniciarEtapaProspeccao_("completo", 20);
}

function iniciarDescoberta() {
  return iniciarEtapaProspeccao_("descoberta", 20);
}

function iniciarImportacao() {
  return iniciarEtapaProspeccao_("importacao", 20);
}

function iniciarComercial() {
  return iniciarEtapaProspeccao_("comercial", 20);
}

function iniciarEtapaProspeccao_(stage, batchSize) {
  const allowedStages = ["completo", "descoberta", "importacao", "comercial"];
  const normalizedStage = String(stage || "").trim().toLowerCase();
  const normalizedBatchSize = Number(batchSize);

  if (!allowedStages.includes(normalizedStage)) {
    throw new Error("Etapa inválida. Use completo, descoberta, importacao ou comercial.");
  }
  if (!Number.isInteger(normalizedBatchSize) || normalizedBatchSize < 1) {
    throw new Error("O tamanho do lote deve ser um inteiro maior que zero.");
  }

  const currentStatus = consultarProspeccao();
  if (currentStatus && ["queued", "claimed", "running"].indexOf(currentStatus.status) >= 0) {
    throw new Error(
      "Uma execução já está em andamento" +
        (currentStatus.jobId ? ": " + currentStatus.jobId : (currentStatus.id ? ": " + currentStatus.id : "")) +
        "."
    );
  }

  const path =
    "/run?stage=" +
    encodeURIComponent(normalizedStage) +
    "&batch=" +
    encodeURIComponent(normalizedBatchSize);
  return chamarBotRender_(path, "post", 202);
}

function consultarProspeccao() {
  return chamarBotRender_("/status", "get", 200);
}

function chamarBotRender_(path, method, expectedStatus) {
  const properties = PropertiesService.getScriptProperties();
  const baseUrl = properties.getProperty("RENDER_BASE_URL");
  const token = properties.getProperty("BOT_TRIGGER_TOKEN");

  if (!baseUrl || !token) {
    throw new Error("Configure RENDER_BASE_URL e BOT_TRIGGER_TOKEN nas Script Properties.");
  }

  const normalizedBaseUrl = baseUrl.trim().replace(/\/+$/, "");
  if (!/^https:\/\//i.test(normalizedBaseUrl)) {
    throw new Error("RENDER_BASE_URL precisa começar com https://.");
  }

  const response = UrlFetchApp.fetch(normalizedBaseUrl + path, {
    method: method,
    headers: {
      Authorization: "Bearer " + token,
    },
    muteHttpExceptions: true,
  });

  const status = response.getResponseCode();
  const body = response.getContentText();
  if (status !== expectedStatus) {
    throw new Error("Falha na chamada ao bot (" + status + "): " + body);
  }

  const result = JSON.parse(body);
  Logger.log(JSON.stringify(result));
  return result;
}
