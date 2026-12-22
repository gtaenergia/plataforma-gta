/**
 * Lê o corpo de um pedido ou de uma resposta até `maximo` bytes. Nulo quando
 * passa disso: o resto não é baixado nem guardado. O tamanho declarado no
 * cabeçalho serve só para recusar antes; quem limita é a contagem.
 */
export async function lerCorpoLimitado(de: Pick<Request | Response, "body" | "headers">, maximo: number): Promise<Buffer | null> {
  if (!de.body) return Buffer.alloc(0);
  if (Number(de.headers.get("content-length")) > maximo) {
    await de.body.cancel().catch(() => undefined);
    return null;
  }
  const leitor = de.body.getReader();
  const partes: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await leitor.read();
    if (done) return Buffer.concat(partes);
    total += value.length;
    if (total > maximo) {
      await leitor.cancel().catch(() => undefined);
      return null;
    }
    partes.push(value);
  }
}
