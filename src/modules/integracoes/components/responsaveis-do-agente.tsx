"use client";

import { Loader2, TriangleAlert, UserCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";

import { definirResponsaveisDoAgenteAcao } from "../actions";
import { CelularDoResponsavel } from "./celular-do-responsavel";
import type { ConfiguracaoDoAgente } from "../queries";

/**
 * Quem recebe as tarefas e as notificações dos pedidos do agente de atendimento. A lista vazia é configuração INCOMPLETA: avisa e
 * impede criar chave (o servidor confere). O primeiro da lista é o responsável do projeto.
 */
export function ResponsaveisDoAgente({ configuracao }: { configuracao: ConfiguracaoDoAgente }) {
  const router = useRouter();
  const [escolhidos, setEscolhidos] = useState<string[]>(configuracao.selecionados);
  const [pendente, iniciar] = useTransition();
  const alterado = JSON.stringify(escolhidos) !== JSON.stringify(configuracao.selecionados);

  function alternar(id: string) {
    setEscolhidos((atual) => (atual.includes(id) ? atual.filter((x) => x !== id) : [...atual, id]));
  }

  function salvar() {
    iniciar(async () => {
      const r = await definirResponsaveisDoAgenteAcao({ usuarioIds: escolhidos });
      if (r.ok) {
        toast.success(r.mensagem ?? "Responsáveis salvos.");
        router.refresh();
      } else toast.error(r.erro);
    });
  }

  return (
    <section aria-labelledby="responsaveis-do-agente" className="grid gap-3 rounded-lg border p-4">
      <div>
        <h2 id="responsaveis-do-agente" className="flex items-center gap-2 text-base font-semibold">
          <UserCheck className="size-4" aria-hidden /> Quem recebe os pedidos do agente
        </h2>
        <p className="text-muted-foreground text-sm">As tarefas e as notificações dos pedidos que o agente de atendimento registra vão para estas pessoas. O primeiro escolhido é o responsável do projeto. O celular de cada uma é o número que confirma as visitas pelo WhatsApp (o do agente não vale).</p>
      </div>

      {!configuracao.completa ? (
        <p role="alert" className="flex items-start gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            <strong>Configuração incompleta.</strong> Escolha ao menos um responsável: enquanto a lista estiver vazia não é possível criar uma chave de API.
          </span>
        </p>
      ) : null}

      <fieldset className="grid gap-2" disabled={pendente}>
        <legend className="sr-only">Responsáveis pelos pedidos do agente</legend>
        {configuracao.usuarios.map((u) => (
          <div key={u.id} className="grid gap-1">
            <label className="flex min-h-10 items-center gap-2 text-sm">
              <input type="checkbox" className="size-4" checked={escolhidos.includes(u.id)} onChange={() => alternar(u.id)} />
              <span>{u.nome}</span>
              <span className="text-muted-foreground text-xs">({u.login})</span>
              {escolhidos[0] === u.id ? <span className="bg-muted rounded px-1.5 py-0.5 text-xs">responsável do projeto</span> : null}
            </label>
            {escolhidos.includes(u.id) ? <CelularDoResponsavel usuarioId={u.id} nome={u.nome} inicial={u.telefone} /> : null}
          </div>
        ))}
      </fieldset>

      <div>
        <Button type="button" onClick={salvar} disabled={pendente || !alterado || escolhidos.length === 0}>
          {pendente ? <Loader2 className="animate-spin" aria-hidden /> : null} Salvar responsáveis
        </Button>
      </div>
    </section>
  );
}
