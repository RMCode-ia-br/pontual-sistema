import type { Metadata } from "next";
import Link from "next/link";

import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { exigirModulo } from "@/lib/auth/modulo";
import { can } from "@/lib/permissoes";
import { FormPropostaRapida } from "@/modules/propostas/components/form-proposta-rapida";

export const metadata: Metadata = { title: "Proposta rápida" };

export default async function PaginaPropostaRapida() {
  const sessao = await exigirModulo("COMERCIAL", { nivel: "alterar", exige: ["valores"] });
  const podeCriarProjeto = can(sessao, "criar", "projeto");
  return (
    <>
      <p className="mb-2 text-sm">
        <Link href="/propostas" className="text-muted-foreground hover:underline">
          ← Voltar para as propostas
        </Link>
      </p>
      <CabecalhoPagina titulo="Proposta rápida" descricao="Só o nome é obrigatório: o sistema cria o cliente e o projeto e abre a proposta. O cadastro pode ser completado depois." />
      {podeCriarProjeto ? (
        <FormPropostaRapida podeCriarCliente={can(sessao, "criar", "cliente")} podeVerClientes={can(sessao, "ver", "cliente")} podeGravarEndereco={can(sessao, "criar", "endereco")} />
      ) : (
        <p className="text-muted-foreground max-w-xl text-sm" role="status">
          Seu perfil não pode criar projetos, e a proposta rápida cria um projeto junto. Peça a quem administra o sistema, ou use{" "}
          <Link href="/propostas/nova" className="text-primary underline">
            Nova proposta
          </Link>{" "}
          a partir de um projeto que já exista.
        </p>
      )}
    </>
  );
}
