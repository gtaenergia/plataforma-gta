import fs from "node:fs";
import path from "node:path";
import PizZip from "pizzip";
import { describe, expect, it } from "vitest";
import { getService, SERVICES } from "@/services/registry";
import { renderDocx } from "@/lib/docx/generate";
import { rotuloDoServico, SERVICO_IA, SERVICO_OUTRO } from "@/lib/propostas/types";
import { prefixoDoTipo, TIPOS_SERVICO, tipoDoCatalogo } from "@/lib/proposta-ia/catalogo";
import { mencoesProibidas, validarRascunho } from "@/lib/proposta-ia/esquema";
import { montarFormData, type DadosPropostaIa, type FormularioProposta, type Rascunho } from "@/lib/proposta-ia/estado";
import { tipoDoArquivo } from "@/lib/proposta-ia/anexos";
import { montarMensagens, redigir, type ClienteDaRedacao } from "@/lib/proposta-ia/redacao";
import { MODELO } from "@/lib/proposta-ia/config";

/**
 * A proposta com IA sem rede: o catálogo de tipos, as travas do texto que vai
 * ao documento, a redação com um cliente de mentira no lugar da API e o .docx
 * montado no molde padrão.
 */

const FORM: FormularioProposta = {
  clienteNome: "Condomínio Jardim das Flores",
  cidadeUf: "Goiânia/GO",
  localAtividade: "Torres A e B",
  engenheiroResponsavel: "Ana Beatriz Lima",
  tipoServico: "Inspeção termográfica",
  valorTotal: 4800,
  cond: { modo: "parcelas", parcelas: [{ pct: "50", texto: "na contratação" }, { pct: "50", texto: "na entrega do relatório" }] },
  prazoExecucao: "10 dias após a vistoria",
  validadeDias: 20,
  dataEmissao: "2026-12-15",
  referenciaSeq: 3,
  descricao: "Inspeção termográfica dos quadros elétricos das duas torres, com relatório de pontos quentes e recomendações.",
  anexos: [
    { fileId: "file_pdf", nome: "diagrama.pdf", tipo: "pdf", mediaType: "application/pdf", tamanho: 1000, enviadoEm: "2026-12-15T10:00:00Z" },
    { fileId: "file_img", nome: "quadro.jpg", tipo: "imagem", mediaType: "image/jpeg", tamanho: 2000, enviadoEm: "2026-12-15T10:00:00Z" },
  ],
};

const RASCUNHO: Rascunho = {
  titulo: "PROPOSTA TÉCNICA E COMERCIAL — INSPEÇÃO TERMOGRÁFICA",
  objeto: "Inspeção termográfica dos quadros elétricos das Torres A e B, com emissão de relatório técnico de pontos quentes e recomendações.",
  itens: [
    { descricao: "Inspeção termográfica dos quadros elétricos, com relatório técnico", valor: 4800, condicao: "50% na contratação e 50% na entrega do relatório" },
    { descricao: "Emissão de ART", valor: 0, condicao: "" },
  ],
  observacoes: ["Serviços conforme normas técnicas vigentes.", "Correções apontadas no relatório são orçadas à parte."],
  prazoExecucao: "10 dias após a vistoria",
};

const resposta = (proposta: Rascunho, mensagem = "Proposta redigida.") => JSON.stringify({ mensagem, proposta });

/** Cliente de mentira: devolve as respostas na ordem e guarda cada pedido. */
function clienteFalso(respostas: { texto?: string; stop?: string }[]) {
  const pedidos: Record<string, any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  const cliente = {
    beta: {
      messages: {
        stream: (params: unknown) => {
          pedidos.push(JSON.parse(JSON.stringify(params)));
          const r = respostas.shift() ?? { texto: resposta(RASCUNHO) };
          return {
            finalMessage: async () => ({
              id: "m",
              type: "message",
              role: "assistant",
              model: MODELO,
              stop_reason: r.stop ?? "end_turn",
              usage: { input_tokens: 1000, output_tokens: 300, cache_read_input_tokens: 0, cache_creation_input_tokens: 2000 },
              content: [{ type: "thinking", thinking: "", signature: "x" }, { type: "text", text: r.texto ?? "" }],
            }),
          };
        },
      },
    },
  } as unknown as ClienteDaRedacao;
  return { cliente, pedidos };
}

describe("Proposta com IA — catálogo de tipos", () => {
  it("cada tipo com configurador aponta para um serviço que existe e usa o mesmo prefixo dele", () => {
    for (const t of TIPOS_SERVICO.filter((x) => x.configurador)) {
      const s = SERVICES.find((x) => x.key === t.configurador);
      expect(s, t.label).toBeDefined();
      expect(t.prefixo, t.label).toBe(s!.referencePrefix);
    }
  });

  it("os rótulos e os prefixos não se repetem, e os prefixos cabem na referência", () => {
    expect(new Set(TIPOS_SERVICO.map((t) => t.label)).size).toBe(TIPOS_SERVICO.length);
    expect(new Set(TIPOS_SERVICO.map((t) => t.prefixo)).size).toBe(TIPOS_SERVICO.length);
    for (const t of TIPOS_SERVICO) expect(t.prefixo).toMatch(/^[A-Z0-9]{1,12}$/);
  });

  it("acha o tipo sem ligar para acento e maiúscula; o personalizado vira a primeira palavra que diz algo", () => {
    expect(tipoDoCatalogo("inspecao TERMOGRAFICA")?.prefixo).toBe("TERMO");
    expect(prefixoDoTipo("Inspeção termográfica")).toBe("TERMO");
    expect(prefixoDoTipo("Retrofit de iluminação do galpão")).toBe("RETROFIT");
    expect(prefixoDoTipo("de da do")).toBe("SERV");
    expect(prefixoDoTipo("Adequação elétrica")).toBe("ADEQUACAO");
  });

  it("a proposta com IA é achada pelo getService, mas não entra na lista de serviços", () => {
    expect(getService(SERVICO_IA)?.key).toBe(SERVICO_IA);
    expect(SERVICES.some((s) => s.key === SERVICO_IA)).toBe(false);
  });

  it("as listas mostram o tipo escolhido, não a chave", () => {
    expect(rotuloDoServico(SERVICO_IA, { tipoServico: "Perícia técnica" })).toBe("Perícia técnica");
    expect(rotuloDoServico(SERVICO_IA, {})).toBe("Proposta com IA");
    expect(rotuloDoServico(SERVICO_OUTRO, { servicoOutro: "Consultoria tarifária" })).toBe("Consultoria tarifária");
    expect(rotuloDoServico("spda", {}, "SPDA e gerenciamento de risco")).toBe("SPDA e gerenciamento de risco");
  });
});

describe("Proposta com IA — o que não pode ir para o documento", () => {
  const com = (texto: string): Rascunho => ({ ...RASCUNHO, observacoes: [texto] });

  it.each([
    "Texto elaborado com inteligência artificial.",
    "Proposta gerada por IA.",
    "Redigido pelo Claude.",
    "Documento gerado automaticamente.",
    "Escrito por um assistente virtual.",
    "Valor: [inserir valor].",
    "Prazo de XXX dias.",
    "Inclui **ART**.",
  ])("barra: %s", (texto) => {
    expect(mencoesProibidas(com(texto))).not.toEqual([]);
  });

  it.each(["Diagnóstico de ENERGIA e CONSULTORIA.", "Via de acesso pelo portão 2.", "Prazo de 10 dias.", "PROPOSTA TÉCNICA E COMERCIAL — AUDITORIA ENERGÉTICA"])(
    "não barra texto comum: %s",
    (texto) => {
      expect(mencoesProibidas(com(texto))).toEqual([]);
    },
  );

  it("normaliza a resposta e recusa proposta sem item com valor", () => {
    const ok = validarRascunho({ ...RASCUNHO, titulo: "  PROPOSTA   TÉCNICA  ", itens: [...RASCUNHO.itens, { descricao: "  ", valor: 10, condicao: "" }] });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.rascunho.titulo).toBe("PROPOSTA TÉCNICA");
      expect(ok.rascunho.itens).toHaveLength(2); // o item sem descrição sai
    }
    const semValor = validarRascunho({ ...RASCUNHO, itens: RASCUNHO.itens.map((i) => ({ ...i, valor: 0 })) });
    expect(semValor.ok).toBe(false);
  });
});

describe("Proposta com IA — redação (cliente de mentira, sem rede)", () => {
  it("o primeiro pedido leva os anexos pelo id, o formulário e as regras fixas em cache; pede JSON e tem modelo de reserva", async () => {
    const { cliente, pedidos } = clienteFalso([{ texto: resposta(RASCUNHO) }]);
    const r = await redigir({ cliente, formulario: FORM, conversa: [] });
    expect(r.ok).toBe(true);
    expect(pedidos).toHaveLength(1);
    const p = pedidos[0];
    expect(p.model).toBe(MODELO);
    expect(p.fallbacks).toBe("default");
    expect(p.betas).toContain("server-side-fallback-2026-07-01");
    expect(p.thinking).toEqual({ type: "adaptive" });
    expect(p.output_config.format.type).toBe("json_schema");
    expect(p.system[0].cache_control).toEqual({ type: "ephemeral" });
    expect(p).not.toHaveProperty("temperature");
    const blocos = p.messages[0].content;
    expect(blocos[0]).toMatchObject({ type: "document", source: { type: "file", file_id: "file_pdf" } });
    expect(blocos[1]).toMatchObject({ type: "image", source: { type: "file", file_id: "file_img" } });
    expect(blocos[2].text).toContain("R$ 4.800,00");
    expect(blocos[2].text).toContain("<descricao>");
  });

  it("no primeiro texto, o valor do formulário manda: soma errada vai inteira para o item principal", async () => {
    const errado = { ...RASCUNHO, itens: [{ ...RASCUNHO.itens[0], valor: 5000 }, { ...RASCUNHO.itens[1], valor: 300 }] };
    const { cliente } = clienteFalso([{ texto: resposta(errado) }]);
    const r = await redigir({ cliente, formulario: FORM, conversa: [] });
    expect(r.ok && r.rascunho.itens.map((i) => i.valor)).toEqual([4800, 0]);
  });

  it("texto que menciona IA volta ao modelo para corrigir, uma vez; se insistir, nada é aceito", async () => {
    const comIa = { ...RASCUNHO, objeto: "Proposta elaborada com inteligência artificial." };
    const a = clienteFalso([{ texto: resposta(comIa) }, { texto: resposta(RASCUNHO) }]);
    const r = await redigir({ cliente: a.cliente, formulario: FORM, conversa: [] });
    expect(r.ok).toBe(true);
    expect(r.rodadas).toBe(2);
    const correcao = a.pedidos[1].messages.at(-1).content as string;
    expect(correcao).toContain("inteligência artificial");

    const b = clienteFalso([{ texto: resposta(comIa) }, { texto: resposta(comIa) }]);
    const r2 = await redigir({ cliente: b.cliente, formulario: FORM, conversa: [] });
    expect(r2.ok).toBe(false);
    expect(b.pedidos).toHaveLength(2);
  });

  it("recusa e texto cortado viram aviso, sem texto aceito", async () => {
    const recusa = await redigir({ cliente: clienteFalso([{ stop: "refusal" }]).cliente, formulario: FORM, conversa: [] });
    expect(recusa).toMatchObject({ ok: false, motivo: "recusa" });
    const cortada = await redigir({ cliente: clienteFalso([{ stop: "max_tokens", texto: "{\"mensagem\":" }]).cliente, formulario: FORM, conversa: [] });
    expect(cortada).toMatchObject({ ok: false, motivo: "cortada" });
  });

  it("a alteração reenvia a conversa como texto, com o total vigente, e aceita o novo valor pedido", async () => {
    const conversa = [{ papel: "plataforma" as const, texto: "Proposta redigida.", em: "2026-12-15T10:00:00Z", rascunho: RASCUNHO }];
    const msgs = montarMensagens(FORM, conversa, "O total passa a ser R$ 5.200,00.");
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(JSON.parse(msgs[1].content as string).proposta.titulo).toBe(RASCUNHO.titulo);
    expect(msgs[2].content).toContain("Valor total vigente: R$ 4.800,00");

    const novo = { ...RASCUNHO, itens: [{ ...RASCUNHO.itens[0], valor: 5200 }, RASCUNHO.itens[1]] };
    const { cliente } = clienteFalso([{ texto: resposta(novo, "Valor atualizado.") }]);
    const r = await redigir({ cliente, formulario: FORM, conversa, pedido: "O total passa a ser R$ 5.200,00." });
    expect(r.ok && r.rascunho.itens[0].valor).toBe(5200);
  });
});

describe("Proposta com IA — documento", () => {
  const molde = fs.readFileSync(path.join(process.cwd(), getService(SERVICO_IA)!.templateFile));
  const textoDo = (buf: Buffer) =>
    (new PizZip(buf).file("word/document.xml")!.asText().match(/<w:t[^>]*>([^<]*)<\/w:t>/g) ?? []).map((s) => s.replace(/<[^>]+>/g, "")).join(" ");

  it("sai no molde padrão, com a referência do tipo, o engenheiro escolhido e o item incluso sem preço", () => {
    const dados: DadosPropostaIa = { ...FORM, rascunho: RASCUNHO, conversa: [] };
    const servico = getService(SERVICO_IA)!;
    const { data } = servico.map(servico.zodSchema.parse(montarFormData(dados)));
    expect(String(data.referencia)).toMatch(/^GTA-2026-.+-TERMO-003$/);
    const texto = textoDo(renderDocx(molde, data as Record<string, unknown>));
    expect(texto).toContain("Ana Beatriz Lima");
    expect(texto).not.toContain("Tito Alves Pereira");
    expect(texto).toContain("Incluso no escopo");
    expect(texto).toContain("R$ 4.800,00");
    expect(texto).not.toMatch(/[{}]/);
  });

  it("os outros serviços do molde padrão continuam com o engenheiro de sempre", () => {
    const texto = textoDo(renderDocx(molde, { tituloProposta: "X", itens: [], observacoes: [] }));
    expect(texto).toContain("Tito Alves Pereira");
  });
});

describe("Proposta com IA — anexos", () => {
  const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d]);
  it("aceita PDF e imagem só quando extensão, tipo e assinatura batem", () => {
    expect(tipoDoArquivo("application/pdf", "planta.pdf", pdf)).toBe("pdf");
    expect(tipoDoArquivo("image/png", "foto.PNG", png)).toBe("imagem");
    expect(tipoDoArquivo("application/pdf", "planta.png", pdf)).toBeNull();
    expect(tipoDoArquivo("image/png", "foto.png", pdf)).toBeNull();
    expect(tipoDoArquivo("application/vnd.ms-excel", "a.xls", pdf)).toBeNull();
  });
});
