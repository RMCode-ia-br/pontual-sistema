import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { exigirModulo } from "@/lib/auth/modulo";
import { can } from "@/lib/permissoes";
import { AgendaDoAgente } from "@/modules/integracoes/components/agenda-do-agente";
import { ChavesApi } from "@/modules/integracoes/components/chaves-api";
import { ResponsaveisDoAgente } from "@/modules/integracoes/components/responsaveis-do-agente";
import { listarChavesApi, obterConfiguracaoDoAgente } from "@/modules/integracoes/queries";

export const metadata: Metadata = { title: "Integrações" };

export default async function PaginaIntegracoes() {
  const sessao = await exigirModulo("CONFIGURACOES");
  // Só o Dono/Gestão: nenhum ajuste por módulo concede isto (RECURSOS_SO_DO_DONO).
  if (!can(sessao, "ver", "chave_api")) redirect("/sem-acesso");
  const [chaves, configuracao] = await Promise.all([listarChavesApi(), obterConfiguracaoDoAgente()]);

  return (
    <>
      <CabecalhoPagina titulo="Integrações" descricao="Chaves de API para sistemas que falam com o Pontual, como o agente de atendimento no WhatsApp." />
      <div className="grid gap-6">
        <ResponsaveisDoAgente configuracao={configuracao} />
        <AgendaDoAgente configuracao={configuracao} />
        <ChavesApi chaves={chaves} podeCriar={configuracao.completa} />
      </div>
    </>
  );
}
