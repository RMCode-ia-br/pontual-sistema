"use client";

import { CircleCheck, Clock, Loader2, TimerOff, XCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { ConfirmarAcao } from "@/components/confirmar-acao";
import { Button } from "@/components/ui/button";

import { confirmarVisitaPelaTela, recusarVisitaPelaTela } from "../actions/confirmacao";

type Props = {
  id: string;
  situacao: "A_CONFIRMAR" | "VENCIDA" | "CONFIRMADA" | "RECUSADA";
  /** Só enquanto a reserva está "A confirmar". */
  codigo: string | null;
  /** Fim da reserva, já formatado (dd/mm/aaaa hh:mm). */
  prazo: string | null;
  /** Texto pronto de quem decidiu e como (confirmada ou recusada). */
  resumo: string | null;
  /** Dono/Gestão e Escritório (Campo nunca): `can(..., "confirmar", "visita")`. */
  podeDecidir: boolean;
};

type Retorno = { ok: true; mensagem?: string } | { ok: false; erro: string };

/** Painel da visita que o agente reservou: o código, o prazo e os botões de confirmar e recusar (mesmo serviço da API). */
export function ConfirmacaoDaVisita({ id, situacao, codigo, prazo, resumo, podeDecidir }: Props) {
  const router = useRouter();
  const [pendente, iniciar] = useTransition();
  const [recusandoSemAtender, setRecusandoSemAtender] = useState(false);

  function rodar(chamada: () => Promise<Retorno>) {
    iniciar(async () => {
      const r = await chamada();
      setRecusandoSemAtender(false);
      if (r.ok) toast.success(r.mensagem ?? "Pronto.");
      else toast.error(r.erro);
      router.refresh();
    });
  }
  const confirmar = () => rodar(() => confirmarVisitaPelaTela({ id }));
  const recusar = (motivo: "HORARIO_INDISPONIVEL" | "NAO_ATENDEMOS") => rodar(() => recusarVisitaPelaTela({ id, motivo }));

  return (
    <section aria-label="Confirmação da visita" className="mb-6 grid gap-3 rounded-xl border p-4">
      {situacao === "A_CONFIRMAR" ? (
        <>
          <p className="flex items-start gap-2 text-sm">
            <Clock className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              <strong>Reserva do agente, aguardando confirmação.</strong> O horário está reservado e não aparece para outros clientes.
              {codigo ? (
                <>
                  {" "}
                  Código: <strong className="font-mono tracking-wider">{codigo}</strong>.
                </>
              ) : null}
              {prazo ? <> A reserva vale até {prazo}.</> : null}
            </span>
          </p>
          {podeDecidir ? (
            <div className="flex flex-wrap gap-2">
              <Button type="button" disabled={pendente} onClick={confirmar}>
                {pendente ? <Loader2 className="animate-spin" aria-hidden /> : <CircleCheck aria-hidden />} Confirmar visita
              </Button>
              <Button type="button" variant="outline" disabled={pendente} onClick={() => recusar("HORARIO_INDISPONIVEL")}>
                <XCircle aria-hidden /> Horário indisponível
              </Button>
              <Button type="button" variant="outline" disabled={pendente} onClick={() => setRecusandoSemAtender(true)}>
                <XCircle aria-hidden /> Não vamos atender
              </Button>
            </div>
          ) : (
            <p className="text-muted-foreground text-xs">Quem confirma ou recusa é o Dono/Gestão ou o Escritório.</p>
          )}
          <ConfirmarAcao
            aberto={recusandoSemAtender}
            aoFechar={() => setRecusandoSemAtender(false)}
            titulo="Não vamos atender este pedido?"
            descricao="O horário é liberado e o cliente é avisado pelo agente. Se o pedido está no início do funil, sem proposta e sem outra visita aberta, ele é ENCERRADO (perdido: “Não atendemos”) e as tarefas do agente são canceladas; dá para reabrir pela ficha do projeto."
            botao="Não vamos atender"
            pendente={pendente}
            aoConfirmar={() => recusar("NAO_ATENDEMOS")}
          />
        </>
      ) : null}

      {situacao === "VENCIDA" ? (
        <p className="flex items-start gap-2 text-sm">
          <TimerOff className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            <strong>Reserva vencida.</strong> {prazo ? `O prazo acabou em ${prazo}. ` : ""}O horário já foi liberado e o agente avisa o cliente. Se ainda quiser a visita, marque um novo horário.
          </span>
        </p>
      ) : null}

      {situacao === "CONFIRMADA" || situacao === "RECUSADA" ? (
        <p className="flex items-start gap-2 text-sm">
          {situacao === "CONFIRMADA" ? <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden /> : <XCircle className="mt-0.5 size-4 shrink-0" aria-hidden />}
          <span>{resumo ?? (situacao === "CONFIRMADA" ? "Visita confirmada." : "Visita recusada.")}</span>
        </p>
      ) : null}
    </section>
  );
}
