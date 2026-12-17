# Auditoria do sistema de prospecção do Grupo ABR

## 1. Resumo executivo

**Conclusão principal:** o sistema atual consegue descobrir CNPJs na base aberta
da Receita Federal e publicar uma lista inicial na aba `Prospects`, mas ainda não
produz prospects comercialmente qualificados.

As principais perdas de qualidade confirmadas são:

1. A Receita é usada para descoberta, mas o enriquecimento posterior pela
   BrasilAPI não distingue sucesso, falha ou resposta incompleta.
2. Quando a BrasilAPI não retorna dados, o código usa o código numérico do
   município da Receita como se fosse cidade e grava `ATIVA` como situação
   padrão.
3. A aba `Prospects` recebe dados cadastrais, mas não recebe histórico comercial,
   famílias de produtos, faturamento, peso, recorrência ou score.
4. O filtro de descoberta considera somente CNAE principal; CNAEs secundários
   são carregados no resultado, mas não qualificam a busca.
5. Não existe uma decisão auditável por prospect (`PUBLICADO`, `REVISAO`,
   `EXCLUIDO`, `PENDENTE`) nem motivo estruturado.
6. A aba `Resumo por CNAE` apresenta `Faturamento Total = 0` e `Peso Total = 0`,
   portanto não sustenta recomendações comerciais baseadas em compras reais.

O maior bloqueio para chegar ao funcionamento ideal não é a ausência da fonte
comercial: o arquivo `Gestão da Produção.xlsx` contém dados transacionais úteis,
mas eles ainda não estão conectados ao pipeline nem à planilha de clientes.

## 2. Escopo e evidências

### Fontes verificadas

- Repositório local em `C:\Dev\bot_playright_scrapp`.
- Código TypeScript em `src/cli` e `scripts/prospects_receita.py`.
- Planilha `Extração de cnpj e cnaes`, ID
  `1WO58NjIIxslftuDX1_CwJP1H4xc7CfrYxJHN-Nb1Epw`.
- Abas `Clientes Enriquecidos`, `Resumo por CNAE` e `Prospects`.
- CSVs presentes em `data/`.

### Limitações

- A planilha foi lida em modo somente leitura.
- Não foram executadas chamadas de produção nem gravações.
- O runtime Node não está disponível no PATH deste ambiente; portanto build,
  lint e testes automatizados ficaram sem execução.
- Foi localizado `Gestão da Produção.xlsx`, com uma aba, 59.541 linhas incluindo
  cabeçalho e 59 colunas. A análise dessa fonte foi feita localmente em modo
  somente leitura.
- Não foi feita auditoria de fórmulas ou histórico de versões da planilha além
  dos valores e metadados necessários para esta análise.

## 3. Fluxo atual comprovado

### Fluxo de clientes

Entrada:

```text
src/cli/enrich-cnpjs.ts
  -> loadLocalEnv()
  -> CSV ou Google Sheets
  -> parseCnpjInput()
  -> normalizeCnpj()
  -> remove duplicados
  -> enrichCnpjs()
  -> BrasilAPI via Playwright
  -> CSV enriquecido
  -> syncWithGoogleSheets()
```

O módulo `src/cli/cnpj-enrichment.ts` valida CNPJ, faz até três tentativas
para erros transitórios, aplica espera entre consultas e mapeia a resposta da
BrasilAPI para uma linha cadastral.

### Fluxo de prospecção

```text
src/cli/run-retail-prospects.ts
  -> lê CNAEs da coluna G de Clientes Enriquecidos
  -> consulta municípios do provedor externo
  -> executa scripts/prospects_receita.py
  -> grava data/prospects-varejo.csv
  -> src/cli/import-prospects.ts
  -> BrasilAPI via fetch()
  -> aba Prospects
```

O script Python usa DuckDB sobre Parquet remoto e filtra:

- situação cadastral `02`;
- CNAE principal;
- município codificado;
- UF;
- limite máximo de registros.

## 4. Diagnóstico por amostra

### Prospect com dados incompletos

Na aba `Prospects`, as primeiras linhas observadas possuem CNPJ, CNAE e e-mail,
mas apresentam:

- razão social como `CNPJ <numero>`;
- nome fantasia vazio;
- descrição do CNAE vazia;
- cidade como `7237`, `5049`, `6619` ou `6251`;
- campos de produtos, quantidade, peso, faturamento e última compra vazios.

**Classificação: CONFIRMADO.**

Evidência: leitura da faixa `Prospects!A1:X8` e o fallback em
`src/cli/import-prospects.ts`, que usa `row[5]` como município quando a
BrasilAPI não preenche `company.municipio`.

### Falha de enriquecimento tratada como sucesso

Em `import-prospects.ts`:

- qualquer resposta não-OK da BrasilAPI deixa `company = {}`;
- não é gravado status HTTP nem motivo da falha;
- a situação recebe `ATIVA` por padrão;
- a fonte recebe `Receita Federal / BrasilAPI` mesmo sem dados da BrasilAPI;
- o registro continua sendo publicado.

**Classificação: CONFIRMADO.**

Consequência: o vendedor não consegue diferenciar dado confirmado, fallback da
Receita, ausência de dado e erro de integração.

### Histórico comercial ausente

`Clientes Enriquecidos` contém as colunas `Produtos Comprados`, `Quantidade
Total`, `Peso Total`, `Faturamento Total` e `Última Compra`, mas os exemplos
consultados estão vazios. A aba `Prospects` replica essas colunas e também as
mantém vazias.

`Resumo por CNAE` mostra `Faturamento Total = 0` e `Peso Total = 0` nas linhas
consultadas, com `Produtos Mais Comprados = Consultar produtos na aba Clientes
Enriquecidos`.

**Classificação: CONFIRMADO para a amostra lida; cobertura completa não
comprovada.**

### Fonte comercial disponível, porém desconectada

O arquivo `Gestão da Produção.xlsx`, aba `Gestao da ProdV6`, contém campos
transacionais suficientes para iniciar a integração comercial:

- `Cliente`, `Cidade` e `UF`;
- `Data Documento Pedido` e `Data Nota Fiscal`;
- `Pedido` e `NF`;
- `Item do PA`, `Familia` e `Descrição do PA`;
- `Qtd Pedido`, `Peso`, `Preço Após Desconto` e `Total`;
- `Peso NF`, `Fat R$`;
- `Status`, `Status da Linha` e `Status OP`;
- informações de entrega, picking, romaneio e frete.

A amostra lida contém pedidos com família de produto, peso faturado (`Peso NF`),
faturamento (`Fat R$`), data de nota fiscal e cliente. Isso confirma que a fonte
pode sustentar compras reais por família, período, kg e R$, desde que a regra de
cliente seja ligada a um identificador estável.

**Classificação: CONFIRMADO quanto à existência dos campos; INDÍCIO quanto à
possibilidade de ligação por CNPJ.**

O arquivo observado possui `Cliente` textual, mas não apresentou CNPJ no
 cabeçalho da amostra. É necessário localizar uma tabela de correspondência
`Cliente/cliente interno -> CNPJ completo` antes de calcular indicadores por
estabelecimento.

## 5. Componentes efetivamente usados

| Componente | Situação | Evidência |
|---|---|---|
| Node.js/TypeScript | Usado nos CLIs e integrações | `src/cli/*.ts`, `package.json` |
| Playwright | Usado no enriquecimento por CNPJ | `src/cli/cnpj-enrichment.ts` |
| `fetch()` nativo | Usado no importador de prospects | `src/cli/import-prospects.ts` |
| BrasilAPI | Complementação cadastral | `/api/cnpj/v1/{cnpj}` |
| Python/DuckDB | Consulta dos Parquets da Receita | `scripts/prospects_receita.py` |
| Google Sheets API | Leitura e gravação das abas | `src/cli/google-sheets.ts` |
| Redis | Disponível no núcleo Passmark | `src/redis.ts`, `src/index.ts` |
| Score comercial | Não localizado | inspeção do repositório e planilha |
| Agendamento | Não comprovado | nenhum scheduler localizado |

O Playwright é usado no fluxo de enriquecimento de clientes, mas o importador
de prospects usa `fetch()`. Não há evidência de que o Playwright cause as
falhas observadas; elas começam no tratamento de resposta e nos fallbacks.

## 6. Comparação de cadastro e chaves

- O CNPJ completo é normalizado como texto e validado em
  `src/cli/cnpj-enrichment.ts`.
- Não existe chave explícita de CNPJ raiz.
- Não existe classificação de filial de cliente.
- A Receita fornece município cadastral; não há município efetivo de entrega.
- A descoberta filtra CNAE principal; CNAE secundário não qualifica a busca.
- A compatibilidade operacional com CNPJ alfanumérico não foi comprovada.

**Classificação: CONFIRMADO** para ausência de raiz, filial e qualificação por
CNAE secundário; **SEM EVIDÊNCIA SUFICIENTE** para CNPJ alfanumérico.

## 7. Matriz de lacunas

| Capacidade | O que já existe | Evidência | O que falta | Impacto | Prioridade | Dependência | Como validar |
|---|---|---|---|---|---|---|---|
| Cadastro BrasilAPI | Consulta por CNPJ, retry e mapeamento | `cnpj-enrichment.ts` | Status detalhado por fonte e campo | Alto | P0 | API disponível | Lote com HTTP 200, 404 e 429 |
| Descoberta Receita | DuckDB sobre Parquet | `prospects_receita.py` | Versionamento e auditoria do dataset | Médio | P1 | Dataset validado | Registrar URL, data e schema |
| CNAE secundário | É armazenado na saída | `run-retail-prospects.ts` | Usá-lo na seleção e pontuação | Alto | P1 | Regra comercial | Comparar principal/secundário |
| Deduplicação | CNPJ deduplicado em alguns pontos | `import-prospects.ts` | Raiz, filial e vínculo comercial | Alto | P0 | Regra de empresa/estabelecimento | Testar matriz raiz-filial |
| Município | Código vem da Receita | CSV Receita | Conversão código-nome e rota | Alto | P0 | Tabela de municípios | Validar UF e município |
| Histórico por item | Fonte transacional já disponível | `Gestão da Produção.xlsx` | Conectar cliente a CNPJ, tratar cancelamentos/devoluções e fechar período | Crítico | P0 | Chave comercial | Reconciliar 12 meses |
| Segmento ABR | Campo existe, preenchido como `VAREJO` em prospects | `import-prospects.ts` | Mapeamento CNAE auditável | Alto | P1 | Catálogo comercial | Amostra por CNAE |
| Faturamento prospect | Não há valor confiável | Código/planilha | Fonte pública, exercício e métrica | Médio | P2 | Fonte autorizada | Conferência documental |
| Score | Não localizado | Repositório e planilha | Componentes, confiança e justificativa | Alto | P1 | Dados comerciais | Backtest com conversões |
| Diagnóstico operacional | Logs textuais básicos | CLIs | Status, motivo, etapa e reprocessamento | Alto | P0 | Modelo de execução | Consultar por CNPJ/execution_id |
| Publicação | Append no Sheets | `google-sheets.ts` | Atualização idempotente e preservação manual | Alto | P0 | Contrato da planilha | Reexecutar mesmo lote |

## 8. Problemas de publicação

O contrato de escrita não está totalmente alinhado ao destino:

- a planilha `Clientes Enriquecidos` possui 23 cabeçalhos visíveis;
- `DESTINATION_HEADERS` em `google-sheets.ts` possui 21 cabeçalhos;
- `toDestinationRow()` também produz 21 valores;
- telefone e e-mail existem na planilha, mas não são preenchidos por esse
  mapeamento do fluxo de clientes.

**Classificação: CONFIRMADO como divergência de schema.**

Além disso, `syncWithGoogleSheets()` escolhe a primeira aba da planilha para
escrita, em vez de resolver explicitamente a aba pelo nome. Hoje a primeira aba
é `Clientes Enriquecidos`, mas essa dependência posicional é frágil.

## 9. O que o sistema consegue fazer hoje

Com os dados atuais, é possível gerar:

- CNPJ normalizado;
- razão social e nome fantasia quando a BrasilAPI responde;
- situação cadastral;
- CNAE principal e secundários;
- endereço, UF e CEP;
- telefones e e-mails quando disponíveis;
- descoberta por CNAE principal, município e UF;
- deduplicação básica por CNPJ.

Não é possível sustentar com evidência atual do pipeline:

- produtos mais comprados por segmento na planilha;
- kg e R$ dos últimos 12 meses na planilha;
- penetração por família de aço;
- recorrência e faixa mensal de compra;
- faturamento anual confiável dos prospects;
- consumo estimado de aço;
- score comercial calibrado.

## 10. Mapa da planilha e contrato recomendado

### Clientes Enriquecidos

Adicionar ou formalizar:

- `CNPJ Completo`;
- `CNPJ Raiz`;
- `Origem por Campo`;
- `Última Atualização`;
- `Cobertura Cadastral`;
- `Cobertura Comercial`;
- `Status da Consulta`;
- `Motivo da Pendência`.

### Resumo por CNAE

Calcular a partir de clientes distintos:

- CNAE qualificador;
- principal/secundário;
- segmento ABR;
- clientes elegíveis;
- clientes que compraram cada família;
- penetração;
- kg e R$ líquidos;
- meses com compra;
- P25, mediana e P75;
- período e cobertura da amostra.

### Prospects

Adicionar:

- `CNPJ Raiz`;
- `CNAE Qualificador`;
- `Tipo do CNAE`;
- `Código Município Receita`;
- `Município Resolvido`;
- `Rota/Distância`;
- `Famílias Sugeridas`;
- `Referência de Comparáveis`;
- `Score`;
- `Confiança`;
- `Cobertura de Evidência`;
- `Decisão`;
- `Motivo da Decisão`;
- `Data da Execução`;
- `ID da Execução`.

## 11. Exemplos do resultado ideal

Os exemplos abaixo são ilustrativos e não representam decisão real sobre os
CNPJs observados.

### Prospect publicado

```text
Decisão: PUBLICADO
CNPJ: válido e ausente da base de clientes
CNAE qualificador: principal ou secundário, identificado
Segmento: mapeado para segmento ABR
Rota: dentro da cobertura comercial
Famílias sugeridas: sustentadas por comparáveis
Confiança: acompanhada de evidência, período e amostra
```

### Prospect em revisão

```text
Decisão: REVISAO
CNPJ: válido
Cadastro: parcialmente confirmado
Rota ou vínculo de filial: não confirmado
CNAE: aderente, mas com amostra insuficiente
Motivo: AMOSTRA_INSUFICIENTE ou FILIAL_DE_CLIENTE
```

### Registro excluído

```text
Decisão: EXCLUIDO
Motivo: CNPJ_INVALIDO, CLIENTE_EXISTENTE ou FORA_DA_ROTA
Reprocessável: somente após correção da fonte ou da regra
```

Hoje o sistema não produz esses estados de forma estruturada: publica uma linha
com `NOVO` e campos de fallback.

## 12. Plano de evolução priorizado

### P0 — correções imediatas

1. Separar `status_brasilapi`, `status_receita` e `status_publicacao`.
2. Nunca usar `ATIVA` como padrão quando a fonte não respondeu.
3. Não gravar código de município na coluna `Cidade` sem resolução explícita.
4. Alinhar os schemas da planilha e dos mapeamentos TypeScript.
5. Registrar motivo de descarte, pendência ou fallback por CNPJ.
6. Tornar a aba de destino explícita, sem depender da posição da primeira aba.

### P1 — estrutura de dados

1. Criar uma camada normalizada de estabelecimentos da Receita.
2. Implementar CNPJ completo, raiz e relacionamento cliente-filial.
3. Permitir qualificação por CNAE principal e secundário.
4. Criar uma tabela de municípios e rotas.
5. Criar uma tabela de mapeamento CNAE → segmento ABR.
6. Implementar uma tabela de execução e auditoria por etapa.

### P2 — inteligência comercial

1. Obter exportação transacional do ERP/Steel Flow.
2. Modelar vendas por CNPJ, item, família, data, kg e R$.
3. Calcular indicadores dos últimos 12 meses fechados.
4. Produzir comparáveis por CNAE, segmento, porte e rota.
5. Implementar score explicável, inicialmente como hipótese comercial.
6. Calibrar pesos com contatos, cotações e conversões.

## 13. Pendências que impedem conclusões adicionais

1. Chave de ligação do arquivo `Gestão da Produção.xlsx` com CNPJ completo:
   impede atribuir compras ao estabelecimento correto e distinguir matriz de
   filial.
2. Regra de cancelamentos, devoluções e competência de faturamento: impede
   fechar o valor líquido dos últimos 12 meses.
3. Definição oficial de segmentos ABR e famílias de aço: impede validar o
   mapeamento CNAE → segmento e as recomendações.
4. Regras de rota e distância a partir de Cambuí: impede classificar cobertura
   logística.
5. Fonte autorizada de faturamento público: impede preencher faturamento anual
   verificável.
6. Histórico de contato, cotação e conversão: impede calibrar o score.
7. Fórmulas e regras manuais completas da planilha: impede confirmar quais
   campos são calculados fora do código.

## 14. Critérios de aceite da próxima etapa

O pipeline deverá ser considerado apto quando:

- nenhum registro com falha de fonte for publicado como sucesso;
- todo prospect tiver decisão, motivo e origem por campo;
- a cidade publicada for nome resolvido ou ficar explicitamente pendente;
- a reexecução do mesmo lote não criar duplicidades;
- clientes existentes e filiais forem classificados separadamente;
- os indicadores comerciais tiverem período, denominador, fonte e cobertura;
- o vendedor conseguir entender, por prospect, por que ele foi selecionado,
  quais famílias são sugeridas e qual é a confiança da recomendação.
