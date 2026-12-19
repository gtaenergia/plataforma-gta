"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check, Download, FileText, Loader2, PanelRightOpen, Printer, Trash2, X } from "lucide-react";
import { Alert, Badge } from "@/components/ui";
import { segmentar, type Trecho } from "@/lib/assistente/formato";
import type { AnexoDaConversa, CartaoPublico, EstadoDaConversa, MensagemDaConversa } from "@/lib/proposta-ia/conversa/tipos";
import { entregarDocumento } from "@/lib/documento/entregar";
import { LeitorDocx } from "../LeitorDocx";
import { Composer } from "./Composer";
import { enviarArquivo, tamanho, type ConfigDoEnvio } from "./envio";
import { chaveDoPendente, perguntaDeExclusao } from "./Inicio";

export interface DadosIniciais {
  conversa: {
    id: string;
    titulo: string;
    propostaId?: string;
    estado: EstadoDaConversa;
    falta: string[];
    revisaoPendente: boolean;
    aprovacao: { id: string; estacao: string; referencia: string } | null;
    ocupada: { por?: string } | null;
    /** Quem abriu a conversa ou um administrador. */
    podeExcluir?: boolean;
  };
  mensagens: MensagemDaConversa[];
  cartoes: CartaoPublico[];
  anexos: AnexoDaConversa[];
}

const ESTACAO: Record<string, { rotulo: string; tom: "amber" | "green" | "slate" | "red" | "indigo" }> = {
  rascunho: { rotulo: "Rascunho em Aprovações", tom: "slate" },
  em_revisao: { rotulo: "Em revisão", tom: "amber" },
  aprovado: { rotulo: "Aprovada", tom: "green" },
  cancelado: { rotulo: "Cancelada", tom: "red" },
};

const hora = (iso: string) => {
  const d = new Date(iso);
  const hoje = new Date();
  const h = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === hoje.toDateString() ? h : `${d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} ${h}`;
};

/** O texto da plataforma desenhado trecho a trecho — sem HTML vindo do texto. */
function Texto({ texto }: { texto: string }) {
  const blocos = useMemo(() => segmentar(texto), [texto]);
  const trecho = (t: Trecho, i: number) =>
    t.tipo === "link" ? (
      <Link key={i} href={t.href} className="font-medium text-gta-indigo underline underline-offset-2 hover:no-underline dark:text-indigo-300">
        {t.texto}
      </Link>
    ) : t.tipo === "negrito" ? (
      <strong key={i} className="font-semibold">
        {t.texto}
      </strong>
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

function Anexos({ ids, anexos, conversaId }: { ids: string[]; anexos: Record<string, AnexoDaConversa>; conversaId: string }) {
  const lista = ids.map((id) => anexos[id]).filter(Boolean);
  if (!lista.length) return null;
  const url = (a: AnexoDaConversa) => `/api/proposta-ia/conversas/${conversaId}/anexos/${a.id}`;
  return (
    <ul className="mt-2 flex flex-wrap justify-end gap-2">
      {lista.map((a) =>
        a.leitura === "imagem" && !a.descricao.startsWith("Arquivo da proposta antiga") ? (
          <li key={a.id}>
            <a href={url(a)} target="_blank" rel="noopener" title={a.nome}>
              {/* eslint-disable-next-line @next/next/no-img-element -- arquivo atrás da sessão, servido pela rota própria */}
              <img src={url(a)} alt={a.nome} loading="lazy" className="h-24 w-24 rounded-lg border border-slate-200 object-cover dark:border-slate-600" />
            </a>
          </li>
        ) : (
          <li key={a.id}>
            <a
              href={`${url(a)}?baixar=1`}
              className="flex max-w-[16rem] items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              title={a.leitura === "sem_leitura" ? `${a.nome} — guardado; a plataforma não lê este formato (${a.descricao})` : a.nome}
            >
              <FileText className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
              <span className="min-w-0">
                <span className="block truncate font-medium">{a.nome}</span>
                <span className="block text-slate-500 dark:text-slate-400">{tamanho(a.tamanho)}{a.leitura === "sem_leitura" ? " · guardado, sem leitura" : ""}</span>
              </span>
            </a>
          </li>
        ),
      )}
    </ul>
  );
}

function Cartao({ cartao, ocupado, aoEscolher }: { cartao: CartaoPublico; ocupado: boolean; aoEscolher: (acao: "confirmar" | "cancelar") => void }) {
  const resolvido = cartao.situacao !== "pendente";
  return (
    <div className="mt-3 rounded-xl border border-gta-indigo/30 bg-gta-indigo/5 p-4 dark:border-indigo-400/30 dark:bg-indigo-400/10">
      <p className="font-semibold text-gta-navy dark:text-slate-100">{cartao.titulo}</p>
      {cartao.linhas.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-sm text-slate-700 dark:text-slate-300">
          {cartao.linhas.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ul>
      )}
      {cartao.erro && <p className="mt-2 text-sm text-red-700 dark:text-red-400">{cartao.erro}</p>}
      {!resolvido ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className="btn-primary" disabled={ocupado} onClick={() => aoEscolher("confirmar")}>
            {ocupado ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            {cartao.botaoConfirmar}
          </button>
          <button type="button" className="btn-secondary" disabled={ocupado} onClick={() => aoEscolher("cancelar")}>
            {cartao.botaoCancelar}
          </button>
        </div>
      ) : (
        <div className="mt-3 text-sm text-slate-700 dark:text-slate-300">
          <p className="flex items-center gap-1.5 font-medium">
            {cartao.situacao === "confirmado" ? <Check className="h-4 w-4 text-green-600" aria-hidden /> : <X className="h-4 w-4 text-slate-400" aria-hidden />}
            {cartao.situacao === "confirmado" ? cartao.botaoConfirmar : cartao.botaoCancelar}
            {cartao.resolvidoPorNome ? ` — ${cartao.resolvidoPorNome}` : ""}
          </p>
          {cartao.destino && cartao.situacao === "confirmado" && (
            <Link href={cartao.destino} className="btn-link mt-1 inline-block">
              {cartao.destino.startsWith("/aprovacoes") ? "Ver em Aprovações" : "Abrir"}
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * A conversa de uma proposta. A conversa é de todos: quem abre vê o histórico
 * inteiro, com o nome de quem escreveu cada mensagem, e pode continuar. A
 * resposta chega aos pedaços; o documento aparece ao lado e recarrega a cada
 * versão.
 */
export function Conversa({ inicial, me, envio }: { inicial: DadosIniciais; me: { email: string; nome: string }; envio: ConfigDoEnvio }) {
  const router = useRouter();
  const id = inicial.conversa.id;
  const [titulo, setTitulo] = useState(inicial.conversa.titulo);
  const [estado, setEstado] = useState<EstadoDaConversa>(inicial.conversa.estado);
  const [falta, setFalta] = useState(inicial.conversa.falta);
  const [aprovacao, setAprovacao] = useState(inicial.conversa.aprovacao);
  const [ocupadaPor, setOcupadaPor] = useState<string | null>(inicial.conversa.ocupada?.por ?? null);
  const [mensagens, setMensagens] = useState<MensagemDaConversa[]>(inicial.mensagens);
  const [cartoes, setCartoes] = useState<Record<string, CartaoPublico>>(() => Object.fromEntries(inicial.cartoes.map((c) => [c.id, c])));
  const [anexos, setAnexos] = useState<Record<string, AnexoDaConversa>>(() => Object.fromEntries(inicial.anexos.map((a) => [a.id, a])));
  const [respondendo, setRespondendo] = useState(false);
  const [parcial, setParcial] = useState<{ texto: string; situacao: string | null; cartoes: string[] } | null>(null);
  const [etapa, setEtapa] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [imprimindo, setImprimindo] = useState(false);
  const [cartaoOcupado, setCartaoOcupado] = useState<string | null>(null);
  const [verDocumento, setVerDocumento] = useState(false);
  /** Excluída por alguém (aqui ou em outra tela): a conversa fica só para leitura. */
  const [excluida, setExcluida] = useState(false);
  const [excluindo, setExcluindo] = useState(false);

  const cancelar = useRef<AbortController | null>(null);
  const fim = useRef<HTMLDivElement>(null);
  const rodape = useRef<HTMLDivElement>(null);
  const ultimaOrdem = useRef(inicial.mensagens.reduce((m, x) => Math.max(m, x.ordem), 0));

  const acrescentar = useCallback((novas: MensagemDaConversa[]) => {
    if (!novas.length) return;
    setMensagens((atuais) => {
      const vistos = new Set(atuais.map((m) => m.id));
      const juntas = [...atuais, ...novas.filter((m) => !vistos.has(m.id))].sort((a, b) => a.ordem - b.ordem);
      ultimaOrdem.current = juntas.reduce((mx, m) => Math.max(mx, m.ordem), ultimaOrdem.current);
      return juntas;
    });
  }, []);

  /** O que mudou no servidor (outras pessoas, o estado depois de uma resposta). */
  const atualizar = useCallback(async () => {
    try {
      const res = await fetch(`/api/proposta-ia/conversas/${id}/mensagens?depoisDe=${ultimaOrdem.current}`, { cache: "no-store" });
      // Outra pessoa excluiu a conversa: para de consultar e trava a caixa de mensagem.
      if (res.status === 404) {
        setExcluida(true);
        return;
      }
      if (!res.ok) return;
      const d = await res.json();
      setTitulo(d.titulo);
      setEstado(d.estado);
      setFalta(d.falta ?? []);
      setOcupadaPor(d.ocupada?.por ?? null);
      setCartoes(Object.fromEntries((d.cartoes as CartaoPublico[]).map((c) => [c.id, c])));
      setAnexos(Object.fromEntries((d.anexos as AnexoDaConversa[]).map((a) => [a.id, a])));
      acrescentar(d.mensagens ?? []);
      if (d.estado?.envio) {
        const det = await fetch(`/api/proposta-ia/conversas/${id}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null));
        if (det?.conversa?.aprovacao) setAprovacao(det.conversa.aprovacao);
      }
    } catch {
      // Sem conexão agora: a próxima volta tenta de novo.
    }
  }, [id, acrescentar]);

  // Quem está com a conversa aberta vê o que os outros escrevem.
  useEffect(() => {
    if (respondendo || excluida) return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") atualizar();
    }, 5000);
    return () => clearInterval(t);
  }, [respondendo, excluida, atualizar]);

  async function excluirConversa() {
    if (!window.confirm(perguntaDeExclusao(titulo, estado.configurador?.situacao === "aceito"))) return;
    setErro(null);
    setExcluindo(true);
    try {
      const res = await fetch(`/api/proposta-ia/conversas/${id}`, { method: "DELETE" });
      // 404: alguém excluiu antes; para quem está aqui, dá no mesmo.
      if (!res.ok && res.status !== 404) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error ?? "Não foi possível excluir a conversa.");
      }
      router.push("/nova/proposta-ia");
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível excluir a conversa.");
      setExcluindo(false);
    }
  }

  useEffect(() => {
    // A caixa de mensagem fica fixa por cima do fim da conversa: a rolagem para acima dela.
    if (fim.current) fim.current.style.scrollMarginBottom = `${(rodape.current?.offsetHeight ?? 0) + 12}px`;
    fim.current?.scrollIntoView({ block: "end" });
  }, [mensagens.length, parcial?.texto, parcial?.cartoes.length]);

  const enviar = useCallback(
    async (texto: string, arquivos: File[], jaEnviados: string[] = [], aceito?: () => void): Promise<boolean> => {
      setErro(null);
      const ids = [...jaEnviados];
      if (arquivos.length) {
        const falhas: string[] = [];
        for (let i = 0; i < arquivos.length; i++) {
          setEtapa(`Enviando arquivo ${i + 1} de ${arquivos.length}…`);
          const r = await enviarArquivo(id, arquivos[i], envio);
          if ("anexo" in r) {
            ids.push(r.anexo.id);
            setAnexos((a) => ({ ...a, [r.anexo.id]: r.anexo }));
          } else falhas.push(r.erro);
        }
        setEtapa(null);
        if (falhas.length) setErro(falhas.join(" "));
        if (!texto && ids.length === 0) return false;
      }
      setRespondendo(true);
      setParcial({ texto: "", situacao: "Pensando…", cartoes: [] });
      const controle = new AbortController();
      cancelar.current = controle;
      try {
        const res = await fetch(`/api/proposta-ia/conversas/${id}/mensagens`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ texto, anexos: ids }),
          signal: controle.signal,
        });
        if (!res.ok || !res.body) {
          const d = await res.json().catch(() => ({}));
          setErro(d.error ?? "Não foi possível enviar a mensagem.");
          if (res.status === 409 && d.ocupadaPor) setOcupadaPor(d.ocupadaPor);
          return false;
        }
        aceito?.();
        const leitor = res.body.getReader();
        const decodificador = new TextDecoder();
        let resto = "";
        while (true) {
          const { value, done } = await leitor.read();
          if (done) break;
          resto += decodificador.decode(value, { stream: true });
          const linhas = resto.split("\n");
          resto = linhas.pop() ?? "";
          for (const linha of linhas) {
            if (!linha.trim()) continue;
            const ev = JSON.parse(linha);
            if (ev.tipo === "mensagem") {
              acrescentar([ev.mensagem]);
              if (ev.mensagem.papel === "plataforma") setParcial(null);
            } else if (ev.tipo === "texto") {
              setParcial((p) => (p ? { ...p, texto: p.texto + ev.texto, situacao: null } : p));
            } else if (ev.tipo === "descartar") {
              setParcial((p) => (p ? { ...p, texto: p.texto.slice(0, Math.max(0, p.texto.length - ev.caracteres)) } : p));
            } else if (ev.tipo === "consulta") {
              setParcial((p) => (p ? { ...p, situacao: ev.rotulo } : p));
            } else if (ev.tipo === "cartao") {
              setCartoes((c) => ({ ...c, [ev.cartao.id]: ev.cartao }));
              setParcial((p) => (p ? { ...p, cartoes: [...p.cartoes, ev.cartao.id] } : p));
            } else if (ev.tipo === "documento") {
              setEstado((e) => ({ ...e, versaoDocumento: ev.versao }));
              setTitulo(ev.titulo);
            } else if (ev.tipo === "erro") {
              setErro(ev.mensagem);
            }
          }
        }
        return true;
      } catch (e) {
        if (!controle.signal.aborted) setErro("A conexão caiu no meio da resposta. O que chegou ficou guardado; tente de novo.");
        return !controle.signal.aborted ? false : true;
      } finally {
        cancelar.current = null;
        setRespondendo(false);
        setParcial(null);
        await atualizar();
      }
    },
    [id, envio, acrescentar, atualizar],
  );

  // A primeira mensagem, escrita na tela inicial, sai assim que a conversa abre.
  useEffect(() => {
    const chave = chaveDoPendente(id);
    const salvo = sessionStorage.getItem(chave);
    if (!salvo) return;
    sessionStorage.removeItem(chave);
    try {
      const p = JSON.parse(salvo) as { texto: string; anexos: string[]; falhas?: string[] };
      if (p.falhas?.length) setErro(p.falhas.join(" "));
      if (p.texto || p.anexos.length) enviar(p.texto, [], p.anexos);
    } catch {
      // Mensagem guardada ilegível: a conversa abre vazia.
    }
    // Só na abertura.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function escolher(cartao: CartaoPublico, acao: "confirmar" | "cancelar") {
    setCartaoOcupado(cartao.id);
    setErro(null);
    try {
      const res = await fetch(`/api/proposta-ia/conversas/${id}/cartoes/${cartao.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acao }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErro(d.error ?? "Não foi possível concluir a ação.");
        await atualizar();
        return;
      }
      setCartoes((c) => ({ ...c, [d.cartao.id]: d.cartao }));
      if (d.mensagem) acrescentar([d.mensagem]);
      await atualizar();
      if (d.destino && acao === "confirmar" && (cartao.tipo === "configurador" || cartao.tipo === "ir_para_conversa")) {
        router.push(d.destino);
        return;
      }
      if (d.continuar) await enviar(d.continuar, []);
    } finally {
      setCartaoOcupado(null);
    }
  }

  const configurador = estado.configurador?.situacao === "aceito" ? estado.configurador : null;
  const temDocumento = Boolean(estado.documento) && !configurador;
  const dados = estado.dados;
  const urlDocumento = `/api/proposta-ia/conversas/${id}/documento`;
  // O PDF sai pela impressão do navegador, como nos configuradores.
  async function gerarPdf() {
    setImprimindo(true);
    try {
      const res = await fetch(urlDocumento, { cache: "no-store" });
      if (!res.ok) throw new Error();
      await entregarDocumento(res, "pdf", `${titulo}.docx`);
    } catch {
      setErro("Não foi possível abrir o PDF. Tente de novo.");
    } finally {
      setImprimindo(false);
    }
  }

  const outroEscrevendo = ocupadaPor && ocupadaPor !== me.email && !respondendo ? "Outra pessoa está conversando agora; espere a resposta terminar." : null;

  const painel = (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-2 dark:border-slate-700">
        <h2 className="text-sm font-semibold text-gta-navy dark:text-slate-100">Documento{temDocumento ? ` · versão ${estado.versaoDocumento}` : ""}</h2>
        {temDocumento && (
          <div className="flex items-center gap-1">
            <button type="button" className="btn-ghost !px-2 text-sm" onClick={gerarPdf} disabled={imprimindo}>
              {imprimindo ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Printer className="h-4 w-4" aria-hidden />}
              PDF
            </button>
            <a href={`${urlDocumento}?baixar=1`} className="btn-ghost !px-2 text-sm">
              <Download className="h-4 w-4" aria-hidden />
              Baixar .docx
            </a>
          </div>
        )}
      </div>
      {configurador ? (
        <div className="mt-6 text-center text-sm text-slate-700 dark:text-slate-300">
          <p>A proposta está sendo montada no configurador.</p>
          {configurador.propostaId && (
            <Link href={`/nova/${configurador.chave}?proposta=${configurador.propostaId}`} className="btn-primary mt-3">
              Abrir no configurador
            </Link>
          )}
        </div>
      ) : temDocumento ? (
        <LeitorDocx url={urlDocumento} versao={estado.versaoDocumento} className="mt-3 min-h-0 flex-1" />
      ) : (
        <div className="mt-6 text-center text-sm text-slate-600 dark:text-slate-400">
          <p>O documento aparece aqui quando for redigido.</p>
          {falta.length > 0 && <p className="mt-1">Ainda falta: {falta.join(", ")}.</p>}
        </div>
      )}
    </div>
  );

  return (
    <div className="mx-auto grid w-full max-w-[1500px] gap-6 px-3 sm:px-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <section className="flex min-h-[calc(100dvh-8rem)] flex-col">
        <header className="border-b border-slate-200 pb-3 dark:border-slate-700">
          <Link href="/nova/proposta-ia" className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-gta-indigo dark:text-slate-400">
            <ArrowLeft className="h-4 w-4" aria-hidden />
            Proposta com IA
          </Link>
          <div className="mt-1 flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h1 className="break-words text-lg font-semibold text-gta-navy dark:text-slate-100">{titulo}</h1>
              <p className="text-sm text-slate-600 dark:text-slate-400">{[dados.clienteNome, dados.tipoServico].filter(Boolean).join(" · ") || "Nova proposta"}</p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {aprovacao && (
                <Link href={`/aprovacoes/${aprovacao.id}`} title="Abrir em Aprovações">
                  <Badge tone={ESTACAO[aprovacao.estacao]?.tom ?? "slate"}>{ESTACAO[aprovacao.estacao]?.rotulo ?? aprovacao.estacao}</Badge>
                </Link>
              )}
              <button type="button" className="btn-secondary !py-1.5 text-sm lg:hidden" onClick={() => setVerDocumento(true)}>
                <PanelRightOpen className="h-4 w-4" aria-hidden />
                Documento
              </button>
              {inicial.conversa.podeExcluir && !excluida && (
                <button
                  type="button"
                  onClick={excluirConversa}
                  disabled={excluindo || respondendo || Boolean(etapa)}
                  aria-label="Excluir a conversa"
                  title="Excluir a conversa"
                  className="toque inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 transition hover:bg-red-50 hover:text-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/50 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-red-900/20 dark:hover:text-red-300"
                >
                  {excluindo ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Trash2 className="h-4 w-4" aria-hidden />}
                </button>
              )}
            </div>
          </div>
        </header>

        <div className="flex-1 space-y-5 py-4" aria-live="polite">
          {mensagens.map((m) =>
            m.papel === "registro" ? (
              <p key={m.id} className="text-center text-xs text-slate-500 dark:text-slate-400">
                {m.texto.split("\n")[0]} · {hora(m.criadoEm)}
              </p>
            ) : m.papel === "pessoa" ? (
              <div key={m.id} className="flex flex-col items-end">
                <p className="mb-1 text-xs text-slate-500 dark:text-slate-400">
                  {m.autorEmail === me.email ? "Você" : m.autorNome} · {hora(m.criadoEm)}
                </p>
                {m.texto && m.texto !== "(enviou arquivos)" && (
                  <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl bg-slate-100 px-4 py-2.5 text-sm text-slate-900 dark:bg-slate-700 dark:text-slate-100">{m.texto}</div>
                )}
                <Anexos ids={m.anexos} anexos={anexos} conversaId={id} />
              </div>
            ) : (
              <div key={m.id} className="text-sm leading-relaxed text-slate-800 dark:text-slate-200">
                <Texto texto={m.texto} />
                {m.cartoes.map((cid) => cartoes[cid] && <Cartao key={cid} cartao={cartoes[cid]} ocupado={cartaoOcupado === cid || respondendo} aoEscolher={(a) => escolher(cartoes[cid], a)} />)}
              </div>
            ),
          )}
          {parcial && (
            <div className="text-sm leading-relaxed text-slate-800 dark:text-slate-200">
              {parcial.texto ? <Texto texto={parcial.texto} /> : null}
              {parcial.situacao && (
                <p className="mt-1 flex items-center gap-2 text-slate-500 dark:text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  {parcial.situacao}
                </p>
              )}
              {parcial.cartoes.map((cid) => cartoes[cid] && <Cartao key={cid} cartao={cartoes[cid]} ocupado aoEscolher={() => undefined} />)}
            </div>
          )}
          <div ref={fim} />
        </div>

        <div ref={rodape} className="sticky bottom-0 bg-[var(--background)] pb-3 pt-1">
          {excluida && (
            <Alert tone="amber" className="mb-2">
              Esta conversa foi excluída.{" "}
              <Link href="/nova/proposta-ia" className="font-medium underline">
                Voltar para a Proposta com IA
              </Link>
            </Alert>
          )}
          {erro && !excluida && (
            <Alert tone="red" className="mb-2">
              {erro}
            </Alert>
          )}
          <Composer
            placeholder="Responda ou peça uma alteração"
            aoEnviar={(t, a, aceito) => enviar(t, a, [], aceito)}
            respondendo={respondendo}
            aoParar={() => cancelar.current?.abort()}
            bloqueado={excluida ? "Esta conversa foi excluída." : (etapa ?? outroEscrevendo)}
          />
        </div>
      </section>

      <aside className="hidden lg:block">
        <div className="sticky top-4 h-[calc(100dvh-6rem)] rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-800">{painel}</div>
      </aside>

      {verDocumento && (
        <div className="fixed inset-0 z-50 flex flex-col bg-white p-3 lg:hidden dark:bg-slate-900" role="dialog" aria-label="Documento">
          <button type="button" className="btn-secondary mb-2 self-end !py-1.5 text-sm" onClick={() => setVerDocumento(false)}>
            <X className="h-4 w-4" aria-hidden />
            Fechar
          </button>
          <div className="min-h-0 flex-1">{painel}</div>
        </div>
      )}
    </div>
  );
}
