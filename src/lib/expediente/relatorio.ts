import { diaDaSemana, fmtDiaMes, somarDias } from "../capacidade/datas";
import { ymdLocal } from "../tracker/dias";
import { formatarDuracao, type TimeEntry } from "../tracker/types";
import {
  alteracoesEmOutrosDias,
  antecedencia,
  compararComReferencia,
  contagem,
  cumprimentoDoPlanejado,
  desfechosDoPlanejado,
  diaPlanejado,
  fimDaMontagem,
  intervalosDoDia,
  minutosPorMeta,
  ordenarMetas,
  referenciaFixa,
  resumirMetas,
  situacaoNoPlano,
  textoIntervalos,
  textoPlanejado,
  type DesfechoPlanejado,
} from "./regras";
import {
  ehVariosDias,
  emAndamentoNoDia,
  estaEncerrado,
  exigePlano,
  fimDaMeta,
  metaNoDia,
  motivoAlteracaoLabel,
  statusMetaLabel,
  type AlteracaoPlano,
  type DiaExpediente,
  type Meta,
  type PlanoSemana,
  type StatusMeta,
  type Ymd,
} from "./types";

/**
 * A semana do Expediente para exportar: o que cada pessoa planejou e o que foi
 * feito até o momento da geração. Só dados e textos prontos — o PDF é desenhado
 * em `relatorio-pdf.ts`.
 *
 * As contas são as das telas (`SemanaMetas` e `PainelEquipe`), pelas mesmas
 * funções de `regras.ts`: o arquivo e a tela não podem dizer coisas diferentes
 * da mesma semana. O "planejado x situação atual" vem de `desfechosDoPlanejado`,
 * a mesma base do cumprimento do planejado.
 *
 * A meta de vários dias aparece em cada dia do período, com o resultado só no
 * último; o planejado é das metas que começam na semana. A plataforma não deduz
 * jornada: dia sem nada lançado não é cobrado.
 *
 * Tudo depende de um instante só (`agora`, o momento da geração). Datas e horas
 * seguem o relógio do navegador, como as telas (o horário do dia e o corte das
 * horas por dia vêm de `regras.ts`, que usa a hora local); `fuso` só fixa a
 * formatação do cabeçalho e dos registros — os testes o usam para não depender
 * da máquina.
 */

export type TomRelatorio = "ok" | "alerta" | "falha" | "info" | "neutro";

export interface Selo {
  texto: string;
  tom: TomRelatorio;
}

export interface Indicador {
  rotulo: string;
  valor: string;
  sub?: string;
  tom?: TomRelatorio;
}

export interface LinhaPlanejado {
  dia: string;
  descricao: string;
  tarefa: string;
  selo: Selo;
  detalhe: string;
  horas: string;
}

export interface LinhaNaoPlanejada {
  dia: string;
  descricao: string;
  tarefa: string;
  selo: Selo;
  horas: string;
}

export interface LinhaMeta {
  descricao: string;
  cancelada: boolean;
  /** "Vários dias: …", "Tarefa: …", "Não planejada", "Reprogramada de 30/11", "Remanejada de …", "Planejado como: …". */
  marcas: string[];
  horas: string;
  selo: Selo;
  observacao: string;
  planoAcao: string;
}

export interface DiaRelatorio {
  dia: Ymd;
  rotulo: string;
  situacao: Selo | null;
  horario: string;
  horas: string;
  justificativa: string;
  metas: LinhaMeta[];
  /** Itens planejados para o dia e levados para outro. */
  saidas: { descricao: string; texto: string }[];
}

export interface LinhaAlteracao {
  quando: string;
  descricao: string;
  mudanca: string;
  /** O texto livre de quem alterou; nos registros antigos, também o motivo da lista. */
  motivo: string;
  antecedencia: Selo | null;
}

export interface SecaoPessoa {
  email: string;
  nome: string;
  /** "Planejamento enviado em 30/11 às 08:30. Planejado fixo desde 01/12." */
  planejamento: string;
  indicadores: Indicador[];
  /** "Planejado: 9 metas · 7 concluídas · …"; "" sem planejamento. */
  resumoPlanejado: string;
  /** null = semana sem planejamento enviado (ou enviado sem referência, ver `semReferencia`). */
  planejado: LinhaPlanejado[] | null;
  /** Enviado antes de o envio gravar a referência: não há como comparar item a item. */
  semReferencia: boolean;
  naoPlanejadas: LinhaNaoPlanejada[];
  dias: DiaRelatorio[];
  alteracoes: LinhaAlteracao[];
}

export interface CelulaEquipe {
  texto: string;
  detalhe: string;
  tom: TomRelatorio | null;
}

export interface ResumoEquipe {
  indicadores: Indicador[];
  linhas: {
    nome: string;
    planejamento: CelulaEquipe;
    planejadas: string;
    concluidas: string;
    cumprimento: string;
    horas: string;
    diasEncerrados: string;
  }[];
  dias: { dia: Ymd; rotulo: string }[];
  situacao: { nome: string; celulas: CelulaEquipe[] }[];
  /** Metas cujo último dia já passou sem resultado indicado. */
  pendentes: { nome: string; dia: string; descricao: string; selo: Selo }[];
}

export interface RelatorioSemana {
  /** Nome do arquivo, sem extensão. */
  arquivo: string;
  titulo: string;
  /** "Toda a equipe" ou o nome da pessoa. */
  escopo: string;
  /** "30/11/2026 às 15:20". */
  situacaoEm: string;
  equipe: ResumoEquipe | null;
  pessoas: SecaoPessoa[];
}

export interface EntradaRelatorio {
  /** A segunda-feira da semana. */
  segunda: Ymd;
  /** O momento da geração: tudo é medido até ele. */
  agora: Date;
  /** O dia de hoje, no mesmo relógio das telas. */
  hoje: Ymd;
  escopo: "equipe" | "pessoa";
  /** Na ordem em que entram no relatório. */
  pessoas: { email: string; nome: string }[];
  dados: {
    metas: Meta[];
    dias: DiaExpediente[];
    semanas: PlanoSemana[];
    alteracoes: AlteracaoPlano[];
  };
  entradas: TimeEntry[];
  tarefas: { id: string; titulo: string }[];
  /** Fuso da formatação de datas e horas (padrão: o do navegador). */
  fuso?: string;
}

// ------------------------------------------------------------------ textos

const DIA_SEMANA = ["Domingo", "Segunda-feira", "Terça-feira", "Quarta-feira", "Quinta-feira", "Sexta-feira", "Sábado"];
const DIA_SEMANA_CURTO = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

/** "Segunda-feira, 30/11". */
export const rotuloDia = (dia: Ymd) => `${DIA_SEMANA[diaDaSemana(dia)]}, ${fmtDiaMes(dia)}`;
/** "Seg 30/11". */
export const rotuloDiaCurto = (dia: Ymd) => `${DIA_SEMANA_CURTO[diaDaSemana(dia)]} ${fmtDiaMes(dia)}`;

type Partes = { dia: Ymd; ddmm: string; ano: string; hora: string };

/** Dia, "30/11", ano e "08:30" de um instante, no fuso pedido (sem fuso: o do navegador). */
function partesNo(fuso?: string) {
  const fmt = new Intl.DateTimeFormat("pt-BR", {
    ...(fuso ? { timeZone: fuso } : {}), day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  return (iso: string | Date): Partes | null => {
    const d = typeof iso === "string" ? new Date(iso) : iso;
    if (Number.isNaN(d.getTime())) return null;
    const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
    return { dia: `${p.year}-${p.month}-${p.day}`, ddmm: `${p.day}/${p.month}`, ano: p.year, hora: `${p.hour}:${p.minute}` };
  };
}

const TOM_STATUS: Record<StatusMeta, TomRelatorio> = {
  pendente: "neutro",
  completo: "ok",
  parcial: "alerta",
  nao_realizado: "falha",
  cancelada: "neutro",
};

const horas = (min: number) => (min > 0 ? formatarDuracao(min) : "—");

/** Sábado ou domingo: só entram no relatório quando há algo neles. */
const fimDeSemana = (dia: Ymd) => diaDaSemana(dia) === 0 || diaDaSemana(dia) === 6;

/** "Seg 30/11 a Qua 02/12". */
const periodoDaMeta = (m: Meta) => `${rotuloDiaCurto(m.dia)} a ${rotuloDiaCurto(fimDaMeta(m))}`;

/** A meta começa na semana: é dela o planejado. */
const comecaNaSemana = (m: Meta, segunda: Ymd) => m.dia >= segunda && m.dia < somarDias(segunda, 7);

/** O resultado da meta conta na semana do último dia dela. */
const terminaNaSemana = (m: Meta, segunda: Ymd) => fimDaMeta(m) >= segunda && fimDaMeta(m) < somarDias(segunda, 7);

/** Dias até hoje (exclusive, com `antesDeHoje`) em que houve meta, horas ou encerramento. */
function diasComAtividade(
  email: string,
  dias: Ymd[],
  metas: Meta[],
  registros: DiaExpediente[],
  minutosNoDia: (email: string, dia: Ymd) => number,
): Ymd[] {
  return dias.filter(
    (d) =>
      metas.some((m) => m.usuarioEmail === email && metaNoDia(m, d)) ||
      minutosNoDia(email, d) > 0 ||
      registros.some((x) => x.usuarioEmail === email && x.dia === d && estaEncerrado(x)),
  );
}

const juntar = (...p: (string | false | null | undefined)[]) => p.filter(Boolean).join(" · ");

// ------------------------------------------------------------------ uma pessoa

function secaoPessoa(e: EntradaRelatorio, pessoa: { email: string; nome: string }): SecaoPessoa {
  const { segunda, agora, hoje } = e;
  const metas = e.dados.metas.filter((m) => m.usuarioEmail === pessoa.email);
  const dias = e.dados.dias.filter((d) => d.usuarioEmail === pessoa.email);
  const alteracoes = e.dados.alteracoes.filter((a) => a.usuarioEmail === pessoa.email);
  const plano = e.dados.semanas.find((s) => s.usuarioEmail === pessoa.email && s.semana === segunda) ?? null;
  const partes = partesNo(e.fuso);
  /** "30/11 às 08:30". */
  const diaEHora = (iso: string) => {
    const x = partes(iso);
    return x ? `${x.ddmm} às ${x.hora}` : "";
  };
  const entradas = e.entradas.filter((x) => x.usuarioEmail === pessoa.email);

  const nomeTarefa = (id: string) => (id ? e.tarefas.find((t) => t.id === id)?.titulo ?? "" : "");
  const porMeta = minutosPorMeta(entradas, agora);
  const minutosDe = (id: string) => porMeta.get(id) ?? 0;

  // O planejado é das metas que começam na semana; a de vários dias que veio da
  // semana anterior aparece nos dias dela, mas não no planejado desta.
  const doPlano = metas.filter((m) => comecaNaSemana(m, segunda));
  const comparacao = plano ? compararComReferencia(plano, doPlano, alteracoes) : null;
  const cumprimento = cumprimentoDoPlanejado(plano, doPlano, alteracoes);
  const desfechos = desfechosDoPlanejado(plano, doPlano, alteracoes);

  // ---- os dias, como na grade da semana
  const saidas = new Map<string, { descricao: string; texto: string }[]>();
  for (const r of [...(comparacao?.remanejadas ?? []), ...(comparacao?.levadasParaForaDaSemana ?? [])]) {
    const fora = r.para < segunda || r.para >= somarDias(segunda, 7);
    const lista = saidas.get(r.de) ?? [];
    lista.push({
      descricao: r.item.descricao,
      texto: juntar(
        fora ? `Levada para ${rotuloDiaCurto(r.para)}, fora desta semana` : `Remanejada para ${rotuloDiaCurto(r.para)}`,
        motivoAlteracaoLabel(r.motivo),
        r.detalhe && `Motivo: ${r.detalhe}`,
      ),
    });
    saidas.set(r.de, lista);
  }

  const diasDaSemana: DiaRelatorio[] = [];
  for (let i = 0; i < 7; i++) {
    const dia = somarDias(segunda, i);
    const registro = dias.find((d) => d.dia === dia) ?? null;
    const encerrado = estaEncerrado(registro);
    const { intervalos, minutos: minutosLancados } = intervalosDoDia(entradas, dia, agora);
    const minutos = encerrado ? registro!.minutosApontados : minutosLancados;
    const doDia = ordenarMetas(metas.filter((m) => metaNoDia(m, dia)));
    const saidasDoDia = saidas.get(dia) ?? [];
    // Sábado e domingo só aparecem quando há algo neles.
    if (fimDeSemana(dia) && !(doDia.length || saidasDoDia.length || minutos > 0 || registro)) continue;
    // As horas de cada meta no dia, pelo início do lançamento (a régua do vínculo),
    // no relógio das telas.
    const porMetaNoDia = minutosPorMeta(entradas.filter((x) => ymdLocal(new Date(x.inicio)) === dia), agora);

    const situacao: Selo | null = encerrado
      ? { texto: "Encerrado", tom: "ok" }
      : dia > hoje
        ? doDia.length ? { texto: "Planejado", tom: "neutro" } : null
        : dia === hoje
          ? { texto: "Em andamento", tom: "info" }
          : doDia.length
            ? { texto: "Não encerrado", tom: "alerta" }
            : null;

    diasDaSemana.push({
      dia,
      rotulo: rotuloDia(dia),
      situacao,
      horario: textoIntervalos(intervalos),
      horas: minutos > 0 ? formatarDuracao(minutos) : "",
      justificativa: registro?.justificativaHorario ?? "",
      metas: doDia.map((m) => linhaMeta(m, dia, porMetaNoDia.get(m.id) ?? 0)),
      saidas: saidasDoDia,
    });
  }

  function linhaMeta(m: Meta, dia: Ymd, minutosNoDia: number): LinhaMeta {
    const cancelada = m.status === "cancelada";
    const emCurso = emAndamentoNoDia(m, dia);
    const s = situacaoNoPlano(m, plano, hoje, alteracoes, metas);
    const marcas = [
      ehVariosDias(m) && `Vários dias: ${periodoDaMeta(m)}`,
      nomeTarefa(m.tarefaId) && `Tarefa: ${nomeTarefa(m.tarefaId)}`,
      m.reprogramadaDe && `Reprogramada de ${fmtDiaMes(m.reprogramadaDe)}`,
      s.naoPlanejada && !cancelada && "Não planejada",
      s.remanejada && juntar(`Remanejada de ${fmtDiaMes(s.remanejada.de)}`, motivoAlteracaoLabel(s.remanejada.motivo)),
      s.planejadoComo && `Planejado como: ${s.planejadoComo}`,
    ].filter((x): x is string => !!x);
    // Na cancelada, o motivo escrito fica na observação. Registros antigos trazem
    // também o motivo da antiga lista.
    const motivo = cancelada || exigePlano(m.status) ? motivoAlteracaoLabel(m.motivo) : "";
    const quando = cancelada && s.cancelamento ? partes(s.cancelamento.criadoEm) : null;
    const registrada = quando ? (quando.dia === m.dia ? `registrada às ${quando.hora}` : `registrada em ${quando.ddmm} às ${quando.hora}`) : "";
    const observacao = emCurso
      ? ""
      : cancelada
        ? juntar(motivo, registrada, m.observacao && `Motivo: ${m.observacao}`)
        : motivo
          ? `${motivo}${m.observacao ? `: ${m.observacao}` : ""}`
          : m.observacao;
    return {
      descricao: m.descricao,
      cancelada,
      marcas,
      horas: horas(minutosNoDia),
      // Nos dias antes do último, a meta de vários dias ainda não tem resultado.
      selo: emCurso ? { texto: `Até ${rotuloDiaCurto(fimDaMeta(m))}`, tom: "neutro" } : { texto: statusMetaLabel(m.status), tom: TOM_STATUS[m.status] },
      observacao,
      planoAcao: !emCurso && exigePlano(m.status) ? m.planoAcao : "",
    };
  }

  // ---- planejado x situação atual
  const planejado = desfechos
    ? [...desfechos]
        .sort((a, b) => (a.item.dia < b.item.dia ? -1 : a.item.dia > b.item.dia ? 1 : 0))
        .map((d) => linhaPlanejado(d))
    : null;

  function linhaPlanejado(d: DesfechoPlanejado): LinhaPlanejado {
    const minutos = d.cadeia.reduce((s, id) => s + minutosDe(id), 0);
    const base = {
      dia: rotuloDiaCurto(d.item.dia),
      descricao: d.item.descricao,
      tarefa: nomeTarefa(d.item.tarefaId),
      horas: horas(minutos),
    };
    if (d.concluida) {
      const completa = d.cadeia.map((id) => metas.find((m) => m.id === id)).find((m) => m?.status === "completo");
      const pelaCopia = completa && completa.id !== d.cadeia[0];
      const detalhe =
        d.concluidaEm === d.item.dia
          ? "No dia planejado"
          : `Em ${rotuloDiaCurto(d.concluidaEm)}${pelaCopia ? ", depois de reprogramada" : ", em outro dia"}`;
      return { ...base, selo: { texto: "Concluída", tom: "ok" }, detalhe };
    }
    if (!d.desfecho) {
      return {
        ...base,
        selo: { texto: "Levada para outra semana", tom: "neutro" },
        detalhe: juntar(`Para ${rotuloDiaCurto(d.levadaPara)}`, motivoAlteracaoLabel(d.motivo)),
      };
    }
    const m = d.desfecho;
    // Reprogramada: o que aconteceu no dia anterior ("Parcial em 30/11") e para onde foi.
    const anterior = d.cadeia.length > 1 ? metas.find((x) => x.id === d.cadeia[d.cadeia.length - 2]) : undefined;
    const onde = anterior
      ? `${statusMetaLabel(anterior.status)} em ${fmtDiaMes(anterior.dia)}, reprogramada para ${rotuloDiaCurto(m.dia)}` +
        (d.cadeia.length > 2 ? ` (${contagem(d.cadeia.length - 1, "reprogramação", "reprogramações")})` : "")
      : m.dia !== d.item.dia
        ? `Agora em ${rotuloDiaCurto(m.dia)}`
        : "";
    if (m.status === "cancelada") {
      return {
        ...base,
        selo: { texto: "Cancelada", tom: "neutro" },
        detalhe: juntar(anterior && onde, motivoAlteracaoLabel(m.motivo), m.observacao && `Motivo: ${m.observacao}`),
      };
    }
    if (exigePlano(m.status)) {
      // A cópia reprogramada para esta semana foi levada para fora dela: não está
      // nas metas, mas o registro da mudança diz para onde foi.
      const copiaLevada =
        d.cadeia.length === 1 && m.encaminhamento === "reprogramar" && m.reprogramadaPara && m.reprogramadaPara < somarDias(segunda, 7)
          ? alteracoes
              .filter((a) => a.tipo === "mudanca_dia" && a.diaDe === m.reprogramadaPara && a.descricao === m.descricao && !metas.some((x) => x.id === a.metaId))
              .sort((a, b) => (a.criadoEm < b.criadoEm ? -1 : a.criadoEm > b.criadoEm ? 1 : 0))
              .pop()
          : undefined;
      return {
        ...base,
        selo: { texto: statusMetaLabel(m.status), tom: TOM_STATUS[m.status] },
        detalhe: copiaLevada
          ? juntar(
              `Reprogramada para ${fmtDiaMes(m.reprogramadaPara)}${m.motivo ? ` (${motivoAlteracaoLabel(m.motivo)})` : ""} e depois levada para ${rotuloDiaCurto(copiaLevada.diaPara)}`,
              motivoAlteracaoLabel(copiaLevada.motivo),
            )
          : juntar(onde, motivoAlteracaoLabel(m.motivo)),
      };
    }
    // Pendente: ainda vai acontecer, está acontecendo ou ficou para trás. A de
    // vários dias está em andamento do primeiro ao último dia.
    const ate = ehVariosDias(m) ? `Até ${rotuloDiaCurto(fimDaMeta(m))}` : "";
    if (m.dia > hoje) {
      return { ...base, selo: { texto: "Prevista", tom: "neutro" }, detalhe: juntar(onde || `Para ${rotuloDiaCurto(m.dia)}`, ate) };
    }
    if (fimDaMeta(m) >= hoje) {
      return { ...base, selo: { texto: "Em andamento", tom: "info" }, detalhe: juntar(onde, ate) };
    }
    return {
      ...base,
      selo: { texto: "Pendente", tom: "alerta" },
      detalhe: juntar(onde, "Sem resultado indicado"),
    };
  }

  const naoPlanejadas: LinhaNaoPlanejada[] = (comparacao?.naoPlanejadas ?? []).map((m) => ({
    dia: rotuloDiaCurto(m.dia),
    descricao: m.descricao,
    tarefa: nomeTarefa(m.tarefaId),
    selo: { texto: statusMetaLabel(m.status), tom: TOM_STATUS[m.status] },
    horas: horas(minutosDe(m.id)),
  }));
  const minutosNaoPlanejadas = (comparacao?.naoPlanejadas ?? []).reduce((s, m) => s + minutosDe(m.id), 0);

  // ---- alterações no planejamento fixo, mais recente primeiro
  const registros = alteracoes.filter((a) => a.noPlano);
  const alteracoesTexto: LinhaAlteracao[] = [...registros]
    .sort((a, b) => (a.criadoEm < b.criadoEm ? 1 : a.criadoEm > b.criadoEm ? -1 : 0))
    .map((a) => {
      const planejadoEm = diaPlanejado({ id: a.metaId }, plano, hoje, registros) || a.diaDe;
      const mudanca =
        a.tipo === "mudanca_dia" ? `De ${rotuloDiaCurto(a.diaDe)} para ${rotuloDiaCurto(a.diaPara)}` : a.tipo === "cancelamento" ? "Cancelada" : "Reativada";
      const motivo = juntar(
        motivoAlteracaoLabel(a.motivo) || (a.tipo === "mudanca_dia" && a.diaPara === planejadoEm ? "Retorno ao dia planejado" : ""),
        a.detalhe,
      );
      const ant = a.tipo === "reativacao" ? null : antecedencia(a, planejadoEm);
      return {
        quando: diaEHora(a.criadoEm),
        descricao: a.descricao,
        mudanca,
        motivo,
        antecedencia:
          ant === "antes"
            ? { texto: "Com antecedência", tom: "ok" }
            : ant === "no_dia"
              ? { texto: "No dia", tom: "neutro" }
              : ant === "depois"
                ? { texto: "Após o dia", tom: "alerta" }
                : null,
      };
    });

  // ---- planejamento e indicadores
  let planejamento: string;
  if (plano) {
    const primeiro = plano.referenciaEm || plano.enviadoEm;
    const reenvio = plano.envios > 1 ? ` e reenviado em ${diaEHora(plano.enviadoEm)}` : "";
    const janela = plano.referenciaEm
      ? referenciaFixa(plano, hoje)
        ? ` Planejado fixo desde ${fmtDiaMes(somarDias(fimDaMontagem(plano), 1))}.`
        : ` Em ajuste livre até o fim de ${fmtDiaMes(fimDaMontagem(plano))}.`
      : "";
    planejamento = `Planejamento enviado em ${diaEHora(primeiro)}${reenvio}.${janela}`;
  } else {
    planejamento = segunda <= hoje ? "Planejamento não enviado." : "Planejamento ainda não enviado.";
  }

  // Só o que já foi classificado: a meta pendente de um dia que ainda não chegou
  // não é descumprimento (a mesma régua da grade da semana). O resultado conta
  // na semana do último dia da meta.
  const resumo = resumirMetas(metas.filter((m) => terminaNaSemana(m, segunda) && m.status !== "pendente"));
  const ateHoje = diasDaSemana.map((d) => d.dia).filter((d) => d <= hoje);
  const minutosNoDia = (_: string, dia: Ymd) => intervalosDoDia(entradas, dia, agora).minutos;
  const comAtividade = diasComAtividade(pessoa.email, ateHoje, metas, dias, minutosNoDia).length;
  const encerrados = diasDaSemana.filter((d) => estaEncerrado(dias.find((x) => x.dia === d.dia))).length;
  const totalMin = minutosDaSemana(dias, entradas, segunda, agora);

  const indicadores: Indicador[] = [
    cumprimento
      ? { rotulo: "Cumprimento do planejado", valor: `${cumprimento.concluidas} de ${cumprimento.base}`, sub: "Metas planejadas concluídas" }
      : { rotulo: "Cumprimento do planejado", valor: "—", sub: plano ? "Sem referência para comparar" : "Sem planejamento enviado" },
    { rotulo: "Metas concluídas", valor: resumo.total ? `${resumo.completas} de ${resumo.total}` : "—", sub: "Entre as já classificadas" },
    { rotulo: "Horas apontadas", valor: formatarDuracao(totalMin) },
    {
      rotulo: "Dias encerrados",
      valor: comAtividade > encerrados ? `${encerrados} de ${comAtividade}` : String(encerrados),
      sub: "Dias com metas ou horas até hoje",
    },
  ];

  return {
    email: pessoa.email,
    nome: pessoa.nome,
    planejamento,
    indicadores,
    resumoPlanejado: cumprimento ? textoPlanejado(cumprimento, naoPlanejadas.length, minutosNaoPlanejadas) : "",
    planejado,
    semReferencia: !!plano && !plano.referenciaEm,
    naoPlanejadas,
    dias: diasDaSemana,
    alteracoes: alteracoesTexto,
  };
}

/** Os minutos da semana como na grade: o dia encerrado vale o que foi fotografado no encerramento. */
function minutosDaSemana(
  dias: DiaExpediente[],
  entradas: TimeEntry[],
  segunda: Ymd,
  agora: Date,
): number {
  let total = 0;
  for (let i = 0; i < 7; i++) {
    const dia = somarDias(segunda, i);
    const registro = dias.find((d) => d.dia === dia);
    total += estaEncerrado(registro) ? registro!.minutosApontados : intervalosDoDia(entradas, dia, agora).minutos;
  }
  return total;
}

// ------------------------------------------------------------------ a equipe

function resumoEquipe(e: EntradaRelatorio, secoes: SecaoPessoa[]): ResumoEquipe {
  const { segunda, hoje, agora } = e;
  const todosDias = Array.from({ length: 7 }, (_, i) => somarDias(segunda, i));
  const emails = e.pessoas.map((p) => p.email);
  const { metas, dias, semanas, alteracoes } = e.dados;
  const planoDe = (email: string) => semanas.find((s) => s.usuarioEmail === email && s.semana === segunda);
  const registrosDoPlano = alteracoes.filter((a) => a.noPlano);
  const entradasDe = (email: string) => e.entradas.filter((x) => x.usuarioEmail === email);

  const minutosNoDia = (email: string, dia: Ymd) => intervalosDoDia(entradasDe(email), dia, agora).minutos;

  // Sábado e domingo só viram coluna quando alguém tem meta ou registro neles.
  const diasVisiveis = todosDias.filter(
    (d) => !fimDeSemana(d) || metas.some((m) => metaNoDia(m, d)) || dias.some((x) => x.dia === d),
  );

  function celula(email: string, dia: Ymd): CelulaEquipe {
    const registro = dias.find((x) => x.usuarioEmail === email && x.dia === dia);
    const doDia = metas.filter((m) => m.usuarioEmail === email && metaNoDia(m, dia));
    if (estaEncerrado(registro)) {
      // A meta de vários dias que continua depois deste dia ainda não tem resultado.
      const r = resumirMetas(doDia.filter((m) => !emAndamentoNoDia(m, dia)));
      return { tom: "ok", texto: r.total ? `${r.completas} de ${r.total}` : "Encerrado", detalhe: formatarDuracao(registro!.minutosApontados) };
    }
    const minutos = minutosNoDia(email, dia);
    const h = minutos > 0 ? formatarDuracao(minutos) : "";
    if (dia > hoje) {
      const planejadas = doDia.filter((m) => m.status !== "cancelada").length;
      return planejadas ? { tom: "neutro", texto: contagem(planejadas, "planejada", "planejadas"), detalhe: "" } : { tom: null, texto: "", detalhe: "" };
    }
    if (dia === hoje) {
      // Sem metas e sem horas ainda: o dia está em curso, não é falta (como no painel).
      return doDia.length || minutos ? { tom: "info", texto: "Em andamento", detalhe: h } : { tom: null, texto: "", detalhe: "" };
    }
    if (doDia.length) return { tom: "alerta", texto: "Não encerrado", detalhe: h };
    return { tom: null, texto: "", detalhe: h };
  }

  function planejamento(email: string): CelulaEquipe {
    const plano = planoDe(email);
    if (plano) {
      const p = partesNo(e.fuso)(plano.enviadoEm);
      const registros = registrosDoPlano.filter((a) => a.usuarioEmail === email);
      const alteradas = alteracoesEmOutrosDias(registros, new Set(), (id) => diaPlanejado({ id }, plano, hoje, registros));
      const quando = p ? (plano.envios > 1 ? `${p.ddmm}, atualizado` : p.ddmm) : "";
      return { tom: "ok", texto: "Enviado", detalhe: juntar(quando, alteradas ? contagem(alteradas, "alteração", "alterações") : "") };
    }
    return segunda <= hoje ? { tom: "alerta", texto: "Não enviado", detalhe: "" } : { tom: null, texto: "—", detalhe: "" };
  }

  // Dias passados em que houve meta, horas ou encerramento: o denominador. Sem
  // jornada deduzida, dia sem nada não conta como faltante.
  const antesDeHoje = todosDias.filter((d) => d < hoje);
  const comAtividade = emails.reduce((s, p) => s + diasComAtividade(p, antesDeHoje, metas, dias, minutosNoDia).length, 0);
  const encerradosAntesDeHoje = dias.filter((x) => estaEncerrado(x) && x.dia < hoje && emails.includes(x.usuarioEmail)).length;
  const cumprimentoDe = (email: string) =>
    cumprimentoDoPlanejado(
      planoDe(email),
      metas.filter((m) => m.usuarioEmail === email && comecaNaSemana(m, segunda)),
      alteracoes.filter((a) => a.usuarioEmail === email),
    );
  // A soma dos numeradores e dos denominadores de cada pessoa, como no painel.
  const soma = { algum: false, concluidas: 0, base: 0 };
  for (const p of emails) {
    const c = cumprimentoDe(p);
    if (!c) continue;
    soma.algum = true;
    soma.concluidas += c.concluidas;
    soma.base += c.base;
  }
  // As metas cujo último dia já passou e que ficaram sem resultado.
  const pendentes = metas
    .filter((m) => emails.includes(m.usuarioEmail) && m.status === "pendente" && terminaNaSemana(m, segunda) && fimDaMeta(m) < hoje)
    .sort((a, b) => (fimDaMeta(a) < fimDaMeta(b) ? -1 : fimDaMeta(a) > fimDaMeta(b) ? 1 : 0));
  const totalMinutos = emails.reduce((s, p) => s + minutosDaSemana(dias.filter((x) => x.usuarioEmail === p), entradasDe(p), segunda, agora), 0);
  const nomeDe = (email: string) => e.pessoas.find((p) => p.email === email)?.nome ?? email;

  return {
    indicadores: [
      {
        rotulo: "Encerramentos até ontem",
        valor: comAtividade > encerradosAntesDeHoje ? `${encerradosAntesDeHoje} de ${comAtividade}` : String(encerradosAntesDeHoje),
      },
      soma.algum
        ? { rotulo: "Cumprimento do planejado", valor: `${soma.concluidas} de ${soma.base}`, sub: "Metas planejadas concluídas" }
        : { rotulo: "Cumprimento do planejado", valor: "—", sub: "Ninguém enviou o planejamento" },
      { rotulo: "Pendentes de dias passados", valor: String(pendentes.length), tom: pendentes.length ? "alerta" : undefined },
      { rotulo: "Horas apontadas", valor: formatarDuracao(totalMinutos) },
    ],
    linhas: secoes.map((s) => {
      const c = cumprimentoDe(s.email);
      const pct = c && c.base ? ` (${Math.round((c.concluidas / c.base) * 100)}%)` : "";
      const ind = (rotulo: string) => s.indicadores.find((i) => i.rotulo === rotulo);
      const h = ind("Horas apontadas");
      return {
        nome: s.nome,
        planejamento: planejamento(s.email),
        planejadas: c ? String(c.planejadas) : "—",
        concluidas: c ? String(c.concluidas) : "—",
        cumprimento: c ? `${c.concluidas} de ${c.base}${pct}` : "—",
        horas: h ? h.valor : "—",
        diasEncerrados: ind("Dias encerrados")?.valor ?? "—",
      };
    }),
    dias: diasVisiveis.map((d) => ({ dia: d, rotulo: rotuloDiaCurto(d) })),
    situacao: secoes.map((s) => ({ nome: s.nome, celulas: diasVisiveis.map((d) => celula(s.email, d)) })),
    pendentes: pendentes.map((m) => ({
      nome: nomeDe(m.usuarioEmail),
      dia: ehVariosDias(m) ? `${fmtDiaMes(m.dia)} a ${fmtDiaMes(fimDaMeta(m))}` : fmtDiaMes(m.dia),
      descricao: m.descricao,
      selo: { texto: "Pendente", tom: "alerta" as const },
    })),
  };
}

// ------------------------------------------------------------------ o relatório

/** "30/11 a 06/12/2026" — com o ano nas duas pontas quando a semana vira o ano. */
export function textoPeriodo(segunda: Ymd): string {
  const domingo = somarDias(segunda, 6);
  const [a1] = segunda.split("-");
  const [a2] = domingo.split("-");
  return a1 === a2 ? `${fmtDiaMes(segunda)} a ${fmtDiaMes(domingo)}/${a2}` : `${fmtDiaMes(segunda)}/${a1} a ${fmtDiaMes(domingo)}/${a2}`;
}

export function montarRelatorioSemana(e: EntradaRelatorio): RelatorioSemana {
  const secoes = e.pessoas.map((p) => secaoPessoa(e, p));
  const agora = partesNo(e.fuso)(e.agora)!;
  const escopo = e.escopo === "equipe" ? "Toda a equipe" : e.pessoas[0]?.nome ?? "";
  const periodo = textoPeriodo(e.segunda);
  return {
    arquivo: `Expediente - semana de ${periodo.replaceAll("/", "-")} - ${escopo} - situação em ${agora.ddmm.replace("/", "-")} ${agora.hora.replace(":", "h")}`,
    titulo: `Semana de ${periodo}`,
    escopo,
    situacaoEm: `${agora.ddmm}/${agora.ano} às ${agora.hora}`,
    equipe: e.escopo === "equipe" ? resumoEquipe(e, secoes) : null,
    pessoas: secoes,
  };
}
