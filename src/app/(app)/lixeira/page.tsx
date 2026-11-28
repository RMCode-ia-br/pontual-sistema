import type { Metadata } from "next";
import Link from "next/link";

import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { exigirModulo } from "@/lib/auth/modulo";
import { can } from "@/lib/permissoes";
import { cn } from "@/lib/utils";
import { restaurarClientes, restaurarEquipes, restaurarFornecedores, restaurarFuncionarios, restaurarProdutos, restaurarProjetos } from "@/modules/lixeira/actions";
import { ListaDaLixeira } from "@/modules/lixeira/components/lista-da-lixeira";
import { contarLixeira, listarLixeira } from "@/modules/lixeira/queries";
import { lerTipoDaLixeira, RECURSO_DA_LIXEIRA, ROTULO_LIXEIRA, TIPOS_DA_LIXEIRA } from "@/modules/lixeira/tipos";

export const metadata: Metadata = { title: "Lixeira" };

const RESTAURAR = { clientes: restaurarClientes, fornecedores: restaurarFornecedores, funcionarios: restaurarFuncionarios, produtos: restaurarProdutos, equipes: restaurarEquipes, projetos: restaurarProjetos };

export default async function PaginaLixeira({ searchParams }: { searchParams: Promise<{ tipo?: string }> }) {
  const sessao = await exigirModulo("CADASTROS");
  // Fase 7C (revisão sênior): cada aba só aparece (e só lista) para quem pode VER aquele tipo; clientes e projetos têm módulo próprio.
  const tiposVisiveis = TIPOS_DA_LIXEIRA.filter((t) => can(sessao, "ver", RECURSO_DA_LIXEIRA[t]));
  const { tipo: bruto } = await searchParams;
  const pedido = lerTipoDaLixeira(bruto);
  const tipo = tiposVisiveis.includes(pedido) ? pedido : tiposVisiveis[0];
  if (!tipo) return <CabecalhoPagina titulo="Lixeira" descricao="Você não tem acesso a nenhum tipo de cadastro removido. Fale com o administrador." />;
  const [itens, contagem] = await Promise.all([listarLixeira(tipo), contarLixeira()]);

  return (
    <>
      <CabecalhoPagina titulo="Lixeira" descricao="O que foi removido fica guardado aqui e pode voltar. Nada é apagado de verdade." />
      <nav aria-label="Tipo de cadastro" className="mb-6 flex gap-1 overflow-x-auto border-b">
        {tiposVisiveis.map((t) => (
          <Link
            key={t}
            href={`/lixeira?tipo=${t}`}
            aria-current={tipo === t ? "page" : undefined}
            className={cn("inline-flex min-h-10 shrink-0 items-center gap-1.5 border-b-2 px-3 text-sm", tipo === t ? "border-primary text-primary font-medium" : "text-muted-foreground hover:text-foreground border-transparent")}
          >
            {ROTULO_LIXEIRA[t]}
            {contagem[t] > 0 ? <span className="bg-muted text-muted-foreground rounded-full px-1.5 text-xs tabular-nums">{contagem[t]}</span> : null}
          </Link>
        ))}
      </nav>
      <div className="max-w-3xl">
        <ListaDaLixeira itens={itens} rotulo={ROTULO_LIXEIRA[tipo]} restaurar={RESTAURAR[tipo]} />
      </div>
    </>
  );
}
