import { z } from "zod";

/**
 * A ficha de cada engenheiro da GTA: os dados que entram na qualificação de
 * uma procuração e no carimbo das pranchas.
 *
 * Todos da equipe veem as fichas; só o administrador cadastra, corrige e
 * exclui (decisão do dono, 15/12/2026). A ficha não depende de conta na
 * plataforma: o responsável técnico pode ser de fora da equipe. O assistente
 * não lê estas fichas (são dados pessoais).
 */

export interface Engenheiro {
  id: string;
  nome: string;
  /** Como aparece no carimbo, ex.: "Engenheiro eletricista". */
  profissao: string;
  nacionalidade: string;
  estadoCivil: string;
  /** 000.000.000-00 (o servidor formata). */
  cpf: string;
  /** O número com o órgão emissor, ex.: "1234567 SSP/GO". */
  rg: string;
  /** Como aparece no documento, ex.: "CREA-GO nº 1018765432/D". */
  crea: string;
  rnp: string;
  endereco: string;
  email: string;
  telefone: string;
  criadoEm: string;
  atualizadoEm: string;
  atualizadoPor: string;
}

/** Os campos que a pessoa preenche, na ordem da tela. */
export const CAMPOS_DA_FICHA = [
  "nome",
  "profissao",
  "nacionalidade",
  "estadoCivil",
  "cpf",
  "rg",
  "crea",
  "rnp",
  "endereco",
  "email",
  "telefone",
] as const;

export type CampoDaFicha = (typeof CAMPOS_DA_FICHA)[number];
export type DadosDaFicha = Pick<Engenheiro, CampoDaFicha>;

const so = (s: string) => s.replace(/\D/g, "");

/** Os dois dígitos verificadores conferem (pega o número digitado errado). */
export function cpfValido(cpf: string): boolean {
  const d = so(cpf);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const digito = (n: number) => {
    let soma = 0;
    for (let i = 0; i < n; i++) soma += Number(d[i]) * (n + 1 - i);
    const resto = (soma * 10) % 11;
    return resto === 10 ? 0 : resto;
  };
  return digito(9) === Number(d[9]) && digito(10) === Number(d[10]);
}

export function formatarCpf(cpf: string): string {
  const d = so(cpf);
  return d.length === 11 ? `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}` : cpf.trim();
}

const texto = (max: number) => z.string().trim().max(max).default("");

export const fichaSchema = z.object({
  nome: z.string().trim().min(1, "Informe o nome").max(120),
  profissao: texto(80),
  nacionalidade: texto(40),
  estadoCivil: texto(40),
  cpf: texto(20)
    .refine((v) => !v || cpfValido(v), "CPF inválido: confira os números.")
    .transform((v) => (v ? formatarCpf(v) : "")),
  rg: texto(40),
  crea: texto(60),
  rnp: texto(30),
  endereco: texto(250),
  email: texto(120).refine((v) => !v || z.string().email().safeParse(v).success, "E-mail inválido."),
  telefone: texto(40),
});

/** Primeira letra minúscula: o campo entra no meio da frase ("…, engenheiro eletricista, …"). */
const noMeio = (s: string) => (s ? s.charAt(0).toLocaleLowerCase("pt-BR") + s.slice(1) : s);

/**
 * A qualificação para a procuração, numa frase só. Sem "portador", "inscrito"
 * nem "domiciliado": as formas neutras servem a qualquer pessoa, sem um campo
 * de gênero. Campo vazio fica de fora.
 */
export function qualificacao(e: DadosDaFicha): string {
  const partes = [
    e.nome.trim(),
    noMeio(e.nacionalidade.trim()),
    noMeio(e.estadoCivil.trim()),
    noMeio(e.profissao.trim()),
    e.rg.trim() && `RG nº ${e.rg.trim()}`,
    e.cpf.trim() && `CPF nº ${e.cpf.trim()}`,
    e.crea.trim(),
    e.endereco.trim() && `com endereço em ${e.endereco.trim()}`,
  ].filter(Boolean);
  return partes.join(", ");
}

/** As linhas do carimbo: nome, profissão, CREA e RNP. */
export function carimbo(e: DadosDaFicha): string {
  return [e.nome.trim(), e.profissao.trim(), e.crea.trim(), e.rnp.trim() && `RNP ${e.rnp.trim()}`].filter(Boolean).join("\n");
}
