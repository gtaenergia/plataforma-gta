"use client";

import { useEffect, useState } from "react";

/** Para o administrador: pedidos ao modelo no mês (redações, alterações e leituras de fatura) e a estimativa de gasto (a conta de verdade é a do Console). */
export function UsoDoMes() {
  const [uso, setUso] = useState<{ redacoes: number; custoEstimadoUsd: number } | null>(null);
  useEffect(() => {
    fetch("/api/proposta-ia")
      .then((r) => r.json())
      .then((d) => d.uso && setUso(d.uso))
      .catch(() => {});
  }, []);
  if (!uso) return null;
  return (
    <p className="mt-8 hint">
      Uso no mês: {uso.redacoes.toLocaleString("pt-BR")} {uso.redacoes === 1 ? "pedido" : "pedidos"} · estimativa de US${" "}
      {uso.custoEstimadoUsd.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (só administradores veem esta linha).
    </p>
  );
}
