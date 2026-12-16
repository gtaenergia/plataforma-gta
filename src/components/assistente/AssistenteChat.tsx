"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, CheckCircle2, History, ListPlus, MessageCircle, RotateCcw, SendHorizontal, Square, Trash2, Truck, UserPlus, X, type LucideIcon } from "lucide-react";
import { LINK_DO_CARTAO, MAX_MENSAGENS_GUARDADAS, type MensagemGuardada, type ResumoDaConversa } from "@/lib/assistente/conversas";
import type { CartaoDaAcao } from "@/lib/assistente/ferramentas";
import { segmentar, type Trecho } from "@/lib/assistente/formato";

/**
 * O painel de conversa do assistente. A conversa da aba fica no
 * `sessionStorage` (sobrevive a um recarregamento) e, depois de cada resposta,
 * é guardada na conta de quem a teve (`/api/assistente/conversas`): o botão
 * Conversas lista as anteriores, para reabrir, continuar ou excluir. Só a
 * própria pessoa as vê.
 *
 * A resposta chega aos pedaços — um evento JSON por linha — e é escrita
 * conforme chega. O texto do assistente nunca entra como HTML: passa por
 * `segmentar`, que só reconhece parágrafo, lista, negrito e link interno.
 *
 * A tarefa, o contato ou o fornecedor que o assistente prepara chega como um
 * cartão. Ele não grava nada: quem cria é o botão do cartão (Criar tarefa,
 * Cadastrar contato, Cadastrar fornecedor), pelo mesmo `POST` do formulário
 * (`/api/tarefas`, `/api/crm/contatos`, `/api/fornecedores`), com a sessão de
 * quem clica.
 */

type EstadoDoCartao = "pendente" | "criando" | "criada" | "cancelada";
type CartaoNaTela = CartaoDaAcao & {
  estado: EstadoDoCartao;
  /** Onde ver o que foi criado: a tarefa, o cliente do contato ou a lista de contatos. */
  link?: string;
  erro?: string;
};

/** O que muda de um tipo de cartão para o outro. */
const ACOES: Record<CartaoDaAcao["tipo"], {
  rotulo: string;
  Icone: LucideIcon;
  botao: string;
  fazendo: string;
  feito: string;
  abrir: string;
  endereco: string;
  /** O que a pessoa fez, para o assistente ler na pergunta seguinte. */
  nota: Record<EstadoDoCartao, string>;
  /** Onde ver o que acabou de ser criado, pela resposta do POST. */
  linkDe: (resposta: Record<string, unknown>, cartao: CartaoDaAcao) => string | null;
}> = {
  tarefa: {
    rotulo: "Nova tarefa",
    Icone: ListPlus,
    botao: "Criar tarefa",
    fazendo: "Criando…",
    feito: "Tarefa criada.",
    abrir: "Abrir a tarefa",
    endereco: "/api/tarefas",
    nota: { criada: "Tarefa criada pela pessoa", cancelada: "Tarefa cancelada pela pessoa", pendente: "Tarefa preparada, ainda não confirmada pela pessoa", criando: "Tarefa preparada, ainda não confirmada pela pessoa" },
    linkDe: (r) => {
      const id = (r.task as { id?: string } | undefined)?.id;
      return id ? `/tarefas/${id}` : null;
    },
  },
  contato: {
    rotulo: "Novo contato",
    Icone: UserPlus,
    botao: "Cadastrar contato",
    fazendo: "Cadastrando…",
    feito: "Contato cadastrado.",
    abrir: "Ver os contatos",
    endereco: "/api/crm/contatos",
    nota: { criada: "Contato cadastrado pela pessoa", cancelada: "Contato cancelado pela pessoa", pendente: "Contato preparado, ainda não confirmado pela pessoa", criando: "Contato preparado, ainda não confirmado pela pessoa" },
    // Com cliente, a página dele (que lista os contatos); sem, a lista de contatos.
    linkDe: (r, c) => {
      if (!(r.contato as { id?: string } | undefined)?.id) return null;
      const empresaId = c.tipo === "contato" ? c.dados.empresaId : "";
      return empresaId ? `/crm/clientes/${empresaId}` : "/crm/contatos";
    },
  },
  fornecedor: {
    rotulo: "Novo fornecedor",
    Icone: Truck,
    botao: "Cadastrar fornecedor",
    fazendo: "Cadastrando…",
    feito: "Fornecedor cadastrado.",
    abrir: "Ver os fornecedores",
    endereco: "/api/fornecedores",
    nota: { criada: "Fornecedor cadastrado pela pessoa", cancelada: "Fornecedor cancelado pela pessoa", pendente: "Fornecedor preparado, ainda não confirmado pela pessoa", criando: "Fornecedor preparado, ainda não confirmado pela pessoa" },
    linkDe: (r) => ((r.fornecedor as { id?: string } | undefined)?.id ? "/fornecedores" : null),
  },
};

interface Mensagem {
  papel: "usuario" | "assistente";
  texto: string;
  cartoes?: CartaoNaTela[];
}

type EventoDoServidor =
  | { tipo: "texto"; texto: string }
  | { tipo: "consulta"; rotulo: string }
  | { tipo: "cartao"; cartao: CartaoDaAcao }
  | { tipo: "descartar"; caracteres: number }
  | { tipo: "erro"; mensagem: string }
  | { tipo: "fim" };

const SUGESTOES = [
  "Quais tarefas estão atrasadas?",
  "Quanto apontei de horas este mês?",
  "Quais orçamentos aguardam aprovação?",
  "Como lanço horas em um dia anterior?",
];

/**
 * O que vai ao servidor: só texto. O que a pessoa fez em cada cartão entra como
 * uma linha entre colchetes, para o assistente saber, na pergunta seguinte, se
 * a tarefa foi criada ou cancelada.
 */
function paraEnvio(mensagens: Mensagem[]): { papel: Mensagem["papel"]; texto: string }[] {
  return mensagens.map((m) => {
    const notas = (m.cartoes ?? []).map((c) => {
      const acao = ACOES[c.tipo] ?? ACOES.tarefa;
      return `[${acao.nota[c.estado]}: "${c.titulo}"${c.estado === "criada" && c.link ? ` — ${c.link}` : ""}]`;
    });
    return { papel: m.papel, texto: [m.texto, ...notas].filter(Boolean).join("\n\n") };
  });
}

const PREFIXO = "gta-assistente";
const telaLarga = () => typeof window !== "undefined" && window.matchMedia("(min-width: 640px)").matches;
/** O campo de texto cresce com o que se escreve até esta altura (seis linhas); daí em diante, rola. */
const ALTURA_MAXIMA_DO_CAMPO = 136;

/** O que vai para a conta: o texto e os cartões, sem o erro de um clique que falhou. */
function paraGuardar(mensagens: Mensagem[]): MensagemGuardada[] {
  return mensagens
    .filter((m) => m.texto.trim() || m.cartoes?.length)
    .slice(-MAX_MENSAGENS_GUARDADAS)
    .map((m) => ({
      papel: m.papel,
      texto: m.texto,
      ...(m.cartoes?.length
        ? { cartoes: m.cartoes.map(({ erro: _erro, ...c }) => ({ ...c, estado: c.estado === "criando" ? ("pendente" as const) : c.estado, dados: c.dados as unknown as Record<string, unknown> })) }
        : {}),
    }));
}

/** A conversa que volta da conta (ou do armazenamento da aba) pronta para a tela. */
function paraATela(mensagens: (Mensagem | MensagemGuardada)[]): Mensagem[] {
  return mensagens
    .filter((m) => m && typeof m.texto === "string" && (m.texto || m.cartoes?.length))
    .map((m) => ({
      papel: m.papel,
      texto: m.texto,
      ...(m.cartoes?.length
        ? {
            cartoes: m.cartoes.map((c) => ({
              ...(c as CartaoNaTela),
              // Um "Criando…" interrompido volta a esperar o clique: a tela não sabe se chegou ao servidor.
              estado: c.estado === "criando" ? ("pendente" as const) : c.estado,
              link: c.link && LINK_DO_CARTAO.test(c.link) ? c.link : undefined,
            })),
          }
        : {}),
    }));
}

/** "Hoje, 14:30", "Ontem, 09:05", "12/12, 17:40" — e o ano, quando não é o corrente. */
function quando(iso: string): string {
  const d = new Date(iso);
  const hoje = new Date();
  const hora = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  const ontem = new Date(hoje);
  ontem.setDate(hoje.getDate() - 1);
  if (d.toDateString() === hoje.toDateString()) return `Hoje, ${hora}`;
  if (d.toDateString() === ontem.toDateString()) return `Ontem, ${hora}`;
  const data = d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", ...(d.getFullYear() === hoje.getFullYear() ? {} : { year: "numeric" }) });
  return `${data}, ${hora}`;
}

export function AssistenteChat({ chave, primeiroNome }: { chave: string; primeiroNome: string }) {
  // A Proposta com IA é uma conversa em tela cheia: lá o botão flutuante seria um segundo chat sobre a caixa de texto.
  const oculto = usePathname()?.startsWith("/nova/proposta-ia") ?? false;
  const [aberto, setAberto] = useState(false);
  const [mensagens, setMensagens] = useState<Mensagem[]>([]);
  const [rascunho, setRascunho] = useState("");
  const [respondendo, setRespondendo] = useState(false);
  /** O que está acontecendo enquanto o texto não chega: "Pensando…", "Consultando as tarefas…". */
  const [situacao, setSituacao] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [restaurado, setRestaurado] = useState(false);
  /** A conversa guardada na conta a que esta corresponde; nasce na primeira pergunta. */
  const [conversaId, setConversaId] = useState<string | null>(null);
  const [vista, setVista] = useState<"conversa" | "conversas">("conversa");
  const [lista, setLista] = useState<ResumoDaConversa[] | null>(null);
  const [erroLista, setErroLista] = useState<string | null>(null);
  const [abrindo, setAbrindo] = useState<string | null>(null);

  const cancelar = useRef<AbortController | null>(null);
  const fim = useRef<HTMLDivElement>(null);
  const campo = useRef<HTMLTextAreaElement>(null);
  /** O último conteúdo guardado ("id:json"), para não mandar de novo o que não mudou. */
  const guardado = useRef("");
  const armazenamento = `${PREFIXO}:${chave}`;

  // A conversa da aba volta depois de um recarregamento. Em efeito, e não no
  // estado inicial: o servidor desenha o painel vazio, e o primeiro desenho do
  // navegador tem de ser igual.
  useEffect(() => {
    try {
      const salvo = JSON.parse(sessionStorage.getItem(armazenamento) ?? "null") as { aberto?: boolean; mensagens?: Mensagem[]; conversaId?: string } | null;
      if (Array.isArray(salvo?.mensagens)) {
        const restauradas = paraATela(salvo.mensagens);
        setMensagens(restauradas);
        // A conversa da aba de antes desta versão ganha um id e passa a ser guardada também.
        if (restauradas.length) setConversaId(typeof salvo.conversaId === "string" && salvo.conversaId ? salvo.conversaId : crypto.randomUUID());
      }
      if (salvo?.aberto) setAberto(true);
    } catch {
      // Armazenamento indisponível ou corrompido: começa do zero.
    }
    setRestaurado(true);
  }, [armazenamento]);

  useEffect(() => {
    if (!restaurado || respondendo) return;
    try {
      sessionStorage.setItem(armazenamento, JSON.stringify({ aberto, mensagens, conversaId }));
    } catch {
      // Sem espaço ou sem permissão: a conversa só não sobrevive ao recarregamento.
    }
  }, [armazenamento, restaurado, respondendo, aberto, mensagens, conversaId]);

  /** Guarda a conversa na conta. Falhar aqui não atrapalha a conversa: ela só não aparece na lista. */
  const guardar = useCallback(async (id: string, atuais: Mensagem[]) => {
    const mensagensGuardadas = paraGuardar(atuais);
    if (mensagensGuardadas.length === 0) return;
    const corpo = JSON.stringify({ mensagens: mensagensGuardadas });
    if (guardado.current === `${id}:${corpo}`) return;
    try {
      const res = await fetch(`/api/assistente/conversas/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: corpo });
      if (res.ok) guardado.current = `${id}:${corpo}`;
    } catch {
      // Sem rede: a próxima resposta tenta de novo, com a conversa inteira.
    }
  }, []);

  // Depois de cada resposta (e de cada cartão confirmado ou cancelado), a conversa vai para a conta.
  useEffect(() => {
    if (!restaurado || respondendo || !conversaId || mensagens.length === 0) return;
    const espera = setTimeout(() => guardar(conversaId, mensagens), 400);
    return () => clearTimeout(espera);
  }, [restaurado, respondendo, conversaId, mensagens, guardar]);

  // O campo tem a altura do botão de enviar e cresce com o texto, até seis linhas.
  useLayoutEffect(() => {
    const el = campo.current;
    if (!el) return;
    el.style.height = "auto";
    const bordas = el.offsetHeight - el.clientHeight;
    const altura = el.scrollHeight + bordas;
    el.style.height = `${Math.min(altura, ALTURA_MAXIMA_DO_CAMPO)}px`;
    el.style.overflowY = altura > ALTURA_MAXIMA_DO_CAMPO ? "auto" : "hidden";
  }, [rascunho, aberto, vista]);

  // Com o botão na tela, o fim de cada página ganha espaço para rolar o conteúdo acima dele (ver globals.css).
  useEffect(() => {
    if (oculto) return;
    document.body.classList.add("com-assistente");
    return () => document.body.classList.remove("com-assistente");
  }, [oculto]);

  useEffect(() => {
    if (!aberto) return;
    // No celular o teclado cobriria as sugestões: o foco automático fica para telas largas.
    if (telaLarga()) campo.current?.focus();
  }, [aberto]);

  useEffect(() => {
    if (aberto) fim.current?.scrollIntoView({ block: "end" });
  }, [aberto, mensagens, situacao, erro]);

  async function perguntar(base: Mensagem[], texto: string) {
    const pergunta = texto.trim();
    if (!pergunta || respondendo) return;
    if (!conversaId) setConversaId(crypto.randomUUID());
    const historico: Mensagem[] = [...base, { papel: "usuario", texto: pergunta }];
    let resposta = "";
    const cartoes: CartaoNaTela[] = [];
    const desenhar = () =>
      setMensagens(resposta || cartoes.length ? [...historico, { papel: "assistente", texto: resposta, ...(cartoes.length ? { cartoes: [...cartoes] } : {}) }] : historico);

    setMensagens(historico);
    setRascunho("");
    setErro(null);
    setRespondendo(true);
    setSituacao("Pensando…");
    const controle = new AbortController();
    cancelar.current = controle;

    try {
      const res = await fetch("/api/assistente", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mensagens: paraEnvio(historico) }),
        signal: controle.signal,
      });
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? "O assistente não respondeu. Tente de novo.");
      }
      const leitor = res.body.getReader();
      const decodificador = new TextDecoder();
      let pendente = "";
      for (;;) {
        const { done, value } = await leitor.read();
        if (done) break;
        pendente += decodificador.decode(value, { stream: true });
        const linhas = pendente.split("\n");
        pendente = linhas.pop() ?? "";
        for (const linha of linhas) {
          if (!linha.trim()) continue;
          const evento = JSON.parse(linha) as EventoDoServidor;
          if (evento.tipo === "texto") {
            resposta += evento.texto;
            setSituacao(null);
            desenhar();
          } else if (evento.tipo === "consulta") {
            setSituacao(evento.rotulo);
          } else if (evento.tipo === "cartao") {
            cartoes.push({ ...evento.cartao, estado: "pendente" } as CartaoNaTela);
            desenhar();
          } else if (evento.tipo === "descartar") {
            resposta = evento.caracteres > 0 ? resposta.slice(0, -evento.caracteres) : resposta;
            desenhar();
          } else if (evento.tipo === "erro") {
            setErro(evento.mensagem);
          }
        }
      }
    } catch (e) {
      // "Parar" não é erro: o que já chegou fica na tela.
      if (!controle.signal.aborted) {
        setErro(e instanceof Error && e.message && !(e instanceof SyntaxError) ? e.message : "A resposta foi interrompida. Tente de novo.");
      }
    } finally {
      cancelar.current = null;
      setRespondendo(false);
      setSituacao(null);
    }
  }

  /** Muda só a situação do cartão (estado, link, erro): os dados e o tipo ficam como vieram. */
  function mudarCartao(chave: string, mudanca: Partial<Pick<CartaoNaTela, "estado" | "link" | "erro">>) {
    setMensagens((atual) =>
      atual.map((m) =>
        m.cartoes?.some((c) => c.chave === chave)
          ? { ...m, cartoes: m.cartoes.map((c): CartaoNaTela => (c.chave === chave ? ({ ...c, ...mudanca } as CartaoNaTela) : c)) }
          : m,
      ),
    );
  }

  /** O clique em Criar tarefa ou Cadastrar contato: o mesmo POST do formulário, com a sessão de quem clica. */
  async function confirmarCartao(cartao: CartaoNaTela) {
    if (cartao.estado !== "pendente") return;
    const acao = ACOES[cartao.tipo];
    const falha = {
      tarefa: "Não foi possível criar a tarefa. Tente de novo.",
      contato: "Não foi possível cadastrar o contato. Tente de novo.",
      fornecedor: "Não foi possível cadastrar o fornecedor. Tente de novo.",
    }[cartao.tipo];
    mudarCartao(cartao.chave, { estado: "criando", erro: undefined });
    try {
      const res = await fetch(acao.endereco, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cartao.dados),
      });
      const data = await res.json().catch(() => ({}));
      const link = res.ok ? acao.linkDe(data, cartao) : null;
      if (!link) throw new Error(data.error ?? falha);
      mudarCartao(cartao.chave, { estado: "criada", link });
    } catch (e) {
      mudarCartao(cartao.chave, { estado: "pendente", erro: e instanceof Error ? e.message : falha });
    }
  }

  /** Começa do zero. A conversa que estava aberta já está guardada (ou é guardada agora). */
  function novaConversa(guardarAtual = true) {
    cancelar.current?.abort();
    if (guardarAtual && conversaId && mensagens.length) guardar(conversaId, mensagens);
    setMensagens([]);
    setConversaId(null);
    setErro(null);
    setRascunho("");
    setVista("conversa");
    if (telaLarga()) setTimeout(() => campo.current?.focus(), 0);
  }

  async function verConversas() {
    if (conversaId && mensagens.length) guardar(conversaId, mensagens);
    setVista("conversas");
    setErroLista(null);
    try {
      const res = await fetch("/api/assistente/conversas");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Não foi possível carregar as conversas.");
      setLista(data.conversas ?? []);
    } catch (e) {
      setErroLista(e instanceof Error ? e.message : "Não foi possível carregar as conversas.");
    }
  }

  async function abrirConversa(id: string) {
    if (respondendo || abrindo) return;
    if (id === conversaId) {
      setVista("conversa");
      return;
    }
    setAbrindo(id);
    setErroLista(null);
    try {
      const res = await fetch(`/api/assistente/conversas/${id}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.conversa) throw new Error(data.error ?? "Não foi possível abrir a conversa.");
      if (conversaId && mensagens.length) guardar(conversaId, mensagens);
      const abertas = paraATela(data.conversa.mensagens ?? []);
      guardado.current = `${id}:${JSON.stringify({ mensagens: paraGuardar(abertas) })}`;
      setMensagens(abertas);
      setConversaId(id);
      setErro(null);
      setRascunho("");
      setVista("conversa");
    } catch (e) {
      setErroLista(e instanceof Error ? e.message : "Não foi possível abrir a conversa.");
    } finally {
      setAbrindo(null);
    }
  }

  async function excluirConversa(c: ResumoDaConversa) {
    if (!window.confirm(`Excluir a conversa "${c.titulo}"? Não é possível desfazer.`)) return;
    setErroLista(null);
    try {
      const res = await fetch(`/api/assistente/conversas/${c.id}`, { method: "DELETE" });
      // 404: já não existia — para a lista, dá no mesmo.
      if (!res.ok && res.status !== 404) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? "Não foi possível excluir a conversa.");
      }
      setLista((atual) => (atual ?? []).filter((x) => x.id !== c.id));
      if (c.id === conversaId) {
        // A aberta foi excluída: a tela recomeça sem guardá-la de novo.
        guardado.current = "";
        novaConversa(false);
        setVista("conversas");
      }
    } catch (e) {
      setErroLista(e instanceof Error ? e.message : "Não foi possível excluir a conversa.");
    }
  }

  /** A última pergunta sem resposta, para o "Tentar de novo". */
  const semResposta = !respondendo && mensagens.length > 0 && mensagens[mensagens.length - 1].papel === "usuario";

  if (oculto) return null;
  return (
    <div className="print:hidden">
      {aberto && (
        <section
          id="assistente-painel"
          role="dialog"
          aria-label="Assistente da plataforma"
          onKeyDown={(e) => {
            if (e.key === "Escape") setAberto(false);
          }}
          className="fixed inset-0 z-40 flex flex-col bg-white text-slate-800 dark:bg-slate-900 dark:text-slate-100 sm:inset-auto sm:bottom-24 sm:right-4 sm:h-[min(38rem,calc(100dvh-8rem))] sm:w-[26rem] sm:overflow-hidden sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-2xl sm:dark:border-slate-700"
        >
          <header className="flex shrink-0 items-center justify-between gap-2 bg-gta-navy px-4 py-3 text-white">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold">Assistente</h2>
              <p className="truncate text-xs text-slate-300">{vista === "conversas" ? "Conversas anteriores" : "Pergunte sobre a plataforma"}</p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {vista === "conversas" ? (
                <button type="button" onClick={() => setVista("conversa")} className={BOTAO_DO_CABECALHO}>
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Voltar
                </button>
              ) : (
                <button type="button" onClick={verConversas} disabled={respondendo} className={BOTAO_DO_CABECALHO}>
                  <History className="h-3.5 w-3.5" aria-hidden /> Conversas
                </button>
              )}
              {(mensagens.length > 0 || vista === "conversas") && (
                <button type="button" onClick={() => novaConversa()} className={BOTAO_DO_CABECALHO} aria-label="Nova conversa">
                  {/* No celular o rótulo encurta, para o subtítulo caber ao lado. */}
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden /> <span className="sm:hidden">Nova</span>
                  <span className="hidden sm:inline">Nova conversa</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setAberto(false)}
                aria-label="Fechar o assistente"
                className="toque inline-flex h-9 w-9 items-center justify-center rounded text-slate-200 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>
          </header>

          {vista === "conversas" ? (
            <ListaDeConversas
              conversas={lista}
              erro={erroLista}
              atual={conversaId}
              abrindo={abrindo}
              aoAbrir={abrirConversa}
              aoExcluir={excluirConversa}
            />
          ) : (
          <>
          <div role="log" aria-live="polite" aria-label="Conversa" className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
            {mensagens.length === 0 ? (
              <div className="space-y-3">
                <p className="text-sm text-slate-700 dark:text-slate-300">
                  Olá{primeiroNome ? `, ${primeiroNome}` : ""}. Posso consultar tarefas, metas e horas do Expediente, o CRM, propostas,
                  aprovações, a equipe, fornecedores e preços de materiais, preparar tarefas, contatos e fornecedores para você confirmar e explicar
                  como usar a plataforma.
                </p>
                <ul className="space-y-2">
                  {SUGESTOES.map((s) => (
                    <li key={s}>
                      <button
                        type="button"
                        onClick={() => perguntar([], s)}
                        disabled={respondendo}
                        className="toque w-full rounded-lg border border-slate-200 px-3 py-2 text-left text-sm text-gta-navy transition hover:border-gta-indigo hover:text-gta-indigo focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gta-indigo/40 dark:border-slate-700 dark:text-slate-100 dark:hover:border-indigo-400 dark:hover:text-indigo-300"
                      >
                        {s}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              mensagens.map((m, i) =>
                m.papel === "usuario" ? (
                  <div key={i} className="flex justify-end">
                    <p className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-gta-indigo px-3 py-2 text-sm text-white">{m.texto}</p>
                  </div>
                ) : (
                  <div key={i} className="flex flex-col items-start gap-2">
                    {m.texto && (
                      <div className="max-w-[92%] break-words rounded-2xl rounded-bl-sm bg-slate-100 px-3 py-2 text-sm text-slate-800 dark:bg-slate-800 dark:text-slate-100">
                        <Resposta texto={m.texto} aoSeguirLink={() => !telaLarga() && setAberto(false)} />
                      </div>
                    )}
                    {m.cartoes?.map((c) => (
                      <CartaoDeAcao
                        key={c.chave}
                        cartao={c}
                        // Enquanto a resposta chega, a conversa é redesenhada a partir de uma cópia: um clique agora se perderia.
                        bloqueado={respondendo}
                        aoCriar={() => confirmarCartao(c)}
                        aoCancelar={() => mudarCartao(c.chave, { estado: "cancelada", erro: undefined })}
                        aoSeguirLink={() => !telaLarga() && setAberto(false)}
                      />
                    ))}
                  </div>
                ),
              )
            )}

            {situacao && (
              <p className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400">
                <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-gta-indigo dark:bg-indigo-400" aria-hidden />
                {situacao}
              </p>
            )}

            {erro && (
              <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/50 dark:bg-red-900/20 dark:text-red-300">
                <p>{erro}</p>
                {semResposta && (
                  <button
                    type="button"
                    className="btn-link mt-1 text-xs"
                    onClick={() => perguntar(mensagens.slice(0, -1), mensagens[mensagens.length - 1].texto)}
                  >
                    Tentar de novo
                  </button>
                )}
              </div>
            )}
            <div ref={fim} />
          </div>

          <form
            className="shrink-0 border-t border-slate-200 p-3 dark:border-slate-700"
            onSubmit={(e) => {
              e.preventDefault();
              perguntar(mensagens, rascunho);
            }}
          >
            <div className="flex items-end gap-2">
              <label className="sr-only" htmlFor="assistente-pergunta">Pergunta</label>
              <textarea
                id="assistente-pergunta"
                ref={campo}
                rows={1}
                maxLength={4000}
                // Uma linha com a altura do botão: 44 px = 20 de linha + 2 × 11 de margem + 2 de borda. A altura de
                // verdade é ajustada ao texto. Sem .field-input de propósito: o `!py-2` dele no celular deixaria o
                // texto fora do centro; as cores e a borda são as dele.
                className={CAMPO_DA_PERGUNTA}
                placeholder="Escreva a sua pergunta…"
                value={rascunho}
                onChange={(e) => setRascunho(e.target.value)}
                onKeyDown={(e) => {
                  // Enter envia; Shift+Enter quebra a linha. Durante a composição (acentos, IME) o Enter é do teclado.
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    perguntar(mensagens, rascunho);
                  }
                }}
              />
              {respondendo ? (
                <button type="button" className="btn-secondary h-11 shrink-0 !px-3" onClick={() => cancelar.current?.abort()} aria-label="Parar a resposta">
                  <Square className="h-4 w-4" aria-hidden /> Parar
                </button>
              ) : (
                <button type="submit" className="btn-primary h-11 shrink-0 !px-3" disabled={!rascunho.trim()} aria-label="Enviar a pergunta">
                  <SendHorizontal className="h-4 w-4" aria-hidden />
                </button>
              )}
            </div>
            <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">
              O assistente pode errar: confira o que for importante na tela correspondente.
            </p>
          </form>
          </>
          )}
        </section>
      )}

      <button
        type="button"
        onClick={() => setAberto((v) => !v)}
        aria-label={aberto ? "Fechar o assistente" : "Abrir o assistente"}
        aria-expanded={aberto}
        aria-controls="assistente-painel"
        title="Assistente"
        // No celular o painel ocupa a tela inteira e tem o próprio botão de fechar.
        className={`${aberto ? "hidden sm:inline-flex" : "inline-flex"} fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] right-4 z-40 h-14 w-14 items-center justify-center rounded-full bg-gta-indigo text-white shadow-lg transition hover:bg-[#4a40b3] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-gta-indigo/40`}
      >
        {aberto ? <X className="h-6 w-6" aria-hidden /> : <MessageCircle className="h-6 w-6" aria-hidden />}
      </button>
    </div>
  );
}

const CAMPO_DA_PERGUNTA =
  "block h-11 w-full min-w-0 flex-1 resize-none overflow-hidden rounded-md border border-slate-300 px-3 py-[11px] text-sm leading-5 shadow-sm transition focus:border-gta-indigo focus:outline-none focus:ring-2 focus:ring-gta-indigo/30 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 dark:placeholder-slate-500";

const BOTAO_DO_CABECALHO =
  "toque inline-flex h-9 items-center gap-1.5 rounded px-2 text-xs font-medium text-slate-200 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 disabled:opacity-50";

/** As conversas guardadas da pessoa, da mais recente para a mais antiga. */
function ListaDeConversas({
  conversas,
  erro,
  atual,
  abrindo,
  aoAbrir,
  aoExcluir,
}: {
  conversas: ResumoDaConversa[] | null;
  erro: string | null;
  atual: string | null;
  abrindo: string | null;
  aoAbrir: (id: string) => void;
  aoExcluir: (c: ResumoDaConversa) => void;
}) {
  return (
    <div className="flex-1 overflow-y-auto px-4 py-4">
      {erro && (
        <p role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/50 dark:bg-red-900/20 dark:text-red-300">
          {erro}
        </p>
      )}
      {conversas === null ? (
        !erro && <p className="text-sm text-slate-600 dark:text-slate-400">Carregando as conversas…</p>
      ) : conversas.length === 0 ? (
        <p className="text-sm text-slate-600 dark:text-slate-400">Nenhuma conversa guardada ainda.</p>
      ) : (
        <ul className="space-y-2">
          {conversas.map((c) => (
            <li key={c.id} className="flex items-stretch gap-1">
              <button
                type="button"
                onClick={() => aoAbrir(c.id)}
                disabled={!!abrindo}
                className={`block min-h-[44px] min-w-0 flex-1 rounded-lg border px-3 py-2 text-left transition hover:border-gta-indigo focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gta-indigo/40 dark:hover:border-indigo-400 ${
                  c.id === atual ? "border-gta-indigo/60 bg-gta-indigo/5 dark:border-indigo-400/60 dark:bg-indigo-400/10" : "border-slate-200 dark:border-slate-700"
                }`}
              >
                <span className="line-clamp-2 break-words text-sm font-medium text-gta-navy dark:text-slate-100">{c.titulo}</span>
                <span className="mt-0.5 block text-xs text-slate-600 dark:text-slate-400">
                  {abrindo === c.id ? "Abrindo…" : `${quando(c.atualizadoEm)}${c.id === atual ? " · aberta" : ""}`}
                </span>
              </button>
              <button
                type="button"
                onClick={() => aoExcluir(c)}
                aria-label={`Excluir a conversa "${c.titulo}"`}
                title="Excluir"
                className="toque inline-flex w-10 shrink-0 items-center justify-center rounded-lg text-slate-500 transition hover:bg-red-50 hover:text-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/50 dark:text-slate-400 dark:hover:bg-red-900/20 dark:hover:text-red-300"
              >
                <Trash2 className="h-4 w-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A tarefa ou o contato preparado pelo assistente: só existe depois do clique no botão do cartão. */
function CartaoDeAcao({
  cartao,
  bloqueado,
  aoCriar,
  aoCancelar,
  aoSeguirLink,
}: {
  cartao: CartaoNaTela;
  bloqueado: boolean;
  aoCriar: () => void;
  aoCancelar: () => void;
  aoSeguirLink: () => void;
}) {
  const { estado } = cartao;
  const acao = ACOES[cartao.tipo] ?? ACOES.tarefa;
  return (
    <div
      className={`w-[92%] rounded-xl border bg-white p-3 text-sm shadow-sm dark:bg-slate-900 ${
        estado === "criada" ? "border-green-300 dark:border-green-800" : "border-slate-200 dark:border-slate-700"
      } ${estado === "cancelada" ? "opacity-60" : ""}`}
    >
      <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">
        <acao.Icone className="h-3.5 w-3.5" aria-hidden /> {acao.rotulo}
      </p>
      <p className="mt-1 font-semibold text-slate-900 dark:text-slate-100">{cartao.titulo}</p>
      <dl className="mt-2 space-y-1">
        {cartao.linhas.map((l) => (
          <div key={l.rotulo} className="flex gap-2">
            <dt className="w-28 shrink-0 text-slate-600 dark:text-slate-400">{l.rotulo}</dt>
            <dd className="min-w-0 whitespace-pre-wrap break-words text-slate-800 dark:text-slate-200">{l.valor}</dd>
          </div>
        ))}
      </dl>

      {cartao.erro && (
        <p role="alert" className="mt-2 text-xs text-red-700 dark:text-red-300">
          {cartao.erro}
        </p>
      )}

      {estado === "criada" ? (
        <p className="mt-3 flex items-center gap-1.5 text-sm font-medium text-green-700 dark:text-green-400">
          <CheckCircle2 className="h-4 w-4" aria-hidden /> {acao.feito}
          {cartao.link && (
            <Link href={cartao.link} onClick={aoSeguirLink} className="ml-1 text-gta-indigo underline underline-offset-2 hover:no-underline dark:text-indigo-300">
              {acao.abrir}
            </Link>
          )}
        </p>
      ) : estado === "cancelada" ? (
        <p className="mt-3 text-sm text-slate-600 dark:text-slate-400">Cancelada.</p>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className="btn-primary h-9 !px-3 text-sm" onClick={aoCriar} disabled={bloqueado || estado === "criando"}>
            {estado === "criando" ? acao.fazendo : acao.botao}
          </button>
          <button type="button" className="btn-secondary h-9 !px-3 text-sm" onClick={aoCancelar} disabled={bloqueado || estado === "criando"}>
            Cancelar
          </button>
        </div>
      )}
    </div>
  );
}

/** A resposta desenhada trecho a trecho — sem HTML vindo do texto. */
function Resposta({ texto, aoSeguirLink }: { texto: string; aoSeguirLink: () => void }) {
  const blocos = useMemo(() => segmentar(texto), [texto]);
  const trecho = (t: Trecho, i: number) =>
    t.tipo === "link" ? (
      <Link key={i} href={t.href} onClick={aoSeguirLink} className="font-medium text-gta-indigo underline underline-offset-2 hover:no-underline dark:text-indigo-300">
        {t.texto}
      </Link>
    ) : t.tipo === "negrito" ? (
      <strong key={i} className="font-semibold">{t.texto}</strong>
    ) : (
      <span key={i}>{t.texto}</span>
    );
  return (
    <div className="space-y-2">
      {blocos.map((b, i) =>
        b.tipo === "lista" ? (
          b.ordenada ? (
            <ol key={i} className="list-decimal space-y-1 pl-5">
              {b.itens.map((item, j) => (
                <li key={j}>{item.map(trecho)}</li>
              ))}
            </ol>
          ) : (
            <ul key={i} className="list-disc space-y-1 pl-5">
              {b.itens.map((item, j) => (
                <li key={j}>{item.map(trecho)}</li>
              ))}
            </ul>
          )
        ) : (
          <p key={i}>
            {b.linhas.map((linha, j) => (
              <span key={j}>
                {j > 0 && <br />}
                {linha.map(trecho)}
              </span>
            ))}
          </p>
        ),
      )}
    </div>
  );
}
