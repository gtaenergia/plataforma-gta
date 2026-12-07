"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { somarDias } from "@/lib/capacidade/datas";
import type { Task } from "@/lib/tasks/types";
import { rotuloParaLancamento, tarefasParaLancamento } from "@/lib/tasks/selecao";

/**
 * Formulário de uma meta nova: descrição, tarefa opcional e, para a meta que
 * dura mais de um dia, o último dia ("Até"). Usado no dia e em cada dia do
 * planejamento da semana — por isso o `idBase`, que mantém os rótulos ligados
 * ao campo certo quando há sete formulários na mesma tela.
 */
export function NovaMeta({
  idBase, dia, tarefas, meEmail, onAdicionar, onRascunho, compacto = false,
}: {
  idBase: string;
  /** O dia de início da meta. */
  dia: string;
  tarefas: Task[];
  meEmail: string;
  /** `diaFim` vazio = meta de um dia só. */
  onAdicionar: (descricao: string, tarefaId: string, diaFim: string) => Promise<boolean>;
  /** A meta digitada e não incluída também se perde ao sair. */
  onRascunho: (temRascunho: boolean) => void;
  /** Sem a divisória de cima: dentro do cartão de um dia do planejamento. */
  compacto?: boolean;
}) {
  const [descricao, setDescricao] = useState("");
  const [tarefaId, setTarefaId] = useState("");
  const [ate, setAte] = useState("");
  const [enviando, setEnviando] = useState(false);
  useEffect(() => onRascunho(descricao.trim().length > 0), [descricao, onRascunho]);
  // Ao sair da tela (enviar o planejamento, trocar de semana), o texto vai
  // junto: sem avisar quem guardava o rascunho, o aviso de não salvo ficava
  // preso. Por ref, para a limpeza rodar só na saída — a função chega nova a
  // cada render, e limpar a cada troca dela alternaria o estado sem fim.
  const onRascunhoRef = useRef(onRascunho);
  useEffect(() => {
    onRascunhoRef.current = onRascunho;
  });
  useEffect(() => () => onRascunhoRef.current(false), []);

  /**
   * Minhas tarefas em aberto primeiro — é delas que sai a maior parte das metas.
   * A verificada fica de fora; a entregue fica, marcada (ver lib/tasks/selecao).
   */
  const { minhas, outras } = useMemo(() => tarefasParaLancamento(tarefas, meEmail), [tarefas, meEmail]);

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    if (!descricao.trim()) return;
    setEnviando(true);
    try {
      if (await onAdicionar(descricao.trim(), tarefaId, ate > dia ? ate : "")) {
        setDescricao("");
        setTarefaId("");
        setAte("");
      }
    } finally {
      setEnviando(false);
    }
  }

  function escolherTarefa(id: string) {
    setTarefaId(id);
    // Sem descrição ainda, o título da tarefa é o ponto de partida natural.
    const t = tarefas.find((x) => x.id === id);
    if (t && !descricao.trim()) setDescricao(t.titulo);
  }

  return (
    <form
      onSubmit={enviar}
      className={`grid grid-cols-1 gap-3 sm:grid-cols-6 lg:grid-cols-12 ${compacto ? "mt-3" : "mt-4 border-t border-slate-100 pt-4 dark:border-slate-700"}`}
    >
      <div className="sm:col-span-6 lg:col-span-5">
        <label className="field-label" htmlFor={idBase}>Nova meta</label>
        <input
          id={idBase}
          className="field-input"
          placeholder="Ex.: Fazer o orçamento de substituição das luminárias"
          value={descricao}
          onChange={(e) => setDescricao(e.target.value)}
        />
      </div>
      <div className="sm:col-span-3 lg:col-span-3">
        <label className="field-label" htmlFor={`${idBase}-tarefa`}>Tarefa</label>
        <select id={`${idBase}-tarefa`} className="field-input" value={tarefaId} onChange={(e) => escolherTarefa(e.target.value)}>
          <option value="">Sem tarefa vinculada</option>
          {minhas.length > 0 && (
            <optgroup label="Minhas tarefas">
              {minhas.map((t) => <option key={t.id} value={t.id}>{rotuloParaLancamento(t)}</option>)}
            </optgroup>
          )}
          {outras.length > 0 && (
            <optgroup label="Outras tarefas da equipe">
              {outras.map((t) => <option key={t.id} value={t.id}>{rotuloParaLancamento(t)}</option>)}
            </optgroup>
          )}
        </select>
      </div>
      <div className="sm:col-span-2 lg:col-span-2">
        {/* A meta que dura mais de um dia aparece em todos os dias do período; o resultado é indicado no último. */}
        <label className="field-label" htmlFor={`${idBase}-ate`}>Até (opcional)</label>
        <input
          id={`${idBase}-ate`}
          type="date"
          className="field-input"
          min={somarDias(dia, 1)}
          value={ate}
          onChange={(e) => setAte(e.target.value)}
          title="Último dia, para a meta que dura mais de um dia"
        />
      </div>
      <div className="flex items-end sm:col-span-1 lg:col-span-2">
        <button type="submit" className="btn-primary w-full" disabled={enviando || !descricao.trim() || (ate !== "" && ate <= dia)}>Adicionar</button>
      </div>
    </form>
  );
}
