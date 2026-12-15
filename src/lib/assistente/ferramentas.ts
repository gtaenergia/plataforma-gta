import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { fmtDiaMes, somarDias } from "@/lib/capacidade/datas";
import { getClienteStore } from "@/lib/clientes/store";
import { cidadeUf } from "@/lib/clientes/types";
import { getFunilStore } from "@/lib/crm/funis-store";
import { getNegociacaoStore } from "@/lib/crm/negociacoes-store";
import { SITUACAO_LABEL, valorDaNegociacao } from "@/lib/crm/types";
import { diaEmSaoPaulo, limitesDoDia, segundaDe } from "@/lib/expediente/regras";
import { getExpedienteStore } from "@/lib/expediente/store";
import { ehYmdReal, estaEncerrado, fimDaMeta, statusMetaLabel } from "@/lib/expediente/types";
import { formatBRL } from "@/lib/format";
import { getFornecedorStore } from "@/lib/fornecedores/store";
import { getPrecos } from "@/lib/precos/store";
import { getPropostaStore } from "@/lib/propostas/store";
import { rotuloDoServico, statusPropostaLabel } from "@/lib/propostas/types";
import { getTaskStore } from "@/lib/tasks/store";
import { prioridadeLabel, statusLabel, trabalhoEntregue, type Task } from "@/lib/tasks/types";
import { statusAberto } from "@/lib/tasks/verificacao";
import { getTrackerStore } from "@/lib/tracker/store";
import { duracaoMin, formatarDuracao } from "@/lib/tracker/types";
import { equipeComDesativados, nomesDaEquipe } from "@/lib/users/diretorio";
import { getService } from "@/services/registry";

/**
 * As consultas que o assistente pode fazer. Todas só LEEM, e cada uma aplica a
 * mesma regra de acesso da tela correspondente: o que a pessoa não vê na
 * plataforma, o assistente também não vê por ela.
 *
 * - Tarefas, negociações, clientes, propostas, fornecedores e preços são abertos
 *   a quem está autenticado, como as telas.
 * - Expediente: as próprias metas e horas, sempre; as de outra pessoa, só com
 *   `tracker.ver_equipe` (a régua de `GET /api/expediente`).
 * - O Financeiro fica de fora: não há ferramenta para ele.
 *
 * O resultado é enxuto de propósito — só o que responde à pergunta, com um teto
 * de linhas: cada linha devolvida é texto que o modelo lê, e paga-se por ele.
 */

export interface Quem {
  email: string;
  nome: string;
  admin: boolean;
  podeVerEquipe: boolean;
}

/** Recusa que o modelo deve ler e explicar à pessoa (permissão, filtro que não bate). */
export class ErroDeConsulta extends Error {}

export interface Ferramenta {
  definicao: Anthropic.Beta.Messages.BetaTool;
  /** O que a tela mostra enquanto a consulta corre. */
  rotulo: string;
  esquema: z.ZodTypeAny;
  executar(entrada: never, quem: Quem, agora: Date): Promise<unknown>;
}

// ------------------------------------------------------------------ comuns

const LIMITE_PADRAO = 25;
const LIMITE_MAXIMO = 50;
const limite = z.number().int().min(1).max(LIMITE_MAXIMO).optional();
const texto = z.string().trim().max(200).optional();

const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const contem = (alvo: string | undefined, busca: string) => semAcento(alvo ?? "").includes(semAcento(busca));

const DIA_CURTO = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
function rotuloDia(dia: string): string {
  const [a, m, d] = dia.split("-").map(Number);
  return `${DIA_CURTO[new Date(Date.UTC(a, m - 1, d)).getUTCDay()]} ${fmtDiaMes(dia)}`;
}
function dataBr(dia: string, anoDeHoje: string): string {
  if (!dia) return "";
  return dia.slice(0, 4) === anoDeHoje ? fmtDiaMes(dia) : `${fmtDiaMes(dia)}/${dia.slice(0, 4)}`;
}
/** "2026-12-14 18:30" em São Paulo — para comparar com data + hora de prazo. */
function agoraEmSaoPaulo(agora: Date): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(agora);
}

interface Pessoa {
  email: string;
  nome: string;
}
/**
 * Quem está na equipe hoje: é entre essas pessoas que o nome pedido é
 * procurado ("o que está com a Ana"). Quem saiu não entra na busca — "Paulo"
 * ficaria ambíguo com um ex-colega —, mas aparece pelo nome nas respostas (ver
 * `nomesDaEquipe`).
 */
async function pessoas(): Promise<Pessoa[]> {
  const { usuarios } = await equipeComDesativados();
  return usuarios.map((u) => ({ email: u.email, nome: u.name }));
}
const mesmoEmail = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Quem a pergunta quer dizer: "eu", "todos" ou alguém pelo nome. O nome que não
 * bate, ou que bate com mais de uma pessoa, volta como recusa com a lista —
 * adivinhar aqui responderia sobre a pessoa errada com toda a segurança.
 */
function resolverPessoa(pedido: string | undefined, quem: Quem, equipe: Pessoa[], padrao: "eu" | "todos"): Pessoa | "todos" {
  const p = semAcento(pedido ?? "") || padrao;
  if (["eu", "mim", "meu", "minha", "meus", "minhas"].includes(p)) return { email: quem.email, nome: quem.nome };
  if (["todos", "todas", "equipe", "toda a equipe", "time"].includes(p)) return "todos";
  const achadas = equipe.filter((u) => contem(u.nome, p) || contem(u.email, p));
  if (achadas.length === 1) return achadas[0];
  const nomes = (achadas.length ? achadas : equipe).map((u) => u.nome).join(", ");
  throw new ErroDeConsulta(
    achadas.length
      ? `Mais de uma pessoa corresponde a "${pedido}": ${nomes}. Pergunte qual delas.`
      : `Não há ninguém chamado "${pedido}" na equipe. Pessoas cadastradas: ${nomes}.`,
  );
}

function recorte<T>(itens: T[], pedido: number | undefined): { total: number; exibindo: number; itens: T[] } {
  const n = pedido ?? LIMITE_PADRAO;
  return { total: itens.length, exibindo: Math.min(n, itens.length), itens: itens.slice(0, n) };
}

// ------------------------------------------------------------------ tarefas

const prazoOperacional = (t: Task) => t.prazoOperacional || t.prazo || "";

function vencido(data: string, hora: string, status: Task["status"], agoraSp: string): boolean {
  if (trabalhoEntregue(status) || !data) return false;
  return hora ? `${data} ${hora}` < agoraSp : data < agoraSp.slice(0, 10);
}
const atrasada = (t: Task, agoraSp: string) =>
  vencido(t.prazoComercial, t.horaComercial, t.status, agoraSp) || vencido(prazoOperacional(t), t.horaOperacional, t.status, agoraSp);

const entradaTarefas = z.object({
  situacao: z.enum(["abertas", "atrasadas", "concluidas", "todas"]).optional(),
  responsavel: texto,
  busca: texto,
  limite,
});

const tarefas: Ferramenta = {
  rotulo: "Consultando as tarefas…",
  esquema: entradaTarefas,
  definicao: {
    name: "consultar_tarefas",
    description:
      "Lista as tarefas de Operações (as demandas da equipe), com responsável, status, prioridade e prazos. Use para perguntas como \"quais tarefas estão atrasadas\", \"o que está com a Ana\", \"minhas tarefas\", \"tarefas do cliente X\". Não inclui as tarefas do CRM.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        situacao: {
          type: "string",
          enum: ["abertas", "atrasadas", "concluidas", "todas"],
          description: "abertas (padrão): ainda com trabalho a fazer. atrasadas: com prazo vencido e não entregues. concluidas: entregues ou verificadas.",
        },
        responsavel: { type: "string", description: "\"eu\" para quem pergunta, o nome de uma pessoa, ou \"todos\" (padrão)." },
        busca: { type: "string", description: "Trecho do título, do cliente ou da categoria." },
        limite: { type: "integer", description: `Quantas linhas devolver (padrão ${LIMITE_PADRAO}, máximo ${LIMITE_MAXIMO}).` },
      },
    },
  },
  async executar(e: z.infer<typeof entradaTarefas>, quem, agora) {
    const [todas, equipe] = await Promise.all([getTaskStore().list(), pessoas()]);
    const alvo = resolverPessoa(e.responsavel, quem, equipe, "todos");
    const agoraSp = agoraEmSaoPaulo(agora);
    const ano = agoraSp.slice(0, 4);
    // E-mail → nome, com quem saiu da equipe como "Nome (Desativado)".
    const nome = await nomesDaEquipe();
    const situacao = e.situacao ?? "abertas";

    const filtradas = todas
      .filter((t) => alvo === "todos" || mesmoEmail(t.responsavel, alvo.email))
      .filter((t) =>
        situacao === "todas" ? true
        : situacao === "abertas" ? statusAberto(t.status)
        : situacao === "concluidas" ? trabalhoEntregue(t.status)
        : atrasada(t, agoraSp),
      )
      .filter((t) => !e.busca || contem(t.titulo, e.busca) || contem(t.cliente, e.busca) || contem(t.categoria, e.busca))
      // Atrasadas primeiro; depois, o prazo mais próximo (sem prazo por último).
      .sort((a, b) => {
        const d = Number(atrasada(b, agoraSp)) - Number(atrasada(a, agoraSp));
        if (d) return d;
        const [pa, pb] = [prazoOperacional(a) || a.prazoComercial || "9999", prazoOperacional(b) || b.prazoComercial || "9999"];
        return pa < pb ? -1 : pa > pb ? 1 : 0;
      });

    const r = recorte(filtradas, e.limite);
    return {
      filtro: { situacao, responsavel: alvo === "todos" ? "todos" : alvo.nome },
      total: r.total,
      exibindo: r.exibindo,
      tarefas: r.itens.map((t) => ({
        titulo: t.titulo,
        cliente: t.cliente || undefined,
        responsavel: nome(t.responsavel) ?? (t.responsavel || "sem responsável"),
        status: statusLabel(t.status),
        prioridade: prioridadeLabel(t.prioridade),
        prazo_operacional: dataBr(prazoOperacional(t), ano) || undefined,
        prazo_comercial: dataBr(t.prazoComercial, ano) || undefined,
        atrasada: atrasada(t, agoraSp) || undefined,
        link: `/tarefas/${t.id}`,
      })),
    };
  },
};

// --------------------------------------------------------------- expediente

const ymd = z.string().refine(ehYmdReal, "Use o formato aaaa-mm-dd").optional();
const entradaExpediente = z.object({ pessoa: texto, desde: ymd, ate: ymd });
const MAX_DIAS = 31;

const expediente: Ferramenta = {
  rotulo: "Consultando o expediente…",
  esquema: entradaExpediente,
  definicao: {
    name: "consultar_expediente",
    description:
      "Metas do dia e horas apontadas no Expediente, por pessoa, num período: o resultado de cada meta (Completo, Parcial, Não realizado, Pendente), as horas por dia, por tarefa e por cliente, e se o expediente de cada dia foi encerrado. Use para \"quanto apontei esta semana\", \"o que a equipe fez ontem\", \"quais metas ficaram pendentes\". As metas e horas de outras pessoas só aparecem para quem acompanha a equipe.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        pessoa: { type: "string", description: "\"eu\" (padrão), o nome de uma pessoa, ou \"todos\" para a equipe inteira." },
        desde: { type: "string", description: "Primeiro dia, aaaa-mm-dd. Padrão: a segunda-feira da semana corrente." },
        ate: { type: "string", description: `Último dia (inclusive), aaaa-mm-dd. Padrão: o domingo da mesma semana. No máximo ${MAX_DIAS} dias.` },
      },
    },
  },
  async executar(e: z.infer<typeof entradaExpediente>, quem, agora) {
    const equipe = await pessoas();
    const alvo = resolverPessoa(e.pessoa, quem, equipe, "eu");
    if ((alvo === "todos" || !mesmoEmail(alvo.email, quem.email)) && !quem.podeVerEquipe) {
      throw new ErroDeConsulta(
        "Sem permissão: esta pessoa só pode ver as próprias metas e horas. Ver as de outras pessoas depende da permissão de acompanhar a equipe, que um administrador concede em Cargos e permissões.",
      );
    }

    const hoje = diaEmSaoPaulo(agora.toISOString());
    const desde = e.desde ?? segundaDe(e.ate ?? hoje);
    const ate = e.ate ?? somarDias(desde, 6);
    if (ate < desde) throw new ErroDeConsulta("O último dia do período vem antes do primeiro.");
    if (somarDias(desde, MAX_DIAS - 1) < ate) throw new ErroDeConsulta(`O período passa de ${MAX_DIAS} dias. Consulte um intervalo menor.`);

    const usuarioEmail = alvo === "todos" ? undefined : alvo.email;
    const fimExclusivo = somarDias(ate, 1);
    const [metas, dias, lancamentos, listaTarefas] = await Promise.all([
      getExpedienteStore().listMetas({ usuarioEmail, desde, ate: fimExclusivo, emAndamento: true }),
      getExpedienteStore().listDias({ usuarioEmail, desde, ate: fimExclusivo }),
      getTrackerStore().list({ usuarioEmail, desde: limitesDoDia(desde).desde, ate: limitesDoDia(ate).ate }),
      getTaskStore().list(),
    ]);
    const tituloDaTarefa = new Map(listaTarefas.map((t) => [t.id, t.titulo]));
    const ano = hoje.slice(0, 4);

    // O dia de cada lançamento é o do INÍCIO, em São Paulo. Um turno que vira a
    // meia-noite fica inteiro no dia em que começou — a tela o reparte, mas para
    // somar horas de um período a diferença não muda o total.
    const noPeriodo = lancamentos.filter((l) => {
      const d = diaEmSaoPaulo(l.inicio);
      return d >= desde && d <= ate;
    });

    const emails = [...new Set([...metas.map((m) => m.usuarioEmail), ...noPeriodo.map((l) => l.usuarioEmail), ...dias.map((d) => d.usuarioEmail)])];
    // E-mail → nome, com quem saiu da equipe como "Nome (Desativado)".
    const nome = await nomesDaEquipe();

    const porPessoa = emails
      .map((email) => {
        const meus = noPeriodo.filter((l) => mesmoEmail(l.usuarioEmail, email));
        const minutosDe = (filtro: (l: (typeof meus)[number]) => boolean) => meus.filter(filtro).reduce((s, l) => s + duracaoMin(l, agora), 0);
        const somar = (chave: (l: (typeof meus)[number]) => string) => {
          const mapa = new Map<string, number>();
          for (const l of meus) mapa.set(chave(l), (mapa.get(chave(l)) ?? 0) + duracaoMin(l, agora));
          return [...mapa.entries()].filter(([, min]) => min > 0).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, min]) => ({ nome: k, horas: formatarDuracao(min) }));
        };
        const diasComDado = [...new Set([...meus.map((l) => diaEmSaoPaulo(l.inicio)), ...dias.filter((d) => mesmoEmail(d.usuarioEmail, email)).map((d) => d.dia)])].sort();
        const total = minutosDe(() => true);
        return {
          pessoa: nome(email) ?? email,
          total_de_horas: formatarDuracao(total),
          minutos: total,
          metas: metas
            .filter((m) => mesmoEmail(m.usuarioEmail, email))
            .map((m) => ({
              descricao: m.descricao,
              quando: fimDaMeta(m) > m.dia ? `${dataBr(m.dia, ano)} a ${dataBr(fimDaMeta(m), ano)}` : dataBr(m.dia, ano),
              resultado: statusMetaLabel(m.status),
              tarefa: (m.tarefaId && tituloDaTarefa.get(m.tarefaId)) || undefined,
              horas_apontadas: formatarDuracao(minutosDe((l) => l.metaId === m.id)),
              observacao: m.observacao || undefined,
            })),
          dias: diasComDado.map((dia) => ({
            dia: rotuloDia(dia),
            horas: formatarDuracao(minutosDe((l) => diaEmSaoPaulo(l.inicio) === dia)),
            expediente_encerrado: estaEncerrado(dias.find((d) => d.dia === dia && mesmoEmail(d.usuarioEmail, email))),
          })),
          horas_fora_de_metas: formatarDuracao(minutosDe((l) => !l.metaId)),
          horas_por_tarefa: somar((l) => (l.tarefaId && tituloDaTarefa.get(l.tarefaId)) || "Sem tarefa"),
          horas_por_cliente: somar((l) => l.cliente || "Sem cliente"),
        };
      })
      .sort((a, b) => a.pessoa.localeCompare(b.pessoa, "pt-BR"))
      .map(({ minutos: _minutos, ...resto }) => {
        void _minutos;
        return resto;
      });

    return {
      periodo: `${dataBr(desde, ano)} a ${dataBr(ate, ano)}`,
      hoje: dataBr(hoje, ano),
      de_quem: alvo === "todos" ? "toda a equipe" : alvo.nome,
      pessoas: porPessoa,
      observacao: porPessoa.length === 0 ? "Nenhuma meta nem hora registrada no período." : undefined,
    };
  },
};

// -------------------------------------------------------------- negociações

const entradaNegociacoes = z.object({
  situacao: z.enum(["abertas", "pausadas", "ganhas", "perdidas", "todas"]).optional(),
  responsavel: texto,
  busca: texto,
  limite,
});
const SITUACAO_DO_FILTRO = { abertas: "aberta", pausadas: "pausada", ganhas: "ganha", perdidas: "perdida" } as const;

const negociacoes: Ferramenta = {
  rotulo: "Consultando as negociações…",
  esquema: entradaNegociacoes,
  definicao: {
    name: "consultar_negociacoes",
    description:
      "Negociações do CRM: cliente, etapa do funil, valor, responsável, previsão de fechamento e situação (aberta, pausada, ganha, perdida). Devolve também a soma dos valores do filtro. Use para \"quanto temos em negociação\", \"negociações do cliente X\", \"o que foi ganho\".",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        situacao: { type: "string", enum: ["abertas", "pausadas", "ganhas", "perdidas", "todas"], description: "Padrão: abertas." },
        responsavel: { type: "string", description: "\"eu\", o nome de uma pessoa, ou \"todos\" (padrão)." },
        busca: { type: "string", description: "Trecho do nome da negociação ou do cliente." },
        limite: { type: "integer", description: `Quantas linhas devolver (padrão ${LIMITE_PADRAO}, máximo ${LIMITE_MAXIMO}).` },
      },
    },
  },
  async executar(e: z.infer<typeof entradaNegociacoes>, quem, agora) {
    const [todas, funis, equipe] = await Promise.all([getNegociacaoStore().list(), getFunilStore().list(), pessoas()]);
    const alvo = resolverPessoa(e.responsavel, quem, equipe, "todos");
    const etapa = new Map(funis.flatMap((f) => f.etapas.map((x) => [x.id, x.nome] as const)));
    const ano = diaEmSaoPaulo(agora.toISOString()).slice(0, 4);
    const situacao = e.situacao ?? "abertas";

    const filtradas = todas
      .filter((n) => situacao === "todas" || n.situacao === SITUACAO_DO_FILTRO[situacao])
      .filter((n) => alvo === "todos" || mesmoEmail(n.responsavel, alvo.email))
      .filter((n) => !e.busca || contem(n.nome, e.busca) || contem(n.empresaNome, e.busca))
      .sort((a, b) => valorDaNegociacao(b) - valorDaNegociacao(a));

    const r = recorte(filtradas, e.limite);
    return {
      filtro: { situacao, responsavel: alvo === "todos" ? "todos" : alvo.nome },
      total: r.total,
      exibindo: r.exibindo,
      soma_dos_valores: formatBRL(filtradas.reduce((s, n) => s + valorDaNegociacao(n), 0)),
      negociacoes: r.itens.map((n) => ({
        nome: n.nome,
        cliente: n.empresaNome || undefined,
        etapa: etapa.get(n.etapaId) ?? undefined,
        situacao: SITUACAO_LABEL[n.situacao],
        valor: formatBRL(valorDaNegociacao(n)),
        responsavel: n.responsavelNome || undefined,
        previsao_de_fechamento: dataBr(n.previsao, ano) || undefined,
        link: `/crm/negociacoes/${n.id}`,
      })),
    };
  },
};

// ------------------------------------------------------------------ clientes

const entradaClientes = z.object({ busca: z.string().trim().min(1).max(200), limite });

const clientes: Ferramenta = {
  rotulo: "Consultando os clientes…",
  esquema: entradaClientes,
  definicao: {
    name: "consultar_clientes",
    description:
      "Procura clientes no cadastro do CRM pelo nome, pelo contato ou pela cidade, e devolve o contato, o telefone, o e-mail, a cidade e o segmento. Use para \"qual o telefone do cliente X\", \"temos cadastro da empresa Y\".",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        busca: { type: "string", description: "Trecho do nome do cliente, do nome do contato ou da cidade." },
        limite: { type: "integer", description: `Quantas linhas devolver (padrão ${LIMITE_PADRAO}, máximo ${LIMITE_MAXIMO}).` },
      },
      required: ["busca"],
    },
  },
  async executar(e: z.infer<typeof entradaClientes>) {
    const todos = await getClienteStore().list();
    const achados = todos.filter((c) => contem(c.nome, e.busca) || contem(c.contatoNome, e.busca) || contem(c.cidade, e.busca));
    const r = recorte(achados, e.limite);
    return {
      total: r.total,
      exibindo: r.exibindo,
      clientes: r.itens.map((c) => ({
        nome: c.nome,
        contato: c.contatoNome || undefined,
        telefone: c.telefone || undefined,
        email: c.email || undefined,
        cidade: cidadeUf(c) || undefined,
        segmento: c.segmento || undefined,
        link: `/crm/clientes/${c.id}`,
      })),
    };
  },
};

// ----------------------------------------------------------------- propostas

const entradaPropostas = z.object({ busca: texto, limite });

const propostas: Ferramenta = {
  rotulo: "Consultando as propostas…",
  esquema: entradaPropostas,
  definicao: {
    name: "consultar_propostas",
    description:
      "Histórico de propostas comerciais: serviço, cliente, referência, situação (Rascunho, Precificada, Gerada), quem criou e quando. Da mais recente para a mais antiga. Não traz preço, custo nem margem. Use para \"já fizemos proposta para o cliente X\", \"últimas propostas de energia solar\".",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        busca: { type: "string", description: "Trecho do cliente, da referência ou do nome do serviço." },
        limite: { type: "integer", description: `Quantas linhas devolver (padrão ${LIMITE_PADRAO}, máximo ${LIMITE_MAXIMO}).` },
      },
    },
  },
  async executar(e: z.infer<typeof entradaPropostas>, _quem, agora) {
    const todas = await getPropostaStore().list();
    // E-mail → nome, com quem saiu da equipe como "Nome (Desativado)".
    const nome = await nomesDaEquipe();
    const ano = diaEmSaoPaulo(agora.toISOString()).slice(0, 4);
    const servico = (p: { serviceKey: string; dados?: Record<string, unknown> }) => rotuloDoServico(p.serviceKey, p.dados, getService(p.serviceKey)?.label);
    const achadas = todas
      .filter((p) => !e.busca || contem(p.cliente, e.busca) || contem(p.referencia, e.busca) || contem(servico(p), e.busca))
      .sort((a, b) => (a.criadoEm < b.criadoEm ? 1 : a.criadoEm > b.criadoEm ? -1 : 0));
    const r = recorte(achadas, e.limite);
    return {
      total: r.total,
      exibindo: r.exibindo,
      onde_ver: "/propostas",
      propostas: r.itens.map((p) => ({
        servico: servico(p),
        cliente: p.cliente || undefined,
        referencia: p.referencia || undefined,
        situacao: statusPropostaLabel(p.status),
        criada_por: nome(p.criadoPor ?? "") ?? undefined,
        criada_em: dataBr(diaEmSaoPaulo(p.criadoEm), ano),
      })),
    };
  },
};

// -------------------------------------------------------------- fornecedores

const entradaFornecedores = z.object({ busca: texto, limite });

const fornecedores: Ferramenta = {
  rotulo: "Consultando os fornecedores…",
  esquema: entradaFornecedores,
  definicao: {
    name: "consultar_fornecedores",
    description:
      "Cadastro de fornecedores de materiais e equipamentos: o que cada um fornece (categorias), cidade, contatos com telefone e e-mail, condições comerciais e como pedir cotação. Use para \"quem fornece cabos\", \"contato do fornecedor X\", \"como cotar com o fornecedor Y\".",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        busca: { type: "string", description: "Trecho do nome do fornecedor, de uma categoria ou material, da cidade ou do nome de um contato. Sem busca, lista todos." },
        limite: { type: "integer", description: `Quantas linhas devolver (padrão ${LIMITE_PADRAO}, máximo ${LIMITE_MAXIMO}).` },
      },
    },
  },
  async executar(e: z.infer<typeof entradaFornecedores>) {
    const todos = await getFornecedorStore().list();
    const b = e.busca;
    const achados = todos.filter(
      (f) =>
        !b ||
        contem(f.nome, b) || contem(f.razaoSocial, b) || contem(f.cidade, b) ||
        f.categorias.some((c) => contem(c, b)) || f.contatos.some((c) => contem(c.nome, b)) ||
        contem(f.observacoes, b) || contem(f.cotacao, b),
    );
    const r = recorte(achados, e.limite);
    return {
      total: r.total,
      exibindo: r.exibindo,
      onde_ver: "/fornecedores",
      fornecedores: r.itens.map((f) => ({
        nome: f.nome,
        fornece: f.categorias,
        cidade: [f.cidade, f.uf].filter(Boolean).join("/") || undefined,
        site: f.site || undefined,
        contatos: f.contatos.map((c) => ({ nome: c.nome || undefined, funcao: c.funcao || undefined, telefone: c.telefone || undefined, email: c.email || undefined })),
        condicoes: f.condicoes || undefined,
        como_cotar: f.cotacao || undefined,
        observacoes: f.observacoes || undefined,
      })),
    };
  },
};

// -------------------------------------------------------------------- preços

const entradaPrecos = z.object({ busca: z.string().trim().min(1).max(200), limite });

const precos: Ferramenta = {
  rotulo: "Consultando os preços de materiais…",
  esquema: entradaPrecos,
  definicao: {
    name: "consultar_precos_de_materiais",
    description:
      "Preço unitário de custo dos materiais do catálogo usado nas propostas (cabos, disjuntores, eletrodutos e outros), com a unidade e a data da última revisão. Use para \"quanto custa o cabo de 10 mm²\", \"preço do disjuntor tripolar\".",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        busca: { type: "string", description: "Trecho da descrição ou da categoria do material." },
        limite: { type: "integer", description: `Quantas linhas devolver (padrão ${LIMITE_PADRAO}, máximo ${LIMITE_MAXIMO}).` },
      },
      required: ["busca"],
    },
  },
  async executar(e: z.infer<typeof entradaPrecos>, _quem, agora) {
    const { itens } = await getPrecos();
    const ano = diaEmSaoPaulo(agora.toISOString()).slice(0, 4);
    const achados = itens.filter((m) => contem(m.descricao, e.busca) || contem(m.categoria, e.busca));
    const r = recorte(achados, e.limite);
    return {
      total: r.total,
      exibindo: r.exibindo,
      onde_ver: "/precos",
      materiais: r.itens.map((m) => ({
        descricao: m.descricao,
        categoria: m.categoria,
        unidade: m.unidade,
        preco: formatBRL(m.preco),
        revisado_em: dataBr(diaEmSaoPaulo(m.atualizadoEm), ano) || undefined,
      })),
    };
  },
};

/** A ordem é fixa: a lista de ferramentas entra no prefixo que a API guarda em cache. */
export const FERRAMENTAS: Ferramenta[] = [tarefas, expediente, negociacoes, clientes, propostas, fornecedores, precos];

/** O modelo às vezes troca a caixa do nome: aceita-se o que bate sem ambiguidade. */
export function acharFerramenta(nome: string): Ferramenta | undefined {
  return FERRAMENTAS.find((f) => f.definicao.name === nome) ?? FERRAMENTAS.find((f) => f.definicao.name.toLowerCase() === nome.toLowerCase());
}
