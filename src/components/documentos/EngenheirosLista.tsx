"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy, Pencil, X } from "lucide-react";
import { CopyButton } from "@/components/CopyButton";
import { Alert, SectionCard } from "@/components/ui";
import { CAMPOS_DA_FICHA, carimbo, qualificacao, type CampoDaFicha, type DadosDaFicha, type Engenheiro } from "@/lib/documentos/engenheiros";

/**
 * As fichas dos engenheiros: os dados para a qualificação de uma procuração e
 * para o carimbo, cada um com botão de copiar. Todos veem; só o administrador
 * cadastra, corrige e exclui.
 */

const ROTULO: Record<CampoDaFicha, string> = {
  nome: "Nome completo",
  profissao: "Profissão (como no carimbo)",
  nacionalidade: "Nacionalidade",
  estadoCivil: "Estado civil",
  cpf: "CPF",
  rg: "RG e órgão emissor",
  crea: "Registro no CREA",
  rnp: "RNP",
  endereco: "Endereço completo",
  email: "E-mail",
  telefone: "Telefone",
};

const EXEMPLO: Record<CampoDaFicha, string> = {
  nome: "Ex.: João Pereira da Silva",
  profissao: "Engenheiro eletricista",
  nacionalidade: "brasileiro",
  estadoCivil: "casado",
  cpf: "000.000.000-00",
  rg: "1234567 SSP/GO",
  crea: "CREA-GO nº 1018765432/D",
  rnp: "1018765432",
  endereco: "Rua 10, nº 100, Setor Central, Goiânia/GO, CEP 74000-000",
  email: "nome@exemplo.com.br",
  telefone: "(62) 99999-0000",
};

/** Os campos mostrados na ficha (o nome e a profissão já estão no título). */
const CAMPOS_DO_CARTAO: CampoDaFicha[] = ["cpf", "rg", "crea", "rnp", "nacionalidade", "estadoCivil", "endereco", "email", "telefone"];

const ordenar = (lista: Engenheiro[]) => [...lista].sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));

export function EngenheirosLista({ inicial, podeEditar }: { inicial: Engenheiro[]; podeEditar: boolean }) {
  const [engenheiros, setEngenheiros] = useState(inicial);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [editando, setEditando] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  /** Grava a ficha (nova ou corrigida) e devolve a gravada, ou null com o erro já na tela. */
  async function gravar(url: string, metodo: "POST" | "PATCH", dados: DadosDaFicha): Promise<Engenheiro | null> {
    setOcupado(true);
    setErro(null);
    setAviso(null);
    try {
      const res = await fetch(url, { method: metodo, headers: { "Content-Type": "application/json" }, body: JSON.stringify(dados) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErro(data.error ?? "Não foi possível gravar a ficha.");
        return null;
      }
      return data.engenheiro as Engenheiro;
    } catch {
      setErro("Sem conexão com o servidor. A ficha não foi gravada.");
      return null;
    } finally {
      setOcupado(false);
    }
  }

  async function excluir(e: Engenheiro) {
    if (!confirm(`Excluir a ficha de ${e.nome}?`)) return;
    setOcupado(true);
    setErro(null);
    setAviso(null);
    try {
      const res = await fetch(`/api/engenheiros/${e.id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Não foi possível excluir a ficha.");
      setEngenheiros((l) => l.filter((x) => x.id !== e.id));
      setAviso("Ficha excluída.");
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Não foi possível excluir a ficha.");
    } finally {
      setOcupado(false);
    }
  }

  return (
    <SectionCard title="Engenheiros" subtitle="Dados para a qualificação em procurações e para o carimbo das pranchas.">
      {erro && <Alert tone="red" className="mb-3">{erro}</Alert>}
      <p className="text-sm text-slate-700 dark:text-slate-300" role="status" aria-live="polite">{aviso}</p>

      {engenheiros.length === 0 ? (
        <p className="hint">
          {podeEditar ? "Nenhum engenheiro cadastrado ainda. Use o formulário abaixo para cadastrar o primeiro." : "Nenhum engenheiro cadastrado ainda."}
        </p>
      ) : (
        <ul className="space-y-3">
          {engenheiros.map((e) => (
            <li key={e.id} className="subcard !p-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <p className="font-medium text-gta-navy dark:text-slate-100">{e.nome}</p>
                  {e.profissao && <p className="text-sm text-slate-700 dark:text-slate-300">{e.profissao}</p>}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1">
                  <CopyButton label="Copiar qualificação" text={() => qualificacao(e)} />
                  <CopyButton label="Copiar carimbo" text={() => carimbo(e)} />
                  {podeEditar && (
                    <>
                      <button
                        type="button"
                        className="icon-btn icon-btn-neutro"
                        onClick={() => { setErro(null); setEditando(editando === e.id ? null : e.id); }}
                        aria-expanded={editando === e.id}
                        aria-label={`Editar a ficha de ${e.nome}`}
                        title="Editar a ficha"
                      >
                        <Pencil className="h-4 w-4" aria-hidden />
                      </button>
                      <button type="button" className="icon-btn" onClick={() => excluir(e)} disabled={ocupado} aria-label={`Excluir a ficha de ${e.nome}`} title="Excluir a ficha">
                        <X className="h-4 w-4" aria-hidden />
                      </button>
                    </>
                  )}
                </div>
              </div>

              <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                {CAMPOS_DO_CARTAO.filter((c) => e[c]).map((c) => (
                  <div key={c} className={c === "endereco" ? "min-w-0 sm:col-span-2" : "min-w-0"}>
                    <dt className="text-xs text-slate-500 dark:text-slate-400">{ROTULO[c]}</dt>
                    <dd className="flex items-start gap-1.5 text-slate-800 dark:text-slate-200">
                      <span className="min-w-0 break-words">{e[c]}</span>
                      <CopiarCampo valor={e[c]} rotulo={ROTULO[c]} />
                    </dd>
                  </div>
                ))}
              </dl>

              {podeEditar && editando === e.id && (
                <FormularioFicha
                  key={e.atualizadoEm}
                  idBase={`ficha-${e.id}`}
                  ficha={e}
                  ocupado={ocupado}
                  onFechar={() => setEditando(null)}
                  onGravar={async (dados) => {
                    const gravado = await gravar(`/api/engenheiros/${e.id}`, "PATCH", dados);
                    if (!gravado) return false;
                    setEngenheiros((l) => ordenar(l.map((x) => (x.id === gravado.id ? gravado : x))));
                    setEditando(null);
                    setAviso("Ficha atualizada.");
                    return true;
                  }}
                />
              )}
            </li>
          ))}
        </ul>
      )}

      {podeEditar && (
        <div className="mt-5 border-t border-slate-200 pt-4 dark:border-slate-700">
          <h3 className="text-sm font-semibold text-gta-navy dark:text-slate-100">Cadastrar engenheiro</h3>
          <FormularioFicha
            idBase="ficha-nova"
            ocupado={ocupado}
            onGravar={async (dados) => {
              const gravado = await gravar("/api/engenheiros", "POST", dados);
              if (!gravado) return false;
              setEngenheiros((l) => ordenar([...l, gravado]));
              setAviso("Ficha cadastrada.");
              return true;
            }}
          />
        </div>
      )}
    </SectionCard>
  );
}

/** Ícone de copiar ao lado de um campo, com o "copiado" no próprio ícone. */
function CopiarCampo({ valor, rotulo }: { valor: string; rotulo: string }) {
  const [copiado, setCopiado] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  async function copiar() {
    try {
      await navigator.clipboard.writeText(valor);
    } catch {
      return;
    }
    setCopiado(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopiado(false), 1500);
  }

  return (
    <button
      type="button"
      onClick={copiar}
      className="shrink-0 rounded p-0.5 text-slate-400 hover:text-gta-indigo dark:text-slate-500 dark:hover:text-indigo-300"
      aria-label={copiado ? `${rotulo} copiado` : `Copiar ${rotulo}`}
      title={copiado ? "Copiado" : "Copiar"}
    >
      {copiado ? <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
    </button>
  );
}

/** Todos os campos da ficha. Só o nome é obrigatório. */
function FormularioFicha({
  idBase, ficha, ocupado, onGravar, onFechar,
}: {
  idBase: string;
  ficha?: Engenheiro;
  ocupado: boolean;
  /** true = gravou (o formulário de cadastro se limpa). */
  onGravar: (dados: DadosDaFicha) => Promise<boolean>;
  onFechar?: () => void;
}) {
  const ref = useRef<HTMLFormElement>(null);
  return (
    <form
      ref={ref}
      className={ficha ? "subcard-destaque mt-3 space-y-3" : "mt-3 space-y-3"}
      onSubmit={async (ev) => {
        ev.preventDefault();
        const form = new FormData(ev.currentTarget);
        const dados = Object.fromEntries(CAMPOS_DA_FICHA.map((c) => [c, String(form.get(c) ?? "")])) as DadosDaFicha;
        if ((await onGravar(dados)) && !ficha) ref.current?.reset();
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {CAMPOS_DA_FICHA.map((c) => (
          <div key={c} className={c === "endereco" ? "sm:col-span-2" : undefined}>
            <label className="field-label" htmlFor={`${idBase}-${c}`}>{ROTULO[c]}</label>
            <input
              id={`${idBase}-${c}`}
              name={c}
              type={c === "email" ? "email" : c === "telefone" ? "tel" : "text"}
              inputMode={c === "cpf" ? "numeric" : undefined}
              className="field-input"
              defaultValue={ficha?.[c] ?? ""}
              required={c === "nome"}
              placeholder={EXEMPLO[c]}
            />
          </div>
        ))}
      </div>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {onFechar && <button type="button" className="btn-secondary" onClick={onFechar} disabled={ocupado}>Fechar</button>}
        <button type="submit" className="btn-primary" disabled={ocupado}>
          {ocupado ? "Gravando…" : ficha ? "Gravar alterações" : "Cadastrar engenheiro"}
        </button>
      </div>
    </form>
  );
}
