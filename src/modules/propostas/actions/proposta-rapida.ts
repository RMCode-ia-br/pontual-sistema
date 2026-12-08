"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";

import { executar, falha, falhaDeValidacao, sucesso, type ResultadoAcao } from "@/lib/acoes";
import { extrairIp } from "@/lib/auth/autenticar";
import { exigirSessao } from "@/lib/auth/sessao";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissoes";

import { propostaRapidaSchema } from "../schemas-rapida";
import { criarPropostaRapida } from "../servico-proposta-rapida";

export type RespostaPropostaRapida = {
  id: string;
  projetoId: string;
  clienteId: string;
  clienteReaproveitado: boolean;
  telefoneDeOutroNome: boolean;
  repetida: boolean;
};

/**
 * Proposta rápida: cria cliente (se novo), projeto e proposta em rascunho numa transação só. Pede as permissões de criar proposta e
 * criar projeto; criar cliente novo e gravar endereço em cliente já cadastrado são conferidos quando a escrita vai acontecer.
 */
export async function criarPropostaRapidaAcao(entradaBruta: unknown): Promise<ResultadoAcao<RespostaPropostaRapida>> {
  const sessao = await exigirSessao();
  if (!can(sessao, "criar", "proposta")) return falha("Sem permissão.");
  if (!can(sessao, "criar", "projeto")) return falha("Sem permissão.");
  const podeCriarCliente = can(sessao, "criar", "cliente");
  const podeGravarEndereco = can(sessao, "criar", "endereco");

  const lido = propostaRapidaSchema.safeParse(entradaBruta);
  if (!lido.success) return falhaDeValidacao(lido.error);

  return executar("propostas.criar-rapida", async () => {
    const ip = extrairIp(await headers());
    const r = await criarPropostaRapida(prisma, {
      usuario: sessao,
      dados: lido.data,
      ip,
      podeCriarCliente,
      podeGravarEnderecoEmClienteExistente: podeGravarEndereco,
    });
    revalidatePath("/propostas");
    revalidatePath("/projetos");
    revalidatePath("/clientes");
    revalidatePath("/funil");
    return sucesso(
      { id: r.propostaId, projetoId: r.projetoId, clienteId: r.clienteId, clienteReaproveitado: r.clienteReaproveitado, telefoneDeOutroNome: r.telefoneDeOutroNome, repetida: r.repetida },
      `Proposta ${r.numero} criada.`,
    );
  });
}
