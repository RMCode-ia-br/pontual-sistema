"use client";

import { CalendarClock, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { Campo } from "@/components/formulario";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { lerNumeroBr } from "@/lib/validadores/numero-br";

import { salvarAgendaDoAgenteAcao } from "../actions";
import type { ConfiguracaoDoAgente } from "../queries";

type Erros = Partial<Record<"almocoInicio" | "almocoFim" | "passoMin" | "antecedenciaMin" | "folgaMinimaMin" | "limiteFotosPedido", string>> & { geral?: string };

/** Número inteiro digitado ("2.5", "1,5" e "abc" são RECUSADOS, nunca lidos errado; decisão 122). Vazio vira `null`. */
function inteiro(texto: string, rotulo: string): { ok: true; valor: number | null } | { ok: false; erro: string } {
  if (texto.trim() === "") return { ok: true, valor: null };
  const r = lerNumeroBr(texto, { casas: 0 });
  return r.ok ? { ok: true, valor: r.escalado } : { ok: false, erro: `${rotulo}: ${r.erro}` };
}

/**
 * Agenda do agente de atendimento: almoço, passo entre horários, antecedência, folga mínima e limite de fotos por pedido. O horário de
 * expediente e a duração da visita são os de Configurações. Só o Dono/Gestão.
 */
export function AgendaDoAgente({ configuracao }: { configuracao: ConfiguracaoDoAgente }) {
  const router = useRouter();
  const a = configuracao.agenda;
  const [almocoInicio, setAlmocoInicio] = useState(a.almocoInicio ?? "");
  const [almocoFim, setAlmocoFim] = useState(a.almocoFim ?? "");
  const [passo, setPasso] = useState(String(a.passoMin));
  const [antecedencia, setAntecedencia] = useState(a.antecedenciaMin === null ? "" : String(a.antecedenciaMin));
  const [folga, setFolga] = useState(String(a.folgaMinimaMin));
  const [fotos, setFotos] = useState(String(a.limiteFotosPedido));
  const [erros, setErros] = useState<Erros>({});
  const [pendente, iniciar] = useTransition();

  function salvar() {
    const p = inteiro(passo, "Passo");
    const f = inteiro(folga, "Folga");
    const ant = inteiro(antecedencia, "Antecedência");
    const fo = inteiro(fotos, "Fotos por pedido");
    const novos: Erros = {};
    if (!p.ok) novos.passoMin = p.erro;
    else if (p.valor === null) novos.passoMin = "Informe o passo em minutos.";
    if (!f.ok) novos.folgaMinimaMin = f.erro;
    else if (f.valor === null) novos.folgaMinimaMin = "Informe a folga em minutos (0 para nenhuma).";
    if (!ant.ok) novos.antecedenciaMin = ant.erro;
    if (!fo.ok) novos.limiteFotosPedido = fo.erro;
    else if (fo.valor === null) novos.limiteFotosPedido = "Informe quantas fotos por pedido.";
    if (Object.keys(novos).length > 0) {
      setErros(novos);
      return;
    }
    setErros({});
    iniciar(async () => {
      const r = await salvarAgendaDoAgenteAcao({
        almocoInicio: almocoInicio === "" ? null : almocoInicio,
        almocoFim: almocoFim === "" ? null : almocoFim,
        passoMin: (p as { valor: number }).valor,
        antecedenciaMin: (ant as { valor: number | null }).valor,
        folgaMinimaMin: (f as { valor: number }).valor,
        limiteFotosPedido: (fo as { valor: number }).valor,
      });
      if (r.ok) {
        toast.success(r.mensagem ?? "Salvo.");
        router.refresh();
      } else {
        setErros({ ...(r.campos as Erros | undefined), geral: r.erro });
        toast.error(r.erro);
      }
    });
  }

  return (
    <section aria-labelledby="agenda-do-agente" className="grid gap-3 rounded-lg border p-4">
      <div>
        <h2 id="agenda-do-agente" className="flex items-center gap-2 text-base font-semibold">
          <CalendarClock className="size-4" aria-hidden /> Agenda e fotos do agente
        </h2>
        <p className="text-muted-foreground text-sm">
          Regras que valem só para as visitas que o agente oferece e marca (a equipe marca à mão a qualquer hora). Expediente atual: {a.expedienteInicio ?? "?"} às {a.expedienteFim ?? "?"}, de segunda a sexta (em Configurações).
        </p>
      </div>

      {erros.geral ? (
        <p role="alert" className="text-destructive text-sm">
          {erros.geral}
        </p>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Campo id="almocoInicio" rotulo="Almoço: início" erro={erros.almocoInicio} dica="Sem visita neste intervalo. Deixe os dois vazios para não ter pausa.">
          <Input id="almocoInicio" type="time" value={almocoInicio} onChange={(e) => setAlmocoInicio(e.target.value)} />
        </Campo>
        <Campo id="almocoFim" rotulo="Almoço: fim" erro={erros.almocoFim}>
          <Input id="almocoFim" type="time" value={almocoFim} onChange={(e) => setAlmocoFim(e.target.value)} />
        </Campo>
        <Campo id="passoMin" rotulo="Passo entre horários (minutos)" erro={erros.passoMin} dica="De hora em hora = 60. Contado do início de cada período (manhã e tarde).">
          <Input id="passoMin" inputMode="numeric" value={passo} onChange={(e) => setPasso(e.target.value)} />
        </Campo>
        <Campo id="folgaMinimaMin" rotulo="Folga mínima até a visita (minutos de expediente)" erro={erros.folgaMinimaMin} dica="Pedido à noite para as 8h: com 120, o primeiro horário do dia seguinte passa a ser 10h.">
          <Input id="folgaMinimaMin" inputMode="numeric" value={folga} onChange={(e) => setFolga(e.target.value)} />
        </Campo>
        <Campo id="antecedenciaMin" rotulo="Antecedência mínima (minutos)" erro={erros.antecedenciaMin} dica="Vazio = só a partir do dia útil seguinte (regra do Marcelo).">
          <Input id="antecedenciaMin" inputMode="numeric" value={antecedencia} onChange={(e) => setAntecedencia(e.target.value)} placeholder="dia útil seguinte" />
        </Campo>
        <Campo id="limiteFotosPedido" rotulo="Fotos por pedido" erro={erros.limiteFotosPedido} dica="PDF e DWG não contam. Passou do limite, o agente recebe LIMITE_DE_FOTOS e avisa o cliente.">
          <Input id="limiteFotosPedido" inputMode="numeric" value={fotos} onChange={(e) => setFotos(e.target.value)} />
        </Campo>
      </div>

      <div>
        <Button type="button" onClick={salvar} disabled={pendente}>
          {pendente ? <Loader2 className="animate-spin" aria-hidden /> : null} Salvar agenda do agente
        </Button>
      </div>
    </section>
  );
}
