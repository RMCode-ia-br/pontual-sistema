import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { exigirModulo } from "@/lib/auth/modulo";
import { can } from "@/lib/permissoes";
import { ChavesApi } from "@/modules/integracoes/components/chaves-api";
import { listarChavesApi } from "@/modules/integracoes/queries";

export const metadata: Metadata = { title: "Integrações" };

export default async function PaginaIntegracoes() {
  const sessao = await exigirModulo("CONFIGURACOES");
  // Só o Dono/Gestão: nenhum ajuste por módulo concede isto (RECURSOS_SO_DO_DONO).
  if (!can(sessao, "ver", "chave_api")) redirect("/sem-acesso");
  const chaves = await listarChavesApi();

  return (
    <>
      <CabecalhoPagina titulo="Integrações" descricao="Chaves de API para sistemas que falam com o Pontual, como o agente de atendimento no WhatsApp." />
      <ChavesApi chaves={chaves} />
    </>
  );
}
