export type CnpjCompany = Record<string, unknown> & {
  razao_social?: unknown;
  nome_fantasia?: unknown;
  descricao_situacao_cadastral?: unknown;
  cnae_fiscal?: unknown;
  cnae_fiscal_descricao?: unknown;
  cnaes_secundarios?: unknown;
  municipio?: unknown;
  uf?: unknown;
  logradouro?: unknown;
  numero?: unknown;
  complemento?: unknown;
  bairro?: unknown;
  cep?: unknown;
  ddd_telefone_1?: unknown;
  ddd_telefone_2?: unknown;
  email?: unknown;
};

const PROVIDERS = {
  brasilApi: "https://brasilapi.com.br/api/cnpj/v1/",
  minhaReceita: "https://minhareceita.org/",
} as const;
const MAX_API_ATTEMPTS = 3;

export type CnpjProvider = "BrasilAPI" | "Minha Receita";

function providerKey(provider: CnpjProvider): string {
  return provider.replace(" ", "_").toUpperCase();
}

export function stringValue(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}

function companyObject(value: unknown): CnpjCompany | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return value as CnpjCompany;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function fetchFromProvider(
  baseUrl: string,
  provider: CnpjProvider,
  cnpj: string,
): Promise<{ company?: CnpjCompany; error?: string }> {
  for (let attempt = 0; attempt < MAX_API_ATTEMPTS; attempt++) {
    try {
      const response = await fetch(`${baseUrl}${encodeURIComponent(cnpj)}`, {
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) {
        const error = `${providerKey(provider)}_HTTP_${response.status}`;
        if ((response.status === 429 || response.status >= 500) && attempt + 1 < MAX_API_ATTEMPTS) {
          await delay(1000 * 2 ** attempt);
          continue;
        }
        return { error };
      }

      const company = companyObject(await response.json());
      if (!company || !stringValue(company.razao_social)) {
        return { error: `${providerKey(provider)}_DADOS_INCOMPLETOS` };
      }
      return { company };
    } catch (error) {
      if (attempt + 1 < MAX_API_ATTEMPTS) {
        await delay(1000 * 2 ** attempt);
        continue;
      }
      return {
        error: `${providerKey(provider)}_ERRO: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  return {
    error: `${providerKey(provider)}_FALHA_APOS_TENTATIVAS`,
  };
}

export async function fetchCnpjCompany(
  cnpj: string,
  preferredProvider: CnpjProvider = "BrasilAPI",
): Promise<{ company?: CnpjCompany; source?: CnpjProvider; error?: string }> {
  const providers: Array<{ url: string; name: CnpjProvider }> =
    preferredProvider === "Minha Receita"
      ? [
          { url: PROVIDERS.minhaReceita, name: "Minha Receita" },
          { url: PROVIDERS.brasilApi, name: "BrasilAPI" },
        ]
      : [
          { url: PROVIDERS.brasilApi, name: "BrasilAPI" },
          { url: PROVIDERS.minhaReceita, name: "Minha Receita" },
        ];
  const errors: string[] = [];

  for (const provider of providers) {
    const result = await fetchFromProvider(provider.url, provider.name, cnpj);
    if (result.company) {
      return { company: result.company, source: provider.name };
    }
    errors.push(result.error ?? `${provider.name}_SEM_DADOS`);
  }

  return { error: errors.join("; ") };
}
