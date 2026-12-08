import "server-only";

import { prisma } from "@/lib/db";
import { faltaNoCliente, faltaNoProjeto } from "@/lib/dominio/proposta-rapida";

export type CadastroDoProjeto = {
  clienteId: string;
  projetoId: string;
  faltaNoCliente: string[];
  faltaNoProjeto: string[];
};

/** O que falta no cadastro do cliente e do projeto, DERIVADO dos dados de agora (sem coluna). Nunca bloqueia nada. */
export async function lerCadastroDoProjeto(projetoId: string): Promise<CadastroDoProjeto | null> {
  const p = await prisma.projeto.findFirst({
    where: { id: projetoId, deletadoEm: null },
    select: {
      id: true,
      clienteId: true,
      cliente: { select: { telefone: true, whatsapp: true } },
      enderecoObra: { select: { logradouro: true, cidade: true, deletadoEm: true } },
    },
  });
  if (!p) return null;
  const endereco = p.enderecoObra && p.enderecoObra.deletadoEm === null ? p.enderecoObra : null;
  return { clienteId: p.clienteId, projetoId: p.id, faltaNoCliente: faltaNoCliente(p.cliente), faltaNoProjeto: faltaNoProjeto(endereco) };
}
