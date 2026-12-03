import { spawn } from "node:child_process";
import { loadLocalEnv, readGoogleSheetRange } from "./google-sheets";

const CITIES: Array<[string, string]> = [
  ["BRAGANCA PAULISTA", "SP"], ["JUNDIAI", "SP"], ["ATIBAIA", "SP"],
  ["ITATIBA", "SP"], ["PIRACAIA", "SP"], ["JARINU", "SP"],
  ["BOM JESUS DOS PERDOES", "SP"], ["JOANOPOLIS", "SP"], ["VARGEM", "SP"],
  ["NAZARE PAULISTA", "SP"], ["MARIPORA", "SP"], ["VARZEA PAULISTA", "SP"],
  ["CAMPO LIMPO", "SP"], ["ITUPEVA", "SP"], ["CAJAMAR", "SP"], ["VINHEDO", "SP"],
  ["VARGINHA", "MG"], ["TRES PONTAS", "MG"], ["TRES CORACOES", "MG"],
  ["ELOI MENDES", "MG"], ["PARAGUACU", "MG"], ["MONSENHOR PAULO", "MG"],
  ["CAMPANHA", "MG"], ["CAMBUQUIRA", "MG"], ["SANTANA DA VARGEM", "MG"],
  ["POUSO ALEGRE", "MG"], ["JACUTINGA", "MG"], ["BORDA DA MATA", "MG"],
  ["BUENO BRANDÃO", "MG"], ["LAMBARI", "MG"], ["CAXAMBU", "MG"],
  ["SAO LOURENCO", "MG"], ["NATERCIA", "MG"], ["HELIODORA", "MG"],
  ["CAREAÇU", "MG"], ["COQUEIRAL", "MG"], ["POCOS DE CALDAS", "MG"],
  ["ALFENAS", "MG"], ["MACHADO", "MG"], ["CALDAS", "MG"], ["SANTA RITA DE CALDAS", "MG"],
  ["POCO FUNDO", "MG"], ["CONGONHAL", "MG"], ["SILVIANOPOLIS", "MG"], ["FAMA", "MG"],
  ["ANDRADAS", "MG"], ["OURO FINO", "MG"], ["BAEPENDI", "MG"], ["CAMPOS GERAIS", "MG"],
  ["MONTE SIAO", "MG"], ["INCONFIDENTES", "MG"], ["CONCEICAO DO RIO VERDE", "MG"],
  ["ITAJUBA", "MG"], ["SANTA RITA DO SAPUCAI", "MG"], ["PIRANGUINHO", "MG"],
  ["MARIA DA FE", "MG"], ["PEDRALVA", "MG"], ["VIRGINIA", "MG"], ["DELFIM MOREIRA", "MG"],
  ["GONCALVES", "MG"], ["SAPUCAI-MIRIM", "MG"], ["BRASOPOLIS", "MG"], ["PARAISOPOLIS", "MG"],
  ["EXTREMA", "MG"], ["CAMBUI", "MG"], ["BOM REPOUSO", "MG"], ["MUNHOZ", "MG"],
  ["PEDRA BELA", "MG"], ["PINHALZINHO", "MG"], ["SOCORRO", "SP"], ["SERRA NEGRA", "SP"],
];

function runPython(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("python", ["scripts/prospects_receita.py", ...args], { stdio: "inherit" });
    child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`Extrator Receita terminou com código ${code}`)));
  });
}

async function main(): Promise<void> {
  await loadLocalEnv();
  const key = process.env.PROSPECT_API_KEY?.trim();
  if (!key) throw new Error("PROSPECT_API_KEY não configurada.");
  const citiesByUf = new Map<string, Array<[string, string]>>();
  for (const city of CITIES) citiesByUf.set(city[1], [...(citiesByUf.get(city[1]) ?? []), city]);
  const selected: string[] = [];
  for (const [uf, cities] of citiesByUf) {
    const response = await fetch(`${process.env.PROSPECT_API_BASE_URL}/municipios?uf=${uf}`, { headers: { Authorization: `Bearer ${key}` } });
    if (!response.ok) throw new Error(`Falha ao carregar municípios ${uf}: HTTP ${response.status}`);
    const municipalities = await response.json() as Array<{ codigo_tom: string; municipio: string }>;
    for (const [name] of cities) {
      const match = municipalities.find((item) => item.municipio.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().startsWith(name));
      if (match) selected.push(match.codigo_tom);
    }
  }
  const cnaeRows = await readGoogleSheetRange(
    process.env.GOOGLE_SHEET_ID ?? "",
    "'Clientes Enriquecidos'!G2:G",
  );
  const cnaes = [...new Set(cnaeRows.flatMap((row) => (row[0] ?? "").match(/\d{7}/g) ?? []))];
  if (!cnaes.length || !selected.length) throw new Error("Não foi possível determinar CNAEs ou municípios da rota.");
  await runPython([...cnaes.flatMap((value) => ["--cnae", value]), ...selected.flatMap((value) => ["--municipio", value]), "--uf", "SP", "--uf", "MG", "--limit", process.env.RECEITA_PROSPECT_LIMIT ?? "100", "--output", "data/prospects-varejo.csv"]);
  process.stdout.write(`Rota varejo processada: ${selected.length} municípios e ${cnaes.length} CNAEs.\n`);
}

main().catch((error: unknown) => { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; });
