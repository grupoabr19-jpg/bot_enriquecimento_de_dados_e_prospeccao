import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const script = readFileSync(resolve(process.cwd(), "apps-script/prospect-trigger.gs"), "utf8");

function createAppsScriptContext() {
  const properties = new Map([
    ["SPREADSHEET_API_TOKEN", "test-token"],
    ["GOOGLE_SHEET_ID", "destination-id"],
    ["GOOGLE_SOURCE_SHEET_ID", "source-id"],
  ]);
  const rangeCalls: unknown[][] = [];
  const writes: unknown[][] = [];
  const sheet = {
    getName: () => "Prospects",
    getLastRow: () => 2,
    getRange: (...args: unknown[]) => {
      rangeCalls.push(args);
      return {
        getDisplayValues: () => [["CNPJ"], ["123"]],
        setValues: (values: unknown[][]) => writes.push(values),
        clearContent: () => undefined,
      };
    },
  };
  const spreadsheet = {
    getSheets: () => [sheet],
    getSheetByName: (name: string) => (name === "Prospects" ? sheet : null),
    insertSheet: (name: string) =>
      name === "MERCADO_ACO_MUNICIPIOS" ? { getName: () => name } : null,
  };
  const context = {
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (name: string) => properties.get(name) ?? null,
      }),
    },
    SpreadsheetApp: {
      openById: () => spreadsheet,
      flush: () => undefined,
    },
    ContentService: {
      MimeType: { JSON: "application/json" },
      createTextOutput: (text: string) => ({
        text,
        setMimeType: () => ({ text }),
      }),
    },
  };

  runInNewContext(script, context);
  return {
    context: context as typeof context & {
      doPost: (event: { postData: { contents: string } }) => { text: string };
    },
    rangeCalls,
    writes,
  };
}

function post(context: ReturnType<typeof createAppsScriptContext>["context"], body: object) {
  const output = context.doPost({
    postData: { contents: JSON.stringify(body) },
  });
  return JSON.parse(output.text) as {
    ok: boolean;
    result?: unknown;
    error?: string;
  };
}

describe("Apps Script spreadsheet API", () => {
  it("authenticates and bounds open-ended sheet reads to populated rows", () => {
    const { context, rangeCalls } = createAppsScriptContext();
    const response = post(context, {
      token: "test-token",
      action: "readRange",
      spreadsheetId: "destination-id",
      range: "'Prospects'!A1:AZ",
    });

    expect(response).toMatchObject({
      ok: true,
      result: [["CNPJ"], ["123"]],
    });
    expect(rangeCalls).toEqual([["A1:AZ2"]]);
  });

  it("rejects unauthenticated requests and writes to the source spreadsheet", () => {
    const { context, writes } = createAppsScriptContext();
    const unauthorized = post(context, {
      token: "wrong-token",
      action: "listTabs",
      spreadsheetId: "destination-id",
    });
    const sourceWrite = post(context, {
      token: "test-token",
      action: "batchUpdate",
      spreadsheetId: "source-id",
      writes: [{ range: "'Prospects'!A1", values: [["Not allowed"]] }],
    });

    expect(unauthorized).toMatchObject({ ok: false, error: "unauthorized" });
    expect(sourceWrite).toMatchObject({
      ok: false,
      error: "A API não permite gravar na planilha de origem.",
    });
    expect(writes).toEqual([]);
  });

  it("expands an anchor-cell write to fit its values", () => {
    const { context, rangeCalls, writes } = createAppsScriptContext();
    const response = post(context, {
      token: "test-token",
      action: "batchUpdate",
      spreadsheetId: "destination-id",
      writes: [{ range: "'Prospects'!A1", values: [["CNPJ", "Razão Social"]] }],
    });

    expect(response.ok).toBe(true);
    expect(rangeCalls).toEqual([[1, 1, 1, 2]]);
    expect(writes).toEqual([[["CNPJ", "Razão Social"]]]);
  });

  it("creates a missing output sheet only in the destination spreadsheet", () => {
    const { context } = createAppsScriptContext();
    const response = post(context, {
      token: "test-token",
      action: "ensureSheet",
      spreadsheetId: "destination-id",
      sheetTitle: "MERCADO_ACO_MUNICIPIOS",
    });

    expect(response.ok).toBe(true);
  });
});
