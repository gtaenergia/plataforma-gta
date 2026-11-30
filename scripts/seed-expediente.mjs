/**
 * Dados de teste do Expediente para o ambiente LOCAL (arquivos em data/).
 *
 *   node scripts/seed-expediente.mjs
 *
 * Cria uma equipe fictícia (Ana, Bruno e Carla), tarefas, horas
 * lançadas, a semana anterior inteira e a semana atual até hoje — com
 * encerramentos, metas parciais, reprogramadas e aguardando terceiro,
 * planejamentos enviados e um não enviado. As datas são relativas a hoje,
 * então o script serve em qualquer dia.
 *
 * O planejado: a semana anterior tem a referência fixa, com uma meta cancelada,
 * uma remanejada e uma não planejada, todas com o registro de alterações; a
 * atual foi enviada hoje e ainda está em montagem. As horas ficam ligadas às
 * metas (o "Tempo apontado"), com alguns lançamentos avulsos para o "Fora das
 * metas".
 *
 * SUBSTITUI data/expediente.json e data/tracker.json e as tarefas de teste
 * (marcadas com `criadoPor: "seed@gta.com"`). Usuários e notificações já
 * existentes são preservados. Recusa rodar com banco configurado — dado
 * fictício não pode chegar à produção.
 *
 * Os colaboradores de teste entram com a mesma senha do administrador de
 * desenvolvimento (ver `seedSource()` em src/lib/users/store.ts).
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA = path.join(ROOT, "data");

if (process.env.POSTGRES_URL || process.env.DATABASE_URL || process.env.POSTGRES_PRISMA_URL || process.env.POSTGRES_URL_NON_POOLING) {
  console.error("Banco configurado no ambiente: este script só grava dados locais de teste. Nada foi feito.");
  process.exit(1);
}

const SENHA_DEV = "gta123"; // a mesma de seedSource() em src/lib/users/store.ts
const ACOMPANHA = "admin@gta.com";
const SEED = "seed@gta.com";

// ------------------------------------------------------------------ utilidades

const uuid = () => crypto.randomUUID();
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dataDe = (dia) => new Date(`${dia}T12:00:00`);
const somar = (dia, n) => {
  const d = dataDe(dia);
  d.setDate(d.getDate() + n);
  return ymd(d);
};
/** Instante ISO a partir do dia e de "HH:MM" no fuso local. */
const em = (dia, hhmm) => new Date(`${dia}T${hhmm}:00`).toISOString();
const ddmm = (dia) => `${dia.slice(8, 10)}/${dia.slice(5, 7)}`;
const lerJson = (arquivo, padrao) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA, arquivo), "utf8"));
  } catch {
    return padrao;
  }
};
const gravarJson = (arquivo, valor) => {
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(DATA, arquivo), JSON.stringify(valor, null, 2), "utf8");
};
const hashSenha = (plain) => {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${crypto.scryptSync(plain, salt, 64).toString("hex")}`;
};

const agora = new Date();
const HOJE = ymd(agora);
const dow = dataDe(HOJE).getDay();
const SEG_ATUAL = somar(HOJE, dow === 0 ? -6 : 1 - dow);
const SEG_ANTERIOR = somar(SEG_ATUAL, -7);
const minutosAgora = agora.getHours() * 60 + agora.getMinutes();

// ------------------------------------------------------------------ equipe

const EQUIPE = [
  { email: "ana@gta.com", name: "Ana Souza" },
  { email: "bruno@gta.com", name: "Bruno Lima" },
  { email: "carla@gta.com", name: "Carla Mendes" },
];

const usuarios = lerJson("users.json", []);
for (const p of EQUIPE) {
  if (usuarios.some((u) => u.email === p.email)) continue;
  const t = new Date().toISOString();
  usuarios.push({
    id: uuid(), email: p.email, name: p.name, passwordHash: hashSenha(SENHA_DEV), role: "member",
    comercial: false, mustChangePassword: false, active: true, criadoEm: t, atualizadoEm: t,
  });
}
gravarJson("users.json", usuarios);

// Jornada: Ana trabalha 6 h por dia (o turno partido da planilha); os
// demais seguem o padrão da equipe (8 h, segunda a sexta).
const settings = lerJson("settings.json", {});
const plan = settings["equipe:planejamento"] ?? {};
settings["equipe:planejamento"] = {
  ...plan,
  pessoas: { ...(plan.pessoas ?? {}), "ana@gta.com": { minutosPorDia: 360 } },
};
gravarJson("settings.json", settings);

// ------------------------------------------------------------------ tarefas

const TAREFAS = {
  solar: { titulo: "Orçamento solar — Residencial Ipê", cliente: "Residencial Ipê", categoria: "Orçamentos", tipo: "Usina solar residencial", resp: "ana@gta.com" },
  escola: { titulo: "Troca de luminárias — Escola Horizonte", cliente: "Escola Horizonte", categoria: "Orçamentos", tipo: "Revisão de orçamento existente", resp: "ana@gta.com" },
  padaria: { titulo: "Orçamentos da Padaria Modelo", cliente: "Padaria Modelo", categoria: "Orçamentos", tipo: "", resp: "ana@gta.com" },
  spda: { titulo: "Projeto de SPDA — Galpão Norte", cliente: "Galpão Norte", categoria: "Projetos", tipo: "Projeto de SPDA", resp: "carla@gta.com" },
  memorial: { titulo: "Memorial descritivo — Subestação Vale Verde", cliente: "Subestação Vale Verde", categoria: "Projetos", tipo: "Memorial descritivo", resp: "carla@gta.com" },
  automacao: { titulo: "Planilha de orçamentos", cliente: "GTA", categoria: "Administrativo", tipo: "", resp: "bruno@gta.com" },
  manual: { titulo: "Manual do orçamento solar", cliente: "GTA", categoria: "Administrativo", tipo: "", resp: "bruno@gta.com" },
};

const tarefasExistentes = lerJson("tasks.json", []).filter((t) => t.criadoPor !== SEED);
const idTarefa = {};
const tarefasSeed = Object.entries(TAREFAS).map(([chave, t]) => {
  const id = uuid();
  idTarefa[chave] = id;
  const criado = em(SEG_ANTERIOR, "08:00");
  return {
    id, titulo: t.titulo, descricao: "", cliente: t.cliente, categoria: t.categoria, tipoDemanda: t.tipo,
    demandante: "operacional", responsavel: t.resp, status: "andamento", prioridade: "media",
    prazo: "", prazoComercial: "", prazoOperacional: somar(SEG_ATUAL, 4), horaComercial: "", horaOperacional: "",
    estimativaMin: 0, negociacaoId: "", serviceKey: "", comentarios: [], criadoPor: SEED, criadoEm: criado, atualizadoEm: criado,
  };
});
gravarJson("tasks.json", [...tarefasExistentes, ...tarefasSeed]);

// ------------------------------------------------------------------ roteiro
//
// Cada dia: horário trabalhado e metas. Uma meta é
//   [descrição, chave da tarefa ("" = avulsa), resultado, extra?]
// resultado: "c" completo · "p" parcial · "n" não realizado · "x" cancelada · "-" pendente
// extra:
//   parcial/não realizado: { obs, plano, para: deslocamento em dias | "aguardando", motivo? }
//   cancelada: { hora, motivo, detalhe }
//   mudar: { para: deslocamento em dias, hora, motivo, detalhe } — levada para
//     outro dia antes de receber horas; o resultado vale no dia de destino
//   incluida: "HH:MM" — entrou no próprio dia, depois do envio: a "Não planejada"
//
// Uma faixa de horas é "HH:MM-HH:MM" (vai para as metas do dia, em rodízio),
// ["HH:MM-HH:MM", n] (a n-ésima meta do roteiro do dia) ou
// ["HH:MM-HH:MM", "descrição"] (lançamento avulso, fora das metas).

const ROTEIRO = {
  "ana@gta.com": {
    anterior: [
      { horas: ["07:32-11:50", "19:13-20:55"], encerra: "20:58", metas: [
        ["Ler o manual de orçamento solar", "", "c"],
        ["Aulas de Revit — módulo 3", "", "c"],
      ] },
      { horas: ["07:18-08:31", "12:35-14:10", "17:08-20:20"], encerra: "20:24", metas: [
        ["Fazer orçamento de cliente simulado", "solar", "c"],
        ["Ver aulas sobre cabeçamento estruturado", "", "c"],
      ] },
      { horas: ["09:02-12:32", "19:12-21:42"], encerra: "21:45", metas: [
        ["Orçamento solar do Residencial Ipê", "solar", "p", {
          obs: "Feito considerando o consumo de setembro como a média de todos os meses.",
          plano: "Refazer com o histórico completo quando o cliente enviar as faturas.", para: 1 }],
        ["Finalizar as aulas de cabeamento estruturado", "", "c"],
      ] },
      { horas: ["11:01-12:03", "16:13-19:44"], encerra: "19:50", justificativa: "Manhã dedicada a consulta médica, com atestado.", metas: [
        ["Levantamento das luminárias da Escola Horizonte", "escola", "c"],
        ["Pedir as cotações aos fornecedores", "padaria", "n", {
          obs: "Dois dos três fornecedores não responderam.", plano: "Cobrar por telefone na segunda-feira.", para: "aguardando",
          motivo: "terceiros" }],
      ] },
      // A apresentação começou a ser preparada e o cliente pediu para remarcar:
      // os 40 min ficam na meta cancelada, que por isso não pode ser excluída.
      { horas: ["08:00-08:50", ["08:50-09:30", 3], "13:30-18:00"], encerra: "18:05", metas: [
        ["Preparar as demandas da próxima semana", "", "c"],
        ["Atualizar a planilha de controle de orçamentos", "", "c"],
        ["Apresentar o orçamento solar ao cliente", "solar", "x", {
          hora: "09:35", motivo: "cliente", detalhe: "O cliente pediu para apresentar depois de enviar as faturas dos últimos 12 meses." }],
      ] },
    ],
    planoAnterior: { offset: 0, hora: "09:10" },
    atual: [
      { horas: ["07:40-11:15", ["11:15-11:55", "Reunião semanal da equipe"], "13:10-14:00"], metas: [
        ["Cobrar as cotações dos fornecedores", "padaria", "c"],
        ["Fazer o orçamento de troca das luminárias da Escola Horizonte", "escola", "-"],
      ] },
      { metas: [["Orçamento solar do Residencial Ipê com as faturas novas", "solar", "-"], ["Aulas de Revit — módulo 4", "", "-"]] },
      { metas: [["Revisar o orçamento da Escola Horizonte", "escola", "-"]] },
      { metas: [["Enviar os orçamentos da Padaria Modelo", "padaria", "-"]] },
      { metas: [["Preparar as demandas da próxima semana", "", "-"]] },
    ],
    planoAtual: { hora: "08:30" },
  },
  "bruno@gta.com": {
    anterior: [
      { horas: ["08:00-12:00", "13:30-17:45"], encerra: "17:50", metas: [
        ["Validar a planilha de orçamentos", "automacao", "c"],
        ["Revisar o manual de orçamento solar", "manual", "c"],
      ] },
      { horas: ["08:10-12:00", ["13:20-14:00", "Suporte ao comercial por telefone"], "14:00-18:00"], encerra: "18:05", metas: [
        ["Gerar propostas de teste com a planilha", "automacao", "p", {
          obs: "O modelo de proposta do carregador ainda não está mapeado.", plano: "Mapear os campos do modelo e gerar de novo.", para: 1 }],
        ["Revisar os modelos de orçamento solar", "manual", "c"],
      ] },
      // A primeira faixa vai para a cópia da parcial de terça, que abre o dia.
      { horas: ["08:00-09:10", ["09:10-10:20", 1], ["10:20-12:10", 3], ["13:30-17:30", 2]], encerra: "17:40", metas: [
        ["Reunião de alinhamento com a diretoria", "", "c"],
        ["Ajustar o gerador de propostas para o carregador", "automacao", "c"],
        // O imprevisto: entrou com a referência já fixa.
        ["Corrigir o erro na proposta de SPDA apontado pelo comercial", "automacao", "c", { incluida: "10:15" }],
      ] },
      { horas: ["08:05-12:00", "13:30-16:10"], metas: [
        ["Publicar a versão nova do manual", "manual", "-"],
        ["Documentar a planilha de orçamentos", "automacao", "-"],
      ] },
      { horas: ["08:00-12:00", "13:00-17:00"], encerra: "17:10", metas: [
        ["Fechar a documentação da planilha", "automacao", "c"],
      ] },
    ],
    planoAnterior: { offset: 0, hora: "08:40" },
    atual: [
      { horas: ["08:00-11:50"], metas: [
        ["Revisar os orçamentos da semana anterior", "", "c"],
        ["Testar a planilha de orçamentos com um caso real", "automacao", "-"],
      ] },
    ],
    planoAtual: null,
  },
  "carla@gta.com": {
    anterior: [
      null, // segunda-feira sem registro
      { horas: ["08:30-12:00", "13:00-17:30"], encerra: "17:35", metas: [
        ["Levantamento em campo do Galpão Norte", "spda", "c"],
      ] },
      { horas: ["08:00-12:00", "13:00-17:00"], encerra: "17:05", metas: [
        // Chuva desde a madrugada: a medição vai para quinta antes de começar, e
        // o encerramento de quarta conta "1 alteração no planejamento".
        ["Medição da resistividade do solo no Galpão Norte", "spda", "c", { mudar: {
          para: 1, hora: "07:20", motivo: "clima", detalhe: "Chuva forte desde a madrugada; a medição pede o solo seco." } }],
        ["Análise de risco do SPDA por bloco", "spda", "c"],
        ["Memorial descritivo da Subestação Vale Verde", "memorial", "n", {
          obs: "Faltam os dados do transformador, pedidos à distribuidora.", plano: "Retomar quando a distribuidora responder.", para: 2,
          motivo: "terceiros" }],
      ] },
      { horas: ["08:00-12:00", "13:00-17:15"], encerra: "17:20", metas: [
        ["Desenhos do projeto SPDA", "spda", "p", {
          obs: "O bloco B tem cobertura metálica e exige outra verificação.", plano: "Concluir a verificação do bloco B.", para: 1,
          motivo: "tempo" }],
      ] },
      // Só herdadas: o SPDA de quinta é concluído; o memorial é adiado pela
      // segunda vez e chega à semana atual como "Adiada 2 vezes".
      { horas: ["08:00-12:00", "13:00-17:00"], encerra: "17:05", metas: [], herdadas: {
        "Memorial descritivo da Subestação Vale Verde": ["n", {
          obs: "A distribuidora ainda não enviou os dados do transformador.", plano: "Cobrar a distribuidora e retomar na segunda-feira.", para: 3,
          motivo: "terceiros" }],
      } },
    ],
    planoAnterior: { offset: 1, hora: "10:05" },
    atual: [
      { horas: ["08:00-12:00"], metas: [["Revisão final dos desenhos do SPDA", "spda", "-"]] },
      { metas: [["Entregar o projeto SPDA ao cliente", "spda", "-"]] },
      { metas: [["Iniciar o projeto elétrico de baixa tensão", "", "-"]] },
    ],
    planoAtual: { hora: "08:15" },
  },
};

// ------------------------------------------------------------------ geração

const metas = [];
const dias = [];
const semanas = [];
const alteracoes = [];
const entradas = [];
const avisos = [];
/** As incluídas depois do envio — o que `naoPlanejada` reconhece na plataforma. */
const naoPlanejadas = new Set();

const diaLocal = (iso) => ymd(new Date(iso));
const porDiaEOrdem = (a, b) =>
  (a.dia < b.dia ? -1 : a.dia > b.dia ? 1 : 0) || a.ordem - b.ordem || (a.criadoEm < b.criadoEm ? -1 : a.criadoEm > b.criadoEm ? 1 : 0);

function novaMeta(email, dia, ordem, descricao, chave, extra = {}) {
  const t = em(dia, "07:30");
  const meta = {
    id: uuid(), usuarioEmail: email, dia, ordem, descricao, tarefaId: chave ? idTarefa[chave] : "",
    status: "pendente", observacao: "", motivo: "", planoAcao: "", encaminhamento: "", reprogramadaPara: "",
    origemId: "", reprogramadaDe: "", reprogramacoes: 0, criadoEm: t, atualizadoEm: t, ...extra,
  };
  metas.push(meta);
  return meta;
}

const STATUS = { c: "completo", p: "parcial", n: "nao_realizado", x: "cancelada", "-": "pendente" };

/** A cadeia de origem da meta dentro da semana dela, como `origensNaSemana`. */
function origensNaSemana(meta) {
  const segunda = somar(meta.dia, -((dataDe(meta.dia).getDay() + 6) % 7));
  const daSemana = metas.filter((m) => m.usuarioEmail === meta.usuarioEmail && m.dia >= segunda && m.dia < somar(segunda, 7));
  const ids = [];
  for (let o = daSemana.find((m) => m.id === meta.origemId); o && !ids.includes(o.id); o = daSemana.find((m) => m.id === o.origemId)) {
    ids.push(o.id);
  }
  return ids;
}

/**
 * Uma linha do registro de alterações, como a rota de alteração grava. `noPlano`
 * segue a regra de `estaNoPlano`: a meta (ou a origem dela, se é uma cópia
 * reprogramada) está na referência já fixa da semana, ou já teve um registro
 * feito no plano.
 */
function registrar(meta, tipo, hora, { diaPara = "", motivo = "", detalhe = "" } = {}) {
  const criadoEm = em(meta.dia, hora);
  const hoje = diaLocal(criadoEm);
  const segunda = somar(meta.dia, -((dataDe(meta.dia).getDay() + 6) % 7));
  const plano = semanas.find((s) => s.usuarioEmail === meta.usuarioEmail && s.semana === segunda);
  const fimDaMontagem = plano ? [diaLocal(plano.referenciaEm), plano.semana].sort().at(-1) : "";
  const cadeia = [meta.id, ...origensNaSemana(meta)];
  const noPlano =
    alteracoes.some((a) => cadeia.includes(a.metaId) && a.noPlano) ||
    Boolean(plano && hoje > fimDaMontagem && plano.itens.some((i) => cadeia.includes(i.metaId)));
  alteracoes.push({
    id: uuid(), usuarioEmail: meta.usuarioEmail, metaId: meta.id, tipo, diaDe: meta.dia, diaPara,
    descricao: meta.descricao, motivo, detalhe, noPlano, criadoEm,
  });
  meta.atualizadoEm = criadoEm;
}

/** Mudar de dia: a meta mantém o id e vai para o fim do dia de destino. */
function mudarDeDia(meta, { para, hora, motivo, detalhe }) {
  const destino = somar(meta.dia, para);
  registrar(meta, "mudanca_dia", hora, { diaPara: destino, motivo, detalhe });
  const ordens = metas.filter((m) => m.usuarioEmail === meta.usuarioEmail && m.dia === destino).map((m) => m.ordem);
  meta.ordem = Math.max(0, ...ordens) + 1;
  meta.dia = destino;
}

function aplicarResultado(meta, codigo, extra = {}) {
  meta.status = STATUS[codigo];
  if (codigo === "x") {
    // O detalhe do cancelamento fica em `observacao`, como na rota de alteração.
    meta.motivo = extra.motivo;
    meta.observacao = extra.detalhe;
    registrar(meta, "cancelamento", extra.hora, { motivo: extra.motivo, detalhe: extra.detalhe });
    return;
  }
  if (extra.motivo) meta.motivo = extra.motivo;
  if (!extra.obs) return;
  meta.observacao = extra.obs;
  meta.planoAcao = extra.plano;
  if (extra.para === "aguardando") {
    meta.encaminhamento = "aguardando";
  } else {
    meta.encaminhamento = "reprogramar";
    meta.reprogramadaPara = somar(meta.dia, extra.para);
  }
}

const faixaDe = (h) => (Array.isArray(h) ? h[0] : h);

function lancarHoras(email, dia, horas, metasDoDia, criadas) {
  // Meta cancelada não recebe horas (ver `conferirVinculoMeta`): as dela, quando
  // há, vêm indicadas na faixa, lançadas antes do cancelamento.
  const rodizio = metasDoDia.filter((m) => m.status !== "cancelada");
  let k = 0;
  for (const h of horas) {
    const alvo = Array.isArray(h) ? h[1] : undefined;
    const avulsa = typeof alvo === "string";
    const meta = avulsa ? null : typeof alvo === "number" ? criadas[alvo - 1].meta : rodizio[k++ % Math.max(1, rodizio.length)];
    const [ini, fim] = faixaDe(h).split("-");
    // Hoje, nada passa do horário atual: o que está em curso fica como cronômetro rodando.
    const [hf, mf] = fim.split(":").map(Number);
    const [hi, mi] = ini.split(":").map(Number);
    if (dia === HOJE && hi * 60 + mi >= minutosAgora) continue;
    const rodando = dia === HOJE && hf * 60 + mf > minutosAgora;
    const tarefa = meta && meta.tarefaId ? tarefasSeed.find((t) => t.id === meta.tarefaId) : null;
    entradas.push({
      id: uuid(), usuarioEmail: email, descricao: avulsa ? alvo : meta ? meta.descricao : "Atividades do dia",
      ...(tarefa ? { tarefaId: tarefa.id } : {}), ...(meta ? { metaId: meta.id } : {}),
      cliente: tarefa ? tarefa.cliente : "", categoria: tarefa ? tarefa.categoria : "",
      tags: [], inicio: em(dia, ini), ...(rodando ? {} : { fim: em(dia, fim) }), criadoEm: em(dia, ini), atualizadoEm: em(dia, ini),
    });
  }
}

function minutosDe(horas) {
  return horas.reduce((s, h) => {
    const [a, b] = faixaDe(h).split("-").map((x) => x.split(":").map(Number));
    return s + (b[0] * 60 + b[1]) - (a[0] * 60 + a[1]);
  }, 0);
}

const jornadaDe = (email, dia) => {
  const dw = dataDe(dia).getDay();
  if (dw === 0 || dw === 6) return 0;
  return email === "ana@gta.com" ? 360 : 480;
};

const contagem = (n, singular, plural) => (n === 1 ? `1 ${singular}` : `${n} ${plural}`);

/** O aviso segue `textoNotificacao`: as partes novas só aparecem quando há o que contar. */
function encerrar(email, nome, dia, hora, intervalos, metasDoDia, justificativa = "") {
  const minutos = minutosDe(intervalos);
  const encerradoEm = em(dia, hora);
  dias.push({
    usuarioEmail: email, dia, encerradoEm, encerramentos: 1, justificativaHorario: justificativa,
    minutosApontados: minutos, minutosJornada: jornadaDe(email, dia), atualizadoEm: encerradoEm,
  });
  const vigentes = metasDoDia.filter((m) => m.status !== "cancelada");
  const completas = vigentes.filter((m) => m.status === "completo").length;
  const parciais = vigentes.filter((m) => m.status === "parcial").length;
  const nao = vigentes.filter((m) => m.status === "nao_realizado").length;
  const canceladas = metasDoDia.filter((m) => m.status === "cancelada" && m.motivo !== "engano").length;
  // Como `alteracoesEmOutrosDias`: só os registros feitos no plano, pelo último do
  // dia de cada meta que já não está nele; a que voltou ao dia planejado não conta.
  const ids = new Set(metasDoDia.map((m) => m.id));
  const ultimo = new Map();
  for (const a of alteracoes) if (a.usuarioEmail === email && a.noPlano && diaLocal(a.criadoEm) === dia) ultimo.set(a.metaId, a);
  const planejadoDe = (id) => alteracoes.find((a) => a.metaId === id && a.noPlano)?.diaDe ?? "";
  const emOutrosDias = [...ultimo.values()].filter(
    (a) => !ids.has(a.metaId) && a.tipo !== "reativacao" && a.motivo !== "engano" && !(a.tipo === "mudanca_dia" && a.diaPara === planejadoDe(a.metaId)),
  ).length;
  const imprevistos = vigentes.filter((m) => naoPlanejadas.has(m.id)).length;

  const partes = [
    `${ddmm(dia)} · ${vigentes.length === 0 ? "Nenhuma meta registrada"
      : `${completas} de ${vigentes.length} ${vigentes.length === 1 ? "meta concluída" : "metas concluídas"}`}`,
  ];
  if (parciais) partes.push(parciais === 1 ? "1 parcial" : `${parciais} parciais`);
  if (nao) partes.push(nao === 1 ? "1 não realizada" : `${nao} não realizadas`);
  if (canceladas) partes.push(contagem(canceladas, "cancelada", "canceladas"));
  if (emOutrosDias) partes.push(contagem(emOutrosDias, "alteração no planejamento", "alterações no planejamento"));
  if (imprevistos) partes.push(contagem(imprevistos, "não planejada", "não planejadas"));
  const h = (m) => (m % 60 ? `${Math.floor(m / 60)}h ${m % 60}min` : `${m / 60}h`);
  partes.push(`${h(minutos)} apontadas de ${h(jornadaDe(email, dia))} de jornada`);
  avisos.push({
    id: uuid(), paraEmail: ACOMPANHA, tipo: "expediente_encerrado", titulo: `Expediente encerrado: ${nome}`,
    mensagem: partes.join(" · ") + ".", link: `/expediente?usuario=${encodeURIComponent(email)}&dia=${dia}`,
    lida: dia < somar(HOJE, -1), criadoEm: encerradoEm,
  });
}

/**
 * O envio forma a referência, como na rota: as metas não canceladas do dia do
 * envio em diante (ver `fotografarSemana`). A cópia herdada só entra quando a
 * origem ficou antes do envio; com a origem também na referência, seriam dois
 * itens para a mesma demanda.
 */
function enviarPlano(email, nome, segunda, dia, hora) {
  const daSemana = metas.filter(
    (m) => m.usuarioEmail === email && m.dia >= segunda && m.dia < somar(segunda, 7) && m.status !== "cancelada",
  );
  const enviadoEm = em(dia, hora);
  const fotografadas = daSemana.filter((m) => m.dia >= dia);
  const ids = new Set(fotografadas.map((m) => m.id));
  const itens = fotografadas
    .filter((m) => !origensNaSemana(m).some((id) => ids.has(id)))
    .sort(porDiaEOrdem)
    .map((m) => ({ metaId: m.id, dia: m.dia, descricao: m.descricao, tarefaId: m.tarefaId }));
  semanas.push({
    usuarioEmail: email, semana: segunda, enviadoEm, envios: 1, metas: daSemana.length, itens, referenciaEm: enviadoEm,
    atualizadoEm: enviadoEm,
  });
  const demandas = [...new Set(daSemana.map((m) => m.tarefaId).filter(Boolean))].map((id) => tarefasSeed.find((t) => t.id === id).titulo);
  const nDias = new Set(daSemana.map((m) => m.dia)).size;
  const lista = demandas.length > 3 ? `${demandas.slice(0, 3).join(", ")} e mais ${demandas.length - 3}`
    : demandas.length > 1 ? `${demandas.slice(0, -1).join(", ")} e ${demandas.at(-1)}` : demandas.join("");
  avisos.push({
    id: uuid(), paraEmail: ACOMPANHA, tipo: "expediente_planejamento", titulo: `Planejamento da semana: ${nome}`,
    mensagem: `${ddmm(segunda)} a ${ddmm(somar(segunda, 6))} · ${daSemana.length} metas em ${nDias} dias${demandas.length ? ` · Demandas: ${lista}` : ""}.`,
    link: `/expediente?usuario=${encodeURIComponent(email)}&dia=${segunda}&visao=semana`,
    lida: dia < HOJE, criadoEm: enviadoEm,
  });
}

for (const pessoa of EQUIPE) {
  const r = ROTEIRO[pessoa.email];

  for (const [semana, roteiro, planoInfo] of [
    [SEG_ANTERIOR, r.anterior, r.planoAnterior],
    [SEG_ATUAL, r.atual, r.planoAtual],
  ]) {
    // A semana atual é enviada hoje, para estar em montagem em qualquer dia em
    // que o script rode (ver `fimDaMontagem`); a anterior, no dia do roteiro.
    const diaEnvio = planoInfo ? (semana === SEG_ATUAL ? HOJE : somar(semana, planoInfo.offset)) : "";

    // As metas da semana nascem todas antes do envio do planejamento, menos as
    // incluídas depois dele, que nascem no próprio dia (abaixo).
    roteiro.forEach((d, i) => {
      if (!d) return;
      const dia = somar(semana, i);
      const nascimento = em(diaEnvio && diaEnvio < dia ? diaEnvio : dia, "07:30");
      d.criadas = d.metas.map(([descricao, chave, codigo, extra = {}], j) => ({
        meta: extra.incluida ? null : novaMeta(pessoa.email, dia, j + 1, descricao, chave, { criadoEm: nascimento, atualizadoEm: nascimento }),
        descricao, chave, ordem: j + 1, codigo, extra,
      }));
    });
    if (planoInfo) enviarPlano(pessoa.email, pessoa.name, semana, diaEnvio, planoInfo.hora);

    roteiro.forEach((d, i) => {
      if (!d) return;
      const dia = somar(semana, i);
      if (dia > HOJE) return; // futuro: só planejado
      for (const c of d.criadas) {
        if (!c.meta) {
          const t = em(dia, c.extra.incluida);
          c.meta = novaMeta(pessoa.email, dia, c.ordem, c.descricao, c.chave, { criadoEm: t, atualizadoEm: t });
          naoPlanejadas.add(c.meta.id);
        }
        if (c.extra.mudar) mudarDeDia(c.meta, c.extra.mudar);
        aplicarResultado(c.meta, c.codigo, c.extra);
      }

      // Herdadas: as reprogramadas de dias anteriores que caem aqui.
      const herdadas = metas.filter((m) => m.usuarioEmail === pessoa.email && m.dia === dia && m.origemId);
      // Sem roteiro próprio, a herdada de um dia que já passou foi concluída.
      for (const h of herdadas) {
        const roteiroHerdada = d.herdadas?.[h.descricao];
        if (roteiroHerdada) aplicarResultado(h, ...roteiroHerdada);
        else if (dia < HOJE) h.status = "completo";
      }

      const doDia = metas.filter((m) => m.usuarioEmail === pessoa.email && m.dia === dia).sort((a, b) => a.ordem - b.ordem);
      lancarHoras(pessoa.email, dia, d.horas ?? [], doDia, d.criadas);
      if (d.encerra && dia < HOJE) encerrar(pessoa.email, pessoa.name, dia, d.encerra, d.horas, doDia, d.justificativa);

      // Cria as cópias das reprogramadas no dia escolhido.
      for (const m of doDia) {
        if (m.encaminhamento !== "reprogramar" || !m.reprogramadaPara) continue;
        if (metas.some((x) => x.origemId === m.id)) continue;
        novaMeta(pessoa.email, m.reprogramadaPara, 0, m.descricao, "", {
          tarefaId: m.tarefaId, origemId: m.id, reprogramadaDe: m.dia, reprogramacoes: m.reprogramacoes + 1,
        });
      }
    });
  }
}

gravarJson("expediente.json", { metas, dias, semanas, alteracoes });
gravarJson("tracker.json", entradas);

const notificacoes = lerJson("notificacoes.json", []).filter((n) => !String(n.tipo).startsWith("expediente_"));
gravarJson("notificacoes.json", [...notificacoes, ...avisos]);

console.log(
  `Dados de teste gravados em data/: ${EQUIPE.length} colaboradores, ${tarefasSeed.length} tarefas, ` +
    `${metas.length} metas, ${dias.length} encerramentos, ${semanas.length} planejamentos, ${alteracoes.length} alterações no planejamento, ` +
    `${entradas.length} lançamentos de horas (${entradas.filter((e) => e.metaId).length} ligados a metas), ` +
    `${avisos.length} avisos para ${ACOMPANHA}. Semanas de ${ddmm(SEG_ANTERIOR)} e de ${ddmm(SEG_ATUAL)}.`,
);
