"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { somarDias } from "@/lib/capacidade/datas";
import { ehVariosDias, type Meta, type UpdateMetaInput } from "@/lib/expediente/types";
import { rotuloParaLancamento, tarefasParaLancamento } from "@/lib/tasks/selecao";
import type { Task } from "@/lib/tasks/types";
import { dataCompletaParaGravar } from "./comum";

/**
 * Editar uma meta já incluída: descrição, tarefa e o último dia (o período da
 * meta de vários dias). Usado no planejamento da semana, onde a meta aparece
 * numa linha só, sem os campos abertos da tela do dia.
 *
 * Só o que mudou vai ao servidor. A tarefa da meta com horas apontadas não
 * troca (as horas ficariam com a antiga — a rota também recusa), e o último dia
 * passa pelas mesmas conferências da rota: dia encerrado e dia com horas fora
 * do período.
 */
export function EdicaoMeta({
  meta, tarefas, meEmail, temLancamento, onGravar, onFechar, onRascunho, idBase = `editar-${meta.id}`,
}: {
  meta: Meta;
  /** Prefixo dos ids dos campos: a meta de vários dias pode ter um painel em cada dia do planejamento. */
  idBase?: string;
  tarefas: Task[];
  meEmail: string;
  /** Há lançamento ligado à meta: a tarefa fica travada. */
  temLancamento: boolean;
  /** Devolve a recusa do servidor, ou null quando gravou. */
  onGravar: (patch: UpdateMetaInput) => Promise<string | null>;
  onFechar: () => void;
  onRascunho: (temRascunho: boolean) => void;
}) {
  const fimAtual = ehVariosDias(meta) ? meta.diaFim : "";
  const [descricao, setDescricao] = useState(meta.descricao);
  const [tarefaId, setTarefaId] = useState(meta.tarefaId);
  const [ate, setAte] = useState(fimAtual);
  const [gravando, setGravando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const { minhas, outras } = useMemo(() => tarefasParaLancamento(tarefas, meEmail), [tarefas, meEmail]);
  // A tarefa atual pode não estar nas listas (já verificada, por exemplo): sem
  // ela entre as opções, o campo mostraria "Sem tarefa" e a gravação a apagaria.
  const atualForaDaLista =
    meta.tarefaId && !minhas.some((t) => t.id === meta.tarefaId) && !outras.some((t) => t.id === meta.tarefaId)
      ? tarefas.find((t) => t.id === meta.tarefaId) ?? null
      : null;

  const limpa = descricao.trim();
  // "" ou o próprio dia de início = meta de um dia só.
  const fimNovo = ate && ate !== meta.dia ? ate : "";
  const patch: UpdateMetaInput = {};
  if (limpa && limpa !== meta.descricao) patch.descricao = limpa;
  if (tarefaId !== meta.tarefaId) patch.tarefaId = tarefaId;
  if (fimNovo !== fimAtual) patch.diaFim = fimNovo;
  const mudou = Object.keys(patch).length > 0;
  const dataValida = ate === "" || dataCompletaParaGravar(ate, meta.dia);
  const valido = limpa.length > 0 && dataValida;

  useEffect(() => onRascunho(mudou), [mudou, onRascunho]);
  // Ao fechar o painel, o rascunho vai junto — ver o mesmo cuidado em NovaMeta.
  const onRascunhoRef = useRef(onRascunho);
  useEffect(() => {
    onRascunhoRef.current = onRascunho;
  });
  useEffect(() => () => onRascunhoRef.current(false), []);

  async function gravar(e: React.FormEvent) {
    e.preventDefault();
    if (!mudou || !valido) return;
    setErro(null);
    setGravando(true);
    try {
      const recusa = await onGravar(patch);
      if (recusa) setErro(recusa);
      else onFechar();
    } finally {
      setGravando(false);
    }
  }

  return (
    <form onSubmit={gravar} className="subcard-destaque mt-2 space-y-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-6">
        <div className="sm:col-span-6">
          <label className="field-label" htmlFor={idBase}>Descrição</label>
          <input id={idBase} className="field-input" value={descricao} onChange={(e) => setDescricao(e.target.value)} autoFocus />
          {!limpa && <p className="field-error">Descreva a meta.</p>}
        </div>
        <div className="sm:col-span-4">
          <label className="field-label" htmlFor={`${idBase}-tarefa`}>Tarefa</label>
          <select
            id={`${idBase}-tarefa`}
            className="field-input"
            value={tarefaId}
            onChange={(e) => setTarefaId(e.target.value)}
            disabled={temLancamento}
          >
            <option value="">Sem tarefa vinculada</option>
            {atualForaDaLista && <option value={atualForaDaLista.id}>{rotuloParaLancamento(atualForaDaLista)}</option>}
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
          {temLancamento && <p className="hint">A meta tem horas apontadas: a tarefa dela não pode ser trocada.</p>}
        </div>
        <div className="sm:col-span-2">
          <label className="field-label" htmlFor={`${idBase}-ate`}>Até (opcional)</label>
          <input
            id={`${idBase}-ate`}
            type="date"
            className="field-input"
            min={somarDias(meta.dia, 1)}
            value={ate}
            onChange={(e) => setAte(e.target.value)}
            title="Último dia, para a meta que dura mais de um dia"
          />
        </div>
      </div>
      <p className="hint">
        Com o campo Até vazio, a meta é de um dia só. A meta de vários dias aparece em todos os dias do período, e o resultado é indicado no último dia.
      </p>
      {erro && <p className="field-error" role="alert">{erro}</p>}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" className="btn-secondary" onClick={onFechar} disabled={gravando}>Fechar</button>
        <button type="submit" className="btn-primary" disabled={gravando || !mudou || !valido}>
          {gravando ? "Gravando…" : "Gravar alterações"}
        </button>
      </div>
    </form>
  );
}
