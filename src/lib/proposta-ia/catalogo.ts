/**
 * Os tipos de serviço oferecidos no formulário da proposta com IA: os que a
 * GTA já orça pelos configuradores e outros que ela já fez sem configurador.
 * A pessoa pode digitar um tipo fora da lista — é o serviço personalizado.
 *
 * Fica num arquivo sem dependência do registro de serviços porque a tela o
 * importa: o registro puxaria todos os módulos de serviço para o navegador. Um
 * teste confere que cada `configurador` existe de fato no registro.
 */

export interface TipoServico {
  label: string;
  /** Prefixo da referência (GTA-ANO-CLIENTE-PREFIXO-00N). */
  prefixo: string;
  /**
   * Há configurador para este serviço: a proposta é montada nele, com o preço
   * (e, no Solar, a simulação e os gráficos) calculado pela plataforma, e não
   * redigida como texto livre.
   */
  configurador?: string;
}

export const TIPOS_SERVICO: readonly TipoServico[] = [
  // Com configurador próprio.
  { label: "Energia solar fotovoltaica", prefixo: "SOLAR", configurador: "solar" },
  { label: "Projeto de subestação", prefixo: "PROJSE", configurador: "projeto-subestacao" },
  { label: "Execução de subestação", prefixo: "EXECSE", configurador: "execucao-subestacao" },
  { label: "Conexão junto à concessionária", prefixo: "CONEXAO", configurador: "conexao" },
  { label: "Rede de distribuição MT/BT", prefixo: "REDEMT", configurador: "rede-mt" },
  { label: "SPDA e gerenciamento de risco", prefixo: "SPDA", configurador: "spda" },
  { label: "Laudo e inspeção técnica", prefixo: "LAUDO", configurador: "laudo-inspecao" },
  { label: "Análise de energia (analisador)", prefixo: "ANALISADOR", configurador: "analisador" },
  { label: "Carregador de veículo elétrico", prefixo: "EV", configurador: "carregador" },
  { label: "Fornecimento de QGBT", prefixo: "QGBT", configurador: "qgbt" },
  { label: "Projeto elétrico de baixa tensão", prefixo: "PROJBT", configurador: "projeto-bt" },
  { label: "Fornecimento de mão de obra", prefixo: "MDO", configurador: "mao-de-obra" },
  { label: "Limpeza de placas fotovoltaicas", prefixo: "LIMPEZA", configurador: "limpeza" },
  // Sem configurador.
  { label: "Assessoria junto ao Corpo de Bombeiros (CBMGO)", prefixo: "CBMGO" },
  { label: "Regularização junto à concessionária", prefixo: "REGULARIZ" },
  { label: "Manutenção preventiva de subestação", prefixo: "MANUTSE" },
  { label: "Manutenção elétrica predial", prefixo: "MANUT" },
  { label: "Inspeção termográfica", prefixo: "TERMO" },
  { label: "Estudo de proteção e seletividade", prefixo: "SELETIV" },
  { label: "Comissionamento de instalações elétricas", prefixo: "COMISS" },
  { label: "Projeto luminotécnico", prefixo: "LUMINOT" },
  { label: "Projeto de cabeamento estruturado", prefixo: "CABEAM" },
  { label: "Projeto de aterramento", prefixo: "ATERRAM" },
  { label: "Instalação de grupo gerador", prefixo: "GERADOR" },
  { label: "Diagnóstico e eficiência energética", prefixo: "EFICIEN" },
  { label: "Adequação à NR-10 (prontuário das instalações)", prefixo: "NR10" },
  { label: "Perícia técnica", prefixo: "PERICIA" },
  { label: "Consultoria técnica", prefixo: "CONSULT" },
];

const normalizar = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase();

/** O tipo do catálogo com este nome, ignorando acento e maiúsculas. */
export function tipoDoCatalogo(label: string): TipoServico | undefined {
  const alvo = normalizar(label);
  return alvo ? TIPOS_SERVICO.find((t) => normalizar(t.label) === alvo) : undefined;
}

/** A chave do configurador deste tipo de serviço, quando ele tiver um. */
export function configuradorDoTipo(label: string): string | undefined {
  return tipoDoCatalogo(label)?.configurador;
}

/**
 * Prefixo da referência. Tipo do catálogo usa o dele; o personalizado usa a
 * primeira palavra significativa (a regra da proposta manual "Outro"), para o
 * código dizer do que a proposta trata.
 */
export function prefixoDoTipo(label: string): string {
  const doCatalogo = tipoDoCatalogo(label);
  if (doCatalogo) return doCatalogo.prefixo;
  const palavras = normalizar(label)
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((p) => p.length > 2 && !["de", "da", "do", "das", "dos", "para", "com"].includes(p));
  const primeira = (palavras[0] ?? "").toUpperCase().slice(0, 12);
  return primeira || "SERV";
}
