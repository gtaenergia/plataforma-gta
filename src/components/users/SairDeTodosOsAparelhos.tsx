"use client";

import { useState } from "react";
import { Alert } from "@/components/ui";
import { restaurarAvisosDesteAparelho } from "@/lib/push/navegador";

/** Desconecta todos os outros aparelhos sem trocar a senha; o que está em uso continua conectado. */
export function SairDeTodosOsAparelhos() {
  const [saindo, setSaindo] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState(false);

  async function sair() {
    if (!window.confirm("Sair de todos os aparelhos?\n\nOs demais só voltam com um novo login. Este aparelho continua conectado.")) return;
    setErro(null);
    setOk(false);
    setSaindo(true);
    try {
      const res = await fetch("/api/conta/encerrar-sessoes", { method: "POST" });
      const data = await res.json().catch(() => null);
      // `ok` do corpo, e não o status: com a sessão vencida, a resposta é a
      // página de login, e a tela diria que os aparelhos saíram sem ter saído.
      if (!data?.ok) throw new Error(data?.error ?? "Não foi possível sair dos aparelhos. Atualize a página e tente novamente.");
      setOk(true);
      // Os avisos param em todos; neste, que continua conectado, voltam já.
      void restaurarAvisosDesteAparelho();
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível sair dos aparelhos.");
    } finally {
      setSaindo(false);
    }
  }

  return (
    <div className="space-y-4">
      {erro && <Alert tone="red">{erro}</Alert>}
      {ok && <p role="status" className="text-sm font-medium text-green-700 dark:text-green-400">Os demais aparelhos foram desconectados.</p>}
      <button type="button" className="btn-secondary" onClick={sair} disabled={saindo}>
        {saindo ? "Saindo…" : "Sair de todos os aparelhos"}
      </button>
    </div>
  );
}
