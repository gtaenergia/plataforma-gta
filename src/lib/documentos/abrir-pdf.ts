import {
  ParseSpeeds,
  PDFCatalog,
  PDFContext,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFObject,
  PDFObjectParser,
  PDFPageTree,
  PDFParser,
  PDFRawStream,
  PDFRef,
  decodePDFRawStream,
} from "pdf-lib";

/**
 * Abre o PDF com o pdf-lib, para contar e separar as páginas, com teto do que
 * ele descompacta e percorre. O pdf-lib não tem limite nenhum: ele descompacta
 * inteiros os fluxos de objetos e as tabelas de referências ao abrir, e poucos
 * KB viram GB. Os limites contam trabalho (bytes e passos), e não tempo: o
 * mesmo arquivo dá sempre o mesmo resultado.
 *
 * Passar do limite não é erro para quem lê o documento: sem a conta das
 * páginas, a leitura segue com o arquivo inteiro, até a página
 * `MAX_PAGINAS_SEM_CONTAGEM`.
 */

/** Tudo o que sai dos fluxos de objetos de um PDF. Cada MB pode ocupar uns 70 MB de memória depois de interpretado. */
const MAX_DESCOMPACTADO = 8 * 1024 * 1024;
/** Compactações uma dentro da outra; na prática, uma ou duas. */
const MAX_FILTROS = 3;
/** Cada byte é lido poucas vezes; um arquivo feito para isso faz reler o mesmo trecho sem fim. */
const PASSOS_POR_BYTE = 30;
const PASSOS_LIVRES = 1_000_000;
/** Itens da árvore de páginas, contando cada vez que um ramo repetido aparece. */
const MAX_ITENS_DA_ARVORE = 100_000;

class PdfPesadoDemais extends Error {}

const nome = (s: string) => PDFName.of(s);

/** Só o que se usa dos fluxos do pdf-lib: a declaração de tipos não publica os campos internos. */
interface FluxoDoPdfLib {
  decode(): Uint8Array;
  ensureBuffer?: (tamanho: number) => Uint8Array;
  stream?: FluxoDoPdfLib;
}

class LeitorLimitado extends PDFParser {
  /** Dentro do pdf-lib, o erro de um objeto só o descarta; o limite tem de parar a abertura. */
  passouDoLimite = false;
  private aDescompactar = MAX_DESCOMPACTADO;

  constructor(bytes: Uint8Array) {
    // O ritmo padrão do pdf-lib: entre os objetos, devolve a vez a outros pedidos.
    super(bytes, ParseSpeeds.Slow);
    let passos = PASSOS_LIVRES + bytes.length * PASSOS_POR_BYTE;
    const leitor = this.bytes;
    const avancar = leitor.next.bind(leitor);
    leitor.next = () => {
      if (--passos < 0) this.parar();
      return avancar();
    };
  }

  private parar(): never {
    this.passouDoLimite = true;
    throw new PdfPesadoDemais();
  }

  /**
   * O pdf-lib passa aqui antes de descompactar: os dois tipos de fluxo que ele
   * abriria sozinho já saem daqui resolvidos, e o que ele recebe está vazio.
   */
  parseObject(): PDFObject {
    const objeto = super.parseObject();
    if (!(objeto instanceof PDFRawStream)) return objeto;
    const tipo = objeto.dict.lookup(nome("Type"));
    if (tipo === nome("ObjStm")) {
      this.lerFluxoDeObjetos(objeto);
      return PDFRawStream.of(this.context.obj({ Type: "ObjStm", N: 0, First: 0 }), new Uint8Array());
    }
    if (tipo === nome("XRef")) {
      // Da tabela de referências só interessa o dicionário (a raiz do documento): o pdf-lib acha os objetos percorrendo o arquivo.
      const { dict } = objeto;
      for (const chave of ["Filter", "DecodeParms"]) dict.delete(nome(chave));
      dict.set(nome("Size"), PDFNumber.of(0));
      dict.set(nome("Index"), this.context.obj([]));
      dict.set(nome("W"), this.context.obj([0, 0, 0]));
      return PDFRawStream.of(dict, new Uint8Array());
    }
    return objeto;
  }

  /**
   * Cada objeto é lido no trecho que é só dele, até o começo do seguinte. O
   * pdf-lib lê de cada posição em diante: com muitas posições sobre o mesmo
   * trecho, ele o releria a cada uma.
   */
  private lerFluxoDeObjetos(fluxo: PDFRawStream): void {
    const n = fluxo.dict.lookup(nome("N"), PDFNumber).asNumber();
    const primeiro = fluxo.dict.lookup(nome("First"), PDFNumber).asNumber();
    const conteudo = this.descompactar(fluxo);
    const indice = Buffer.from(conteudo.buffer, conteudo.byteOffset, conteudo.byteLength).toString("latin1", 0, primeiro).match(/\d+/g) ?? [];
    const objetos: { numero: number; inicio: number }[] = [];
    for (let i = 0; i < n && 2 * i + 1 < indice.length; i++) objetos.push({ numero: Number(indice[2 * i]), inicio: primeiro + Number(indice[2 * i + 1]) });
    objetos.sort((a, b) => a.inicio - b.inicio);
    objetos.forEach(({ numero, inicio }, i) => {
      const trecho = conteudo.subarray(inicio, objetos[i + 1]?.inicio);
      if (trecho.length) this.context.assign(PDFRef.of(numero), PDFObjectParser.forBytes(trecho, this.context).parseObject());
    });
  }

  private descompactar(fluxo: PDFRawStream): Uint8Array {
    const filtros = fluxo.dict.lookup(nome("Filter"));
    if (filtros && "size" in filtros && (filtros as { size(): number }).size() > MAX_FILTROS) this.parar();
    const saida = decodePDFRawStream(fluxo) as unknown as FluxoDoPdfLib;
    // Todo fluxo compactado cresce por `ensureBuffer`, um bloco de cada vez.
    for (let f: FluxoDoPdfLib | undefined = saida; f?.ensureBuffer; f = f.stream) {
      const crescer = f.ensureBuffer.bind(f);
      f.ensureBuffer = (tamanho) => (tamanho > this.aDescompactar ? this.parar() : crescer(tamanho));
    }
    const conteudo = saida.decode();
    this.aDescompactar -= conteudo.length;
    if (this.aDescompactar < 0) this.parar();
    return conteudo;
  }
}

/** Um ramo repetido (ou que contém a si mesmo) multiplica as páginas a cada nível. */
function conferirArvore(context: PDFContext): void {
  const catalogo = context.lookup(context.trailerInfo.Root);
  if (!(catalogo instanceof PDFCatalog)) return;
  const pilha = [catalogo.Pages()];
  let itens = 0;
  for (let ramo = pilha.pop(); ramo; ramo = pilha.pop()) {
    const filhos = ramo.Kids();
    for (let i = 0; i < filhos.size(); i++) {
      if (++itens > MAX_ITENS_DA_ARVORE) throw new PdfPesadoDemais();
      const filho = context.lookup(filhos.get(i));
      if (filho instanceof PDFPageTree) pilha.push(filho);
    }
  }
}

/** O mesmo que `PDFDocument.load`, com o leitor limitado (o construtor só é privado na declaração de tipos). */
async function carregar(bytes: Uint8Array): Promise<PDFDocument> {
  const leitor = new LeitorLimitado(bytes);
  const context = await leitor.parseDocument();
  if (leitor.passouDoLimite) throw new PdfPesadoDemais();
  conferirArvore(context);
  const Documento = PDFDocument as unknown as new (context: PDFContext, ignoreEncryption: boolean, updateMetadata: boolean) => PDFDocument;
  return new Documento(context, true, false);
}

/**
 * As páginas do PDF e, quando dá para separá-las, o documento aberto. Protegido
 * por senha, as páginas contam (a árvore de páginas não é cifrada), mas
 * separadas sairiam ilegíveis: vai o arquivo inteiro.
 */
export async function abrirPdf(bytes: Uint8Array): Promise<{ pdf: PDFDocument | null; paginas: number | null }> {
  try {
    const pdf = await carregar(bytes);
    const paginas = pdf.getPageCount();
    if (paginas === 0) return { pdf: null, paginas: null };
    return { pdf: pdf.isEncrypted ? null : pdf, paginas };
  } catch {
    return { pdf: null, paginas: null };
  }
}
