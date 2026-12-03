<h1 align="center">Bug0 AI<br><small>The open-source Playwright library for AI regression testing.</small></h1>

<p align="center">
    <a href="https://x.com/bug0inc"><img src="https://img.shields.io/badge/follow-%40bug0inc-black?logo=x" alt="Follow on X"></a>
    <a href="https://www.linkedin.com/company/bug0"><img src="https://img.shields.io/badge/LinkedIn-bug0-blue?logo=linkedin" alt="LinkedIn"></a>
    <a href="https://bug0.com"><img src="https://img.shields.io/badge/website-bug0.com-brightgreen" alt="Website"></a>
    <a href="https://www.npmjs.com/package/@bug0/ai"><img src="https://img.shields.io/npm/v/%40bug0%2Fai" alt="npm package version"></a>
    <a href="./LICENSE.md"><img src="https://img.shields.io/badge/license-FSL--1.1--ALv2-blue" alt="License"></a>
</p>

Bug0 AI covers your browser regression testing end-to-end and **helps you catch regressions early. Fast.**

It uses AI models to execute natural language browser steps via Playwright, with intelligent caching, auto-healing, and multi-model assertion verification. Your tests stay stable without needing to update AI prompts or retrain models.

Bug0 AI is built by [Bug0](https://bug0.com), the team also building [FactoryKit](https://factorykit.ai), the AI software factory.

## Quick Start

```bash
npm init playwright@latest bug0-ai-project # select the default options and set language to TypeScript
cd bug0-ai-project
npm install @bug0/ai
```

We need at least one model from Anthropic and one from Google to use Bug0 AI's multi-model consensus features. Set the required environment variables in `.env`:

```
ANTHROPIC_API_KEY=sk-ant-...
GOOGLE_GENERATIVE_AI_API_KEY=AIza...
```

Alternatively, you can use an AI gateway like Vercel AI Gateway, OpenRouter, or OpenCode Zen to route requests to multiple providers without managing individual API keys. If you choose this option, set `AI_GATEWAY_API_KEY` (for Vercel), `OPENROUTER_API_KEY` (for OpenRouter), or `OPENCODEZEN_API_KEY` (for OpenCode Zen) instead.

You can also route requests through Cloudflare AI Gateway for observability, caching, and rate limiting. Unlike Vercel/OpenRouter/OpenCode Zen, Cloudflare is a proxy (not a reseller), so you still need your own `ANTHROPIC_API_KEY` / `GOOGLE_GENERATIVE_AI_API_KEY` alongside `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_AI_GATEWAY` (and `CLOUDFLARE_AI_GATEWAY_API_KEY` if the gateway has authentication enabled).

Set your Playwright project to read `.env` by adding the following to `playwright.config.ts`  (after `import { defineConfig, devices } from '@playwright/test';`):

```typescript
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '.env') });
```

Make sure you install `dotenv` by running `npm install dotenv`.

Now, paste the following code into `tests/example.spec.ts`:

```typescript
import { test, expect } from "@playwright/test";
import { runSteps } from "@bug0/ai";

test.use({
  headless: !!process.env.CI,
});

test("Shopping cart tests", async ({ page }) => {
  test.setTimeout(60_000); // increase timeout for AI execution
  await runSteps({
    page,
    userFlow: "Add product to cart",
    steps: [
      { description: "Navigate to https://demo.vercel.store" },
      { description: "Click Acme Circles T-Shirt" },
      { description: "Select color", data: { value: "White" } },
      { description: "Select size", data: { value: "S" } },
      { description: "Add to cart", waitUntil: "My Cart is visible" },
    ],
    assertions: [{ assertion: "You can see My Cart with Acme Circles T-Shirt" }],
    test,
    expect
  });
});
```

If you are using an AI gateway, you can add the following to the above code:

```typescript
import { runSteps, configure } from "@bug0/ai";

configure({
  ai: {
    gateway: "vercel" // or "openrouter", "opencodezen", or "cloudflare"
    // Set AI_GATEWAY_API_KEY (Vercel), OPENROUTER_API_KEY (OpenRouter),
    // OPENCODEZEN_API_KEY (OpenCode Zen), or
    // CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_AI_GATEWAY (+ CLOUDFLARE_AI_GATEWAY_API_KEY
    // if the gateway is authenticated) in your .env file. Cloudflare also requires
    // the upstream provider keys (ANTHROPIC_API_KEY, GOOGLE_GENERATIVE_AI_API_KEY).
  }
});
```

To run the test, use:

```bash
npx playwright test example.spec.ts --project chromium
```

After the test completes, you can run `npx playwright show-report` to see a detailed report of the test execution, including an AI summary at the top, provided by Bug0 AI.

### Using CUA mode (OpenAI computer-use agent)

By default Bug0 AI uses ARIA accessibility snapshots. For visual, screenshot-driven automation via OpenAI's computer-use agent, opt in with `mode: "cua"`:

```typescript
import { configure } from "@bug0/ai";

configure({
  ai: {
    mode: "cua",
    gateway: "none", // CUA requires direct OpenAI access
  },
});
```

Set `OPENAI_API_KEY` in your `.env`. Then you can write tests like this:

```typescript
test("Shopping cart tests", async ({ page }) => {
  await runSteps({
    page,
    userFlow: "Add product to cart",
    steps: [
      { description: "Navigate to https://demo.vercel.store" },
      { description: "Click Acme Circles T-Shirt" },
      { description: "Select color", data: { value: "White" } },
      { description: "Add to cart", waitUntil: "My Cart is visible" },
    ],
    test,
    expect,
  });
});
```

Notes:

- CUA mode uses OpenAI's `gpt-5.5` + built-in `computer` tool. The CUA model is currently locked and not user-configurable.
- Redis step caching is skipped in CUA mode because coordinate actions aren't portable across viewport sizes.
- `gateway: "vercel" | "openrouter" | "cloudflare"` is not compatible with CUA — the Responses-API `computer` tool is only exposed on direct OpenAI access.
- Account requirements: your OpenAI API key must have access to the CUA model and the built-in `computer` tool on the Responses API.

#### Per-step overrides (hybrid runs)

The same `ai` shape accepted by `configure()` can also be passed at the `runSteps`/`runUserFlow` call level **and** on individual `Step`s. This lets you mix snapshot steps (cheap, cacheable, OpenRouter/Vercel/etc.) with CUA steps (visual, direct OpenAI) in a single run. Precedence: `step.ai` ▶ call-level `ai` ▶ global `configure()`.

```typescript
configure({ ai: { gateway: "openrouter" } }); // most steps go through OpenRouter

await runSteps({
  page, test, expect,
  userFlow: "Buy product on sale",
  steps: [
    { description: "Navigate to /products" },                     // OpenRouter snapshot
    {
      description: "Drag the price slider to $40",
      ai: { mode: "cua", gateway: "none" },                       // CUA for this step only
    },
    { description: "Click Add to cart" },                         // back to OpenRouter snapshot
  ],
});
```

Set `OPENAI_API_KEY` whenever any step opts into `mode: "cua"`. CUA steps still require `gateway: "none"`; mixing CUA with a non-`none` gateway throws at the per-step level for the same reason it does globally.

## Features

## Estado atual do bot de prospecção

Atualizado em 2026-12-03.

- O enriquecimento cadastral dos clientes foi concluído: 10.397 CNPJs processados, 10.370 consultas OK e 27 com erro.
- A aba `Prospects` da planilha de destino está criada com as colunas de razão social, CNPJ, CNAE, segmento, cidade, UF, produtos potenciais, cliente similar, fonte e status.
- O primeiro escopo de prospecção é exclusivamente `VAREJO`, limitado às cidades definidas na aba `Varejo` da planilha de origem.
- O bot não usa IA externa para essa captação. A lógica prevista é: obter CNAEs de referência dos clientes varejistas, consultar empresas ativas por CNAE e município, excluir CNPJs já atendidos, consultar os dados cadastrais e gravar os resultados na aba `Prospects`.
- As constantes e credenciais ficam no `.env.local`, que não deve ser versionado. A chave da API de prospecção permanece vazia até a validação do endpoint escolhido.
- A BrasilAPI está configurada em `BRASIL_API_BASE_URL` e é usada para enriquecer CNPJs já conhecidos; ela não substitui uma fonte de descoberta por CNAE e município.
- A fonte configurada para descoberta é a Pesquisa Empresas: `POST /empresas/busca`, com filtros `cnaes`, `municipios` e `situacaoCadastral`. A API exige uma chave válida no header `Authorization: Bearer`; sem ela, o bot deve parar com erro claro e não gravar resultados.
- Como alternativa sem dependência de API comercial, foi implementado `scripts/prospects_receita.py`, que consulta os Parquets públicos da Receita/CNPJ Aberto por CNAE, código TOM do município e UF. O teste encontrou 5 estabelecimentos ativos em Jundiaí para o CNAE 4711301 e gravou `data/prospects-teste-receita.csv`.
- O orquestrador `prospect:varejo:receita` foi executado com 66 municípios da rota e 724 CNAEs de referência, encontrando 100 estabelecimentos ativos no lote configurado. O arquivo foi gravado em `data/prospects-varejo.csv` e os 100 registros foram inseridos na aba `Prospects`.
- A gravação atual é incremental por lote de arquivo; a próxima evolução é aplicar deduplicação também contra a própria aba `Prospects` antes de cada novo ciclo e chamar a BrasilAPI para complementar os contatos.
- Em 2026-12-03, o ciclo incremental foi executado com limite de 500 candidatos: 400 novos prospects foram gravados e 100 duplicados foram ignorados automaticamente. A deduplicação contra a aba `Prospects` está ativa.
- O projeto inclui `Dockerfile` para execução no Render com Node, Python e DuckDB, permitindo que o Cron Job rode a prospecção sem depender do computador local.
- A aba `Prospects` foi reconstruída com 500 registros enriquecidos pela BrasilAPI. O layout atual inclui razão social, nome fantasia, CNPJ, CNAEs, cidade, UF, CEP, endereço, telefone, e-mail, porte, data de abertura, capital social, fonte, status e data da consulta.

Comando preparado:

```text
pnpm prospect:varejo
```

O comando só deve ser executado após validar a rota de busca do provedor em `PROSPECT_API_BASE_URL`; a BrasilAPI permanece como fonte de enriquecimento individual, não como mecanismo de descoberta por CNAE.

- **Core Execution** — `runSteps()` and `runUserFlow()` for flexible test orchestration in natural language, with smart caching and auto-healing
- **Multi-Model Assertion Engine** — Consensus-based validation using Claude and Gemini, with an arbiter model to resolve disagreements
- **Video Assertions** — Opt in per-assertion to record the full step run and evaluate the assertion against the whole video via Gemini's Files API. Useful for ephemeral UI (toasts, snackbars) that a single screenshot may miss
- **Redis-Based Step Caching** — Cache-first execution with AI fallback and automatic self-healing when cached steps fail
- **Configurable AI Models** — 8 dedicated model slots for step execution, assertions, extraction, and more
- **AI Gateway Support** — Route requests through Vercel AI Gateway, OpenRouter, Cloudflare AI Gateway, or connect directly to provider SDKs
- **Dynamic Placeholders** — Inject values at runtime with `{{run.*}}`, `{{global.*}}`, `{{data.*}}`, and `{{email.*}}` expressions for repeatable and data-driven tests
- **Email Extraction** — Pluggable email provider interface with a built-in emailsink provider
- **AI-Powered Data Extraction** — Extract structured values from page snapshots and URLs using AI
- **Smart Wait Conditions** — AI-evaluated wait conditions with exponential backoff. No rigid selectors or time-based waits needed.
- **Secure Script Runner** — AST-validated Playwright script execution with an allowlisted API surface
- **Telemetry** — Optional Axiom and OpenTelemetry tracing via environment variables
- **Structured Logging** — Pino-based logger with configurable log levels
- **Global Configuration** — Single `configure()` entry point for models, gateway, email provider, and upload path

## CNPJ company enrichment

The project also includes a Chromium-based command-line workflow to enrich a CSV of Brazilian CNPJs with public company-registration data from [BrasilAPI](https://brasilapi.com.br/docs). It writes the legal name, trade name, registration status, primary and secondary CNAEs, and the address for each submitted CNPJ. Each submitted CNPJ represents one registered establishment; this does not discover every branch from a root CNPJ.

The input CSV must have a `CNPJ` column. To create a blank template, build the project and run:

```powershell
pnpm build
pnpm install:chromium
pnpm enrich:cnpj -- --template data/cnpjs.csv
```

Fill in the `CNPJ` column, then generate an enriched CSV:

```powershell
pnpm enrich:cnpj -- --input data/cnpjs.csv --output data/cnpjs-enriquecidos.csv
```

The command uses the Playwright Chromium browser, validates CNPJ check digits (including alphanumeric CNPJs), queries one company at a time with a delay, retries temporary HTTP errors, and records lookup failures in the output instead of dropping those rows. The CSV uses UTF-8 with a byte-order mark and semicolon separators for spreadsheet compatibility.

### Write results to Google Sheets

The integration uses a Google service account. Enable the Google Sheets API, share the target spreadsheet with the service account's `client_email`, and keep its JSON key outside the repository. Add the local paths/IDs to `.env.local` (ignored by Git):

```text
GOOGLE_SERVICE_ACCOUNT_FILE=C:\Users\you\secure\google-service-account.json
GOOGLE_SHEET_ID=1WO58NjIIxslftuDX1_CwJP1H4xc7CfrYxJHN-Nb1Epw
```

The ID above is from the spreadsheet link supplied for this task. Alternatively, pass it with `--sheet-id`. When configured, the CLI appends successful lookups to the first tab. An empty tab receives the output headers; existing rows are preserved, and CNPJs already present are not duplicated. If the tab has different headers, the command stops without writing to avoid altering unrelated data.

The enriched CSV is always saved locally, even when Google Sheets sync is enabled. No Google account credentials or CNPJ data are embedded in the project.

## Testing agent-written code

Regression risk scales with change volume, and coding agents have multiplied change volume. When a background coding agent like [FactoryKit](https://factorykit.ai) works your backlog, it runs your repo's own checks on every change before a human reviews the pull request; a Bug0 AI suite slots in as exactly that check. Because steps are written in natural language and auto-heal, the suite keeps passing while the agent reshapes the DOM underneath it, which is where selector-based tests usually give up.

## Core Functions

### `runSteps(options: RunStepsOptions)`

Executes a sequence of steps using AI with caching. Each step is described in natural language and executed via Playwright.

```typescript
await runSteps({
  page,
  userFlow: "Checkout Flow",
  steps: [
    { description: "Add item to cart" },
    { description: "Go to checkout" },
    { description: "Fill in shipping details", data: { value: "123 Main St" } },
  ],
  assertions: [{ assertion: "Order confirmation is displayed" }],
  test,
  expect,
});
```

### `runUserFlow(options: UserFlowOptions)`

Runs a complete user flow as a single AI agent call. Best for exploratory testing where exact steps are flexible.

```typescript
const result = await runUserFlow({
  page,
  userFlow: "Complete a purchase",
  steps: "Navigate to store, add an item, checkout with test card",
  effort: "high", // by default "low" uses gemini-3-flash for faster execution; "high" uses gemini-3.1-pro-preview for deeper thinking
});
```

### `assert(options: AssertionOptions)`

Multi-model consensus assertion. Runs Claude and Gemini in parallel; if they disagree, a third model arbitrates (configurable — see [Consensus Policy](#consensus-policy)).

```typescript
const result = await assert({
  page,
  assertion: "The dashboard shows 3 active projects",
  expect,
});
```

### Consensus Policy

When the primary (Claude) and secondary (Gemini) assertion models reach the same verdict, the result is used directly. When they **disagree**, you choose how Bug0 AI resolves it:

| Policy | Behavior |
|---|---|
| `consult-arbiter-on-disagreement` *(default)* | Calls the arbiter model (Gemini 3.1 Pro) to break the tie. |
| `fail-on-disagreement` | Treats any disagreement as a failure immediately — no arbiter call. The returned reasoning includes both models' takes so you can inspect what they saw differently. |

Pick `fail-on-disagreement` when you'd rather surface ambiguity/flakiness in the UI under test than let a single model swing the result. Pick the default when you trust the arbiter to make the final call.

```typescript
configure({
  assertions: {
    consensusPolicy: "fail-on-disagreement",
  },
});
```

### Video Assertions

For UI that's only visible for a second or two — toast messages, snackbar confirmations, transient banners — a single end-of-flow screenshot often misses the evidence. Set `video: true` on an assertion inside `runSteps` and Bug0 AI will record the entire step run with `page.screencast`, upload the resulting `.webm` to Gemini's Files API, and evaluate the assertion against the full video:

```typescript
await runSteps({
  page,
  userFlow: "Add to cart",
  steps: [
    { description: "Click Acme Circles T-Shirt" },
    { description: "Add to cart" },
  ],
  assertions: [
    { assertion: "An 'Added to cart' toast appears", video: true },
  ],
  test,
  expect,
});
```

Notes:

- Recording spans the **entire** step run (start of first step to end of last step). One recording is shared across all `video: true` assertions in the same `runSteps` call.
- The video file is written to `/tmp/bug0-ai-recordings/` by default and deleted automatically after the assertions consume it. Override via `configure({ videoDir: "/your/path" })`.
- This path uses **only Gemini** (no Claude/Gemini consensus) since Claude doesn't accept video. The model is `gemini-3-flash-preview`.
- Video assertions go **directly** to Gemini's Files API regardless of any configured `gateway` — file URIs are tied to the uploading Google account, so the gateway can't proxy them. You must set `GOOGLE_GENERATIVE_AI_API_KEY` (or `GEMINI_API_KEY`) even when the rest of your stack runs through Vercel / OpenRouter / Cloudflare.
- If `page.screencast.start()` fails (rare), video assertions silently fall back to the regular screenshot/snapshot path so the run still completes.

## Configuration

Call `configure()` once before using any functions:

```typescript
import { configure } from "@bug0/ai";

configure({
  ai: {
    gateway: "none", // "none" (default), "vercel", "openrouter", "opencodezen", or "cloudflare"
    models: {
      stepExecution: "google/gemini-3-flash",
      utility: "google/gemini-2.5-flash",
    },
  },
  uploadBasePath: "./uploads",
});
```

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `REDIS_URL` | No | - | Redis connection URL for step caching and global state. Can also be set via `configure({ redis: { url } })`, which takes precedence. |
| `ANTHROPIC_API_KEY` | Yes | - | Anthropic API key for Claude models |
| `GOOGLE_GENERATIVE_AI_API_KEY` | Yes | - | Google API key for Gemini models. Also required for `video: true` assertions regardless of gateway (file URIs are tied to the uploading account). |
| `OPENAI_API_KEY` | No | - | OpenAI API key for OpenAI models (required for CUA mode; must have Responses-API `computer` tool access) |
| `AI_GATEWAY_API_KEY` | If gateway=vercel | - | Vercel AI Gateway API key |
| `OPENROUTER_API_KEY` | If gateway=openrouter | - | OpenRouter API key |
| `OPENCODEZEN_API_KEY` | If gateway=opencodezen | - | OpenCode Zen API key |
| `CLOUDFLARE_ACCOUNT_ID` | If gateway=cloudflare | - | Cloudflare account ID that owns the AI Gateway |
| `CLOUDFLARE_AI_GATEWAY` | If gateway=cloudflare | - | Cloudflare AI Gateway name (slug) |
| `CLOUDFLARE_AI_GATEWAY_API_KEY` | If gateway=cloudflare and the gateway is authenticated | - | Cloudflare AI Gateway token (sent as `cf-aig-authorization`) |
| `AXIOM_TOKEN` | No | - | Axiom token for OpenTelemetry tracing. Can also be set via `configure({ telemetry: { axiomToken } })`, which takes precedence. |
| `AXIOM_DATASET` | No | - | Axiom dataset for trace storage. Can also be set via `configure({ telemetry: { axiomDataset } })`, which takes precedence. |
| `BUG0_AI_LOG_LEVEL` | No | `info` | Log level: `debug`, `info`, `warn`, `error`, `silent` |

## Model Configuration

All models are configurable via `configure({ ai: { models: { ... } } })`:

| Key | Default | Used For |
|-----|---------|----------|
| `stepExecution` | `google/gemini-3-flash` | Executing individual steps |
| `userFlowLow` | `google/gemini-3-flash-preview` | User flow execution (low effort) |
| `userFlowHigh` | `google/gemini-3.1-pro-preview` | User flow execution (high effort) |
| `assertionPrimary` | `anthropic/claude-4.5-haiku` | Primary assertion model (Claude) |
| `assertionSecondary` | `google/gemini-3-flash` | Secondary assertion model (Gemini) |
| `assertionArbiter` | `google/gemini-3.1-pro-preview` | Arbiter for assertion disagreements |
| `utility` | `google/gemini-2.5-flash` | Data extraction, wait conditions |
| `cua` | `gpt-5.5` | CUA mode — OpenAI Responses API with the built-in `computer` tool |

## Caching

Bug0 AI caches successful step actions in Redis. On subsequent runs, cached steps execute directly without AI calls, dramatically reducing latency and cost.

Provide the connection via `configure({ redis: { url } })` or the `REDIS_URL` env var (configure value wins). Without either, caching, `{{global.*}}` placeholders, and project data are disabled.

- Steps are cached by `userFlow` + `step.description`
- Set `bypassCache: true` on individual steps or the entire run to force AI execution
- Cache is automatically bypassed on Playwright retries
- Caching only applies to `runSteps`. As of now, only those AI executions that are single-step are cached as multi-step actions can vary widely and are less likely to be identical on subsequent runs. We're exploring ways to safely cache multi-step flows.

## Telemetry

Telemetry is opt-in. Either set the `AXIOM_TOKEN` and `AXIOM_DATASET` env vars, or pass them through `configure()`:

```typescript
configure({
  telemetry: {
    axiomToken: process.env.MY_AXIOM_TOKEN,
    axiomDataset: "bug0-ai-traces",
  },
});
```

`configure()` values take precedence over env vars. Without either, telemetry is a no-op. All AI calls are wrapped with `withSpan` for observability.

Configure Axiom to get a rich dashboard like this:

![Axiom Dashboard](https://res.cloudinary.com/dkanxf2cg/image/upload/v1774866500/axiom-logs_d4p7h9.png)

## Email Extraction

Configure an email provider for testing flows that involve email verification. By default, you can use the `emailsink` provider, which provides disposable email addresses and an API to fetch received emails. The free tier doesn't need any credentials, but for more reliability and flexible rate limits, you can sign up for an account and use your `EMAILSINK_API_KEY`. Reach out to us if you want to get an API key.

```typescript
import { configure } from "@bug0/ai";
import { emailsinkProvider } from "@bug0/ai/providers/emailsink";

configure({
  email: emailsinkProvider({ apiKey: process.env.EMAILSINK_API_KEY }),
});
```

Or implement a custom provider:

```typescript
configure({
  email: {
    domain: "my-test-mail.com",
    extractContent: async ({ email, prompt }) => {
      // Fetch and extract content from your email service
      return extractedValue;
    },
  },
});
```

Use in steps with the `{{email.*}}` placeholder pattern:

```typescript
{
  description: "Enter the verification code",
  data: { value: "{{email.otp:get the 6 digit verification code:{{run.dynamicEmail}}}}" }
}
```

## Placeholder System

Dynamic values can be injected into step data using placeholders:

| Pattern | Scope | Description |
|---------|-------|-------------|
| `{{run.email}}` | Single test | Random email (faker) |
| `{{run.dynamicEmail}}` | Single test | Email using configured domain |
| `{{run.fullName}}` | Single test | Random full name |
| `{{run.shortid}}` | Single test | Short unique ID |
| `{{run.phoneNumber}}` | Single test | Random phone number |
| `{{global.email}}` | All tests in an execution | Shared across runSteps calls with same `executionId` |
| `{{global.dynamicEmail}}` | All tests in an execution | Shared dynamic email |
| `{{data.key}}` | Per project | Stored in Redis, managed via project settings |
| `{{email.type:prompt}}` | Resolved lazily | Extract content from received email |

## Architecture Overview

```
Step Request
    |
    v
[Cache Check] --hit--> [Execute Cached Action] --success--> Done
    |                          |
    miss                     fail (auto-heal)
    |                          |
    v                          v
[AI Execution] ---------> [Cache Result]
    |
    v
[Assertions] (Claude + Gemini consensus)
```

## Known Limitations

- Tests are not comprehensive at the moment. We welcome contributions to expand test coverage, especially around edge cases and failure modes.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for development setup, code style, and PR workflow.

## License

[FSL-1.1-Apache-2.0](./LICENSE.md) - Functional Source License, Version 1.1, with Apache 2.0 future license.
