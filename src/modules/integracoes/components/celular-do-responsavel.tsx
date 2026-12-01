"use client";

import { Loader2, Smartphone } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { definirTelefoneDoResponsavelAcao } from "../actions";

/**
 * Celular de quem responde "OK <código>" no WhatsApp para confirmar a visita que o agente reservou. É o celular da PESSOA (o do Marcelo),
 * diferente do número do WhatsApp da empresa/agente: o servidor recusa o número da empresa. Sem celular, a pessoa só confirma pela tela.
 */
export function CelularDoResponsavel({ usuarioId, nome, inicial }: { usuarioId: string; nome: string; inicial: string | null }) {
  const router = useRouter();
  const [valor, setValor] = useState(inicial ?? "");
  const [erro, setErro] = useState<string | undefined>();
  const [pendente, iniciar] = useTransition();
  const alterado = valor.trim() !== (inicial ?? "");
  const id = `celular-${usuarioId}`;

  function salvar() {
    setErro(undefined);
    iniciar(async () => {
      const r = await definirTelefoneDoResponsavelAcao({ usuarioId, telefone: valor });
      if (r.ok) {
        toast.success(r.mensagem ?? "Celular salvo.");
        router.refresh();
      } else {
        setErro(r.campos?.telefone ?? r.erro);
        toast.error(r.erro);
      }
    });
  }

  return (
    <div className="ml-6 grid gap-1">
      <label htmlFor={id} className="text-muted-foreground flex items-center gap-1 text-xs">
        <Smartphone className="size-3.5" aria-hidden /> Celular de {nome} para confirmar visitas pelo WhatsApp (com DDD)
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Input id={id} type="tel" inputMode="tel" autoComplete="off" className="max-w-56" value={valor} onChange={(e) => setValor(e.target.value)} placeholder="22 99999-0000" aria-invalid={erro ? true : undefined} aria-describedby={erro ? `${id}-erro` : undefined} />
        <Button type="button" variant="outline" size="sm" onClick={salvar} disabled={pendente || !alterado}>
          {pendente ? <Loader2 className="animate-spin" aria-hidden /> : null} Salvar celular
        </Button>
      </div>
      {erro ? (
        <p id={`${id}-erro`} role="alert" className="text-destructive text-xs">
          {erro}
        </p>
      ) : null}
      {!inicial ? <p className="text-xs text-amber-700 dark:text-amber-300">Sem celular cadastrado: {nome} só consegue confirmar pela tela da Agenda, não pelo WhatsApp.</p> : null}
    </div>
  );
}
