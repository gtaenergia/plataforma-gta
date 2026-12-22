# Guia de Deploy — Plataforma GTA (Vercel + GitHub + Vercel Postgres)

Este guia coloca a plataforma no ar, de graça, acessível por login. Siga na ordem.
Onde disser **[você]**, é uma ação sua no navegador; o resto o assistente já preparou.

---

## Visão geral

- **GitHub** guarda o código. A cada atualização, a **Vercel** republica sozinha.
- **Vercel** hospeda o site (plano gratuito).
- **Vercel Postgres** guarda as tarefas (e, no futuro, o histórico de propostas).

Você vai criar 2 contas gratuitas (pode usar o Google `gtaenergiago@gmail.com` nas duas):
**GitHub** e **Vercel**.

---

## Passo 1 — Conta no GitHub  **[você]**

1. Acesse https://github.com e crie uma conta (ou faça login).
2. Crie um repositório novo (botão **+** → **New repository**):
   - **Name:** `plataforma-gta`
   - **Private** (recomendado — código interno).
   - **NÃO** marque "Add a README" (o projeto já tem os arquivos).
3. Copie a URL que aparece, algo como
   `https://github.com/SEU-USUARIO/plataforma-gta.git`.

## Passo 2 — Enviar o código para o GitHub

O assistente já fez o `commit` local. Falta apenas conectar ao seu repositório e enviar.
Cole a URL do Passo 1 e rode (o assistente pode fazer isso por você):

```bash
git remote add origin https://github.com/SEU-USUARIO/plataforma-gta.git
git branch -M main
git push -u origin main
```

> Na primeira vez o Git pedirá login no GitHub (abre uma janela do navegador). Autorize.

## Passo 3 — Conta na Vercel e importar o projeto  **[você]**

1. Acesse https://vercel.com e clique em **Sign Up** → **Continue with GitHub**
   (assim a Vercel já enxerga seus repositórios).
2. No painel, clique em **Add New… → Project**.
3. Encontre `plataforma-gta` na lista e clique em **Import**.
4. **NÃO clique em Deploy ainda** — antes vamos configurar o banco e as variáveis
   (Passos 4 e 5). Se o deploy iniciar sozinho e falhar, tudo bem: corrigimos e ele
   republica após o Passo 5.

## Passo 4 — Criar o banco Vercel Postgres  **[você]**

1. No projeto, aba **Storage** → **Create Database** → escolha **Postgres**.
2. Dê um nome (ex.: `gta-db`), região **Washington, D.C. (iad1)** ou a mais próxima,
   e conclua. Aceite vincular ao projeto `plataforma-gta`.
3. Pronto — a Vercel injeta automaticamente a variável `POSTGRES_URL`. A tabela de
   tarefas é criada sozinha no primeiro uso.

## Passo 5 — Variáveis de ambiente  **[você]**

No projeto: **Settings → Environment Variables**. Adicione as duas abaixo
(ambiente: **Production, Preview e Development** marcados):

| Nome         | Valor |
|--------------|-------|
| `AUTH_SECRET`| *(use o valor que o assistente gerou e te enviou no chat)* |
| `APP_USERS`  | JSON com a equipe (exemplo abaixo) |

Exemplo de `APP_USERS` (troque por nomes/senhas reais e fortes):

```json
[{"email":"tito@gta.com","password":"TROQUE-forte-1","name":"Tito"},
 {"email":"gabriel@gta.com","password":"TROQUE-forte-2","name":"Gabriel"}]
```

> ⚠️ Em produção, **sem `AUTH_SECRET` ninguém entra**, e **sem `APP_USERS`
> ninguém entra pela primeira vez** — isso é proposital, para não expor a senha
> de teste. Nunca use `gta123` em produção.
>
> `APP_USERS` só serve para criar as primeiras contas, com o banco vazio. Elas
> entram com senha provisória e definem a própria no primeiro acesso. Depois
> disso, **apague a variável na Vercel** (passo 7): ela guarda senhas em texto.

## Passo 6 — Publicar

- Se você parou antes do deploy: aba **Deployments** → **Deploy** (ou **Redeploy**).
- Se as variáveis foram adicionadas depois de um deploy que falhou: **Redeploy**.
- Ao terminar, a Vercel mostra a URL pública (ex.: `plataforma-gta.vercel.app`).

## Passo 7 — Testar em produção  **[você]**

1. Abra a URL, faça login com um usuário do `APP_USERS`.
2. Gere uma proposta (baixa o `.docx`) e crie uma tarefa.
3. As tarefas agora ficam no banco (persistem entre acessos e reinícios).
4. Com as contas criadas e as senhas trocadas, apague `APP_USERS` em **Settings →
   Environment Variables**. Os usuários novos são criados em **Usuários**, no
   Painel do administrador.

---

## Atualizações futuras

Sempre que o assistente melhorar algo, basta enviar ao GitHub:

```bash
git add -A && git commit -m "descrição da mudança" && git push
```

A Vercel detecta o `push` e republica automaticamente em ~1 minuto.

## Anexos dos orçamentos e limpeza automática (opcional)

Para anexar PDFs/planilhas na **Aprovação de orçamentos** em produção:

1. No projeto: aba **Storage** → **Create Database** → **Blob**. Escolha acesso
   **Público** e um nome (ex.: `gta-anexos`). Aceite vincular ao projeto. A Vercel
   injeta a variável `BLOB_READ_WRITE_TOKEN` automaticamente.
2. Em **Settings → Environment Variables**, adicione **`CRON_SECRET`** com um valor
   aleatório e forte (ex.: `node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"`).
   Ele protege a rota de limpeza `/api/cron/limpar-anexos`.
3. O `vercel.json` já agenda o cron **1×/dia** (limite do plano grátis) para apagar os
   anexos vencidos: **7 dias** após aprovado, **3 dias** após cancelado (enquanto o
   orçamento está pendente, nada é apagado). O registro do orçamento permanece.

Sem o Blob store, os anexos não funcionam em produção (o filesystem da Vercel é
efêmero); em desenvolvimento local, os anexos são gravados em `data/uploads/`.

## Integração com o chat — proposta direto no CRM (opcional)

Quando o Claude gera uma proposta técnica no chat (Claude Code, neste
computador), ele pode registrar na plataforma, depois que você confirmar o
resumo: o cliente (se for novo), o contato, a negociação na etapa **Proposta
enviada**, a proposta e um **follow-up de ligação para 2 dias depois** (se cair
num domingo, passa para a segunda).

**Ligar:**

1. No computador onde você usa o Claude, rode (troque pela URL real da plataforma):
   `node scripts/integracao-gerar-token.mjs https://SEU-DOMINIO.vercel.app`
   O token fica salvo em `C:\Users\<você>\.gta\integracao.json` e **não aparece na
   tela**. O script mostra só o **hash**.
2. Na Vercel, em **Settings → Environment Variables** (Production), crie:
   - `INTEGRACAO_TOKEN_SHA256` = o hash mostrado pelo script
   - `INTEGRACAO_USUARIO_EMAIL` = o seu e-mail de login (tudo fica no seu nome)
3. Faça um novo deploy.

**Segurança:**

- **O servidor guarda só o hash:** quem enxerga as variáveis da Vercel não
  consegue usar a integração.
- **Só cria registros:** não lista, não altera e não apaga nada. A única
  consulta possível é "esse cliente existe?", e a resposta traz só o nome.
- **Freios:** 10 tentativas com token errado bloqueiam o IP por 15 minutos.
  Além disso, há um teto de 20 registros e 120 chamadas por hora.
- **Tudo ou nada:** se alguma etapa falhar no meio, o que já tinha sido criado é
  desfeito.
- **Registro de chamadas:** toda chamada fica na tabela `integracao_log`, sem
  dados pessoais do cliente.
- **Aviso no sino:** cada registro gera uma notificação para você. Uma
  notificação que você não reconhece é sinal de token vazado.

**Desligar ou trocar o token:** apague `INTEGRACAO_TOKEN_SHA256` na Vercel (a rota
passa a responder 404) ou rode o passo 1 de novo e salve o hash novo. Nos dois
casos, faça um novo deploy. O token antigo deixa de funcionar na hora.

## Assistente da plataforma (opcional)

O assistente é o botão redondo no canto inferior direito: um chat que responde
perguntas sobre o que está na plataforma (tarefas, expediente, negociações,
clientes, propostas, fornecedores, preços de materiais) e sobre como usá-la. Ele
só consulta, e cada pessoa só recebe o que já pode ver nas telas. O Financeiro
fica de fora.

Fica **desligado** até existir a chave da API da Anthropic no ambiente: sem ela o
botão não aparece e nada mais muda.

1. No Console da Anthropic (`platform.claude.com`), crie uma chave em **API
   keys** — de preferência num workspace só da plataforma, com **limite de
   gasto** definido.  **[você]**
2. Na Vercel, em **Settings → Environment Variables**, crie `ANTHROPIC_API_KEY`
   com a chave (ambiente Production) e faça um novo deploy.  **[você]**

A chave **nunca** vai para o código nem para mensagens: o repositório é público.

- **Modelo:** Claude Sonnet 5.5 (`src/lib/assistente/config.ts`).
- **Custo:** cada pergunta consome créditos da API. O gasto se acompanha no
  Console da Anthropic (a plataforma não mostra mais a estimativa do mês na
  tela: o dono pediu para tirar, em 15/12/2026).
- **Limites:** 30 perguntas por pessoa por hora. Quando os créditos acabam, o
  assistente avisa e volta a responder quando forem renovados.
- **Privacidade:** as perguntas e os dados consultados para respondê-las passam
  pela API da Anthropic. Cada conversa fica guardada na conta de quem a teve
  (tabela `assistente_conversas`, as 50 mais recentes por pessoa), para ser
  reaberta pelo botão Conversas: só a própria pessoa a vê — nem o
  administrador — e pode excluí-la. Excluir a conta apaga as conversas dela.
- **Base de conhecimento:** em **Painel do administrador → Conhecimento da
  assistente**, o administrador cadastra arquivos em Markdown (escritos na tela
  ou carregados de um `.md`) com procedimentos e informações da GTA que não
  estão nos dados da plataforma. A assistente recebe sempre a lista dos arquivos
  ativos (título e "do que trata") e abre o texto de um deles quando a pergunta
  pede. Ficam na tabela `assistente_conhecimento` (criada sozinha no primeiro
  acesso); até 200 arquivos de 60 mil caracteres. Só o administrador vê e edita
  a tela, mas **qualquer pessoa que usa a assistente pode ler o que está lá**,
  pela conversa: nada de dados pessoais nem do que só a diretoria pode ver. Os
  arquivos orientam as respostas, mas não liberam acesso: as permissões de cada
  pessoa continuam valendo.
- **Mapa das telas:** a assistente conhece os menus por um texto fixo em
  `src/lib/assistente/prompt.ts`. Mudou uma tela ou um item de menu, atualize o
  mapa no mesmo commit; o teste `assistente-mapa.test.ts` reprova o build quando
  um item dos menus (ou uma área do Painel do administrador) não está citado.
- **Para desligar:** remova a variável e faça um novo deploy.

## Proposta com IA (opcional)

É o primeiro card de **Nova proposta**. A pessoa preenche um formulário com o
que toda proposta da GTA precisa (cliente, cidade, engenheiro responsável, tipo
de serviço, valor, prazo, pagamento, descrição e anexos), a plataforma redige o
texto no modelo de proposta de serviços e mostra o `.docx` na tela. Se precisar
mudar algo, a pessoa pede as alterações numa conversa, com a prévia em cima.
Quando estiver bom, a proposta é gerada pelo fluxo de sempre: entra no
histórico, pode ir para a aprovação e, se veio de um pedido do CRM, devolve o
valor à negociação.

Usa a **mesma chave** do assistente (`ANTHROPIC_API_KEY`): com ela definida,
os dois ligam juntos.

- **Serviço com configurador não vira texto livre.** Energia solar, subestação,
  SPDA, QGBT e os demais tipos do catálogo que têm configurador seguem para ele
  (`/api/proposta-ia/preparar`): o preço sai da regra da plataforma e, no Solar,
  o documento traz o dimensionamento, a simulação de geração, a economia, o
  retorno e o gráfico. No Solar, a fatura anexada é lida (consumo dos 12 meses,
  município, ligação, distribuidora, tarifa) e o configurador abre preenchido;
  os demais abrem só com os dados do cliente, sem chamar o modelo. Proposta com
  IA antiga desses tipos ganha o botão "Levar para o configurador", que a
  converte no lugar (o vínculo com o CRM segue).
- **O documento não menciona IA.** A plataforma confere o texto antes de
  mostrá-lo e pede de novo se aparecer qualquer menção a IA, ao modelo ou a
  "gerado automaticamente".
- **O preço é da pessoa.** O texto não cria nem altera valores: o total vem do
  formulário ou de um pedido explícito de alteração, e a mudança de valor é
  avisada na conversa.
- **Modelo:** Claude Opus 5.5, esforço médio (`src/lib/proposta-ia/config.ts`;
  dá para trocar por Sonnet 5.5, mais barato). Se o modelo recusar um pedido, a
  própria API refaz com outro modelo (`fallbacks`).
- **Custo:** cada redação, alteração ou leitura de fatura consome créditos. O
  administrador vê, no rodapé do formulário, quantos pedidos houve no mês e uma
  estimativa do gasto.
- **Limites:** 20 redações/alterações por pessoa por hora; 40 alterações por
  proposta; anexos em PDF ou imagem, até 4 MB cada e 10 por proposta, somando
  os do formulário e os enviados junto com os pedidos de alteração.
- **Anexos:** vão para a Files API da Anthropic e expiram em 90 dias. Depois
  disso, as alterações seguem sem os arquivos (o texto já traz o que se tirou
  deles) e a leitura da fatura usa só a descrição, com um aviso; para usar os
  arquivos de novo, é preciso anexá-los de novo.
- **Tempo de resposta:** as rotas de redação aceitam até 300 s
  (`maxDuration = 300`), o que exige o **Fluid compute** ligado no projeto (é o
  padrão em projetos novos da Vercel). Se o build reclamar de `maxDuration`,
  ligue o Fluid compute em **Settings → Functions**.
- **Para desligar:** remova a variável e faça um novo deploy (desliga também o
  assistente).

---

## Domínio próprio (opcional)

Em **Settings → Domains** você pode ligar um domínio (ex.: `app.gtaenergia.com`)
apontando o DNS conforme a Vercel indicar.
