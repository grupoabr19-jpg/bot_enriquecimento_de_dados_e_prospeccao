# Render, Apps Script e Google Sheets

## Arquitetura

- Um gatilho de tempo do Apps Script chama `iniciarProspeccao()` e inicia o lote
  no Render.
- O Render executa o bot e acessa as planilhas pela API Web App do Apps Script.
- A API do Apps Script aceita somente os IDs de planilha allowlisted nas
  Script Properties e exige um token compartilhado.
- A descoberta de empresas usa os dados públicos da Receita Federal. O
  `PROSPECT_API_BASE_URL`/`PROSPECT_API_KEY` é uma dependência separada usada
  pelo código para resolver códigos municipais; não é a API da planilha.

## Configurar o Apps Script

No projeto Apps Script vinculado à planilha de destino, copie o conteúdo de
[`apps-script/prospect-trigger.gs`](./apps-script/prospect-trigger.gs).

Em **Project Settings > Script Properties**, configure:

| Propriedade              | Valor                                                     |
| ------------------------ | --------------------------------------------------------- |
| `GOOGLE_SHEET_ID`        | ID da planilha de destino                                 |
| `GOOGLE_SOURCE_SHEET_ID` | ID da planilha de clientes (somente leitura pelo bot)     |
| `GOOGLE_CNAE_SHEET_ID`   | Opcional; use se a aba de CNAEs estiver em outra planilha |
| `SPREADSHEET_API_TOKEN`  | Segredo aleatório longo compartilhado com o Render        |
| `RENDER_BASE_URL`        | URL base do serviço Render, sem `/` no final              |
| `BOT_TRIGGER_TOKEN`      | Valor dessa variável no ambiente do Render                |

Execute `autorizarAcessoPlanilhas()` uma vez no editor e conceda as permissões.
Depois, em **Deploy > New deployment > Web app**, escolha:

- **Execute as:** sua conta.
- **Who has access:** Anyone.

A API não retorna dados sem o token `SPREADSHEET_API_TOKEN`, mesmo sendo
publicada como Web App. Copie a URL terminada em `/exec`.

Quando atualizar o código do Apps Script, publique a alteração em
**Deploy > Manage deployments > Edit > New version**; salvar o editor sozinho
não atualiza a versão publicada.

Um `GET` nessa URL deve responder:

```json
{ "ok": true, "service": "spreadsheet-api" }
```

## Configurar o Render

No serviço Render, configure estas variáveis:

| Variável                  | Valor                                                  |
| ------------------------- | ------------------------------------------------------ |
| `GOOGLE_SHEETS_API_URL`   | URL `/exec` do Web App Apps Script                     |
| `GOOGLE_SHEETS_API_TOKEN` | Mesmo valor de `SPREADSHEET_API_TOKEN`                 |
| `GOOGLE_SHEET_ID`         | ID da planilha de destino                              |
| `GOOGLE_SOURCE_SHEET_ID`  | ID da base de clientes                                 |
| `GOOGLE_CNAE_SHEET_ID`    | Opcional; planilha separada da aba de CNAEs            |
| `PROSPECT_API_KEY`        | Chave do provedor de códigos municipais usado pelo bot |
| `PROSPECT_API_BASE_URL`   | URL base desse provedor                                |

Remova `GOOGLE_SERVICE_ACCOUNT_JSON` do Render: o bot não usa mais a chave de
conta de serviço para acessar as planilhas. Como a chave anteriormente exposta
deve ser revogada, não a reutilize.

Depois de salvar as variáveis, aguarde o novo deploy ficar **Live**. O Render
pode redeployar automaticamente quando o Blueprint é sincronizado.

## Agendamento e execução

No Apps Script, abra **Triggers > Add Trigger** e escolha:

- função: `iniciarProspeccao`
- origem: **Time-driven**
- frequência/horário: conforme a rotina desejada

`iniciarProspeccao()` retorna um `runId`; `consultarProspeccao()` retorna
`running`, `succeeded` ou `failed`. Não inicie outro lote enquanto o status
estiver `running`.

O endpoint do Render `/healthz` confirma se o serviço está ativo. No plano
Free, pode haver cold start; se o serviço reiniciar durante uma execução, o
status em memória será perdido. Os dados já gravados nas planilhas permanecem.

## Atualização do mercado de aço

Depois de publicar a versão atual do Apps Script e do Render, execute:

```powershell
& .\node_modules\node-portable\node-v22.24.0-win-x64\node.exe .\dist\cli\enrich-steel-market.js
```

O processo lê `BASE_COMERCIAL`, usa a população estimada de 2025 do IBGE SIDRA,
o Novo CAGED oficial de outubro de 2026 e grava:

- população e consumo vendido por habitante em `BASE_COMERCIAL`;
- resumo municipal em `MERCADO_ACO_MUNICIPIOS`;
- fontes e referências em `FONTES_MERCADO_ACO`;
- correspondências não confiáveis em `ERROS_ENRIQUECIMENTO_MERCADO`.

O indicador `consumo_aco_kg_capita` representa o volume vendido pelo
distribuidor dividido pela população municipal; não é consumo nacional ou
consumo aparente de aço. O CAGED representa movimentações formais de emprego no
mês e não estoque total de trabalhadores. Os municípios sem correspondência
oficial confiável são mantidos em erros e não recebem população estimada.
