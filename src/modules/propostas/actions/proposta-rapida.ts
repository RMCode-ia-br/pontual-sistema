"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";

import { executar, falha, falhaDeValidacao, sucesso, type ResultadoAcao } from "@/lib/acoes";
import { extrairIp } from "@/lib/auth/autenticar";
import { exigirSessao } from "@/lib/auth/sessao";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissoes";

import { formatarTelefone } from "@/lib/formatadores";
import { buscarClientesParaProposta, clientesComNomeEquivalente } from "@/modules/clientes/queries";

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
  const podeVerCliente = can(sessao, "ver", "cliente");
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
      podeVerCliente,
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

export type ClienteSugeridoNaTela = { id: string; nome: string; telefone: string; cidade: string | null };

function paraTela(lista: { id: string; nome: string; telefone: string | null; cidade: string | null }[]): ClienteSugeridoNaTela[] {
  return lista.map((c) => ({ id: c.id, nome: c.nome, telefone: formatarTelefone(c.telefone), cidade: c.cidade }));
}

/** Sugestões de clientes enquanto a pessoa digita nome ou telefone na proposta rápida (até 8). Pede também ver Clientes. */
export async function sugerirClientesParaPropostaRapida(termo: unknown): Promise<ResultadoAcao<ClienteSugeridoNaTela[]>> {
  const sessao = await exigirSessao();
  if (!can(sessao, "criar", "proposta")) return falha("Sem permissão.");
  if (!can(sessao, "ver", "cliente")) return falha("Sem permissão.");
  if (typeof termo !== "string" || termo.trim().length < 2 || termo.length > 120) return sucesso([]);
  return sucesso(paraTela(await buscarClientesParaProposta(termo.trim())));
}

/** Pergunta única da tela quando não há telefone: já existe cliente com o mesmo primeiro nome? (só pergunta, nunca bloqueia.) */
export async function verificarNomeNaPropostaRapida(nome: unknown): Promise<ResultadoAcao<ClienteSugeridoNaTela[]>> {
  const sessao = await exigirSessao();
  if (!can(sessao, "criar", "proposta")) return falha("Sem permissão.");
  if (!can(sessao, "ver", "cliente")) return falha("Sem permissão.");
  if (typeof nome !== "string" || nome.trim().length < 2 || nome.length > 120) return sucesso([]);
  return sucesso(paraTela(await clientesComNomeEquivalente(nome.trim())));
}
