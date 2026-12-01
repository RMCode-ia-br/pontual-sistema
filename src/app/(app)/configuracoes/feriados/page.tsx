import type { Metadata } from "next";

import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { exigirModulo } from "@/lib/auth/modulo";
import { anosSemCalendario } from "@/lib/dominio/dias-uteis";
import { hojeCalendario } from "@/lib/formatadores";
import { PainelFeriados } from "@/modules/feriados/components/painel-feriados";
import { anosComCalendarioDeFeriados, anosComFeriados, listarFeriados } from "@/modules/feriados/queries";

export const metadata: Metadata = { title: "Feriados e bloqueios de agenda" };

export default async function PaginaFeriados({ searchParams }: { searchParams: Promise<{ ano?: string }> }) {
  await exigirModulo("CONFIGURACOES");
  const { ano: anoBruto } = await searchParams;
  const anoAtual = hojeCalendario().getUTCFullYear();
  const pedido = Number(anoBruto);
  const ano = Number.isInteger(pedido) && pedido >= 2000 && pedido <= 2100 ? pedido : anoAtual;

  const [itens, anos, comCalendario] = await Promise.all([listarFeriados(ano), anosComFeriados(), anosComCalendarioDeFeriados()]);
  const faltam = anosSemCalendario(comCalendario, anoAtual);

  return (
    <>
      <CabecalhoPagina titulo="Feriados e bloqueios de agenda" descricao="Datas que afetam prazos, compras e a agenda, e os dias em que o agente de atendimento não marca visita." />
      {faltam.length > 0 ? (
        <p role="alert" className="rounded-xl border border-amber-500/50 bg-amber-500/10 p-4 text-sm">
          Falta o calendário de feriados de {faltam.join(" e ")}. Sem ele, os prazos contam todo dia de semana como útil e a agenda de visitas do
          agente não oferece horário nesse período. Cadastre os feriados abaixo.
        </p>
      ) : null}
      <PainelFeriados
        ano={ano}
        anos={anos}
        itens={itens.map((f) => ({ ...f, data: f.data.toISOString(), dataFim: f.dataFim?.toISOString() ?? null }))}
      />
    </>
  );
}
