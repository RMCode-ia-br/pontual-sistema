"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";

import { executar, falha, falhaDeValidacao, sucesso, type ResultadoAcao } from "@/lib/acoes";
import { extrairIp } from "@/lib/auth/autenticar";
import { exigirSessao } from "@/lib/auth/sessao";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissoes";
import { revalidarEstoque } from "@/modules/estoque/rodar";
import { revalidarFinanceiro } from "@/modules/financeiro/rodar";

import { cancelamentoDePecasSchema, cancelarCompraSchema, compraIdSchema, compraSchema, estornoDeRecebimentoSchema, lerCancelamentoDePecas, lerCompra, lerRecebimento, lerReposicao, recebimentoSchema, reposicaoSchema } from "./schemas";
import { abrirReposicaoDeVidro, atualizarCompra, cancelarCompra, cancelarPecasPendentes, criarCompra, estornarRecebimento, fazerPedido, receberCompra } from "./servico";

async function rodar<T>(nome: string, fn: (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], ip: string | null) => Promise<{ dados?: T; mensagem: string }>): Promise<ResultadoAcao<T>> {
  return executar(nome, async () => {
    const ip = extrairIp(await headers());
    const r = await prisma.$transaction((tx) => fn(tx, ip), { timeout: 30_000 });
    revalidarEstoque();
    revalidarFinanceiro();
    revalidatePath("/compras", "layout");
    return sucesso(r.dados, r.mensagem);
  });
}

/** Cria a compra (rascunho, ou já como pedido). Devolve o id para abrir a página dela. */
export async function criarCompraAcao(entrada: unknown): Promise<ResultadoAcao<{ id: string }>> {
  const sessao = await exigirSessao();
  if (!can(sessao, "criar", "compra")) return falha("Sem permissão.");
  const dados = compraSchema.safeParse(entrada);
  if (!dados.success) return falhaDeValidacao(dados.error);
  const lida = lerCompra(dados.data);
  if (!lida.ok) return falha(lida.erro, lida.campos);
  return rodar("compras.criar", async (tx, ip) => {
    const c = await criarCompra(tx, { ...lida.entrada, fazerPedido: dados.data.fazerPedido === true }, { usuario: sessao, ip });
    return { dados: { id: c.id }, mensagem: dados.data.fazerPedido ? "Pedido registrado." : "Compra salva como rascunho." };
  });
}

export async function atualizarCompraAcao(compraId: string, entrada: unknown): Promise<ResultadoAcao<{ id: string }>> {
  const sessao = await exigirSessao();
  if (!can(sessao, "editar", "compra")) return falha("Sem permissão.");
  const id = compraIdSchema.safeParse({ compraId });
  if (!id.success) return falhaDeValidacao(id.error);
  const dados = compraSchema.safeParse(entrada);
  if (!dados.success) return falhaDeValidacao(dados.error);
  const lida = lerCompra(dados.data);
  if (!lida.ok) return falha(lida.erro, lida.campos);
  return rodar("compras.atualizar", async (tx, ip) => {
    await atualizarCompra(tx, id.data.compraId, lida.entrada, { usuario: sessao, ip });
    return { dados: { id: id.data.compraId }, mensagem: "Compra atualizada." };
  });
}

export async function fazerPedidoAcao(entrada: unknown): Promise<ResultadoAcao> {
  const sessao = await exigirSessao();
  if (!can(sessao, "editar", "compra")) return falha("Sem permissão.");
  const dados = compraIdSchema.safeParse(entrada);
  if (!dados.success) return falhaDeValidacao(dados.error);
  return rodar("compras.pedir", async (tx, ip) => {
    await fazerPedido(tx, dados.data.compraId, { usuario: sessao, ip });
    return { mensagem: "Pedido registrado." };
  });
}

export async function cancelarCompraAcao(entrada: unknown): Promise<ResultadoAcao> {
  const sessao = await exigirSessao();
  if (!can(sessao, "cancelar", "compra")) return falha("Sem permissão.");
  const dados = cancelarCompraSchema.safeParse(entrada);
  if (!dados.success) return falhaDeValidacao(dados.error);
  return rodar("compras.cancelar", async (tx, ip) => {
    await cancelarCompra(tx, dados.data.compraId, dados.data.motivo, { usuario: sessao, ip });
    return { mensagem: "Compra cancelada." };
  });
}

/** Recebimento total ou parcial; opcionalmente gera a conta a pagar. */
export async function receberCompraAcao(entrada: unknown): Promise<ResultadoAcao<{ contaPagarId: string | null; reposicoes: { id: string; numero: string }[] }>> {
  const sessao = await exigirSessao();
  if (!can(sessao, "editar", "compra")) return falha("Sem permissão.");
  const dados = recebimentoSchema.safeParse(entrada);
  if (!dados.success) return falhaDeValidacao(dados.error);
  const lida = lerRecebimento(dados.data);
  if (!lida.ok) return falha(lida.erro, lida.campos);
  // Gerar a conta a pagar cria dinheiro no Financeiro: exige poder criar contas a pagar (revisão sênior, achado 7).
  // Abrir a reposição pela conferência CRIA uma compra: exige o mesmo que a ação própria da reposição.
  if (lida.entrada.itens.some((i) => i.pecas?.abrirReposicao) && !can(sessao, "criar", "compra")) return falha("Sem permissão para abrir a reposição (criar compra). Registre a conferência sem abrir a reposição e peça a quem pode.");
  if (lida.entrada.contaPagar && !can(sessao, "criar", "contaPagar")) return falha("Sem permissão para gerar a conta a pagar. Registre o recebimento sem a conta e peça ao financeiro.");
  return rodar("compras.receber", async (tx, ip) => {
    // Esvaziar o pedido pela conferência cancela a compra: só quem pode cancelar compras faz isso (o verbo é destrutivo).
    const r = await receberCompra(tx, { ...lida.entrada, podeCancelar: can(sessao, "cancelar", "compra") }, { usuario: sessao, ip });
    const reposicao = r.reposicoes.length > 0 ? ` Reposição aberta como rascunho: ${r.reposicoes.map((x) => x.numero).join(", ")} (informe o preço).` : "";
    const base = r.status === "CANCELADO" ? "Conferência registrada: todas as peças saíram do pedido, e a compra foi cancelada." : r.recebimentoId === null ? "Conferência registrada." : r.status === "RECEBIDO" ? "Recebimento registrado: compra recebida por inteiro." : "Recebimento parcial registrado.";
    return { dados: { contaPagarId: r.contaPagarId, reposicoes: r.reposicoes }, mensagem: base + reposicao };
  });
}

export async function estornarRecebimentoAcao(entrada: unknown): Promise<ResultadoAcao> {
  const sessao = await exigirSessao();
  if (!can(sessao, "estornar", "compra")) return falha("Sem permissão.");
  const dados = estornoDeRecebimentoSchema.safeParse(entrada);
  if (!dados.success) return falhaDeValidacao(dados.error);
  return rodar("compras.estornar-recebimento", async (tx, ip) => {
    await estornarRecebimento(tx, dados.data.recebimentoId, dados.data.motivo, { usuario: sessao, ip });
    return { mensagem: "Recebimento estornado." };
  });
}

/** Reposição de uma peça de vidro: abre uma compra nova em rascunho (mesma obra) e devolve o id para a pessoa digitar o preço. */
export async function abrirReposicaoDeVidroAcao(entrada: unknown): Promise<ResultadoAcao<{ id: string }>> {
  const sessao = await exigirSessao();
  if (!can(sessao, "criar", "compra")) return falha("Sem permissão.");
  const dados = reposicaoSchema.safeParse(entrada);
  if (!dados.success) return falhaDeValidacao(dados.error);
  const lida = lerReposicao(dados.data);
  if (!lida.ok) return falha(lida.erro, lida.campos);
  return rodar("compras.abrir-reposicao", async (tx, ip) => {
    const c = await abrirReposicaoDeVidro(tx, lida.entrada, { usuario: sessao, ip });
    return { dados: { id: c.id }, mensagem: "Reposição aberta como rascunho: informe o preço." };
  });
}

/**
 * Cancela as peças PENDENTES de uma linha de vidro por peça (a peça que o fornecedor não vai mais entregar), com motivo. É editar a
 * compra; se o cancelamento esvaziasse o pedido (e o cancelasse), exige também poder cancelar compras.
 */
export async function cancelarPecasPendentesAcao(entrada: unknown): Promise<ResultadoAcao<{ compraCancelada: boolean }>> {
  const sessao = await exigirSessao();
  if (!can(sessao, "editar", "compra")) return falha("Sem permissão.");
  const dados = cancelamentoDePecasSchema.safeParse(entrada);
  if (!dados.success) return falhaDeValidacao(dados.error);
  const lida = lerCancelamentoDePecas(dados.data);
  if (!lida.ok) return falha(lida.erro, lida.campos);
  return rodar("compras.cancelar-pecas", async (tx, ip) => {
    const r = await cancelarPecasPendentes(tx, { ...lida.entrada, podeCancelar: can(sessao, "cancelar", "compra") }, { usuario: sessao, ip });
    const peca = r.pecas === 1 ? "peça" : "peças";
    return { dados: { compraCancelada: r.compraCancelada }, mensagem: r.compraCancelada ? `${r.pecas} ${peca} saíram do pedido, e a compra foi cancelada (nada chegou).` : `${r.pecas} ${peca} pendente${r.pecas === 1 ? "" : "s"} cancelada${r.pecas === 1 ? "" : "s"} do pedido, sem custo.` };
  });
}
