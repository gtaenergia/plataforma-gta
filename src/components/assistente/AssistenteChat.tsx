"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, ListPlus, MessageCircle, RotateCcw, SendHorizontal, Square, X } from "lucide-react";
import type { CartaoDeTarefa } from "@/lib/assistente/ferramentas";
import { segmentar, type Trecho } from "@/lib/assistente/formato";

/**
 * O painel de conversa do assistente. A conversa vive só aqui, no navegador
 * (e no `sessionStorage` da aba, para sobreviver a um recarregamento): o
 * servidor não guarda o texto de ninguém.
 *
 * A resposta chega aos pedaços — um evento JSON por linha — e é escrita
 * conforme chega. O texto do assistente nunca entra como HTML: passa por
 * `segmentar`, que só reconhece parágrafo, lista, negrito e link interno.
 *
 * A tarefa que o assistente prepara chega como um cartão. Ele não grava nada:
 * quem cria é o botão Criar tarefa, pelo mesmo `POST /api/tarefas` do
 * formulário, com a sessão de quem clica.
 */

type EstadoDoCartao = "pendente" | "criando" | "criada" | "cancelada";
interface CartaoNaTela extends CartaoDeTarefa {
  estado: EstadoDoCartao;
  /** A página da tarefa, depois de criada. */
  link?: string;
  erro?: string;
}

interface Mensagem {
  papel: "usuario" | "assistente";
  texto: string;
  cartoes?: CartaoNaTela[];
}

type EventoDoServidor =
  | { tipo: "texto"; texto: string }
  | { tipo: "consulta"; rotulo: string }
  | { tipo: "cartao"; cartao: CartaoDeTarefa }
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
    const notas = (m.cartoes ?? []).map((c) =>
      c.estado === "criada"
        ? `[Tarefa criada pela pessoa: "${c.titulo}" — ${c.link ?? "/tarefas"}]`
        : c.estado === "cancelada"
          ? `[Tarefa cancelada pela pessoa: "${c.titulo}"]`
          : `[Tarefa preparada, ainda não confirmada pela pessoa: "${c.titulo}"]`,
    );
    return { papel: m.papel, texto: [m.texto, ...notas].filter(Boolean).join("\n\n") };
  });
}

const PREFIXO = "gta-assistente";
const telaLarga = () => typeof window !== "undefined" && window.matchMedia("(min-width: 640px)").matches;

export function AssistenteChat({ chave, primeiroNome }: { chave: string; primeiroNome: string }) {
  const [aberto, setAberto] = useState(false);
  const [mensagens, setMensagens] = useState<Mensagem[]>([]);
  const [rascunho, setRascunho] = useState("");
  const [respondendo, setRespondendo] = useState(false);
  /** O que está acontecendo enquanto o texto não chega: "Pensando…", "Consultando as tarefas…". */
  const [situacao, setSituacao] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [restaurado, setRestaurado] = useState(false);

  const cancelar = useRef<AbortController | null>(null);
  const fim = useRef<HTMLDivElement>(null);
  const campo = useRef<HTMLTextAreaElement>(null);
  const armazenamento = `${PREFIXO}:${chave}`;

  // A conversa da aba volta depois de um recarregamento. Em efeito, e não no
  // estado inicial: o servidor desenha o painel vazio, e o primeiro desenho do
  // navegador tem de ser igual.
  useEffect(() => {
    try {
      const salvo = JSON.parse(sessionStorage.getItem(armazenamento) ?? "null") as { aberto?: boolean; mensagens?: Mensagem[] } | null;
      if (Array.isArray(salvo?.mensagens)) {
        setMensagens(
          salvo.mensagens
            .filter((m) => m && typeof m.texto === "string" && (m.texto || m.cartoes?.length))
            // Um "Criando…" interrompido por recarregamento volta a esperar o clique: a tela não sabe se chegou ao servidor.
            .map((m) => (m.cartoes ? { ...m, cartoes: m.cartoes.map((c) => (c.estado === "criando" ? { ...c, estado: "pendente" as const } : c)) } : m)),
        );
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
      sessionStorage.setItem(armazenamento, JSON.stringify({ aberto, mensagens }));
    } catch {
      // Sem espaço ou sem permissão: a conversa só não sobrevive ao recarregamento.
    }
  }, [armazenamento, restaurado, respondendo, aberto, mensagens]);

  // Com o botão na tela, o fim de cada página ganha espaço para rolar o conteúdo acima dele (ver globals.css).
  useEffect(() => {
    document.body.classList.add("com-assistente");
    return () => document.body.classList.remove("com-assistente");
  }, []);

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
            cartoes.push({ ...evento.cartao, estado: "pendente" });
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

  function mudarCartao(chave: string, mudanca: Partial<CartaoNaTela>) {
    setMensagens((atual) =>
      atual.map((m) => (m.cartoes?.some((c) => c.chave === chave) ? { ...m, cartoes: m.cartoes.map((c) => (c.chave === chave ? { ...c, ...mudanca } : c)) } : m)),
    );
  }

  async function criarTarefa(cartao: CartaoNaTela) {
    if (cartao.estado !== "pendente") return;
    mudarCartao(cartao.chave, { estado: "criando", erro: undefined });
    try {
      const res = await fetch("/api/tarefas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cartao.dados),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.task?.id) throw new Error(data.error ?? "Não foi possível criar a tarefa. Tente de novo.");
      mudarCartao(cartao.chave, { estado: "criada", link: `/tarefas/${data.task.id}` });
    } catch (e) {
      mudarCartao(cartao.chave, { estado: "pendente", erro: e instanceof Error ? e.message : "Não foi possível criar a tarefa. Tente de novo." });
    }
  }

  function novaConversa() {
    cancelar.current?.abort();
    setMensagens([]);
    setErro(null);
    setRascunho("");
    if (telaLarga()) campo.current?.focus();
  }

  /** A última pergunta sem resposta, para o "Tentar de novo". */
  const semResposta = !respondendo && mensagens.length > 0 && mensagens[mensagens.length - 1].papel === "usuario";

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
              <p className="truncate text-xs text-slate-300">Pergunte sobre a plataforma</p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {mensagens.length > 0 && (
                <button
                  type="button"
                  onClick={novaConversa}
                  className="toque inline-flex h-9 items-center gap-1.5 rounded px-2 text-xs font-medium text-slate-200 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden /> Nova conversa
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

          <div role="log" aria-live="polite" aria-label="Conversa" className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
            {mensagens.length === 0 ? (
              <div className="space-y-3">
                <p className="text-sm text-slate-700 dark:text-slate-300">
                  Olá{primeiroNome ? `, ${primeiroNome}` : ""}. Posso consultar tarefas, metas e horas do Expediente, o CRM, propostas,
                  aprovações, a equipe, fornecedores e preços de materiais, preparar tarefas para você confirmar e explicar como usar a
                  plataforma.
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
                      <CartaoTarefa
                        key={c.chave}
                        cartao={c}
                        // Enquanto a resposta chega, a conversa é redesenhada a partir de uma cópia: um clique agora se perderia.
                        bloqueado={respondendo}
                        aoCriar={() => criarTarefa(c)}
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
                rows={2}
                maxLength={4000}
                className="field-input max-h-32 min-h-[2.75rem] flex-1 resize-none"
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

/** A tarefa preparada pelo assistente: só existe depois do clique em Criar tarefa. */
function CartaoTarefa({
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
  return (
    <div
      className={`w-[92%] rounded-xl border bg-white p-3 text-sm shadow-sm dark:bg-slate-900 ${
        estado === "criada" ? "border-green-300 dark:border-green-800" : "border-slate-200 dark:border-slate-700"
      } ${estado === "cancelada" ? "opacity-60" : ""}`}
    >
      <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">
        <ListPlus className="h-3.5 w-3.5" aria-hidden /> Nova tarefa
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
          <CheckCircle2 className="h-4 w-4" aria-hidden /> Tarefa criada.
          {cartao.link && (
            <Link href={cartao.link} onClick={aoSeguirLink} className="ml-1 text-gta-indigo underline underline-offset-2 hover:no-underline dark:text-indigo-300">
              Abrir a tarefa
            </Link>
          )}
        </p>
      ) : estado === "cancelada" ? (
        <p className="mt-3 text-sm text-slate-600 dark:text-slate-400">Cancelada.</p>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className="btn-primary h-9 !px-3 text-sm" onClick={aoCriar} disabled={bloqueado || estado === "criando"}>
            {estado === "criando" ? "Criando…" : "Criar tarefa"}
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
