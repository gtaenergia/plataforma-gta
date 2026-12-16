import ExcelJS from "exceljs";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { lerConteudo, MAX_CARACTERES_LEITURA, tipoDoArquivo, type Leitura } from "@/lib/arquivos/leitura";

/*
 * Leitura dos anexos da conversa da Proposta com IA. Todos os arquivos são
 * montados em memória (sem rede e sem arquivo no repositório).
 */

const bytes = (s: string) => new TextEncoder().encode(s);

function comoTexto(leitura: Leitura): Extract<Leitura, { tipo: "texto" }> {
  if (leitura.tipo !== "texto") throw new Error(`Esperava texto e veio ${JSON.stringify(leitura)}`);
  return leitura;
}

function comoSemLeitura(leitura: Leitura): Extract<Leitura, { tipo: "sem_leitura" }> {
  if (leitura.tipo !== "sem_leitura") throw new Error(`Esperava sem leitura e veio ${JSON.stringify(leitura)}`);
  return leitura;
}

/** Bytes pseudoaleatórios, sempre os mesmos, começando por 0 (não casa com assinatura nenhuma). */
function bytesAleatorios(n: number): Uint8Array {
  const b = new Uint8Array(n);
  let x = 12345;
  for (let i = 1; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    b[i] = x >>> 24;
  }
  return b;
}

const PDF = bytes("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");
const PNG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52);
const JPG = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0);
const OLE = Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0, 0, 0, 0, 0);

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const paragrafo = (t: string) => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
const celula = (t: string) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${paragrafo(t)}</w:tc>`;

async function docxMinimo(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file(
    "_rels/.rels",
    '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      "</Relationships>",
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W}><w:body>
<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t>Memorial descritivo</w:t></w:r></w:p>
<w:p><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Potência </w:t></w:r><w:r><w:t>&amp; demanda</w:t></w:r><w:r><w:tab/><w:t>75 kVA</w:t></w:r></w:p>
<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tr>${celula("Item")}${celula("Qtd")}</w:tr><w:tr>${celula("Disjuntor")}${celula("3")}</w:tr></w:tbl>
<w:p><w:r><w:t>Texto final</w:t></w:r><w:del w:id="1" w:author="X"><w:r><w:delText>apagado</w:delText></w:r></w:del></w:p>
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`,
  );
  zip.file("docProps/app.xml", "<Properties><Pages>4</Pages></Properties>");
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

async function xlsxMinimo(): Promise<Uint8Array> {
  const livro = new ExcelJS.Workbook();
  const resumo = livro.addWorksheet("Resumo");
  resumo.addRow(["Item", "Valor", "Data", "Dobro"]);
  resumo.addRow(["Cabo 10 mm²", 10.5, new Date(Date.UTC(2026, 11, 16)), { formula: "B2*2", result: 21 }]);
  resumo.getCell("C2").numFmt = "dd/mm/yyyy";
  const obra = livro.addWorksheet("Mão de obra");
  obra.addRow(["Eletricista", 1200]);
  obra.addRow(["Encargos", 0.25]);
  obra.getCell("B2").numFmt = "0%";
  obra.mergeCells("A4:C4");
  obra.getCell("A4").value = "Título mesclado";
  return new Uint8Array(await livro.xlsx.writeBuffer());
}

const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const slide = (t: string) =>
  `<p:sld ${A}><p:cSld><p:spTree><p:sp><p:txBody><a:bodyPr/>` +
  `<a:p><a:pPr><a:tabLst><a:tab pos="0"/></a:tabLst></a:pPr><a:r><a:rPr lang="pt-BR"/><a:t>${t}</a:t></a:r><a:br/><a:r><a:t>linha 2</a:t></a:r></a:p>` +
  "</p:txBody></p:sp></p:spTree></p:cSld></p:sld>";

async function pptxMinimo(comOrdem = false): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("ppt/slides/slide1.xml", slide("Proposta"));
  zip.file("ppt/slides/slide2.xml", slide("Escopo"));
  zip.file("ppt/slides/slide10.xml", slide("Prazo"));
  if (comOrdem) {
    // A apresentação manda o slide10 para o começo.
    zip.file(
      "ppt/presentation.xml",
      `<p:presentation ${A} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst>` +
        '<p:sldId id="256" r:id="rId3"/><p:sldId id="257" r:id="rId1"/><p:sldId id="258" r:id="rId2"/></p:sldIdLst></p:presentation>',
    );
    zip.file(
      "ppt/_rels/presentation.xml.rels",
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://x/slide" Target="slides/slide1.xml"/>' +
        '<Relationship Id="rId2" Type="http://x/slide" Target="slides/slide2.xml"/>' +
        '<Relationship Id="rId3" Type="http://x/slide" Target="slides/slide10.xml"/></Relationships>',
    );
  }
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

const ODF = [
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"',
  'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"',
  'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"',
].join(" ");

async function odf(mimetype: string, corpo: string): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("mimetype", mimetype, { compression: "STORE" });
  zip.file("content.xml", `<?xml version="1.0" encoding="UTF-8"?><office:document-content ${ODF}><office:body>${corpo}</office:body></office:document-content>`);
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

describe("tipoDoArquivo", () => {
  it("PDF e imagens verdadeiros abrem no navegador", () => {
    expect(tipoDoArquivo("planta.pdf", PDF)).toEqual({ extensao: "pdf", contentType: "application/pdf", abreNoNavegador: true, perigoso: false });
    expect(tipoDoArquivo("Foto.PNG", PNG)).toEqual({ extensao: "png", contentType: "image/png", abreNoNavegador: true, perigoso: false });
    expect(tipoDoArquivo("foto.jpeg", JPG)).toMatchObject({ contentType: "image/jpeg", abreNoNavegador: true });
    expect(tipoDoArquivo("a.gif", bytes("GIF89a\u0001\u0000"))).toMatchObject({ contentType: "image/gif", abreNoNavegador: true });
    expect(tipoDoArquivo("a.webp", bytes("RIFF\u0000\u0000\u0000\u0000WEBPVP8 "))).toMatchObject({ contentType: "image/webp", abreNoNavegador: true });
  });

  it("vale o conteúdo, não a extensão", () => {
    // PNG com nome de .jpg: o tipo do download é o do conteúdo.
    expect(tipoDoArquivo("foto.jpg", PNG)).toMatchObject({ extensao: "jpg", contentType: "image/png", abreNoNavegador: true });
    // A extensão promete PDF, mas os bytes não são de PDF: baixa como binário e não abre.
    expect(tipoDoArquivo("planta.pdf", bytes("isto não é PDF"))).toMatchObject({ contentType: "application/octet-stream", abreNoNavegador: false });
  });

  it("página, SVG, script e programa são perigosos e nunca abrem", () => {
    const html = bytes("<!DOCTYPE html><html><body><script>alert(1)</script></body></html>");
    const perigoso = { contentType: "application/octet-stream", abreNoNavegador: false, perigoso: true };
    expect(tipoDoArquivo("pagina.html", html)).toMatchObject(perigoso);
    // Página com nome de imagem: o conteúdo denuncia.
    expect(tipoDoArquivo("foto.png", html)).toMatchObject(perigoso);
    expect(tipoDoArquivo("logo.svg", bytes('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))).toMatchObject(perigoso);
    expect(tipoDoArquivo("logo.png", bytes('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>'))).toMatchObject(perigoso);
    expect(tipoDoArquivo("app.js", bytes("console.log(1)"))).toMatchObject(perigoso);
    expect(tipoDoArquivo("pagina.mht", bytes("MIME-Version: 1.0\nContent-Type: multipart/related; boundary=x\n"))).toMatchObject(perigoso);
    expect(tipoDoArquivo("instalador.bin", Uint8Array.of(0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00))).toMatchObject(perigoso);
  });

  it("XML só é perigoso com script dentro", () => {
    const comScript = '<?xml version="1.0"?><dados><x:script xmlns:x="http://www.w3.org/1999/xhtml">alert(1)</x:script></dados>';
    expect(tipoDoArquivo("dados.xml", bytes(comScript))).toMatchObject({ perigoso: true, contentType: "application/octet-stream" });
    expect(tipoDoArquivo("dados.xml", bytes('<?xml version="1.0"?><dados><item>1</item></dados>'))).toEqual({
      extensao: "xml",
      contentType: "application/xml",
      abreNoNavegador: false,
      perigoso: false,
    });
  });

  it("Office, texto, DWG e ZIP baixam com o tipo certo e não abrem", async () => {
    expect(tipoDoArquivo("memorial.docx", await docxMinimo())).toEqual({
      extensao: "docx",
      contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      abreNoNavegador: false,
      perigoso: false,
    });
    expect(tipoDoArquivo("antigo.doc", OLE)).toMatchObject({ contentType: "application/msword", perigoso: false });
    expect(tipoDoArquivo("notas.txt", bytes("oi"))).toMatchObject({ contentType: "text/plain; charset=utf-8", abreNoNavegador: false });
    expect(tipoDoArquivo("prancha.dwg", bytes("AC1032\u0000\u0000"))).toMatchObject({ contentType: "application/acad", abreNoNavegador: false });
    expect(tipoDoArquivo("SEM-NOME", PDF)).toMatchObject({ extensao: "", contentType: "application/pdf", abreNoNavegador: true });
  });
});

describe("lerConteudo: PDF e imagem", () => {
  it("PDF verdadeiro segue como PDF, mesmo com outro nome", async () => {
    expect(await lerConteudo("planta.pdf", PDF)).toEqual({ tipo: "pdf" });
    expect(await lerConteudo("planta.txt", PDF)).toEqual({ tipo: "pdf" });
  });

  it("imagem verdadeira segue como imagem, pelo conteúdo", async () => {
    expect(await lerConteudo("foto.png", PNG)).toEqual({ tipo: "imagem", mediaType: "image/png" });
    expect(await lerConteudo("foto.jpg", JPG)).toEqual({ tipo: "imagem", mediaType: "image/jpeg" });
    expect(await lerConteudo("foto.png", JPG)).toEqual({ tipo: "imagem", mediaType: "image/jpeg" });
    expect(await lerConteudo("a.gif", bytes("GIF87a\u0001\u0000"))).toEqual({ tipo: "imagem", mediaType: "image/gif" });
    expect(await lerConteudo("a.webp", bytes("RIFF\u0000\u0000\u0000\u0000WEBPVP8 "))).toEqual({ tipo: "imagem", mediaType: "image/webp" });
  });

  it("HEIC pede JPG ou PNG", async () => {
    const heic = Uint8Array.of(0, 0, 0, 0x18, ...bytes("ftypheic"), 0, 0, 0, 0, ...bytes("mif1heic"));
    expect(await lerConteudo("IMG_0001.HEIC", heic)).toEqual({ tipo: "sem_leitura", motivo: "Foto em HEIC; envie em JPG ou PNG." });
  });
});

describe("lerConteudo: Word, Excel e PowerPoint", () => {
  it(".docx: parágrafos e tabela na ordem, sem propriedades nem texto excluído", async () => {
    const leitura = comoTexto(await lerConteudo("memorial.docx", await docxMinimo()));
    expect(leitura.texto).toBe("Memorial descritivo\nPotência & demanda 75 kVA\n\nItem | Qtd\nDisjuntor | 3\n\nTexto final");
    expect(leitura.cortado).toBe(false);
    expect(leitura.descricao).toBe("Documento do Word, 4 páginas aprox., com 1 tabela");
  });

  it(".xlsx: cada aba com as linhas, valores calculados e datas em dd/mm/aaaa", async () => {
    const leitura = comoTexto(await lerConteudo("orcamento.xlsx", await xlsxMinimo()));
    expect(leitura.texto).toContain("Aba: Resumo\nItem | Valor | Data | Dobro\nCabo 10 mm² | 10,5 | 16/12/2026 | 21");
    expect(leitura.texto).toContain("Aba: Mão de obra\nEletricista | 1200\nEncargos | 25%");
    expect(leitura.texto).not.toContain("B2*2");
    // Célula mesclada aparece uma vez só.
    expect(leitura.texto.match(/Título mesclado/g)).toHaveLength(1);
    expect(leitura.descricao).toBe("Planilha com 2 abas: Resumo, Mão de obra");
  });

  it(".pptx: slides em ordem numérica (slide2 antes de slide10)", async () => {
    const leitura = comoTexto(await lerConteudo("apresentacao.pptx", await pptxMinimo()));
    expect(leitura.texto).toBe("Slide 1:\nProposta\nlinha 2\n\nSlide 2:\nEscopo\nlinha 2\n\nSlide 3:\nPrazo\nlinha 2");
    expect(leitura.descricao).toBe("Apresentação do PowerPoint com 3 slides");
  });

  it(".pptx: com presentation.xml, vale a ordem da apresentação", async () => {
    const leitura = comoTexto(await lerConteudo("apresentacao.pptx", await pptxMinimo(true)));
    expect(leitura.texto.startsWith("Slide 1:\nPrazo")).toBe(true);
  });

  it("o conteúdo manda: .docx com nome de .xlsx é lido como Word", async () => {
    const leitura = comoTexto(await lerConteudo("trocado.xlsx", await docxMinimo()));
    expect(leitura.texto).toContain("Memorial descritivo");
  });

  it(".doc antigo (OLE) fica sem leitura, com a orientação", async () => {
    expect(await lerConteudo("antigo.doc", OLE)).toEqual({
      tipo: "sem_leitura",
      motivo: "Formato antigo do Office; salve como .docx/.xlsx/.pptx ou PDF.",
    });
    // O .docx com senha também é OLE por dentro.
    expect(comoSemLeitura(await lerConteudo("protegido.docx", OLE)).motivo).toContain("senha");
  });
});

describe("lerConteudo: LibreOffice e RTF", () => {
  it(".odt: parágrafos, sem comentários", async () => {
    const odt = await odf(
      "application/vnd.oasis.opendocument.text",
      "<office:text><text:h>Título</text:h><text:p>Olá<text:s text:c=\"2\"/>mundo<text:tab/>fim</text:p>" +
        "<text:p>Antes<office:annotation><text:p>comentário</text:p></office:annotation> depois</text:p></office:text>",
    );
    const leitura = comoTexto(await lerConteudo("texto.odt", odt));
    expect(leitura.texto).toBe("Título\nOlá mundo fim\nAntes depois");
    expect(leitura.descricao).toBe("Documento do LibreOffice, 1 página aprox.");
  });

  it(".ods: linhas e células repetidas respeitam os tetos", async () => {
    const ods = await odf(
      "application/vnd.oasis.opendocument.spreadsheet",
      '<office:spreadsheet><table:table table:name="Orçamento"><table:table-column table:number-columns-repeated="3"/>' +
        '<table:table-row><table:table-cell><text:p>Item</text:p></table:table-cell><table:table-cell><text:p>Valor</text:p></table:table-cell><table:table-cell table:number-columns-repeated="16380"/></table:table-row>' +
        '<table:table-row table:number-rows-repeated="2"><table:table-cell><text:p>Cabo</text:p></table:table-cell><table:table-cell><text:p>R$ 10,00</text:p></table:table-cell></table:table-row>' +
        '<table:table-row table:number-rows-repeated="1048570"><table:table-cell table:number-columns-repeated="16384"/></table:table-row>' +
        "</table:table></office:spreadsheet>",
    );
    const leitura = comoTexto(await lerConteudo("orcamento.ods", ods));
    expect(leitura.texto).toBe("Aba: Orçamento\nItem | Valor\nCabo | R$ 10,00\nCabo | R$ 10,00");
    expect(leitura.descricao).toBe("Planilha do LibreOffice com 1 aba: Orçamento");
  });

  it(".rtf: texto sem palavras de controle nem grupos de metadados", async () => {
    const rtf = String.raw`{\rtf1\ansi\ansicpg1252{\fonttbl{\f0 Arial;}}{\colortbl;\red0\green0\blue0;}{\*\generator Riched20}\f0\fs22 Instala\'e7\'e3o el\u233?trica\par Segunda linha\par}`;
    const leitura = comoTexto(await lerConteudo("carta.rtf", bytes(rtf)));
    expect(leitura.texto).toBe("Instalação elétrica\nSegunda linha");
    expect(leitura.descricao).toBe("Documento RTF, 1 página aprox.");
  });
});

describe("lerConteudo: texto e HTML", () => {
  it("texto em UTF-8 e em latin1", async () => {
    expect(comoTexto(await lerConteudo("notas.txt", bytes("Instalação elétrica\nQuadro geral"))).texto).toBe("Instalação elétrica\nQuadro geral");
    const latin1 = Uint8Array.from(Buffer.from("Instalação elétrica\nQuadro geral", "latin1"));
    const leitura = comoTexto(await lerConteudo("notas.txt", latin1));
    expect(leitura.texto).toBe("Instalação elétrica\nQuadro geral");
    expect(leitura.descricao).toBe("Texto com 2 linhas");
    expect(comoTexto(await lerConteudo("cargas.csv", bytes("circuito;potencia\n1;1500\n"))).descricao).toBe("Tabela em CSV com 2 linhas");
  });

  it("HTML com <script>: perigoso para baixar, e o texto sai sem as tags e sem o script", async () => {
    const html =
      "<!DOCTYPE html><html><head><title>Orçamento</title><style>p{color:red}</style><script>alert(\"x\")</script></head>" +
      "<body><h1>Proposta &amp; escopo</h1><p>Valor:&nbsp;R$ 1.000</p><table><tr><td>A</td><td>B</td></tr></table>" +
      '<script>document.write("y")</script></body></html>';
    expect(tipoDoArquivo("pagina.html", bytes(html)).perigoso).toBe(true);
    const leitura = comoTexto(await lerConteudo("pagina.html", bytes(html)));
    expect(leitura.texto).toBe("Título: Orçamento\n\nProposta & escopo\nValor: R$ 1.000\nA | B");
    expect(leitura.texto).not.toMatch(/alert|document\.write|color|</);
  });

  it("texto grande é cortado, e a descrição diz quanto foi lido", async () => {
    const grande = "Linha de teste do memorial.\n".repeat(7000); // 196.000 caracteres
    const leitura = comoTexto(await lerConteudo("grande.txt", bytes(grande)));
    expect(leitura.cortado).toBe(true);
    expect(leitura.texto).toHaveLength(MAX_CARACTERES_LEITURA);
    expect(leitura.descricao).toContain("primeiros 60.000 de 196.000 caracteres");

    const curto = comoTexto(await lerConteudo("grande.txt", bytes(grande), { maxCaracteres: 100 }));
    expect(curto.texto).toHaveLength(100);
    expect(curto.descricao).toContain("primeiros 100 de 196.000 caracteres");
  });

  it("sem extensão, lê se for texto", async () => {
    expect(comoTexto(await lerConteudo("LEIAME", bytes("Leia antes de instalar."))).texto).toBe("Leia antes de instalar.");
  });
});

describe("lerConteudo: ZIP", () => {
  it("lista tudo, lê o legível, ignora caminho com '..' e não abre ZIP dentro de ZIP", async () => {
    const zip = new JSZip();
    zip.file("leia-me.txt", "Instruções da obra");
    zip.file("docs/memorial.docx", await docxMinimo());
    zip.file("../fora.txt", "SEGREDO");
    zip.file("planta.pdf", PDF);
    zip.file("fotos/fachada.jpg", JPG);
    zip.file("antigo.zip", await new JSZip().file("interno.txt", "CONTEUDO INTERNO").generateAsync({ type: "uint8array" }));
    const leitura = comoTexto(await lerConteudo("pacote.zip", await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })));

    expect(leitura.texto).toContain("- leia-me.txt (20 bytes)"); // "ç" e "õ" ocupam 2 bytes em UTF-8
    expect(leitura.texto).toContain("- planta.pdf");
    expect(leitura.texto).toContain("- antigo.zip");
    expect(leitura.texto).toContain("--- leia-me.txt ---\nInstruções da obra");
    expect(leitura.texto).toContain("--- docs/memorial.docx ---\nMemorial descritivo");
    expect(leitura.texto).not.toContain("SEGREDO");
    expect(leitura.texto).not.toContain("fora.txt");
    expect(leitura.texto).not.toContain("CONTEUDO INTERNO");
    expect(leitura.descricao).toContain("Arquivo ZIP com 5 itens, 2 lidos");
    expect(leitura.descricao).toContain("1 PDF e 1 imagem dentro (planta.pdf, fotos/fachada.jpg)");
    expect(leitura.descricao).toContain("anexe-os soltos");
    expect(leitura.descricao).toContain("Compactado dentro do ZIP não é aberto (antigo.zip)");
    expect(leitura.descricao).toContain("1 item com caminho inválido foi ignorado");
  });

  it("lê no máximo 30 arquivos", async () => {
    const zip = new JSZip();
    for (let i = 1; i <= 35; i++) zip.file(`nota-${i}.txt`, `nota ${i}`);
    const leitura = comoTexto(await lerConteudo("notas.zip", await zip.generateAsync({ type: "uint8array" })));
    expect(leitura.texto).toContain("nota 30");
    expect(leitura.texto).not.toContain("--- nota-31.txt ---");
    expect(leitura.descricao).toContain("O limite de 30 arquivos lidos deixou 5 arquivos de fora.");
  });

  it("para no limite de 40 MB descompactados (zip bomb)", { timeout: 60_000 }, async () => {
    const enorme = new Uint8Array(41 * 1024 * 1024); // zeros: compactam para poucos KB
    const zip = new JSZip();
    zip.file("pequeno.txt", "ok, lido");
    zip.file("grande.txt", enorme);
    const leitura = comoTexto(await lerConteudo("bomba.zip", await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })));
    expect(leitura.texto).toContain("ok, lido");
    expect(leitura.descricao).toContain("limite de 40 MB");

    const docx = new JSZip();
    docx.file("word/document.xml", enorme);
    const bomba = await docx.generateAsync({ type: "uint8array", compression: "DEFLATE" });
    expect(comoSemLeitura(await lerConteudo("bomba.docx", bomba)).motivo).toContain("40 MB");
  });
});

describe("lerConteudo: sem leitura e arquivo corrompido", () => {
  it("bytes aleatórios com extensão .docx não lançam: ficam sem leitura", async () => {
    const motivo = "Não foi possível abrir o arquivo; confira se ele abre normalmente.";
    expect(await lerConteudo("memorial.docx", bytesAleatorios(4096))).toEqual({ tipo: "sem_leitura", motivo });
    // Começa como ZIP, mas o resto é lixo.
    const zipQuebrado = Uint8Array.of(0x50, 0x4b, 0x03, 0x04, ...bytesAleatorios(2048));
    expect(await lerConteudo("memorial.docx", zipQuebrado)).toEqual({ tipo: "sem_leitura", motivo });
  });

  it("DWG, DXF, RAR, vídeo, vazio e desconhecido", async () => {
    expect(await lerConteudo("prancha.dwg", bytes("AC1032\u0000\u0000\u0000"))).toEqual({
      tipo: "sem_leitura",
      motivo: "Desenho do AutoCAD; envie a prancha em PDF.",
    });
    expect(comoSemLeitura(await lerConteudo("prancha.dxf", bytes("0\nSECTION\n2\nHEADER\n"))).motivo).toBe("Desenho do AutoCAD; envie a prancha em PDF.");
    expect(comoSemLeitura(await lerConteudo("fotos.rar", bytes("Rar!\u001a\u0007\u0000"))).motivo).toBe("Compactado em RAR/7z; envie em ZIP.");
    const mp4 = Uint8Array.of(0, 0, 0, 0x18, ...bytes("ftypisom"), 0, 0, 2, 0, ...bytes("isomiso2"));
    expect(comoSemLeitura(await lerConteudo("visita.mp4", mp4)).motivo).toContain("Vídeo");
    expect(comoSemLeitura(await lerConteudo("vazio.txt", new Uint8Array(0))).motivo).toBe("O arquivo está vazio.");
    expect(comoSemLeitura(await lerConteudo("modelo.xyz", bytesAleatorios(512))).motivo).toContain(".xyz");
  });
});
