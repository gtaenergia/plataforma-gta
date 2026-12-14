import { TAMANHO_MAXIMO_MANUAL, ehPdf } from "./manuais";

/**
 * O PDF de um envio (`multipart/form-data`), conferido: é mesmo um PDF e cabe
 * no limite. `null` = o formulário não trouxe arquivo (na edição, quer dizer
 * "mantenha o atual").
 */
export async function arquivoDoEnvio(
  form: FormData,
): Promise<{ nome: string; bytes: Buffer } | { status: number; error: string } | null> {
  const arquivo = form.get("arquivo");
  if (!(arquivo instanceof File) || arquivo.size === 0) return null;
  if (arquivo.size > TAMANHO_MAXIMO_MANUAL) {
    return { status: 413, error: `O arquivo passa do limite de ${TAMANHO_MAXIMO_MANUAL / (1024 * 1024)} MB.` };
  }
  const bytes = Buffer.from(await arquivo.arrayBuffer());
  if (!ehPdf(bytes)) return { status: 415, error: "Envie o manual em PDF." };
  return { nome: arquivo.name, bytes };
}

/** O campo de texto do formulário, ou undefined quando ele não veio. */
export function campo(form: FormData, nome: string): string | undefined {
  const v = form.get(nome);
  return typeof v === "string" ? v : undefined;
}
