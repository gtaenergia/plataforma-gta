import type { AnexoDaConversa } from "@/lib/proposta-ia/conversa/tipos";

/**
 * O envio de arquivos da conversa, no navegador.
 *
 * - Foto: JPG acima de 1,5 MB, PNG acima de 4 MB e todo WEBP viram JPG de no
 *   máximo 2.560 px no lado maior (o .docx não aceita WEBP; o espaço de
 *   arquivos é de 1 GB para a plataforma inteira).
 * - Até o limite da rota (4 MB em produção), o arquivo vai pela própria rota.
 *   Acima disso, até 25 MB, vai direto ao armazenamento com uma autorização
 *   da plataforma, e depois é registrado.
 */

export interface ConfigDoEnvio {
  direto: boolean;
  limiteDaRota: number;
  maximo: number;
}

const LADO_MAXIMO = 2560;

async function paraJpg(arquivo: File): Promise<File> {
  try {
    const imagem = await createImageBitmap(arquivo);
    const escala = Math.min(1, LADO_MAXIMO / Math.max(imagem.width, imagem.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(imagem.width * escala);
    canvas.height = Math.round(imagem.height * escala);
    const ctx = canvas.getContext("2d");
    if (!ctx) return arquivo;
    // Transparência viraria fundo preto no JPG.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(imagem, 0, 0, canvas.width, canvas.height);
    imagem.close();
    const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", 0.85));
    if (!blob) return arquivo;
    return new File([blob], arquivo.name.replace(/\.(jpe?g|png|webp)$/i, "") + ".jpg", { type: "image/jpeg" });
  } catch {
    // Formato que o navegador não abre (HEIC fora do Safari): segue o original.
    return arquivo;
  }
}

/** A foto pronta para enviar; o resto segue como está. */
export async function prepararArquivo(arquivo: File): Promise<File> {
  const nome = arquivo.name.toLowerCase();
  const ehJpg = /\.jpe?g$/.test(nome) || arquivo.type === "image/jpeg";
  const ehPng = /\.png$/.test(nome) || arquivo.type === "image/png";
  const ehWebp = /\.webp$/.test(nome) || arquivo.type === "image/webp";
  if (ehWebp || (ehJpg && arquivo.size > 1.5 * 1024 * 1024) || (ehPng && arquivo.size > 4 * 1024 * 1024)) {
    const jpg = await paraJpg(arquivo);
    return ehWebp || jpg.size < arquivo.size ? jpg : arquivo;
  }
  return arquivo;
}

const megas = (b: number) => `${Math.round(b / (1024 * 1024))} MB`;

/** Envia um arquivo para a conversa. Devolve o anexo registrado, ou o motivo em texto. */
export async function enviarArquivo(conversaId: string, original: File, config: ConfigDoEnvio): Promise<{ anexo: AnexoDaConversa } | { erro: string }> {
  const arquivo = await prepararArquivo(original);
  if (arquivo.size === 0) return { erro: `${original.name}: o arquivo está vazio.` };
  if (arquivo.size > config.maximo) return { erro: `${original.name}: passa do limite de ${megas(config.maximo)}.` };
  const base = `/api/proposta-ia/conversas/${conversaId}/anexos`;
  try {
    if (arquivo.size <= config.limiteDaRota || !config.direto) {
      if (arquivo.size > config.limiteDaRota) return { erro: `${original.name}: passa do limite de ${megas(config.limiteDaRota)}.` };
      const corpo = new FormData();
      corpo.append("arquivo", arquivo, arquivo.name);
      const res = await fetch(base, { method: "POST", body: corpo });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { erro: `${original.name}: ${data.error ?? "não foi possível enviar."}` };
      return { anexo: data.anexo as AnexoDaConversa };
    }
    // Arquivo grande: direto ao armazenamento, com a autorização da plataforma.
    const { upload } = await import("@vercel/blob/client");
    const caminho = `propostas/${conversaId}/${crypto.randomUUID()}-${arquivo.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\w.-]+/g, "_").slice(-80)}`;
    const blob = await upload(caminho, arquivo, { access: "public", handleUploadUrl: `${base}/token`, contentType: arquivo.type || undefined });
    const res = await fetch(`${base}/registrar`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: blob.url, nome: arquivo.name }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { erro: `${original.name}: ${data.error ?? "não foi possível registrar."}` };
    return { anexo: data.anexo as AnexoDaConversa };
  } catch {
    return { erro: `${original.name}: falha de conexão. Tente de novo.` };
  }
}

/** "1,2 MB", "340 KB". */
export function tamanho(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB`;
  return `${Math.max(1, Math.round(bytes / 1024)).toLocaleString("pt-BR")} KB`;
}
