# Publicar o bot no Render

O `render.yaml` cria um Web Service Docker com o endpoint de disparo protegido.
O plano inicial é Free; ele pode dormir quando não recebe chamadas e reiniciar
limpa o status em memória. Os dados e o progresso dos prospects continuam nas
planilhas. Para execuções longas ou disponibilidade contínua, altere o plano no
Render antes de depender do serviço em produção.

## Criar o serviço

1. No Render, escolha **New > Blueprint** e conecte o repositório
   `sabedoriacomhumor-ai/bot_prospeccao`, branch `main`.
2. Confirme a criação do serviço `bot-prospeccao`.
3. Em **Environment**, preencha os valores solicitados pelo Blueprint:
   - `GOOGLE_SERVICE_ACCOUNT_JSON`: conteúdo JSON da conta de serviço. Compartilhe
     as planilhas com o `client_email` dessa conta.
   - `GOOGLE_SHEET_ID`: ID da planilha de destino.
   - `GOOGLE_SOURCE_SHEET_ID`: ID da planilha de clientes, usada somente para
     leitura.
   - `PROSPECT_API_KEY` e `PROSPECT_API_BASE_URL`: credenciais e endereço da API
     de pesquisa configurada para o bot.
4. Aguarde o deploy ficar **Live**. A URL terá o formato
   `https://bot-prospeccao.onrender.com`.
5. Copie o valor de `BOT_TRIGGER_TOKEN` do ambiente do serviço para as
   Script Properties do Apps Script. Não coloque esse token no código-fonte.

O Blueprint não lê o `.env` local nem inclui credenciais no repositório ou na
imagem Docker. Cadastre os segredos diretamente no ambiente do Render. A conta
de serviço mostrada anteriormente deve ser revogada e substituída antes do uso.

## Conectar o Apps Script

Em **Project Settings > Script Properties**, crie:

- `RENDER_BASE_URL`: URL do serviço, sem `/` no final.
- `BOT_TRIGGER_TOKEN`: valor configurado no Render.

Copie o conteúdo de [`apps-script/prospect-trigger.gs`](./apps-script/prospect-trigger.gs)
para o editor Apps Script vinculado à planilha. Não coloque o token no arquivo;
ele é lido das Script Properties.

`iniciarProspeccao()` retorna imediatamente com um ID de execução. A rota
`/status` informa `running`, `succeeded` ou `failed`; uma segunda execução
enquanto a primeira estiver ativa recebe HTTP 409. As rotas, exceto `/healthz`,
exigem o token Bearer.
