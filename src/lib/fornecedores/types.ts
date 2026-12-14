import { z } from "zod";

/**
 * Modelo e validação do cadastro de Fornecedores: quem vende material e
 * equipamento elétrico, com quem falar e como pedir cotação.
 *
 * É um cadastro à parte do de Clientes, de propósito. Fornecedor guardado como
 * cliente apareceria na busca de cliente das propostas e nos relatórios de
 * vendas do CRM — e o que se quer dele é o contrário: o telefone do vendedor à
 * mão na hora de cotar.
 *
 * Os contatos ficam DENTRO do fornecedor (não são os contatos do CRM): não
 * entram em negociação nem em tarefa, só precisam ser achados e chamados.
 */

/**
 * As categorias oferecidas no cadastro. Um fornecedor pode ter mais de uma.
 * Texto gravado como está: retirar um item daqui não apaga o que já foi
 * gravado, só deixa de oferecê-lo.
 */
export const CATEGORIAS_FORNECEDOR = [
  "Material elétrico em geral",
  "Cabos e condutores",
  "Quadros, disjuntores e proteção",
  "Eletrodutos e eletrocalhas",
  "Iluminação",
  "SPDA e aterramento",
  "Solar fotovoltaico",
  "Transformadores e média tensão",
  "Geradores e nobreaks",
  "Carregadores veiculares",
  "Ferramentas e EPI",
  "Locação de equipamentos",
  "Outros",
] as const;

export type CategoriaFornecedor = (typeof CATEGORIAS_FORNECEDOR)[number];

export interface ContatoFornecedor {
  nome: string;
  /** "Vendedor", "Financeiro", "Assistência técnica"… */
  funcao: string;
  /** Telefone ou WhatsApp, como foi digitado. */
  telefone: string;
  email: string;
}

export interface Fornecedor {
  id: string;
  /** Como a equipe chama o fornecedor (nome fantasia). */
  nome: string;
  razaoSocial: string;
  /** CNPJ ou CPF — texto livre, formatação a critério de quem digita. */
  documento: string;
  cidade: string;
  uf: string;
  site: string;
  categorias: string[];
  contatos: ContatoFornecedor[];
  /** Prazo de entrega, pedido mínimo, formas de pagamento, frete. */
  condicoes: string;
  /** Por onde e como pedir cotação: site, e-mail, WhatsApp, o passo a passo. */
  cotacao: string;
  observacoes: string;
  criadoPor: string;
  criadoPorNome?: string; // só exibição
  criadoEm: string;
  atualizadoEm: string;
}

const texto = (max: number) => z.string().trim().max(max).default("");

const contatoSchema = z.object({
  nome: texto(200),
  funcao: texto(120),
  telefone: texto(40),
  email: texto(200).refine((v) => v === "" || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v), "E-mail inválido"),
});

/** A linha deixada em branco no formulário não é um contato: sai sem reclamar. */
const contatoVazio = (c: ContatoFornecedor) => !c.nome && !c.funcao && !c.telefone && !c.email;

const campos = {
  nome: z.string().trim().min(1, "Informe o nome").max(200),
  razaoSocial: texto(200),
  documento: texto(20),
  cidade: texto(120),
  uf: texto(2),
  site: texto(300),
  categorias: z
    .array(z.enum(CATEGORIAS_FORNECEDOR))
    .max(CATEGORIAS_FORNECEDOR.length)
    // Sem repetição, e na ordem da lista: a tela marca e desmarca em qualquer ordem.
    .transform((cs) => CATEGORIAS_FORNECEDOR.filter((c) => cs.includes(c)) as string[])
    .default([]),
  contatos: z
    .array(contatoSchema)
    .max(30)
    .transform((cs) => cs.filter((c) => !contatoVazio(c)))
    .default([]),
  condicoes: texto(2000),
  cotacao: texto(3000),
  observacoes: texto(2000),
};

export const criarFornecedorSchema = z.object(campos);

/** Na edição, só o que veio é alterado: nenhum campo ganha valor padrão por estar ausente. */
export const atualizarFornecedorSchema = z.object({
  nome: campos.nome.optional(),
  razaoSocial: z.string().trim().max(200).optional(),
  documento: z.string().trim().max(20).optional(),
  cidade: z.string().trim().max(120).optional(),
  uf: z.string().trim().max(2).optional(),
  site: z.string().trim().max(300).optional(),
  categorias: z
    .array(z.enum(CATEGORIAS_FORNECEDOR))
    .max(CATEGORIAS_FORNECEDOR.length)
    .transform((cs) => CATEGORIAS_FORNECEDOR.filter((c) => cs.includes(c)) as string[])
    .optional(),
  contatos: z
    .array(contatoSchema)
    .max(30)
    .transform((cs) => cs.filter((c) => !contatoVazio(c)))
    .optional(),
  condicoes: z.string().trim().max(2000).optional(),
  cotacao: z.string().trim().max(3000).optional(),
  observacoes: z.string().trim().max(2000).optional(),
});

export type NovoFornecedor = z.infer<typeof criarFornecedorSchema>;

// ------------------------------------------------------------------ contato

const soDigitos = (s: string) => s.replace(/\D/g, "");

/**
 * O número no formato internacional, sem sinais ("5562999990000"), ou null se
 * não der para montar um: é o que o WhatsApp e o discador pedem.
 *
 * - 10 ou 11 dígitos: DDD + número, do Brasil — ganha o 55;
 * - 12 ou 13 dígitos começando por 55: já veio com o país;
 * - o que começa por 0 (0800, 0300, operadora) não tem forma internacional.
 */
function internacional(telefone: string): string | null {
  const d = soDigitos(telefone);
  if (!d || d.startsWith("0")) return null;
  if (d.length === 10 || d.length === 11) return `55${d}`;
  if ((d.length === 12 || d.length === 13) && d.startsWith("55")) return d;
  return null;
}

/** Link para conversar no WhatsApp, ou null quando o número não serve para isso. */
export function linkWhatsApp(telefone: string): string | null {
  const n = internacional(telefone);
  return n ? `https://wa.me/${n}` : null;
}

/** Link `tel:` para ligar. O 0800 é discado como está; sem dígito nenhum, null. */
export function linkTelefone(telefone: string): string | null {
  const d = soDigitos(telefone);
  if (!d) return null;
  const n = internacional(telefone);
  return n ? `tel:+${n}` : `tel:${d}`;
}

/** O site com protocolo, para virar link; null se não parece um endereço. */
export function linkSite(site: string): string | null {
  const s = site.trim();
  if (!s || /\s/.test(s) || !s.includes(".")) return null;
  if (/^https?:\/\//i.test(s)) return s;
  // Só http(s): um "javascript:" digitado no campo não pode virar link.
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return null;
  return `https://${s}`;
}

const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/**
 * A busca da lista: todas as palavras digitadas têm de aparecer em algum lugar
 * do fornecedor — nome, cidade, categoria, contato, telefone ou no que ele
 * vende (as observações e o texto de cotação). Sem acento e sem caixa.
 */
export function fornecedorCasaCom(f: Fornecedor, busca: string): boolean {
  const palavras = semAcento(busca).split(/\s+/).filter(Boolean);
  if (palavras.length === 0) return true;
  const alvo = semAcento(
    [
      f.nome, f.razaoSocial, f.documento, f.cidade, f.uf, f.site, f.condicoes, f.cotacao, f.observacoes,
      ...f.categorias,
      ...f.contatos.flatMap((c) => [c.nome, c.funcao, c.telefone, c.email]),
    ].join(" "),
  );
  const digitos = soDigitos(alvo);
  // "99999" acha "(62) 9 9999-0000": número digitado sem os sinais.
  return palavras.every((p) => alvo.includes(p) || (/^\d+$/.test(p) && digitos.includes(p)));
}

/** "Anápolis/GO", como no cadastro de clientes. */
export function cidadeUfFornecedor(f: Pick<Fornecedor, "cidade" | "uf">): string {
  if (f.cidade && f.uf) return `${f.cidade}/${f.uf}`;
  return f.cidade || f.uf || "";
}
