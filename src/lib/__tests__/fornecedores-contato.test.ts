import { describe, expect, it } from "vitest";
import {
  CATEGORIAS_FORNECEDOR,
  atualizarFornecedorSchema,
  criarFornecedorSchema,
  fornecedorCasaCom,
  linkSite,
  linkTelefone,
  linkWhatsApp,
  type Fornecedor,
} from "@/lib/fornecedores/types";

/** Regras puras do cadastro de fornecedores: os links de contato, a busca e a validação. */

describe("links de contato", () => {
  it("WhatsApp: celular e fixo com DDD ganham o 55; o que já tem o país fica como está", () => {
    expect(linkWhatsApp("(62) 99999-0000")).toBe("https://wa.me/5562999990000");
    expect(linkWhatsApp("62 3333-0000")).toBe("https://wa.me/556233330000");
    expect(linkWhatsApp("+55 62 99999-0000")).toBe("https://wa.me/5562999990000");
  });

  it("WhatsApp: sem DDD, 0800 ou vazio não viram link", () => {
    expect(linkWhatsApp("99999-0000")).toBeNull();
    expect(linkWhatsApp("0800 123 4567")).toBeNull();
    expect(linkWhatsApp("ramal 12")).toBeNull();
    expect(linkWhatsApp("")).toBeNull();
  });

  it("ligar: forma internacional quando dá; o 0800 e o número sem DDD são discados como estão", () => {
    expect(linkTelefone("(62) 99999-0000")).toBe("tel:+5562999990000");
    expect(linkTelefone("0800 123 4567")).toBe("tel:08001234567");
    expect(linkTelefone("3333-0000")).toBe("tel:33330000");
    expect(linkTelefone("a combinar")).toBeNull();
  });

  it("site: ganha https quando falta, e só http(s) vira link", () => {
    expect(linkSite("www.exemplo.com.br")).toBe("https://www.exemplo.com.br");
    expect(linkSite("http://exemplo.com.br/loja")).toBe("http://exemplo.com.br/loja");
    expect(linkSite(" exemplo.com.br ")).toBe("https://exemplo.com.br");
    expect(linkSite("javascript:alert(1).x")).toBeNull();
    expect(linkSite("pedir por telefone")).toBeNull();
    expect(linkSite("")).toBeNull();
  });
});

const base: Fornecedor = {
  id: "1", nome: "Elétrica Modelo", razaoSocial: "Modelo Materiais Elétricos Ltda", documento: "00.000.000/0001-00",
  cidade: "Anápolis", uf: "GO", site: "", categorias: ["Cabos e condutores", "Iluminação"],
  contatos: [{ nome: "Marcos Silva", funcao: "Vendedor", telefone: "(62) 9 9999-0000", email: "vendas@exemplo.com.br" }],
  condicoes: "Entrega em 2 dias.", cotacao: "Pedir pelo WhatsApp do vendedor.", observacoes: "Trabalha com disjuntores e DPS.",
  criadoPor: "ana@gta.com", criadoEm: "", atualizadoEm: "",
};

describe("fornecedorCasaCom", () => {
  it("acha por nome, cidade, categoria, contato e pelo que está nas observações, sem acento nem caixa", () => {
    for (const q of ["eletrica", "ANAPOLIS", "iluminacao", "marcos", "vendedor", "dps", "whatsapp", "vendas@exemplo"]) {
      expect(fornecedorCasaCom(base, q), q).toBe(true);
    }
  });

  it("todas as palavras têm de aparecer, em qualquer ordem", () => {
    expect(fornecedorCasaCom(base, "cabos anapolis")).toBe(true);
    expect(fornecedorCasaCom(base, "anapolis cabos modelo")).toBe(true);
    expect(fornecedorCasaCom(base, "cabos goiania")).toBe(false);
  });

  it("número digitado sem os sinais acha o telefone e o CNPJ", () => {
    expect(fornecedorCasaCom(base, "999990000")).toBe(true);
    expect(fornecedorCasaCom(base, "00000000000100")).toBe(true);
    expect(fornecedorCasaCom(base, "88888")).toBe(false);
  });

  it("busca vazia não filtra nada", () => {
    expect(fornecedorCasaCom(base, "   ")).toBe(true);
  });
});

describe("validação", () => {
  it("o mínimo é o nome; o resto nasce vazio", () => {
    expect(criarFornecedorSchema.parse({ nome: "  Elétrica Modelo  " })).toEqual({
      nome: "Elétrica Modelo", razaoSocial: "", documento: "", cidade: "", uf: "", site: "", categorias: [], contatos: [],
      condicoes: "", cotacao: "", observacoes: "",
    });
    expect(criarFornecedorSchema.safeParse({ nome: "   " }).success).toBe(false);
  });

  it("a linha de contato em branco sai; a preenchida fica, sem os espaços das pontas", () => {
    const r = criarFornecedorSchema.parse({
      nome: "Elétrica Modelo",
      contatos: [
        { nome: "", funcao: "", telefone: "", email: "" },
        { nome: " Marcos ", funcao: "", telefone: " (62) 99999-0000 ", email: "" },
        { nome: "", funcao: "Financeiro", telefone: "", email: "financeiro@exemplo.com.br" },
      ],
    });
    expect(r.contatos).toEqual([
      { nome: "Marcos", funcao: "", telefone: "(62) 99999-0000", email: "" },
      { nome: "", funcao: "Financeiro", telefone: "", email: "financeiro@exemplo.com.br" },
    ]);
  });

  it("e-mail malformado no contato é recusado, apontando o contato", () => {
    const r = criarFornecedorSchema.safeParse({ nome: "X", contatos: [{ nome: "A" }, { nome: "B", email: "sem-arroba" }] });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0]).toMatchObject({ path: ["contatos", 1, "email"], message: "E-mail inválido" });
  });

  it("categorias: só as da lista, sem repetição e na ordem da lista", () => {
    const [a, b] = [CATEGORIAS_FORNECEDOR[4], CATEGORIAS_FORNECEDOR[1]];
    expect(criarFornecedorSchema.parse({ nome: "X", categorias: [a, b, a] }).categorias).toEqual([b, a]);
    expect(criarFornecedorSchema.safeParse({ nome: "X", categorias: ["Padaria"] }).success).toBe(false);
  });

  it("na edição, campo ausente não vira valor padrão: só o que veio é alterado", () => {
    expect(atualizarFornecedorSchema.parse({ observacoes: " Novo texto " })).toEqual({ observacoes: "Novo texto" });
    expect(atualizarFornecedorSchema.parse({ contatos: [{ nome: "" }] })).toEqual({ contatos: [] });
    expect(atualizarFornecedorSchema.safeParse({ nome: "" }).success).toBe(false);
  });
});
