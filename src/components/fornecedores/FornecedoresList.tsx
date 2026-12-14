"use client";

import { useEffect, useMemo, useState } from "react";
import { ExternalLink, Mail, MessageCircle, Pencil, Phone, Plus, Trash2 } from "lucide-react";
import { Campo } from "@/components/Campo";
import { Paginacao, usePaginacao } from "@/components/Paginacao";
import { Alert, Badge, EmptyState, Loading, SectionCard } from "@/components/ui";
import { useEdicaoPendente } from "@/components/useAvisoNaoSalvo";
import { UFS } from "@/lib/clientes/types";
import {
  CATEGORIAS_FORNECEDOR,
  cidadeUfFornecedor,
  fornecedorCasaCom,
  linkSite,
  linkTelefone,
  linkWhatsApp,
  type ContatoFornecedor,
  type Fornecedor,
} from "@/lib/fornecedores/types";

/**
 * O cadastro de fornecedores numa tela só: a busca em cima, o formulário quando
 * aberto e, embaixo, um cartão por fornecedor com os contatos à mão — ligar,
 * abrir o WhatsApp e mandar e-mail saem do próprio cartão, no celular também.
 *
 * Não há ficha separada, de propósito: quem abre esta tela quer um telefone, e
 * um clique a mais para chegar nele é o que faria a lista do WhatsApp continuar
 * ganhando do cadastro.
 */

type FormState = {
  nome: string;
  razaoSocial: string;
  documento: string;
  cidade: string;
  uf: string;
  site: string;
  categorias: string[];
  contatos: ContatoFornecedor[];
  condicoes: string;
  cotacao: string;
  observacoes: string;
};

const CONTATO_VAZIO: ContatoFornecedor = { nome: "", funcao: "", telefone: "", email: "" };

const formVazio = (): FormState => ({
  nome: "", razaoSocial: "", documento: "", cidade: "", uf: "", site: "", categorias: [],
  contatos: [{ ...CONTATO_VAZIO }], condicoes: "", cotacao: "", observacoes: "",
});

function paraForm(f: Fornecedor): FormState {
  return {
    nome: f.nome, razaoSocial: f.razaoSocial, documento: f.documento, cidade: f.cidade, uf: f.uf, site: f.site,
    categorias: [...f.categorias],
    // Sempre uma linha à vista para preencher.
    contatos: f.contatos.length > 0 ? f.contatos.map((c) => ({ ...c })) : [{ ...CONTATO_VAZIO }],
    condicoes: f.condicoes, cotacao: f.cotacao, observacoes: f.observacoes,
  };
}

const TITULO_SECAO = "mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400";

export function FornecedoresList({ podeExcluir }: { podeExcluir: boolean }) {
  const [fornecedores, setFornecedores] = useState<Fornecedor[]>([]);
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState<string | null>(null);

  const [busca, setBusca] = useState("");
  const [fCategoria, setFCategoria] = useState("");

  // Formulário: null = fechado; "novo" = criando; string(id) = editando.
  const [editando, setEditando] = useState<null | "novo" | string>(null);
  const [form, setForm] = useState<FormState>(formVazio);
  const [salvando, setSalvando] = useState(false);
  /** A recusa do formulário aparece junto dele, e não no topo da lista. */
  const [erroForm, setErroForm] = useState<string | null>(null);

  /** Cadastro em andamento — ver `useEdicaoPendente`. */
  const edicao = useEdicaoPendente();

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => {
    edicao.marcarEditado();
    setForm((f) => ({ ...f, [k]: v }));
  };
  const setContato = (i: number, campo: keyof ContatoFornecedor, v: string) =>
    set("contatos", form.contatos.map((c, j) => (j === i ? { ...c, [campo]: v } : c)));

  useEffect(() => {
    fetch("/api/fornecedores")
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error ?? "Falha ao carregar os fornecedores.");
        setFornecedores(d.fornecedores ?? []);
      })
      .catch((e) => setErro(e instanceof Error ? e.message : "Falha ao carregar os fornecedores."))
      .finally(() => setLoading(false));
  }, []);

  /** Só as categorias que têm fornecedor: o filtro não oferece o que não acha nada. */
  const categoriasEmUso = useMemo(() => {
    const emUso = new Set(fornecedores.flatMap((f) => f.categorias));
    return [...CATEGORIAS_FORNECEDOR.filter((c) => emUso.has(c)), ...[...emUso].filter((c) => !(CATEGORIAS_FORNECEDOR as readonly string[]).includes(c)).sort()];
  }, [fornecedores]);

  const filtrados = useMemo(
    () => fornecedores.filter((f) => (!fCategoria || f.categorias.includes(fCategoria)) && fornecedorCasaCom(f, busca)),
    [fornecedores, busca, fCategoria],
  );
  const { paginados, controles } = usePaginacao(filtrados);

  function abrirNovo() {
    setErroForm(null);
    setForm(formVazio());
    setEditando("novo");
  }
  function abrirEdicao(f: Fornecedor) {
    setErroForm(null);
    setForm(paraForm(f));
    setEditando(f.id);
    // O formulário abre no topo: sem rolar, quem tocou num cartão lá embaixo não o veria.
    requestAnimationFrame(() => document.getElementById("fornecedor-form")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }
  function fecharForm() {
    // Fechar o formulário encerra a edição — por salvamento ou por desistência.
    edicao.marcarSalvo();
    setEditando(null);
    setForm(formVazio());
    setErroForm(null);
  }

  async function salvar(e: React.FormEvent) {
    e.preventDefault();
    if (!form.nome.trim()) {
      setErroForm("Informe o nome do fornecedor.");
      return;
    }
    setErroForm(null);
    setSalvando(true);
    try {
      const criando = editando === "novo";
      const res = await fetch(criando ? "/api/fornecedores" : `/api/fornecedores/${editando}`, {
        method: criando ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Não foi possível salvar o fornecedor.");
      const salvo = data.fornecedor as Fornecedor;
      setFornecedores((prev) =>
        (criando ? [...prev, salvo] : prev.map((f) => (f.id === salvo.id ? salvo : f))).sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")),
      );
      fecharForm();
    } catch (err) {
      setErroForm(err instanceof Error ? err.message : "Não foi possível salvar o fornecedor.");
    } finally {
      setSalvando(false);
    }
  }

  async function excluir(f: Fornecedor) {
    if (!window.confirm(`Excluir o fornecedor “${f.nome}”? Os contatos dele também são apagados.`)) return;
    setErro(null);
    try {
      const res = await fetch(`/api/fornecedores/${f.id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Não foi possível excluir o fornecedor.");
      setFornecedores((prev) => prev.filter((x) => x.id !== f.id));
      if (editando === f.id) fecharForm();
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Não foi possível excluir o fornecedor.");
    }
  }

  if (loading) return <Loading>Carregando fornecedores…</Loading>;

  return (
    <div className="space-y-4">
      {erro && <Alert tone="red">{erro}</Alert>}

      {/* Busca e filtro */}
      <div className="flex flex-col gap-3 p-3 sm:flex-row sm:flex-wrap sm:items-end sm:p-4 card">
        <Campo className="flex-1 sm:min-w-[240px]" label="Buscar por nome, material, cidade ou contato">
          <input className="field-input" type="search" placeholder="Ex.: cabos Anápolis" value={busca} onChange={(e) => setBusca(e.target.value)} />
        </Campo>
        <Campo className="sm:min-w-[220px]" label="Categoria">
          <select className="field-input" value={fCategoria} onChange={(e) => setFCategoria(e.target.value)}>
            <option value="">Todas</option>
            {categoriasEmUso.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </Campo>
        {editando === null && (
          <button type="button" className="btn-primary whitespace-nowrap" onClick={abrirNovo}>
            <Plus className="h-4 w-4" aria-hidden /> Novo fornecedor
          </button>
        )}
      </div>

      {/* Formulário de cadastro/edição */}
      {editando !== null && (
        <div id="fornecedor-form" className="scroll-mt-4">
          <SectionCard
            title={editando === "novo" ? "Novo fornecedor" : "Editar fornecedor"}
            actions={<button type="button" className="btn-secondary !py-2 text-sm" onClick={fecharForm}>Cancelar</button>}
          >
            <form onSubmit={salvar} className="space-y-5">
              <div>
                <h3 className={TITULO_SECAO}>Empresa</h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-6">
                  <Campo className="sm:col-span-4" label="Nome *" hint="Como a equipe chama o fornecedor.">
                    <input className="field-input" value={form.nome} onChange={(e) => set("nome", e.target.value)} required autoFocus placeholder="Ex.: Elétrica Modelo" />
                  </Campo>
                  <Campo className="sm:col-span-2" label="CNPJ">
                    <input className="field-input" value={form.documento} onChange={(e) => set("documento", e.target.value)} placeholder="00.000.000/0000-00" />
                  </Campo>
                  <Campo className="sm:col-span-3" label="Razão social">
                    <input className="field-input" value={form.razaoSocial} onChange={(e) => set("razaoSocial", e.target.value)} />
                  </Campo>
                  <Campo className="sm:col-span-3" label="Site">
                    <input className="field-input" value={form.site} onChange={(e) => set("site", e.target.value)} placeholder="www.exemplo.com.br" inputMode="url" />
                  </Campo>
                  <Campo className="sm:col-span-4" label="Cidade">
                    <input className="field-input" value={form.cidade} onChange={(e) => set("cidade", e.target.value)} placeholder="Ex.: Anápolis" />
                  </Campo>
                  <Campo className="sm:col-span-2" label="UF">
                    <select className="field-input" value={form.uf} onChange={(e) => set("uf", e.target.value)}>
                      <option value="">—</option>
                      {UFS.map((u) => <option key={u} value={u}>{u}</option>)}
                    </select>
                  </Campo>
                </div>
              </div>

              <fieldset>
                <legend className={TITULO_SECAO}>O que fornece</legend>
                <div className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2 lg:grid-cols-3">
                  {CATEGORIAS_FORNECEDOR.map((c) => (
                    <label key={c} className="toque flex items-center gap-2 py-1 text-sm text-slate-700 dark:text-slate-300">
                      <input
                        type="checkbox"
                        className="h-4 w-4 rounded border-slate-300 text-gta-indigo focus:ring-gta-indigo dark:border-slate-600"
                        checked={form.categorias.includes(c)}
                        onChange={(e) => set("categorias", e.target.checked ? [...form.categorias, c] : form.categorias.filter((x) => x !== c))}
                      />
                      {c}
                    </label>
                  ))}
                </div>
              </fieldset>

              <div>
                <h3 className={TITULO_SECAO}>Contatos</h3>
                <div className="space-y-3">
                  {form.contatos.map((c, i) => (
                    <div key={i} className="subcard !p-3">
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                        <Campo className="sm:col-span-3" label="Nome">
                          <input className="field-input" value={c.nome} onChange={(e) => setContato(i, "nome", e.target.value)} placeholder="Ex.: Marcos" />
                        </Campo>
                        <Campo className="sm:col-span-3" label="Função">
                          <input className="field-input" value={c.funcao} onChange={(e) => setContato(i, "funcao", e.target.value)} placeholder="Ex.: Vendedor" />
                        </Campo>
                        <Campo className="sm:col-span-3" label="Telefone / WhatsApp">
                          <input className="field-input" type="tel" value={c.telefone} onChange={(e) => setContato(i, "telefone", e.target.value)} placeholder="(62) 99999-0000" />
                        </Campo>
                        <Campo className="sm:col-span-3" label="E-mail">
                          <input className="field-input" type="email" value={c.email} onChange={(e) => setContato(i, "email", e.target.value)} placeholder="vendas@exemplo.com.br" />
                        </Campo>
                      </div>
                      {form.contatos.length > 1 && (
                        <div className="mt-2 flex justify-end">
                          <button type="button" className="btn-link-danger text-xs" onClick={() => set("contatos", form.contatos.filter((_, j) => j !== i))}>
                            Remover este contato
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
                <button type="button" className="btn-link mt-2 text-sm" onClick={() => set("contatos", [...form.contatos, { ...CONTATO_VAZIO }])}>
                  + Adicionar contato
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                <Campo label="Condições comerciais" hint="Prazo de entrega, pedido mínimo, formas de pagamento, frete.">
                  <textarea className="field-input min-h-[90px]" value={form.condicoes} onChange={(e) => set("condicoes", e.target.value)} />
                </Campo>
                <Campo label="Como pedir cotação" hint="Por onde pedir (site, e-mail, WhatsApp) e o passo a passo, quando houver.">
                  <textarea className="field-input min-h-[90px]" value={form.cotacao} onChange={(e) => set("cotacao", e.target.value)} />
                </Campo>
              </div>
              <Campo label="Observações">
                <textarea className="field-input min-h-[70px]" value={form.observacoes} onChange={(e) => set("observacoes", e.target.value)} placeholder="Marcas que trabalha, atendimento, o que mais valer anotar…" />
              </Campo>

              {erroForm && <Alert tone="red">{erroForm}</Alert>}
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <button type="button" className="btn-secondary" onClick={fecharForm} disabled={salvando}>Cancelar</button>
                <button type="submit" className="btn-primary" disabled={salvando}>
                  {salvando ? "Salvando…" : editando === "novo" ? "Cadastrar fornecedor" : "Salvar alterações"}
                </button>
              </div>
            </form>
          </SectionCard>
        </div>
      )}

      <div className="subtitle">
        {filtrados.length} de {fornecedores.length} {fornecedores.length === 1 ? "fornecedor" : "fornecedores"}
      </div>

      {filtrados.length === 0 ? (
        <EmptyState>
          {fornecedores.length === 0
            ? "Nenhum fornecedor cadastrado ainda. Use “Novo fornecedor” para incluir o primeiro."
            : "Nenhum fornecedor corresponde à busca."}
        </EmptyState>
      ) : (
        <ul className="space-y-3">
          {paginados.map((f) => (
            <li key={f.id}>
              <CartaoFornecedor f={f} podeExcluir={podeExcluir} onEditar={() => abrirEdicao(f)} onExcluir={() => excluir(f)} />
            </li>
          ))}
        </ul>
      )}

      <Paginacao {...controles} />
    </div>
  );
}

function CartaoFornecedor({
  f, podeExcluir, onEditar, onExcluir,
}: {
  f: Fornecedor;
  podeExcluir: boolean;
  onEditar: () => void;
  onExcluir: () => void;
}) {
  const local = cidadeUfFornecedor(f);
  const site = linkSite(f.site);
  const identificacao = [f.razaoSocial, f.documento].filter(Boolean).join(" · ");
  return (
    <article className="p-4 card sm:p-5">
      {/* Sem quebra de linha: com o nome comprido, os botões desciam sozinhos para a linha de baixo. */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold text-gta-navy dark:text-slate-100">{f.nome}</h3>
          {(local || identificacao) && (
            <p className="mt-0.5 text-sm text-slate-600 dark:text-slate-300">{[local, identificacao].filter(Boolean).join(" · ")}</p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" className="icon-btn" onClick={onEditar} aria-label={`Editar o fornecedor ${f.nome}`} title="Editar">
            <Pencil className="h-4 w-4" aria-hidden />
          </button>
          {podeExcluir && (
            <button type="button" className="icon-btn" onClick={onExcluir} aria-label={`Excluir o fornecedor ${f.nome}`} title="Excluir">
              <Trash2 className="h-4 w-4" aria-hidden />
            </button>
          )}
        </div>
      </div>

      {(f.categorias.length > 0 || f.site) && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {f.categorias.map((c) => <Badge key={c} tone="indigo">{c}</Badge>)}
          {f.site &&
            (site ? (
              <a href={site} target="_blank" rel="noopener noreferrer" className="btn-link inline-flex items-center gap-1 text-xs">
                <ExternalLink className="h-3.5 w-3.5" aria-hidden /> {f.site}
              </a>
            ) : (
              <span className="hint">{f.site}</span>
            ))}
        </div>
      )}

      {f.contatos.length > 0 ? (
        <ul className="mt-3 divide-y divide-slate-200 border-t border-slate-200 dark:divide-slate-700 dark:border-slate-700">
          {f.contatos.map((c, i) => <LinhaContato key={i} c={c} fornecedor={f.nome} />)}
        </ul>
      ) : (
        <p className="mt-3 hint">Nenhum contato cadastrado.</p>
      )}

      <Texto rotulo="Condições comerciais" valor={f.condicoes} />
      <Texto rotulo="Como pedir cotação" valor={f.cotacao} />
      <Texto rotulo="Observações" valor={f.observacoes} />
    </article>
  );
}

/** Um contato, com os três caminhos até ele. O número aparece escrito: às vezes só se quer copiá-lo. */
function LinhaContato({ c, fornecedor }: { c: ContatoFornecedor; fornecedor: string }) {
  const quem = c.nome || c.funcao || fornecedor;
  const tel = linkTelefone(c.telefone);
  const zap = linkWhatsApp(c.telefone);
  const acao = "btn-secondary !px-2.5 !py-1.5 text-xs";
  return (
    <li className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-sm text-gta-navy dark:text-slate-100">
          <span className="font-medium">{c.nome || "Contato"}</span>
          {c.funcao && <span className="text-slate-600 dark:text-slate-400"> · {c.funcao}</span>}
        </p>
        {(c.telefone || c.email) && (
          <p className="hint break-all">{[c.telefone, c.email].filter(Boolean).join(" · ")}</p>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        {tel && (
          <a href={tel} className={acao} aria-label={`Ligar para ${quem}`}>
            <Phone className="h-3.5 w-3.5" aria-hidden /> Ligar
          </a>
        )}
        {zap && (
          <a href={zap} target="_blank" rel="noopener noreferrer" className={acao} aria-label={`Abrir o WhatsApp de ${quem}`}>
            <MessageCircle className="h-3.5 w-3.5" aria-hidden /> WhatsApp
          </a>
        )}
        {c.email && (
          <a href={`mailto:${c.email}`} className={acao} aria-label={`Enviar e-mail para ${quem}`}>
            <Mail className="h-3.5 w-3.5" aria-hidden /> E-mail
          </a>
        )}
      </div>
    </li>
  );
}

function Texto({ rotulo, valor }: { rotulo: string; valor: string }) {
  if (!valor) return null;
  return (
    <div className="mt-3">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{rotulo}</p>
      <p className="mt-0.5 whitespace-pre-wrap text-sm text-slate-700 dark:text-slate-300">{valor}</p>
    </div>
  );
}
