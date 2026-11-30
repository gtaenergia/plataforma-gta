"use client";

import { useEffect, useRef, useState } from "react";
import { Alert, Marca, Segmented } from "@/components/ui";
import { fmtDiaMes } from "@/lib/capacidade/datas";
import type { SituacaoNoPlano } from "@/lib/expediente/regras";
import {
  ehYmdReal,
  motivoAlteracaoLabel,
  motivoExigeDetalhe,
  motivosPara,
  type Meta,
  type MotivoAlteracao,
  type UsoMotivo,
} from "@/lib/expediente/types";
import { TOM_STATUS, ymdLocal } from "./comum";

/**
 * As alterações no planejamento vistas da tela: o painel que muda a meta de dia
 * ou a cancela, os botões de motivo e as marcas que o planejado deixa na meta.
 * Usado no dia, no planejamento da semana e na grade semanal, para as três
 * dizerem a mesma coisa da mesma meta.
 */

export type AcaoAlteracao = "mudar_dia" | "cancelar";

/** A reativação sem resposta do servidor (rede caída), no dia e no planejamento. */
export const SEM_CONEXAO_REATIVAR = "Não foi possível reativar a meta. Verifique a conexão e tente novamente.";

/**
 * Os motivos com um toque, em botões que quebram linha: num alternador de uma
 * linha só, os sete motivos não cabem nos 360px do celular. `opcional` deixa
 * desmarcar tocando de novo — é o "Motivo (opcional)" do encerramento.
 */
export function BotoesMotivo({
  uso, value, onChange, rotuloId, opcional = false,
}: {
  uso: UsoMotivo;
  value: MotivoAlteracao | "";
  onChange: (m: MotivoAlteracao | "") => void;
  /** Id do rótulo visível do grupo. */
  rotuloId: string;
  opcional?: boolean;
}) {
  return (
    <div role="group" aria-labelledby={rotuloId} className="flex flex-wrap gap-2">
      {motivosPara(uso).map((m) => (
        <button
          key={m.value}
          type="button"
          aria-pressed={value === m.value}
          onClick={() => onChange(opcional && value === m.value ? "" : m.value)}
          className="segmented-item toque border border-slate-200 text-xs dark:border-slate-700"
        >
          {m.label}
        </button>
      ))}
    </div>
  );
}

/**
 * "Não planejada", "Remanejada de 23/10 · motivo" e "Planejado como: …", para o
 * contêiner de marcas da meta (um flex que quebra linha). A cancelada não leva
 * "Não planejada": ela já aparece como cancelada, e fica fora dos imprevistos.
 */
export function MarcasDoPlano({ meta, situacao }: { meta: Meta; situacao: SituacaoNoPlano }) {
  const { remanejada } = situacao;
  return (
    <>
      {situacao.naoPlanejada && meta.status !== "cancelada" && <Marca tone="indigo">Não planejada</Marca>}
      {remanejada && (
        <span className="hint">
          Remanejada de {fmtDiaMes(remanejada.de)}
          {remanejada.motivo && ` · ${motivoAlteracaoLabel(remanejada.motivo)}`}
        </span>
      )}
      {situacao.planejadoComo && <span className="hint">Planejado como: {situacao.planejadoComo}</span>}
    </>
  );
}

/** "às 09:12" no próprio dia da meta; "em 25/10 às 09:12" quando o registro é de outro dia. */
function quandoRegistrada(iso: string, dia: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hora = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  const diaRegistro = ymdLocal(d);
  return diaRegistro === dia ? `às ${hora}` : `em ${fmtDiaMes(diaRegistro)} às ${hora}`;
}

/**
 * "Cancelada · Solicitação do cliente · registrada às 09:12" e o detalhe. A
 * descrição riscada fica com quem desenha o cartão.
 */
export function LinhaCancelada({ meta, situacao }: { meta: Meta; situacao: SituacaoNoPlano }) {
  const quando = situacao.cancelamento ? quandoRegistrada(situacao.cancelamento.criadoEm, meta.dia) : "";
  const partes = [motivoAlteracaoLabel(meta.motivo), quando && `registrada ${quando}`].filter(Boolean);
  return (
    <>
      <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-sm">
        <Marca tone={TOM_STATUS.cancelada}>Cancelada</Marca>
        {partes.length > 0 && <span className="text-slate-700 dark:text-slate-300">· {partes.join(" · ")}</span>}
      </p>
      {meta.observacao && <p className="mt-0.5 hint">Detalhe: {meta.observacao}</p>}
    </>
  );
}

/** Texto de apoio do Detalhe: quem pediu é o que quem acompanha a equipe vai perguntar. */
function apoioDoDetalhe(motivo: MotivoAlteracao | ""): string {
  if (motivo === "cliente") return "Informe quem solicitou. Ex.: pedido do gestor do contrato.";
  if (motivo === "prioridade") return "Informe quem redefiniu a prioridade.";
  if (motivoExigeDetalhe(motivo)) return "Obrigatório em Outro motivo.";
  return "";
}

/**
 * O painel aberto sob a meta: "Mudar de dia" ou "Cancelar meta".
 *
 * O motivo só é pedido quando a meta está no planejamento fixo e o destino não
 * é o dia planejado — a volta ao planejado não é alteração, e a meta fora do
 * plano muda de dia como antes. Cancelar sempre pede o motivo: é ele que separa
 * a força maior da meta lançada por engano.
 *
 * A tela confere o mínimo para responder na hora; a regra é do servidor, e a
 * recusa dele aparece aqui mesmo, junto do botão tocado — no alerta do topo, no
 * celular, ela ficaria fora da tela.
 *
 * O aviso de saída (useAvisoNaoSalvo) fica com a tela que abre o painel, como no
 * NovaMeta: com um aviso aqui e outro lá, a pessoa responderia a mesma pergunta
 * duas vezes ao sair.
 */
export function AlteracaoMeta({
  meta, acaoInicial, podeMudarDia, semMudarDia, semCancelar = "", situacao, sugestao, hoje, aviso, onConcluido, onFechar, onRascunho,
}: {
  meta: Meta;
  acaoInicial: AcaoAlteracao;
  podeMudarDia: boolean;
  /** Por que "Mudar de dia" não está disponível, quando só resta cancelar. */
  semMudarDia?: string;
  /** Por que o cancelamento ainda não pode ser confirmado (o cronômetro corre na meta). */
  semCancelar?: string;
  situacao: SituacaoNoPlano;
  /** A "Nova data" sugerida. */
  sugestao: string;
  hoje: string;
  /** Mensagem que abriu o painel — a recusa da exclusão, por exemplo. */
  aviso?: string;
  /** A alteração foi gravada; a meta pode ter mudado de dia. */
  onConcluido: (meta: Meta) => void | Promise<void>;
  onFechar: () => void;
  onRascunho: (temRascunho: boolean) => void;
}) {
  const [acao, setAcao] = useState<AcaoAlteracao>(podeMudarDia ? acaoInicial : "cancelar");
  const [dia, setDia] = useState(sugestao);
  const [motivo, setMotivo] = useState<MotivoAlteracao | "">("");
  const [detalhe, setDetalhe] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const idBase = `alteracao-${meta.id}`;

  // Pela referência, e não pela dependência: a tela costuma passar uma função
  // nova a cada desenho, e o efeito avisaria de novo a cada vez.
  const avisar = useRef(onRascunho);
  useEffect(() => {
    avisar.current = onRascunho;
  });
  const sujo = motivo !== "" || detalhe.trim() !== "" || (acao === "mudar_dia" && dia !== sugestao);
  useEffect(() => {
    avisar.current(sujo);
  }, [sujo]);
  useEffect(() => () => avisar.current(false), []);

  const precisaMotivo = acao === "cancelar" || (situacao.noPlano && dia !== situacao.diaPlanejado);
  const uso: UsoMotivo = acao === "cancelar" ? "cancelar" : "mudar_dia";

  function trocarAcao(nova: AcaoAlteracao) {
    setAcao(nova);
    setErro(null);
    // "Lançada por engano" só existe no cancelamento, "Condição climática" só na
    // mudança de dia: o motivo que não vale na outra ação não fica escolhido.
    const usoNovo: UsoMotivo = nova === "cancelar" ? "cancelar" : "mudar_dia";
    if (motivo && !motivosPara(usoNovo).some((m) => m.value === motivo)) setMotivo("");
  }

  /** O que falta, com as mesmas palavras da recusa do servidor. */
  function falta(): string | null {
    if (acao === "cancelar" && semCancelar) return semCancelar;
    if (acao === "mudar_dia") {
      if (!ehYmdReal(dia)) return "Informe a nova data.";
      if (dia < hoje) return "A nova data não pode ser anterior a hoje.";
      if (dia === meta.dia) return "Escolha uma data diferente da atual.";
    }
    if (precisaMotivo && !motivo) {
      return acao === "cancelar" ? "Informe o motivo do cancelamento." : "Informe o motivo: a meta faz parte do planejamento enviado.";
    }
    if (precisaMotivo && motivoExigeDetalhe(motivo) && !detalhe.trim()) return "Descreva o motivo.";
    return null;
  }

  async function confirmar() {
    const pendente = falta();
    if (pendente) {
      setErro(pendente);
      return;
    }
    setErro(null);
    setEnviando(true);
    try {
      const corpo =
        acao === "cancelar"
          ? { acao, motivo, detalhe: detalhe.trim() }
          : { acao, dia, motivo: precisaMotivo ? motivo : "", detalhe: precisaMotivo ? detalhe.trim() : "" };
      const res = await fetch(`/api/expediente/metas/${meta.id}/alteracao`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(corpo),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErro(data.error ?? "Não foi possível registrar a alteração.");
        return;
      }
      avisar.current(false);
      await onConcluido(data.meta);
    } catch {
      // Sem resposta (rede caída): sem isto, o botão voltaria a "Confirmar" sem
      // dizer nada, e a pessoa não saberia se a alteração foi registrada.
      setErro("Não foi possível registrar a alteração. Verifique a conexão e tente novamente.");
    } finally {
      setEnviando(false);
    }
  }

  return (
    <div className="subcard-destaque mt-3 space-y-3">
      {podeMudarDia ? (
        <Segmented
          value={acao}
          onChange={trocarAcao}
          aria="Alteração da meta"
          options={[
            { value: "mudar_dia", label: "Mudar de dia" },
            { value: "cancelar", label: "Cancelar meta" },
          ]}
        />
      ) : (
        <p className="text-sm font-medium text-gta-navy dark:text-slate-100">Cancelar meta</p>
      )}
      {aviso && <p className="text-sm text-slate-700 dark:text-slate-300">{aviso}</p>}
      {!podeMudarDia && semMudarDia && <p className="hint">{semMudarDia}</p>}

      {acao === "mudar_dia" && (
        <div className="sm:max-w-xs">
          <label className="field-label" htmlFor={`${idBase}-dia`}>Nova data</label>
          <input
            id={`${idBase}-dia`}
            type="date"
            className="field-input"
            min={hoje}
            value={dia}
            onChange={(e) => setDia(e.target.value)}
          />
          {situacao.noPlano && dia === situacao.diaPlanejado && (
            <p className="mt-1 hint">É o dia planejado: a volta dispensa o motivo.</p>
          )}
        </div>
      )}

      {precisaMotivo && (
        <>
          <div>
            <span id={`${idBase}-motivo`} className="field-label">Motivo</span>
            <BotoesMotivo uso={uso} value={motivo} onChange={setMotivo} rotuloId={`${idBase}-motivo`} />
          </div>
          <div>
            <label className="field-label" htmlFor={`${idBase}-detalhe`}>
              {motivoExigeDetalhe(motivo) ? "Detalhe" : "Detalhe (opcional)"}
            </label>
            <input
              id={`${idBase}-detalhe`}
              className="field-input"
              maxLength={500}
              value={detalhe}
              onChange={(e) => setDetalhe(e.target.value)}
            />
            {apoioDoDetalhe(motivo) && <p className="mt-1 hint">{apoioDoDetalhe(motivo)}</p>}
          </div>
        </>
      )}

      {acao === "cancelar" && semCancelar && <Alert tone="amber">{semCancelar}</Alert>}
      {acao === "cancelar" && (
        <p className="hint">A meta continua na lista, riscada e com o motivo. Ela pode ser reativada enquanto o dia estiver aberto.</p>
      )}

      {erro && <Alert tone="red">{erro}</Alert>}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" className="btn-secondary" onClick={onFechar} disabled={enviando}>Fechar</button>
        <button type="button" className="btn-primary" onClick={confirmar} disabled={enviando}>
          {enviando ? "Registrando…" : "Confirmar"}
        </button>
      </div>
    </div>
  );
}
