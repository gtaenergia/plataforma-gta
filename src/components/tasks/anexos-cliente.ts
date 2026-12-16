import { TAMANHO_MAXIMO_ANEXO, type AnexoTarefa } from "@/lib/tasks/anexos";

/**
 * O envio de anexos, no navegador: o mesmo na tarefa aberta e na criação.
 *
 * Foto de celular passa fácil de 4 MB e ocupa o espaço de arquivos (1 GB para
 * a plataforma inteira) à toa. JPG acima de 1,5 MB é reduzido para no máximo
 * 2.560 px no lado maior, qualidade 85% — continua legível para placa, quadro
 * e medidor. PNG só é convertido se passar do limite: costuma ser captura de
 * tela com texto, que o JPG borra.
 */

const REDUZIR_JPG_ACIMA = 1.5 * 1024 * 1024;
const LADO_MAXIMO = 2560;

async function reduzirFoto(arquivo: File): Promise<File> {
  const ehJpg = /\.jpe?g$/i.test(arquivo.name) || arquivo.type === "image/jpeg";
  const ehPng = /\.png$/i.test(arquivo.name) || arquivo.type === "image/png";
  if (!(ehJpg && arquivo.size > REDUZIR_JPG_ACIMA) && !(ehPng && arquivo.size > TAMANHO_MAXIMO_ANEXO)) return arquivo;
  try {
    // `createImageBitmap` respeita a orientação da câmera (EXIF) nos navegadores atuais.
    const imagem = await createImageBitmap(arquivo);
    const escala = Math.min(1, LADO_MAXIMO / Math.max(imagem.width, imagem.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(imagem.width * escala);
    canvas.height = Math.round(imagem.height * escala);
    const ctx = canvas.getContext("2d");
    if (!ctx) return arquivo;
    // PNG com transparência viraria fundo preto no JPG.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(imagem, 0, 0, canvas.width, canvas.height);
    imagem.close();
    const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", 0.85));
    if (!blob || blob.size >= arquivo.size) return arquivo;
    return new File([blob], arquivo.name.replace(/\.(jpe?g|png)$/i, "") + ".jpg", { type: "image/jpeg" });
  } catch {
    // Formato que o navegador não abre: segue o original, e o servidor confere.
    return arquivo;
  }
}

/** Envia um arquivo para a tarefa. Devolve o anexo criado ou a mensagem do motivo. */
export async function enviarAnexo(tarefaId: string, original: File): Promise<{ anexo: AnexoTarefa } | { erro: string }> {
  const arquivo = await reduzirFoto(original);
  if (arquivo.size > TAMANHO_MAXIMO_ANEXO) {
    return { erro: `${original.name}: passa do limite de ${TAMANHO_MAXIMO_ANEXO / (1024 * 1024)} MB.` };
  }
  const corpo = new FormData();
  corpo.append("arquivo", arquivo, arquivo.name);
  try {
    const res = await fetch(`/api/tarefas/${tarefaId}/anexos`, { method: "POST", body: corpo });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { erro: `${original.name}: ${data.error ?? "não foi possível enviar."}` };
    return { anexo: data.anexo as AnexoTarefa };
  } catch {
    return { erro: `${original.name}: falha de conexão. Tente de novo.` };
  }
}
