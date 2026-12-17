import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  loadLocalEnv,
  readCnpjsFromGoogleSheet,
  readGoogleSheetRange,
} from "./google-sheets";

const CITIES: Array<[string, string]> = [
  ["BRAGANCA PAULISTA", "SP"], ["JUNDIAI", "SP"], ["ATIBAIA", "SP"],
  ["ITATIBA", "SP"], ["PIRACAIA", "SP"], ["JARINU", "SP"],
  ["BOM JESUS DOS PERDOES", "SP"], ["JOANOPOLIS", "SP"], ["VARGEM", "SP"],
  ["NAZARE PAULISTA", "SP"], ["MAIRIPORA", "SP"], ["VARZEA PAULISTA", "SP"],
  ["CAMPO LIMPO PAULISTA", "SP"], ["ITUPEVA", "SP"], ["CAJAMAR", "SP"], ["VINHEDO", "SP"],
  ["VARGINHA", "MG"], ["TRES PONTAS", "MG"], ["TRES CORACOES", "MG"],
  ["ELOI MENDES", "MG"], ["PARAGUACU", "MG"], ["MONSENHOR PAULO", "MG"],
  ["CAMPANHA", "MG"], ["CAMBUQUIRA", "MG"], ["SANTANA DA VARGEM", "MG"],
  ["POUSO ALEGRE", "MG"], ["JACUTINGA", "MG"], ["BORDA DA MATA", "MG"],
  ["BUENO BRANDAO", "MG"], ["LAMBARI", "MG"], ["CAXAMBU", "MG"],
  ["SAO LOURENCO", "MG"], ["NATERCIA", "MG"], ["HELIODORA", "MG"],
  ["CAREACU", "MG"], ["COQUEIRAL", "MG"], ["POCOS DE CALDAS", "MG"],
  ["ALFENAS", "MG"], ["MACHADO", "MG"], ["CALDAS", "MG"], ["SANTA RITA DE CALDAS", "MG"],
  ["POCO FUNDO", "MG"], ["CONGONHAL", "MG"], ["SILVIANOPOLIS", "MG"], ["FAMA", "MG"],
  ["ANDRADAS", "MG"], ["OURO FINO", "MG"], ["BAEPENDI", "MG"], ["CAMPOS GERAIS", "MG"],
  ["MONTE SIAO", "MG"], ["INCONFIDENTES", "MG"], ["CONCEICAO DO RIO VERDE", "MG"],
  ["ITAJUBA", "MG"], ["SANTA RITA DO SAPUCAI", "MG"], ["PIRANGUINHO", "MG"],
  ["MARIA DA FE", "MG"], ["PEDRALVA", "MG"], ["VIRGINIA", "MG"], ["DELFIM MOREIRA", "MG"],
  ["GONCALVES", "MG"], ["SAPUCAI-MIRIM", "MG"], ["BRASOPOLIS", "MG"], ["PARAISOPOLIS", "MG"],
  ["EXTREMA", "MG"], ["CAMBUI", "MG"], ["BOM REPOUSO", "MG"], ["MUNHOZ", "MG"],
  ["PEDRA BELA", "SP"], ["PINHALZINHO", "SP"], ["SOCORRO", "SP"], ["SERRA NEGRA", "SP"],
];

type Municipality = {
  codigo_tom: string | number;
  municipio: string;
};

function normalizeText(value: string): string {
  return value
    .replace(/\s*-\s*(SP|MG)$/i, "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();
}

function normalizeHeader(value: string | undefined): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function runCommand(command: string, args: string[]): Promise<void> {
  return new Promise((resolveCommand, reject) => {
    const child = spawn(command, args, { stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) {
        resolveCommand();
      } else {
        reject(
          new Error(
            `${command} terminou com ${signal ? `sinal ${signal}` : `código ${code}`}.`,
          ),
        );
      }
    });
  });
}

async function findMunicipalityCodes(
  baseUrl: string,
  apiKey: string,
): Promise<string[]> {
  const citiesByUf = new Map<string, Array<[string, string]>>();
  for (const city of CITIES) {
    citiesByUf.set(city[1], [...(citiesByUf.get(city[1]) ?? []), city]);
  }

  const selected: string[] = [];
  const missing: string[] = [];
  for (const [uf, cities] of citiesByUf) {
    const response = await fetch(
      `${baseUrl.replace(/\/+$/, "")}/municipios?uf=${encodeURIComponent(uf)}`,
      { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(30_000) },
    );
    if (!response.ok) {
      throw new Error(
        `Falha ao carregar municípios ${uf}: HTTP ${response.status}`,
      );
    }
    const result: unknown = await response.json();
    if (!Array.isArray(result)) {
      throw new Error(`A API de municípios retornou formato inválido para ${uf}.`);
    }
    const municipalities = result as Municipality[];
    for (const [name] of cities) {
      const normalizedName = normalizeText(name);
      const match = municipalities.find(
        (item) =>
          typeof item?.municipio === "string" &&
          normalizeText(item.municipio) === normalizedName,
      );
      if (match && match.codigo_tom !== undefined) {
        selected.push(String(match.codigo_tom));
      } else {
        missing.push(`${name}/${uf}`);
      }
    }
  }

  if (missing.length > 0) {
    throw new Error(
      `A API não encontrou os municípios configurados: ${missing.join(", ")}.`,
    );
  }
  return [...new Set(selected)];
}

async function main(): Promise<void> {
  await loadLocalEnv();
  const key = process.env.PROSPECT_API_KEY?.trim();
  const baseUrl = process.env.PROSPECT_API_BASE_URL?.trim();
  const spreadsheetId = process.env.GOOGLE_SHEET_ID?.trim();
  if (!key || !baseUrl) {
    throw new Error("Configure PROSPECT_API_KEY e PROSPECT_API_BASE_URL.");
  }
  if (!spreadsheetId) {
    throw new Error("GOOGLE_SHEET_ID não configurado.");
  }

  const selected = await findMunicipalityCodes(baseUrl, key);
  const cnaeSheetId = process.env.GOOGLE_CNAE_SHEET_ID?.trim() || spreadsheetId;
  const cnaeSheetTab =
    process.env.GOOGLE_CNAE_SHEET_TAB ?? "Resumo por CNAE";
  const cnaeRows = await readGoogleSheetRange(
    cnaeSheetId,
    `'${cnaeSheetTab.replace(/'/g, "''")}'!A1:AZ`,
  );
  const cnaeHeaderIndex = cnaeRows.findIndex((row) =>
    row.some((header) => normalizeHeader(header) === "cnaeprincipal"),
  );
  if (cnaeHeaderIndex < 0) {
    throw new Error(
      `A aba "${cnaeSheetTab}" não possui uma coluna CNAE Principal.`,
    );
  }
  const cnaeColumn = cnaeRows[cnaeHeaderIndex].findIndex(
    (header) => normalizeHeader(header) === "cnaeprincipal",
  );
  const cnaes = [
    ...new Set(
      cnaeRows
        .slice(cnaeHeaderIndex + 1)
        .flatMap((row) => row[cnaeColumn]?.match(/\d{7}/g) ?? []),
    ),
  ];
  if (!cnaes.length || !selected.length) {
    throw new Error(
      `Não foi possível determinar CNAEs da aba "${cnaeSheetTab}" ou municípios da rota.`,
    );
  }

  const limit = Number(process.env.RECEITA_PROSPECT_LIMIT ?? "100");
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error("RECEITA_PROSPECT_LIMIT deve ser um inteiro maior que zero.");
  }

  const outputPath = resolve("data/prospects-varejo.csv");
  const sourceSheetId = process.env.GOOGLE_SOURCE_SHEET_ID?.trim();
  if (!sourceSheetId) {
    throw new Error("GOOGLE_SOURCE_SHEET_ID não configurado.");
  }
  const [sourceCnpjs, enrichedCnpjs, existingProspects] = await Promise.all([
    readCnpjsFromGoogleSheet(
      sourceSheetId,
      process.env.GOOGLE_SOURCE_SHEET_TAB ?? "Base de clientes",
    ),
    readCnpjsFromGoogleSheet(
      spreadsheetId,
      process.env.GOOGLE_ENRICHED_SHEET_TAB ?? "Clientes Enriquecidos",
    ),
    readCnpjsFromGoogleSheet(
      spreadsheetId,
      process.env.GOOGLE_PROSPECTS_SHEET_TAB ?? "Prospects",
    ),
  ]);
  const knownCnpjs = [
    ...new Set(
      [...sourceCnpjs, ...enrichedCnpjs, ...existingProspects]
        .map((value) => value.replace(/[^0-9A-Z]/gi, "").toUpperCase())
        .filter(Boolean),
    ),
  ];
  const exclusionDirectory = await mkdtemp(
    join(tmpdir(), "retail-prospect-known-cnpjs-"),
  );
  const exclusionPath = join(exclusionDirectory, "known-cnpjs.csv");
  try {
    await writeFile(
      exclusionPath,
      `cnpj\n${knownCnpjs.join("\n")}\n`,
      "utf8",
    );
    await runCommand("python", [
      "scripts/prospects_receita.py",
      "--exclude-cnpjs",
      exclusionPath,
      ...cnaes.flatMap((value) => ["--cnae", value]),
      ...selected.flatMap((value) => ["--municipio", value]),
      "--uf",
      "SP",
      "--uf",
      "MG",
      "--limit",
      String(limit),
      "--output",
      outputPath,
    ]);
  } finally {
    await rm(exclusionDirectory, { recursive: true, force: true });
  }
  process.stdout.write(
    `Descoberta Receita concluída: ${selected.length} municípios, ${cnaes.length} CNAEs; arquivo ${outputPath}.\n`,
  );

  if (process.env.PROSPECT_RUN_STAGE !== "descoberta") {
    await runCommand(process.execPath, [
      resolve("dist/cli/import-prospects.js"),
      outputPath,
    ]);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
