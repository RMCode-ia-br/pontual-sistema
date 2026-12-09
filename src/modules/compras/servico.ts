import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { ErroNegocio } from "@/lib/acoes";
import { registrarAuditoria } from "@/lib/auditoria";
import type { UsuarioSessao } from "@/lib/auth/sessao";
import { conferirRecebimento, custoUnitarioDaEntrega, numeroDaCompra, podeCancelarCompra, statusAposRecebimento, type StatusDaCompra } from "@/lib/dominio/compras";
import { areaRealMilesimosM2, chaveDaPeca, conferirCancelamentoDePecas, conferirConferenciaDePecas, conferirLinhaDeVidro, conferirPedidoDeReposicao, descreverCancelamentoDePecas, descreverDivergencia, pecasRecebidasAgora, pecasRetiradasDoPedido, peliculaAposRetirarPecasCentavos, quantidadeDaLinhaMilesimos, ROTULO_MOTIVO_DE_REPOSICAO, totalDaLinhaDeVidroCentavos, valorDaEntregaDeVidroCentavos, type ConferenciaDePecas, type MotivoDeCancelamentoDePeca, type MotivoDeReposicao } from "@/lib/dominio/vidro-compra";
import { atualizarCustoPeloUltimoRecebimento } from "@/lib/dominio/custo-produto";
import { valorDaEntrega } from "@/lib/dominio/perfil-kg";
import { dataLocalDoInstante } from "@/lib/formatadores";
import { registrarMovimentoDeEstoque } from "@/modules/estoque/servico";
import { criarContasAPagar } from "@/modules/financeiro/servico-pagar";
import { definirPrecosKgDoAcabamento } from "@/modules/produtos/servico-preco-kg";

type Tx = Prisma.TransactionClient;
export type ContextoCompras = { usuario: UsuarioSessao; ip: string | null; agora?: Date };

const comoData = (texto: string): Date => new Date(`${texto}T00:00:00Z`);
const decimal = (m: number): string => (m / 1000).toFixed(3);
const milesimos = (d: { toString(): string }): number => Math.round(Number(d.toString()) * 1000);

const STATUS_QUE_RECEBEM_MATERIAL = ["APROVADO", "EM_EXECUCAO", "CONCLUIDO"] as const;
const UNIDADES = ["UN", "M", "M2", "KG", "BARRA", "L", "PAR", "CJ"] as const;
export type UnidadeDeCompra = (typeof UNIDADES)[number];

/** Próximo número da compra (`C-0001`): UPSERT atômico no contador. */
export async function proximoNumeroDeCompra(tx: Tx): Promise<number> {
  const linhas = await tx.$queryRaw<{ valor: number }[]>`
    INSERT INTO "ContadorSequencia" ("chave", "valor", "atualizadoEm")
    VALUES ('compra', 1, now())
    ON CONFLICT ("chave") DO UPDATE SET "valor" = "ContadorSequencia"."valor" + 1, "atualizadoEm" = now()
    RETURNING "valor"`;
  return Number(linhas[0].valor);
}

export type ItemDeCompraEntrada = {
  /** Item já existente (edição); vazio = item novo. */
  id?: string;
  produtoId: string | null;
  descricao: string | null;
  unidadeCompra: UnidadeDeCompra;
  quantidadeMilesimos: number;
  /** Preço por unidade de compra; null = sem preço ("sem custo"). */
  precoUnitarioCentavos: number | null;
  larguraMm?: number | null;
  alturaMm?: number | null;
  espessuraMm?: number | null;
  tipoVidroId?: string | null;
  beneficiamentos?: string | null;
  itemPropostaId?: string | null;
  itemPropostaMedidaId?: string | null;
  /** Vidro por peça: peças iguais da linha. Quando presente, a linha é M2, `quantidadeMilesimos` = peças × m² cobrado e `precoUnitarioCentavos` é o PREÇO DO m². */
  pecas?: number | null;
  /** m² cobrados por peça, em milésimos (digitado; o sistema não calcula arredondamento). */
  m2CobradoPecaMilesimos?: number | null;
  /** Película da linha inteira, em centavos (digitada). */
  peliculaCentavos?: number | null;
  /** Reposição: preenchidos SÓ por `abrirReposicaoDeVidro` (a linha da peça original e o motivo). O formulário não tem como enviá-los. */
  reposicaoDeId?: string | null;
  motivoReposicao?: MotivoDeReposicao | null;
  motivoReposicaoObs?: string | null;
};

export type EntradaDeCompra = {
  fornecedorId: string;
  tipo: "MATERIAL" | "VIDRO";
  destino: "ESTOQUE" | "OBRA";
  projetoId: string | null;
  previsaoEntrega: string | null;
  condicoes: string | null;
  observacao: string | null;
  itens: ItemDeCompraEntrada[];
};

async function conferirCabecalho(tx: Tx, e: EntradaDeCompra) {
  const fornecedor = await tx.fornecedor.findFirst({ where: { id: e.fornecedorId, deletadoEm: null }, select: { id: true } });
  if (!fornecedor) throw new ErroNegocio("Fornecedor não encontrado.", { fornecedorId: "Escolha um fornecedor." });
  if (e.destino === "OBRA") {
    if (!e.projetoId) throw new ErroNegocio("Escolha a obra: compra com destino à obra é custo direto dela.", { projetoId: "Escolha a obra." });
    const p = await tx.projeto.findFirst({ where: { id: e.projetoId, deletadoEm: null }, select: { status: true } });
    if (!p) throw new ErroNegocio("Obra não encontrada.", { projetoId: "Escolha uma obra da lista." });
    if (!(STATUS_QUE_RECEBEM_MATERIAL as readonly string[]).includes(p.status)) throw new ErroNegocio("Só obras aprovadas, em execução ou concluídas recebem material.", { projetoId: "Escolha uma obra aprovada." });
  } else if (e.projetoId) {
    throw new ErroNegocio("Compra para o estoque não tem obra: escolha o destino “Obra” ou tire a obra.", { projetoId: "Tire a obra ou mude o destino." });
  }
  if (e.itens.length === 0) throw new ErroNegocio("Inclua ao menos um item.", { itens: "Inclua ao menos um item." });
}

/** Confere cada item (produto existente ou descrição, quantidade, preço, unidade de compra coerente com o produto). */
async function conferirItens(tx: Tx, itens: readonly ItemDeCompraEntrada[]) {
  for (const [i, it] of itens.entries()) {
    const nome = `Item ${i + 1}`;
    if (!Number.isInteger(it.quantidadeMilesimos) || it.quantidadeMilesimos <= 0) throw new ErroNegocio(`${nome}: informe a quantidade (maior que zero).`);
    if (it.precoUnitarioCentavos !== null && (!Number.isInteger(it.precoUnitarioCentavos) || it.precoUnitarioCentavos <= 0)) throw new ErroNegocio(`${nome}: o preço precisa ser maior que zero (ou fique vazio: “sem custo”).`);
    if (!(UNIDADES as readonly string[]).includes(it.unidadeCompra)) throw new ErroNegocio(`${nome}: unidade inválida.`);
    if (!it.produtoId) {
      if (!it.descricao || it.descricao.trim().length < 2) throw new ErroNegocio(`${nome}: escolha um produto ou descreva o item.`);
      continue;
    }
    const p = await tx.produto.findFirst({ where: { id: it.produtoId, deletadoEm: null }, select: { unidade: true, descricao: true } });
    if (!p) throw new ErroNegocio(`${nome}: produto não encontrado.`);
    // A unidade de compra é a do produto; perfil (barra ou metro) também se compra por kg.
    const ok = it.unidadeCompra === p.unidade || (it.unidadeCompra === "KG" && (p.unidade === "BARRA" || p.unidade === "M"));
    if (!ok) throw new ErroNegocio(`${nome}: “${p.descricao}” é comprado em ${p.unidade.toLowerCase()} (ou em kg, se for perfil).`);
  }
}

/**
 * Tipo e espessura de vidro vêm do catálogo (ativos). Só se confere o que é NOVO ou MUDOU em relação ao que a linha já tinha:
 * uma linha antiga, salva quando o valor ainda estava no catálogo, continua editável mesmo que o dono inative o valor depois.
 */
async function conferirCatalogoDeVidro(tx: Tx, itens: readonly ItemDeCompraEntrada[], anteriores: ReadonlyMap<string, { tipoVidroId: string | null; espessuraMm: number | null }> = new Map()) {
  for (const [i, it] of itens.entries()) {
    if (it.reposicaoDeId) continue; // repete uma peça que já foi pedida: tipo e espessura podem ter saído do catálogo depois
    const antes = it.id ? anteriores.get(it.id) : undefined;
    const nome = `Item ${i + 1}`;
    if (it.tipoVidroId && it.tipoVidroId !== (antes?.tipoVidroId ?? null)) {
      const tipo = await tx.tipoVidro.findFirst({ where: { id: it.tipoVidroId, ativo: true, deletadoEm: null }, select: { id: true } });
      if (!tipo) throw new ErroNegocio(`${nome}: o tipo de vidro não está no catálogo (ou está inativo). Escolha outro ou cadastre em Catálogos.`, { [`item:${i}:tipoVidroId`]: "Escolha um tipo de vidro da lista." });
    }
    if (it.espessuraMm != null && it.espessuraMm !== (antes?.espessuraMm ?? null)) {
      const esp = await tx.espessuraVidro.findFirst({ where: { mm: it.espessuraMm, ativo: true, deletadoEm: null }, select: { id: true } });
      if (!esp) throw new ErroNegocio(`${nome}: a espessura de ${it.espessuraMm} mm não está no catálogo (ou está inativa). Escolha outra ou cadastre em Catálogos.`, { [`item:${i}:espessuraMm`]: "Escolha uma espessura da lista." });
    }
  }
}

type LinhaAnterior = { tipoVidroId: string | null; espessuraMm: number | null; pecas: number | null; reposicaoDeId: string | null };

/**
 * Regras da linha de vidro POR PEÇA (nova ou editada). Vidro sob medida é custo direto de uma obra; a linha traz peças, m² cobrado
 * por peça, medidas reais (largura e altura), tipo e espessura; a quantidade em m² é peças × m² cobrado (nunca digitada).
 * Linha de vidro antiga (sem peças, já salva assim) continua como estava; linha NOVA de compra de vidro tem de ser por peça.
 */
function conferirLinhasDeVidro(e: EntradaDeCompra, anteriores: ReadonlyMap<string, LinhaAnterior> = new Map()) {
  for (const [i, it] of e.itens.entries()) {
    const nome = `Item ${i + 1}`;
    const porPeca = it.pecas != null;
    // Linha de vidro antiga (já salva sem peças) não vira linha por peça: o que já chegou foi contado em m², sem peças inteiras.
    if (porPeca && it.id && anteriores.get(it.id)?.pecas === null) throw new ErroNegocio(`${nome}: esta linha é de antes do pedido por peça e não vira linha por peça. Remova-a e inclua uma linha nova.`);
    if (!porPeca) {
      const antiga = it.id ? anteriores.get(it.id) : undefined;
      if (antiga && antiga.pecas != null) throw new ErroNegocio(`${nome}: linha de vidro por peça não volta a ser linha comum.`);
      if (e.tipo === "VIDRO" && !(antiga && antiga.pecas === null)) throw new ErroNegocio(`${nome}: no vidro sob medida cada linha informa as peças e os m² cobrados por peça.`, { [`item:${i}:pecas`]: "Informe as peças." });
      if (it.m2CobradoPecaMilesimos != null || it.peliculaCentavos != null) throw new ErroNegocio(`${nome}: m² cobrado e película só existem na linha de vidro por peça.`);
      continue;
    }
    if (e.tipo !== "VIDRO") throw new ErroNegocio(`${nome}: peças e m² cobrado são só do vidro sob medida (escolha o tipo “Vidro sob medida”).`);
    if (e.destino !== "OBRA") throw new ErroNegocio("Vidro sob medida é custo direto de uma obra: escolha o destino “Obra”.", { destino: "Escolha o destino Obra." });
    if (it.produtoId) throw new ErroNegocio(`${nome}: vidro sob medida não usa produto do estoque.`);
    if (it.unidadeCompra !== "M2") throw new ErroNegocio(`${nome}: vidro por peça é comprado em m².`);
    if (it.m2CobradoPecaMilesimos == null) throw new ErroNegocio(`${nome}: informe os m² cobrados por peça.`, { [`item:${i}:m2Cobrado`]: "Informe os m² cobrados por peça." });
    const erros = conferirLinhaDeVidro({
      pecas: it.pecas ?? null,
      m2CobradoPecaMilesimos: it.m2CobradoPecaMilesimos,
      larguraMm: it.larguraMm ?? null,
      alturaMm: it.alturaMm ?? null,
      espessuraMm: it.espessuraMm ?? null,
      tipoVidroId: it.tipoVidroId ?? null,
      precoM2Centavos: it.precoUnitarioCentavos,
      peliculaCentavos: it.peliculaCentavos ?? null,
    });
    const campos = Object.entries(erros);
    if (campos.length > 0) {
      throw new ErroNegocio(`${nome}: ${campos[0][1]}`, Object.fromEntries(campos.map(([c, m]) => [`item:${i}:${c}`, m as string])));
    }
    if (it.quantidadeMilesimos !== quantidadeDaLinhaMilesimos(it.pecas!, it.m2CobradoPecaMilesimos)) throw new ErroNegocio(`${nome}: a quantidade em m² precisa ser peças × m² cobrado por peça.`);
  }
}

/** Colunas da reposição: só na criação da linha (a edição nunca as toca, então o vínculo com a peça original não se perde). */
const dadosDaReposicao = (it: ItemDeCompraEntrada) => ({
  reposicaoDeId: it.reposicaoDeId ?? null,
  motivoReposicao: it.reposicaoDeId ? (it.motivoReposicao ?? null) : null,
  motivoReposicaoObs: it.reposicaoDeId ? (it.motivoReposicaoObs?.trim() || null) : null,
});

/** Uma obra por vez: serializa criar e editar linhas de vidro da mesma obra (sem travar a linha do Projeto: ordem de locks das decisões 127 e 136). */
async function travarVidrosDaObra(tx: Tx, projetoId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`compra-vidro:${projetoId}`}))`;
}

/**
 * TRAVA DE DUPLICIDADE (PENDENCIAS:232): a mesma peça (medida da proposta, largura, altura, tipo e espessura) não entra duas vezes
 * no pedido do MESMO fornecedor para a MESMA obra, nem repetida na mesma compra: peças iguais ficam numa linha só, com mais peças.
 * Vale também para rascunho (só a compra cancelada libera). Fornecedor diferente passa. A EXCEÇÃO é a reposição (linha ligada à
 * peça original, com motivo). Roda no servidor, com a obra travada, para duas pessoas ao mesmo tempo não furarem a regra.
 */
async function conferirDuplicidadeDeVidro(tx: Tx, e: EntradaDeCompra, compraAtualId: string | null, anteriores: ReadonlyMap<string, LinhaAnterior> = new Map()) {
  const candidatas = e.itens.map((it, i) => ({ it, i })).filter(({ it }) => it.pecas != null && !it.reposicaoDeId && !(it.id && anteriores.get(it.id)?.reposicaoDeId));
  if (candidatas.length === 0 || e.destino !== "OBRA" || !e.projetoId) return;
  const chave = (it: ItemDeCompraEntrada) => chaveDaPeca({ itemPropostaMedidaId: it.itemPropostaMedidaId, larguraMm: it.larguraMm, alturaMm: it.alturaMm, tipoVidroId: it.tipoVidroId, espessuraMm: it.espessuraMm });
  const descrever = (it: ItemDeCompraEntrada) => `${it.larguraMm} × ${it.alturaMm} mm, ${it.espessuraMm} mm`;
  const vistas = new Map<string, number>();
  for (const { it, i } of candidatas) {
    const k = chave(it);
    if (vistas.has(k)) throw new ErroNegocio(`Item ${i + 1}: a peça ${descrever(it)} já está no item ${(vistas.get(k) ?? 0) + 1} desta compra. Some as peças numa linha só.`, { [`item:${i}:pecas`]: "Peça repetida: some as peças numa linha só." });
    vistas.set(k, i);
  }
  await travarVidrosDaObra(tx, e.projetoId);
  const naCompra = new Set(e.itens.map((it) => it.id).filter((x): x is string => !!x));
  const existentes = await tx.itemCompra.findMany({
    where: { deletadoEm: null, pecas: { not: null }, reposicaoDeId: null, id: { notIn: [...naCompra] }, compra: { deletadoEm: null, status: { not: "CANCELADO" }, projetoId: e.projetoId, fornecedorId: e.fornecedorId, ...(compraAtualId ? { id: { not: compraAtualId } } : {}) } },
    select: { larguraMm: true, alturaMm: true, tipoVidroId: true, espessuraMm: true, itemPropostaMedidaId: true, compra: { select: { numero: true } } },
  });
  const porChave = new Map(existentes.map((x) => [chaveDaPeca(x), x.compra.numero]));
  for (const { it, i } of candidatas) {
    const numero = porChave.get(chave(it));
    if (numero !== undefined) {
      throw new ErroNegocio(`Item ${i + 1}: a peça ${descrever(it)} já está no pedido ${numeroDaCompra(numero)} deste fornecedor para esta obra. Some às peças da linha que já existe ou, se a peça quebrou ou veio errada, abra uma reposição.`, { [`item:${i}:larguraMm`]: `Peça já pedida em ${numeroDaCompra(numero)}.` });
    }
  }
}

const dadosDoItem = (it: ItemDeCompraEntrada) => ({
  pecas: it.pecas ?? null,
  m2CobradoPeca: it.m2CobradoPecaMilesimos == null ? null : decimal(it.m2CobradoPecaMilesimos),
  peliculaCentavos: it.pecas != null ? (it.peliculaCentavos ?? null) : null,
  produtoId: it.produtoId,
  descricao: it.descricao?.trim() || null,
  unidadeCompra: it.unidadeCompra,
  quantidade: decimal(it.quantidadeMilesimos),
  precoUnitarioCentavos: it.precoUnitarioCentavos,
  larguraMm: it.larguraMm ?? null,
  alturaMm: it.alturaMm ?? null,
  espessuraMm: it.espessuraMm ?? null,
  tipoVidroId: it.tipoVidroId ?? null,
  beneficiamentos: it.beneficiamentos?.trim() || null,
  itemPropostaId: it.itemPropostaId ?? null,
  itemPropostaMedidaId: it.itemPropostaMedidaId ?? null,
});

/** Cria a compra em RASCUNHO (ou já como PEDIDO), com número sequencial `C-0001`. */
export async function criarCompra(tx: Tx, e: EntradaDeCompra & { fazerPedido?: boolean }, ctx: ContextoCompras) {
  await conferirCabecalho(tx, e);
  await conferirItens(tx, e.itens);
  conferirLinhasDeVidro(e);
  await conferirCatalogoDeVidro(tx, e.itens);
  await conferirDuplicidadeDeVidro(tx, e, null);
  const numero = await proximoNumeroDeCompra(tx);
  const hoje = dataLocalDoInstante(ctx.agora ?? new Date());
  const compra = await tx.compra.create({
    data: {
      numero,
      fornecedorId: e.fornecedorId,
      tipo: e.tipo,
      destino: e.destino,
      projetoId: e.projetoId,
      status: e.fazerPedido ? "PEDIDO" : "RASCUNHO",
      dataPedido: e.fazerPedido ? comoData(hoje) : null,
      previsaoEntrega: e.previsaoEntrega ? comoData(e.previsaoEntrega) : null,
      condicoes: e.condicoes?.trim() || null,
      observacao: e.observacao?.trim() || null,
      criadoPorId: ctx.usuario.id,
      atualizadoPorId: ctx.usuario.id,
      itens: { create: e.itens.map((it, ordem) => ({ ordem: ordem + 1, ...dadosDoItem(it), ...dadosDaReposicao(it), criadoPorId: ctx.usuario.id, atualizadoPorId: ctx.usuario.id })) },
    },
    select: { id: true, numero: true, status: true },
  });
  await registrarAuditoria(tx, { usuario: ctx.usuario, entidade: "Compra", entidadeId: compra.id, acao: "CRIAR", depois: { numero: numeroDaCompra(numero), status: compra.status, destino: e.destino, tipo: e.tipo, itens: e.itens.length }, ip: ctx.ip });
  return compra;
}

async function travarCompra(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT "id" FROM "Compra" WHERE "id" = ${id} AND "deletadoEm" IS NULL FOR UPDATE`;
  const c = await tx.compra.findFirst({ where: { id, deletadoEm: null }, include: { itens: { where: { deletadoEm: null }, orderBy: { ordem: "asc" } }, fornecedor: { select: { razaoSocial: true } } } });
  if (!c) throw new ErroNegocio("Compra não encontrada.");
  return c;
}

type LinhaGravada = { pecas: number | null; m2CobradoPeca: { toString(): string } | null; peliculaCentavos: number | null; precoUnitarioCentavos: number | null; larguraMm: number | null; alturaMm: number | null; espessuraMm: number | null; tipoVidroId: string | null; itemPropostaId: string | null; itemPropostaMedidaId: string | null };

/**
 * Linha de vidro por peça já salva. RASCUNHO: tudo editável. Depois do pedido feito, as medidas, o tipo, a espessura, o vão de
 * origem e as peças TRAVAM: corrigir a medida ou refazer a peça é uma REPOSIÇÃO com motivo (a peça original fica registrada).
 * Depois de qualquer recebimento da linha, m² cobrado, preço do m² e película também travam (o valor das entregas já foi
 * congelado e o resto da linha tem de fechar o total). Enquanto nada chegou, m² cobrado, preço e película seguem editáveis.
 */
function conferirEdicaoDeLinhaPorPeca(status: StatusDaCompra, atual: LinhaGravada, novo: ItemDeCompraEntrada, recebidaMilesimos: number, numero: number) {
  const nome = `Item ${numero}`;
  const m2Atual = atual.m2CobradoPeca == null ? null : milesimos(atual.m2CobradoPeca);
  if (status !== "RASCUNHO") {
    const mudouMedida =
      (novo.pecas ?? null) !== atual.pecas ||
      (novo.larguraMm ?? null) !== atual.larguraMm ||
      (novo.alturaMm ?? null) !== atual.alturaMm ||
      (novo.espessuraMm ?? null) !== atual.espessuraMm ||
      (novo.tipoVidroId ?? null) !== atual.tipoVidroId ||
      (novo.itemPropostaId ?? null) !== atual.itemPropostaId ||
      (novo.itemPropostaMedidaId ?? null) !== atual.itemPropostaMedidaId;
    if (mudouMedida) throw new ErroNegocio(`${nome}: depois do pedido feito, peças, medidas, tipo e espessura não mudam. Para corrigir a medida ou refazer a peça, abra uma reposição.`);
  }
  if (recebidaMilesimos > 0) {
    const mudouValor = (novo.m2CobradoPecaMilesimos ?? null) !== m2Atual || novo.precoUnitarioCentavos !== atual.precoUnitarioCentavos || (novo.peliculaCentavos ?? null) !== atual.peliculaCentavos;
    if (mudouValor) throw new ErroNegocio(`${nome}: já chegou peça desta linha: m² cobrado, preço do m² e película não mudam mais.`);
  }
}

/**
 * Edita a compra. Sem recebimento, tudo pode mudar (itens novos, alterados e removidos). Com recebimento, o cabeçalho de
 * destino/fornecedor/obra e os itens já recebidos ficam travados: muda só a previsão, as condições, a observação, a quantidade
 * do pedido (nunca abaixo do que já chegou) e o preço do que ainda não chegou; item recebido não se remove.
 */
export async function atualizarCompra(tx: Tx, compraId: string, e: EntradaDeCompra, ctx: ContextoCompras) {
  const c = await travarCompra(tx, compraId);
  if (c.status === "RECEBIDO" || c.status === "CANCELADO") throw new ErroNegocio(c.status === "RECEBIDO" ? "A compra já foi recebida por inteiro." : "A compra está cancelada.");
  const recebeu = c.itens.some((i) => milesimos(i.quantidadeRecebida) > 0);
  if (recebeu && (e.fornecedorId !== c.fornecedorId || e.destino !== c.destino || e.tipo !== c.tipo || (e.projetoId ?? null) !== (c.projetoId ?? null))) {
    throw new ErroNegocio("Já houve recebimento: fornecedor, tipo, destino e obra não mudam mais.");
  }
  await conferirCabecalho(tx, e);
  await conferirItens(tx, e.itens);
  const anteriores = new Map(c.itens.map((i) => [i.id, { tipoVidroId: i.tipoVidroId, espessuraMm: i.espessuraMm, pecas: i.pecas, reposicaoDeId: i.reposicaoDeId }]));
  conferirLinhasDeVidro(e, anteriores);
  await conferirCatalogoDeVidro(tx, e.itens, anteriores);
  await conferirDuplicidadeDeVidro(tx, e, c.id, anteriores);

  const existentes = new Map(c.itens.map((i) => [i.id, i]));
  const mantidos = new Set<string>();
  for (const it of e.itens) {
    if (!it.id) continue;
    const atual = existentes.get(it.id);
    if (!atual) throw new ErroNegocio("Algum item não pertence a esta compra. Recarregue a página.");
    mantidos.add(it.id);
    const recebida = milesimos(atual.quantidadeRecebida);
    if (atual.pecas != null) conferirEdicaoDeLinhaPorPeca(c.status, atual, it, recebida, c.itens.indexOf(atual) + 1);
    if (recebida > 0) {
      if (it.quantidadeMilesimos < recebida) throw new ErroNegocio(`Item ${atual.ordem}: o pedido não pode ficar abaixo do que já chegou.`);
      if ((it.produtoId ?? null) !== (atual.produtoId ?? null) || it.unidadeCompra !== atual.unidadeCompra) throw new ErroNegocio(`Item ${atual.ordem}: produto e unidade não mudam depois do recebimento.`);
    }
  }
  for (const i of c.itens) {
    if (!mantidos.has(i.id) && milesimos(i.quantidadeRecebida) > 0) throw new ErroNegocio(`O item ${i.ordem} já foi recebido e não pode ser removido.`);
  }

  await tx.compra.update({
    where: { id: c.id },
    data: { fornecedorId: e.fornecedorId, tipo: e.tipo, destino: e.destino, projetoId: e.projetoId, previsaoEntrega: e.previsaoEntrega ? comoData(e.previsaoEntrega) : null, condicoes: e.condicoes?.trim() || null, observacao: e.observacao?.trim() || null, atualizadoPorId: ctx.usuario.id },
  });
  const agora = ctx.agora ?? new Date();
  // Item removido sai da numeração (a ordem é única por compra, inclusive entre os excluídos): vai para uma ordem negativa própria.
  for (const i of c.itens) {
    if (!mantidos.has(i.id)) await tx.itemCompra.update({ where: { id: i.id }, data: { deletadoEm: agora, ordem: -(1_000_000 + Math.floor(Math.random() * 1_000_000_000)), atualizadoPorId: ctx.usuario.id } });
  }
  let ordem = 0;
  for (const it of e.itens) {
    ordem += 1;
    if (it.id) await tx.itemCompra.update({ where: { id: it.id }, data: { ordem: -ordem, atualizadoPorId: ctx.usuario.id } }); // libera a ordem (única) durante a troca
  }
  ordem = 0;
  for (const it of e.itens) {
    ordem += 1;
    if (it.id) await tx.itemCompra.update({ where: { id: it.id }, data: { ordem, ...dadosDoItem(it), atualizadoPorId: ctx.usuario.id } });
    else await tx.itemCompra.create({ data: { compraId: c.id, ordem, ...dadosDoItem(it), criadoPorId: ctx.usuario.id, atualizadoPorId: ctx.usuario.id } });
  }
  await registrarAuditoria(tx, { usuario: ctx.usuario, entidade: "Compra", entidadeId: c.id, acao: "ATUALIZAR", depois: { numero: numeroDaCompra(c.numero), itens: e.itens.length }, ip: ctx.ip });
  // Mudou o pedido: o status derivado pode mudar (ex.: item aumentado deixa de estar "recebida").
  const depois = await tx.itemCompra.findMany({ where: { compraId: c.id, deletadoEm: null }, select: { quantidade: true, quantidadeRecebida: true } });
  const novo = statusAposRecebimento(c.status as StatusDaCompra, depois.map((x) => ({ quantidadeMilesimos: milesimos(x.quantidade), recebidaMilesimos: milesimos(x.quantidadeRecebida) })));
  if (novo !== c.status) await tx.compra.update({ where: { id: c.id }, data: { status: novo } });
}

/** RASCUNHO → PEDIDO (a compra foi feita ao fornecedor). */
export async function fazerPedido(tx: Tx, compraId: string, ctx: ContextoCompras) {
  const c = await travarCompra(tx, compraId);
  if (c.status !== "RASCUNHO") throw new ErroNegocio("Só um rascunho vira pedido.");
  if (c.itens.length === 0) throw new ErroNegocio("Inclua ao menos um item.");
  await tx.compra.update({ where: { id: c.id }, data: { status: "PEDIDO", dataPedido: comoData(dataLocalDoInstante(ctx.agora ?? new Date())), atualizadoPorId: ctx.usuario.id } });
  await registrarAuditoria(tx, { usuario: ctx.usuario, entidade: "Compra", entidadeId: c.id, acao: "PEDIR", antes: { status: "RASCUNHO" }, depois: { status: "PEDIDO", numero: numeroDaCompra(c.numero) }, ip: ctx.ip });
}

export type EntradaDeReposicao = {
  /** A linha da peça original (a que quebrou, veio errada ou precisa de outra medida). */
  itemCompraId: string;
  /** Quem fornece a reposição (começa no fornecedor da original; pode ser outro). */
  fornecedorId: string;
  motivo: string | null;
  observacao: string | null;
  /** Peças a repor: de 1 até as da original. */
  pecas: number | null;
  /** Só no motivo "medida corrigida": a largura e a altura novas, em mm. */
  larguraNovaMm?: number | null;
  alturaNovaMm?: number | null;
};

/**
 * REPOSIÇÃO de peça de vidro: abre uma COMPRA NOVA em rascunho, da mesma obra, com a peça (e o motivo e o vínculo com a original).
 * O preço é digitado nela (nova compra, outro preço) e o custo entra na obra UMA vez, pelo recebimento dela (decisão 114). A
 * original não muda. Peça quebrada, medida errada e defeito do fornecedor repetem a medida da original; "medida corrigida" usa a
 * medida nova. É a EXCEÇÃO explícita da trava de duplicidade, mas uma peça não tem duas reposições em aberto ao mesmo tempo.
 */
export async function abrirReposicaoDeVidro(tx: Tx, e: EntradaDeReposicao, ctx: ContextoCompras) {
  // Ordem de locks: a COMPRA da peça primeiro e a obra depois (a mesma de receber e atualizar). Sem travar a compra, um cancelamento ou uma
  // retirada da peça entre a leitura e a criação deixaria nascer a reposição de uma peça que já não existe como estava.
  const referencia = await tx.itemCompra.findFirst({ where: { id: e.itemCompraId, deletadoEm: null }, select: { compraId: true } });
  if (!referencia) throw new ErroNegocio("Peça não encontrada.");
  const compra = await travarCompra(tx, referencia.compraId);
  if (compra.projetoId) await travarVidrosDaObra(tx, compra.projetoId);
  const o = compra.itens.find((i) => i.id === e.itemCompraId);
  if (!o) throw new ErroNegocio("Peça não encontrada.");
  if (compra.tipo !== "VIDRO" || o.pecas == null || o.m2CobradoPeca == null) throw new ErroNegocio("Só a peça de vidro sob medida (linha por peça) tem reposição.");
  if (compra.destino !== "OBRA" || !compra.projetoId) throw new ErroNegocio("A compra da peça não é de uma obra.");
  if (compra.status === "RASCUNHO") throw new ErroNegocio("O pedido ainda é rascunho: corrija a peça na própria compra, sem reposição.");
  if (compra.status === "CANCELADO") throw new ErroNegocio("A compra desta peça está cancelada: peça de novo normalmente, sem reposição.");

  const erros = conferirPedidoDeReposicao({ motivo: e.motivo, observacao: e.observacao, pecas: e.pecas, pecasDaOriginal: o.pecas, larguraOriginalMm: o.larguraMm, alturaOriginalMm: o.alturaMm, larguraNovaMm: e.larguraNovaMm ?? null, alturaNovaMm: e.alturaNovaMm ?? null });
  const campos = Object.entries(erros);
  if (campos.length > 0) throw new ErroNegocio(campos[0][1] as string, Object.fromEntries(campos.map(([c, m]) => [c, m as string])));
  const motivo = e.motivo as MotivoDeReposicao;

  const aberta = await tx.itemCompra.findFirst({ where: { reposicaoDeId: o.id, deletadoEm: null, quantidadeRecebida: 0, compra: { deletadoEm: null, status: { not: "CANCELADO" } } }, select: { compra: { select: { numero: true } } } });
  if (aberta) throw new ErroNegocio(`Já existe uma reposição desta peça em aberto (${numeroDaCompra(aberta.compra.numero)}). Termine ou cancele essa antes de abrir outra.`);

  const corrigida = motivo === "MEDIDA_CORRIGIDA";
  const larguraMm = corrigida ? (e.larguraNovaMm as number) : (o.larguraMm as number);
  const alturaMm = corrigida ? (e.alturaNovaMm as number) : (o.alturaMm as number);
  // O m² cobrado da peça repetida é o da original; na medida corrigida começa na área real da medida nova (a pessoa ajusta ao que o fornecedor cobrar).
  const m2 = corrigida ? areaRealMilesimosM2(larguraMm, alturaMm) : milesimos(o.m2CobradoPeca);
  if (m2 === null || m2 <= 0) throw new ErroNegocio("Não foi possível calcular a área da peça: confira a largura e a altura.");
  const pecas = e.pecas as number;
  const obs = e.observacao?.trim() || null;
  const nota = `Reposição (${ROTULO_MOTIVO_DE_REPOSICAO[motivo].toLowerCase()}) da peça do item ${o.ordem} da compra ${numeroDaCompra(compra.numero)}.${obs ? ` ${obs}` : ""}`;

  const nova = await criarCompra(
    tx,
    {
      fornecedorId: e.fornecedorId,
      tipo: "VIDRO",
      destino: "OBRA",
      projetoId: compra.projetoId,
      previsaoEntrega: null,
      condicoes: null,
      observacao: nota,
      fazerPedido: false,
      itens: [
        {
          produtoId: null,
          descricao: o.descricao?.trim() || "Vidro (reposição)",
          unidadeCompra: "M2",
          pecas,
          m2CobradoPecaMilesimos: m2,
          quantidadeMilesimos: quantidadeDaLinhaMilesimos(pecas, m2),
          precoUnitarioCentavos: null,
          larguraMm,
          alturaMm,
          espessuraMm: o.espessuraMm,
          tipoVidroId: o.tipoVidroId,
          beneficiamentos: o.beneficiamentos,
          itemPropostaId: o.itemPropostaId,
          itemPropostaMedidaId: o.itemPropostaMedidaId,
          reposicaoDeId: o.id,
          motivoReposicao: motivo,
          motivoReposicaoObs: obs,
        },
      ],
    },
    ctx,
  );
  await registrarAuditoria(tx, { usuario: ctx.usuario, entidade: "Compra", entidadeId: compra.id, acao: "ABRIR_REPOSICAO", depois: { numero: numeroDaCompra(compra.numero), item: o.ordem, motivo, pecas, reposicao: numeroDaCompra(nova.numero) }, ip: ctx.ip });
  return nova;
}

export type EntradaDeCancelamentoDePecas = {
  /** A linha de vidro por peça cujas peças PENDENTES saem do pedido. */
  itemCompraId: string;
  motivo: string | null;
  observacao: string | null;
  /** Peças a cancelar: de 1 até as que ainda faltam chegar; vazio (null) = todas as pendentes. */
  pecas: number | null;
  /** O que a tela viu ao abrir o diálogo (peças do pedido e já recebidas): se o pedido mudou (duplo clique, outra aba), recusa. */
  esperado?: { pecasDoPedido: number; jaRecebidas: number };
  /** A pessoa pode cancelar compras? Falso: se o cancelamento esvaziasse o pedido (e o cancelasse), é recusado. Omitido = não restringe. */
  podeCancelar?: boolean;
};

/**
 * CANCELAR PEÇAS PENDENTES de uma linha de vidro por peça, em compra já PEDIDO ou RECEBIDO_PARCIAL (a peça que o fornecedor não vai mais
 * entregar). Reaproveita o "sai do pedido sem cobrança" da conferência: as peças, os m² e a película proporcional saem da linha, SEM
 * custo; se a linha fica completa, a última entrega absorve os centavos (ou, com conta a pagar ativa, a diferença só vai para a auditoria);
 * o status se recalcula e a compra NUNCA é cancelada se algo já foi recebido (só se não resta linha viva e nada chegou, e aí exige poder
 * cancelar). Motivo obrigatório. Peça que já chegou não se cancela por aqui.
 */
export async function cancelarPecasPendentes(tx: Tx, e: EntradaDeCancelamentoDePecas, ctx: ContextoCompras) {
  const referencia = await tx.itemCompra.findFirst({ where: { id: e.itemCompraId, deletadoEm: null }, select: { compraId: true } });
  if (!referencia) throw new ErroNegocio("Peça não encontrada.");
  const c = await travarCompra(tx, referencia.compraId);
  if (c.status !== "PEDIDO" && c.status !== "RECEBIDO_PARCIAL") {
    throw new ErroNegocio(c.status === "RASCUNHO" ? "O pedido ainda é rascunho: edite a compra, sem cancelar peças." : c.status === "RECEBIDO" ? "A compra já foi recebida por inteiro: não há peça pendente." : "A compra está cancelada.");
  }
  const item = c.itens.find((i) => i.id === e.itemCompraId);
  if (!item) throw new ErroNegocio("Peça não encontrada.");
  const nome = `Item ${item.ordem}`;
  if (item.pecas == null || item.m2CobradoPeca == null) throw new ErroNegocio(`${nome}: só a linha de vidro por peça tem peças pendentes para cancelar.`);
  const m2 = milesimos(item.m2CobradoPeca);
  const jaRecebidas = Math.round(milesimos(item.quantidadeRecebida) / m2);
  if (e.esperado && (e.esperado.pecasDoPedido !== item.pecas || e.esperado.jaRecebidas !== jaRecebidas)) {
    throw new ErroNegocio(`${nome}: este pedido mudou desde que você abriu o cancelamento (agora tem ${item.pecas} ${item.pecas === 1 ? "peça" : "peças"} e ${jaRecebidas} recebida${jaRecebidas === 1 ? "" : "s"}). Feche e abra de novo.`);
  }
  const quantas = e.pecas ?? item.pecas - jaRecebidas;
  const erros = Object.entries(conferirCancelamentoDePecas({ motivo: e.motivo, observacao: e.observacao, pecas: quantas, pecasDoPedido: item.pecas, jaRecebidas }));
  if (erros.length > 0) throw new ErroNegocio(`${nome}: ${erros[0][1]}`, Object.fromEntries(erros.map(([k, m]) => [k, m as string])));
  const motivo = e.motivo as MotivoDeCancelamentoDePeca;
  const obs = e.observacao?.trim() || null;

  await retirarPecasDoPedido(tx, item, quantas, jaRecebidas, ctx);
  const compraTemContaAtiva = (await tx.contaPagar.count({ where: { compraId: c.id, deletadoEm: null, status: { not: "CANCELADA" } } })) > 0;
  const fechamento = await fecharLinhaAposRetirada(tx, item.id, ctx, new Set<string>(), compraTemContaAtiva);

  const hoje = dataLocalDoInstante(ctx.agora ?? new Date());
  const registro = `Cancelamento de ${hoje.split("-").reverse().join("/")}: ${descreverCancelamentoDePecas(item.ordem, quantas, motivo, obs)}`;
  const recalculo = await recalcularStatusDaCompra(tx, c.id, c.status as StatusDaCompra, [c.observacao, registro].filter(Boolean).join("\n"), e.podeCancelar, "Cancelada: todas as peças saíram do pedido sem custo.", "Este cancelamento");
  await tx.compra.update({ where: { id: c.id }, data: { status: recalculo.status, observacao: recalculo.observacao, atualizadoPorId: ctx.usuario.id } });
  await registrarAuditoria(tx, {
    usuario: ctx.usuario,
    entidade: "Compra",
    entidadeId: c.id,
    acao: "CANCELAR_PECAS",
    antes: { status: c.status },
    depois: {
      numero: numeroDaCompra(c.numero),
      item: item.ordem,
      pecas: quantas,
      motivo,
      ...(obs ? { observacao: obs } : {}),
      status: recalculo.status,
      ...(fechamento.ajusteCentavos !== 0 ? { ajustesDeFechamento: [{ item: item.ordem, centavos: fechamento.ajusteCentavos }] } : {}),
      ...(fechamento.semAjuste ? { fechamentoSemAjuste: [{ item: item.ordem, ...fechamento.semAjuste }] } : {}),
    },
    ip: ctx.ip,
  });
  return { status: recalculo.status, pecas: quantas, compraCancelada: recalculo.status === "CANCELADO" };
}

/** Cancela uma compra que não recebeu nada (com recebimento, estorna-se antes). */
export async function cancelarCompra(tx: Tx, compraId: string, motivo: string, ctx: ContextoCompras) {
  if (motivo.trim().length < 3) throw new ErroNegocio("Informe o motivo do cancelamento.", { motivo: "Informe o motivo." });
  const c = await travarCompra(tx, compraId);
  const recebido = c.itens.reduce((s, i) => s + milesimos(i.quantidadeRecebida), 0);
  const pode = podeCancelarCompra(c.status as StatusDaCompra, recebido);
  if (!pode.ok) throw new ErroNegocio(pode.erro);
  await tx.compra.update({ where: { id: c.id }, data: { status: "CANCELADO", observacao: [c.observacao, `Cancelada: ${motivo.trim()}`].filter(Boolean).join("\n"), atualizadoPorId: ctx.usuario.id } });
  await registrarAuditoria(tx, { usuario: ctx.usuario, entidade: "Compra", entidadeId: c.id, acao: "CANCELAR", antes: { status: c.status }, depois: { status: "CANCELADO", motivo: motivo.trim() }, ip: ctx.ip });
}

/**
 * Valor de uma entrega de linha de vidro por peça (regra do centavo em `vidro-compra.ts`): chegam peças INTEIRAS; a entrega que
 * completa a linha leva o resto do total (vidro + película), as outras valem a parte proporcional. Lê só as entregas ATIVAS
 * (estornada não conta). Linha sem preço do m² = sem valor ("sem custo"; a margem da obra fica incompleta).
 */
async function valorDaEntregaPorPeca(tx: Tx, item: { id: string; pecas: number | null; m2CobradoPeca: { toString(): string } | null; precoUnitarioCentavos: number | null; peliculaCentavos: number | null; quantidadeRecebida: { toString(): string } }, quantidadeCompraMilesimos: number, nome: string): Promise<number | null> {
  const m2 = milesimos(item.m2CobradoPeca!);
  if (quantidadeCompraMilesimos % m2 !== 0) throw new ErroNegocio(`${nome}: esta linha é por peça: informe peças inteiras (cada peça tem ${decimal(m2).replace(".", ",")} m²).`);
  if (item.precoUnitarioCentavos === null) return null;
  const total = totalDaLinhaDeVidroCentavos({ pecas: item.pecas!, m2CobradoPecaMilesimos: m2, precoM2Centavos: item.precoUnitarioCentavos, peliculaCentavos: item.peliculaCentavos });
  const ativas = await tx.itemRecebimento.aggregate({ where: { itemCompraId: item.id, deletadoEm: null, recebimento: { deletadoEm: null } }, _sum: { valorCentavos: true } });
  return valorDaEntregaDeVidroCentavos({
    pecasDoPedido: item.pecas!,
    totalDaLinhaCentavos: total!,
    pecasJaRecebidas: Math.round(milesimos(item.quantidadeRecebida) / m2),
    valorJaRecebidoCentavos: ativas._sum.valorCentavos ?? 0,
    pecasAgora: quantidadeCompraMilesimos / m2,
  });
}

export type ItemRecebido = {
  itemCompraId: string;
  /** Quantidade que chegou, na unidade de COMPRA (o que foi cobrado: kg ou barras). */
  quantidadeCompraMilesimos: number;
  /** Quantidade que ENTRA no estoque, na unidade do produto. Vazio quando as unidades são iguais (vale a mesma quantidade). */
  quantidadeEstoqueMilesimos?: number | null;
  /** Valor total desta entrega, se diferente de quantidade × preço (ex.: pesou diferente na balança). */
  valorTotalCentavos?: number | null;
  /** Perfil comprado por kg: atualizar o preço do kg do acabamento com o preço desta compra. */
  atualizarPrecoKg?: boolean;
  /**
   * Linha de vidro por PEÇA: conferência do que chegou (certas, com problema, faltaram). Quando presente, `quantidadeCompraMilesimos`
   * é ignorado: as peças que contam como recebidas viram m² (peças × m² cobrado por peça).
   */
  pecas?: ConferenciaDePecas & {
    /** Abre uma reposição (compra nova em rascunho) das peças com problema, antes de retirá-las do pedido. */
    abrirReposicao?: { fornecedorId: string | null } | null;
    /** O que a tela viu ao abrir a conferência (peças do pedido e já recebidas); se o pedido mudou desde então, o servidor recusa. */
    esperado?: { pecasDoPedido: number; jaRecebidas: number };
  };
};

export type EntradaDeRecebimento = {
  compraId: string;
  data: string;
  observacao?: string | null;
  itens: ItemRecebido[];
  /** Gera a conta a pagar do que foi recebido (com preço), ligada à compra; o custo da obra continua lendo a compra. */
  contaPagar?: { categoriaId: string; vencimento: string; parcelas: number; forma: "PIX" | "TRANSFERENCIA" | "ESPECIE" | "CARTAO_CREDITO" | "BOLETO" | null } | null;
  /** A pessoa pode cancelar compras? Falso: uma conferência que esvaziaria o pedido (e o cancelaria) é recusada. Omitido = não restringe (chamadas internas e testes). */
  podeCancelar?: boolean;
};

type CompraTravada = Awaited<ReturnType<typeof travarCompra>>;

/**
 * Peças que SAEM do pedido sem cobrança (chegaram com problema e o fornecedor não cobra): a linha perde as peças, a quantidade em
 * m² e a película proporcional. Se a linha ficaria sem nenhuma peça (nada chegou dela), ela sai do pedido por inteiro, por
 * exclusão lógica (ordem negativa própria, como em `atualizarCompra`), sem violar os CHECKs de peças e quantidade positivas.
 */
async function retirarPecasDoPedido(tx: Tx, item: { id: string; pecas: number | null; m2CobradoPeca: { toString(): string } | null; peliculaCentavos: number | null }, retiradas: number, recebidasDepois: number, ctx: ContextoCompras) {
  const antes = item.pecas as number;
  const depois = antes - retiradas;
  if (depois < recebidasDepois || depois < 0) throw new ErroNegocio("Não dá para retirar mais peças do que as que ainda faltam chegar.");
  if (depois === 0) {
    await tx.itemCompra.update({ where: { id: item.id }, data: { deletadoEm: ctx.agora ?? new Date(), ordem: -(1_000_000 + Math.floor(Math.random() * 1_000_000_000)), atualizadoPorId: ctx.usuario.id } });
    return;
  }
  const m2 = milesimos(item.m2CobradoPeca as { toString(): string });
  const pelicula = item.peliculaCentavos == null ? null : peliculaAposRetirarPecasCentavos(item.peliculaCentavos, antes, depois);
  await tx.itemCompra.update({ where: { id: item.id }, data: { pecas: depois, quantidade: decimal(quantidadeDaLinhaMilesimos(depois, m2)), peliculaCentavos: pelicula, atualizadoPorId: ctx.usuario.id } });
}

/**
 * Conferência peça a peça (linhas de vidro por peça). Para cada linha: abre a reposição pedida (ANTES de retirar a peça, que precisa
 * estar viva), retira do pedido as peças com problema não cobradas e devolve o que de fato foi recebido (peças certas + com problema
 * cobradas, em m²). Linha comum passa direto. Também devolve o texto das divergências, para o registro.
 */
async function aplicarConferenciaDePecas(tx: Tx, c: CompraTravada, itens: readonly ItemRecebido[], ctx: ContextoCompras) {
  const receber: ItemRecebido[] = [];
  const divergencias: string[] = [];
  const reposicoes: { id: string; numero: string }[] = [];
  const comRetirada = new Set<string>();
  for (const r of itens) {
    if (!r.pecas) {
      receber.push(r);
      continue;
    }
    const item = c.itens.find((i) => i.id === r.itemCompraId);
    if (!item) throw new ErroNegocio("Algum item não pertence a esta compra. Recarregue a página.");
    const nome = `Item ${item.ordem}`;
    if (item.pecas == null || item.m2CobradoPeca == null) throw new ErroNegocio(`${nome}: a conferência por peça só vale para linha de vidro por peça.`);
    // Pedido em rascunho ainda não foi feito ao fornecedor: não há o que conferir (e a reposição só nasce de pedido feito).
    if (c.status === "RASCUNHO") throw new ErroNegocio("O pedido ainda é rascunho: faça o pedido antes de conferir o recebimento por peça.");
    const m2 = milesimos(item.m2CobradoPeca);
    const jaRecebidas = Math.round(milesimos(item.quantidadeRecebida) / m2);
    // O estado que a tela viu: se mudou (duplo clique, outra aba, outra pessoa), a conferência NÃO se aplica de novo sobre o estado novo
    // (retirar uma peça duas vezes pelo mesmo gesto, receber a linha inteira duas vezes).
    if (r.pecas.esperado && (r.pecas.esperado.pecasDoPedido !== item.pecas || r.pecas.esperado.jaRecebidas !== jaRecebidas)) {
      throw new ErroNegocio(`${nome}: este pedido mudou desde que você abriu a conferência (agora tem ${item.pecas} ${item.pecas === 1 ? "peça" : "peças"} e ${jaRecebidas} recebida${jaRecebidas === 1 ? "" : "s"}). Feche e abra de novo para conferir.`);
    }
    const { abrirReposicao, esperado: _esperado, ...conferencia } = r.pecas;
    const erros = Object.entries(conferirConferenciaDePecas({ ...conferencia, pecasDoPedido: item.pecas, jaRecebidas }));
    if (erros.length > 0) throw new ErroNegocio(`${nome}: ${erros[0][1]}`, Object.fromEntries(erros.map(([k, m]) => [k, m as string])));

    const agora = pecasRecebidasAgora(conferencia);
    const retiradas = pecasRetiradasDoPedido(conferencia);
    const texto = descreverDivergencia(item.ordem, conferencia, conferencia.problema ? ROTULO_MOTIVO_DE_REPOSICAO[conferencia.problema] : "");
    if (texto) divergencias.push(texto);

    if (abrirReposicao) {
      if (conferencia.comProblema <= 0 || !conferencia.problema) throw new ErroNegocio(`${nome}: para abrir a reposição, informe as peças com problema.`);
      const nova = await abrirReposicaoDeVidro(tx, { itemCompraId: item.id, fornecedorId: abrirReposicao.fornecedorId || c.fornecedorId, motivo: conferencia.problema, observacao: conferencia.problemaObs, pecas: conferencia.comProblema }, ctx);
      reposicoes.push({ id: nova.id, numero: numeroDaCompra(nova.numero) });
    }
    if (retiradas > 0) {
      await retirarPecasDoPedido(tx, item, retiradas, jaRecebidas + agora, ctx);
      comRetirada.add(item.id);
    }
    if (agora > 0) receber.push({ itemCompraId: item.id, quantidadeCompraMilesimos: quantidadeDaLinhaMilesimos(agora, m2) });
  }
  return { receber, divergencias, reposicoes, comRetirada };
}

/**
 * Se retirar peças sem cobrança deixou a linha COMPLETA (tudo o que ficou no pedido já chegou), o total novo da linha (sobre as
 * peças que ficaram) pode diferir em centavos da soma das entregas, que foram valoradas antes da retirada. A última entrega
 * absorve a diferença, para o total da linha fechar ao centavo. Devolve o ajuste (0 = nada a fazer) e a entrega ajustada.
 */
type ResultadoDoFechamento = { ajusteCentavos: number; itemRecebimentoId: string | null; semAjuste?: { diferencaCentavos: number; motivo: string } };

async function fecharLinhaAposRetirada(tx: Tx, itemId: string, ctx: ContextoCompras, criadasAgora: ReadonlySet<string>, compraTemContaAtiva: boolean): Promise<ResultadoDoFechamento> {
  const nada: ResultadoDoFechamento = { ajusteCentavos: 0, itemRecebimentoId: null };
  const item = await tx.itemCompra.findFirst({ where: { id: itemId, deletadoEm: null }, select: { id: true, pecas: true, m2CobradoPeca: true, precoUnitarioCentavos: true, peliculaCentavos: true, quantidadeRecebida: true } });
  if (!item || item.pecas == null || item.m2CobradoPeca == null || item.precoUnitarioCentavos === null) return nada;
  const m2 = milesimos(item.m2CobradoPeca);
  if (Math.round(milesimos(item.quantidadeRecebida) / m2) !== item.pecas) return nada;
  const total = totalDaLinhaDeVidroCentavos({ pecas: item.pecas, m2CobradoPecaMilesimos: m2, precoM2Centavos: item.precoUnitarioCentavos, peliculaCentavos: item.peliculaCentavos });
  const entregas = await tx.itemRecebimento.findMany({ where: { itemCompraId: item.id, deletadoEm: null, recebimento: { deletadoEm: null } }, orderBy: [{ criadoEm: "desc" }, { id: "desc" }], select: { id: true, valorCentavos: true, quantidadeEstoque: true } });
  if (total === null || entregas.length === 0 || entregas.some((x) => x.valorCentavos === null)) return nada;
  const diferenca = total - entregas.reduce((acc, x) => acc + (x.valorCentavos ?? 0), 0);
  if (diferenca === 0) return nada;
  // O ajuste vai para uma entrega desta mesma chamada (a conta a pagar dela sai do valor já ajustado). Só se não houver nenhuma, e a compra
  // não tiver conta a pagar ativa (que já foi gerada sobre o valor antigo), a entrega mais recente de um recebimento anterior pode mudar.
  const alvo = entregas.find((x) => criadasAgora.has(x.id)) ?? (compraTemContaAtiva ? null : entregas[0]);
  if (!alvo) return { ...nada, semAjuste: { diferencaCentavos: diferenca, motivo: "a entrega a ajustar é de um recebimento anterior e a compra tem conta a pagar ativa" } };
  const novoValor = (alvo.valorCentavos ?? 0) + diferenca;
  if (novoValor <= 0) return { ...nada, semAjuste: { diferencaCentavos: diferenca, motivo: "o valor da entrega ficaria zero ou negativo" } };
  await tx.itemRecebimento.update({ where: { id: alvo.id }, data: { valorCentavos: novoValor, custoUnitarioCentavos: custoUnitarioDaEntrega(novoValor, milesimos(alvo.quantidadeEstoque)), atualizadoPorId: ctx.usuario.id } });
  return { ajusteCentavos: diferenca, itemRecebimentoId: alvo.id };
}

/**
 * Status da compra depois de peças entrarem ou SAÍREM do pedido (conferência do recebimento e cancelamento de peças pendentes): o
 * recálculo de sempre (RECEBIDO, RECEBIDO_PARCIAL ou PEDIDO) sobre as linhas VIVAS. Cancelar SÓ quando não resta nenhuma linha viva E
 * nada foi recebido na compra; se há linhas ou peças recebidas, nunca é CANCELADO. Esvaziar o pedido cancela a compra, o que só quem
 * pode cancelar compras faz (`podeCancelar === false` recusa; omitido não restringe).
 */
async function recalcularStatusDaCompra(tx: Tx, compraId: string, statusAtual: StatusDaCompra, observacaoAtual: string | null, podeCancelar: boolean | undefined, textoDoCancelamento: string, quemEsvaziou: string): Promise<{ status: StatusDaCompra; observacao: string | null }> {
  const vivas = await tx.itemCompra.findMany({ where: { compraId, deletadoEm: null }, select: { quantidade: true, quantidadeRecebida: true } });
  let status: StatusDaCompra = statusAposRecebimento(statusAtual, vivas.map((x) => ({ quantidadeMilesimos: milesimos(x.quantidade), recebidaMilesimos: milesimos(x.quantidadeRecebida) })));
  let observacao = observacaoAtual;
  if (vivas.length === 0) {
    const recebimentosAtivos = await tx.itemRecebimento.count({ where: { deletadoEm: null, recebimento: { compraId, deletadoEm: null } } });
    if (recebimentosAtivos === 0) {
      if (podeCancelar === false) throw new ErroNegocio(`${quemEsvaziou} tira todas as peças do pedido e cancelaria a compra, o que só quem pode cancelar compras faz. Deixe ao menos uma peça no pedido ou peça a quem pode cancelar.`);
      status = "CANCELADO";
      observacao = [observacao, textoDoCancelamento].filter(Boolean).join("\n");
    }
  }
  return { status, observacao };
}

/**
 * Recebe (total ou parcialmente) os itens de uma compra, numa transação: guarda o recebimento com o valor CONGELADO, dá entrada
 * no estoque (destino ESTOQUE; o destino OBRA não passa pelo estoque), atualiza o custo do produto pelo ÚLTIMO custo (perfil por
 * kg: oferece atualizar o preço do kg), e, se pedido, gera a conta a pagar. O recebimento nunca passa do pedido; item sem preço
 * entra "sem custo" (a margem da obra fica incompleta); quando a unidade de compra difere da do estoque (kg × barras), a
 * quantidade que entra no estoque é informada, nunca presumida.
 */
export async function receberCompra(tx: Tx, e: EntradaDeRecebimento, ctx: ContextoCompras) {
  const c = await travarCompra(tx, e.compraId);
  if (c.status === "CANCELADO") throw new ErroNegocio("A compra está cancelada.");
  if (c.status === "RECEBIDO") throw new ErroNegocio("A compra já foi recebida por inteiro.");
  if (e.itens.length === 0) throw new ErroNegocio("Informe o que chegou.");
  if (new Set(e.itens.map((i) => i.itemCompraId)).size !== e.itens.length) throw new ErroNegocio("Há um item repetido no recebimento.");
  const hoje = dataLocalDoInstante(ctx.agora ?? new Date());
  if (e.data > hoje) throw new ErroNegocio("A data do recebimento não pode ser no futuro.", { data: "A data não pode ser no futuro." });

  // Se alguma linha pede reposição, a obra é travada ANTES de qualquer retirada (a mesma ordem do resto: compra e depois obra): sem isto, uma
  // reposição avulsa da mesma peça poderia esperar esta transação pela obra enquanto esta espera por ela pela peça (deadlock).
  if (e.itens.some((i) => i.pecas?.abrirReposicao) && c.projetoId) await travarVidrosDaObra(tx, c.projetoId);
  // Conferência peça a peça: reposição pedida, peças não cobradas saem do pedido e o resto vira o que foi recebido (m²).
  const conferencia = await aplicarConferenciaDePecas(tx, c, e.itens, ctx);
  if (conferencia.receber.length === 0 && conferencia.divergencias.length === 0) throw new ErroNegocio("Informe o que chegou.");
  // A retirada mudou as linhas (peças, quantidade, película, ou a linha inteira saiu): relê antes de receber.
  const itensDaCompra = new Map((await tx.itemCompra.findMany({ where: { compraId: c.id, deletadoEm: null } })).map((i) => [i.id, i]));
  const observacaoDoRecebimento = [e.observacao?.trim(), ...conferencia.divergencias].filter(Boolean).join("\n") || null;
  // Só nasce o registro de recebimento quando algo chegou de fato (conferência só com problema não cobrado ou falta vai para a observação da compra).
  const recebimento = conferencia.receber.length > 0 ? await tx.recebimentoCompra.create({ data: { compraId: c.id, data: comoData(e.data), observacao: observacaoDoRecebimento, criadoPorId: ctx.usuario.id, atualizadoPorId: ctx.usuario.id } }) : null;
  const criadasAgora = new Set<string>();

  let valorTotalComPreco = 0;
  const linhas: { descricao: string; valor: number | null }[] = [];
  for (const r of conferencia.receber) {
    const item = itensDaCompra.get(r.itemCompraId);
    if (!item) throw new ErroNegocio("Algum item não pertence a esta compra. Recarregue a página.");
    const nome = `Item ${item.ordem}`;
    const conf = conferirRecebimento({ quantidadeMilesimos: milesimos(item.quantidade), recebidaMilesimos: milesimos(item.quantidadeRecebida), recebeMilesimos: r.quantidadeCompraMilesimos });
    if (!conf.ok) throw new ErroNegocio(`${nome}: ${conf.erro}`);

    const produto = item.produtoId ? await tx.produto.findFirst({ where: { id: item.produtoId, deletadoEm: null }, select: { id: true, codigo: true, descricao: true, unidade: true, custoUnitarioCentavos: true, custoPorKg: true, acabamentoId: true, linhaId: true, fornecedorPrincipalId: true } }) : null;
    if (item.produtoId && !produto) throw new ErroNegocio(`${nome}: o produto não existe mais.`);

    // Quantidade que entra no estoque: a mesma da compra quando as unidades coincidem; senão, informada (ex.: 30 kg → 10 barras).
    let qEstoque = r.quantidadeCompraMilesimos;
    if (produto && item.unidadeCompra !== produto.unidade) {
      if (!r.quantidadeEstoqueMilesimos || r.quantidadeEstoqueMilesimos <= 0) throw new ErroNegocio(`${nome}: informe quantas ${produto.unidade === "BARRA" ? "barras" : produto.unidade === "M" ? "metros" : "unidades"} entraram no estoque (a compra foi em ${item.unidadeCompra.toLowerCase()}).`);
      qEstoque = r.quantidadeEstoqueMilesimos;
    }
    const porPeca = item.pecas != null && item.m2CobradoPeca != null;
    // Linha por peça: o valor é SEMPRE o calculado pela regra do vidro (o total é calculado, nunca digitado) e só chegam peças inteiras.
    if (porPeca && r.valorTotalCentavos != null) throw new ErroNegocio(`${nome}: a linha de vidro por peça não aceita valor digitado: o valor da entrega sai do m² cobrado, do preço do m² e da película.`);
    let valor: number | null;
    if (r.valorTotalCentavos != null) valor = r.valorTotalCentavos;
    else if (porPeca) valor = await valorDaEntregaPorPeca(tx, item, r.quantidadeCompraMilesimos, nome);
    else valor = valorDaEntrega(r.quantidadeCompraMilesimos, item.precoUnitarioCentavos);
    if (valor !== null && (!Number.isInteger(valor) || valor <= 0)) throw new ErroNegocio(`${nome}: o valor da entrega precisa ser maior que zero.`);
    const custoUnitario = custoUnitarioDaEntrega(valor, qEstoque);

    const ir = await tx.itemRecebimento.create({
      data: { recebimentoId: (recebimento as { id: string }).id, itemCompraId: item.id, quantidadeCompra: decimal(r.quantidadeCompraMilesimos), quantidadeEstoque: decimal(qEstoque), valorCentavos: valor, custoUnitarioCentavos: custoUnitario, criadoPorId: ctx.usuario.id, atualizadoPorId: ctx.usuario.id },
    });
    await tx.itemCompra.update({ where: { id: item.id }, data: { quantidadeRecebida: decimal(milesimos(item.quantidadeRecebida) + r.quantidadeCompraMilesimos), atualizadoPorId: ctx.usuario.id } });

    // Entrada no estoque (destino ESTOQUE). Custo congelado da entrega; sem preço, "sem custo" (null, nunca o custo antigo do produto).
    if (c.destino === "ESTOQUE" && produto) {
      await registrarMovimentoDeEstoque(tx, { produtoId: produto.id, tipo: "ENTRADA_COMPRA", quantidadeMilesimos: qEstoque, data: e.data, custoUnitarioCentavos: custoUnitario, itemRecebimentoId: ir.id, justificativa: `Compra ${numeroDaCompra(c.numero)}` }, ctx);
    }

    // Último custo do produto (e histórico COMPRA). Perfil por kg comprado em kg: o preço do kg do acabamento (se marcado).
    if (produto && item.precoUnitarioCentavos !== null) {
      if (item.unidadeCompra === "KG" && produto.custoPorKg && r.atualizarPrecoKg && produto.acabamentoId) {
        try {
          await definirPrecosKgDoAcabamento(tx, { acabamentoId: produto.acabamentoId, precos: [{ linhaId: produto.linhaId, custoKgCentavos: item.precoUnitarioCentavos }], origem: "COMPRA", compraId: c.id }, ctx);
        } catch (erro) {
          if (!(erro instanceof ErroNegocio && erro.message === "Nada foi alterado.")) throw erro;
        }
      } else if (custoUnitario !== null) {
        const atual = await tx.produto.findUniqueOrThrow({ where: { id: produto.id }, select: { custoUnitarioCentavos: true } });
        const mudanca = atualizarCustoPeloUltimoRecebimento(atual.custoUnitarioCentavos, custoUnitario);
        if (mudanca.muda) {
          await tx.produto.update({ where: { id: produto.id }, data: { custoUnitarioCentavos: mudanca.novoCentavos, custoAtualizadoEm: ctx.agora ?? new Date(), atualizadoPorId: ctx.usuario.id } });
          await tx.historicoPreco.create({
            data: { produtoId: produto.id, custoAnteriorCentavos: mudanca.anteriorCentavos, custoNovoCentavos: mudanca.novoCentavos, origem: "COMPRA", compraId: c.id, fornecedorId: c.fornecedorId, usuarioId: ctx.usuario.id, observacao: `Compra ${numeroDaCompra(c.numero)}`, criadoPorId: ctx.usuario.id, atualizadoPorId: ctx.usuario.id },
          });
        }
      }
    }
    criadasAgora.add(ir.id);
    if (valor !== null) valorTotalComPreco += valor;
    linhas.push({ descricao: produto?.descricao ?? item.descricao ?? nome, valor });
  }

  // Retirar peças sem cobrança pode completar a linha: a última entrega absorve a diferença de centavos e a linha fecha no total novo.
  const ajustes: { item: number; centavos: number }[] = [];
  const semAjuste: { item: number; diferencaCentavos: number; motivo: string }[] = [];
  const compraTemContaAtiva = conferencia.comRetirada.size > 0 && (await tx.contaPagar.count({ where: { compraId: c.id, deletadoEm: null, status: { not: "CANCELADA" } } })) > 0;
  for (const itemId of conferencia.comRetirada) {
    const fechamento = await fecharLinhaAposRetirada(tx, itemId, ctx, criadasAgora, compraTemContaAtiva);
    const ordem = itensDaCompra.get(itemId)?.ordem ?? 0;
    if (fechamento.ajusteCentavos !== 0) {
      ajustes.push({ item: ordem, centavos: fechamento.ajusteCentavos });
      // A entrega ajustada desta chamada já entrou em `valorTotalComPreco`: o ajuste acompanha (a conta a pagar sai do que foi recebido).
      if (fechamento.itemRecebimentoId && criadasAgora.has(fechamento.itemRecebimentoId)) valorTotalComPreco += fechamento.ajusteCentavos;
    }
    // Quando não dá para fechar ao centavo, a diferença NÃO some em silêncio: fica na auditoria.
    if (fechamento.semAjuste) semAjuste.push({ item: ordem, ...fechamento.semAjuste });
  }

  // Status derivado do que foi recebido; a data do pedido nasce no primeiro recebimento de uma compra que ainda era rascunho.
  // Cancelar SÓ quando não resta nenhuma linha viva E nada foi recebido na compra; se há linhas ou peças recebidas, o status se recalcula
  // (RECEBIDO ou RECEBIDO_PARCIAL), nunca CANCELADO.
  const recalculo = await recalcularStatusDaCompra(tx, c.id, c.status === "RASCUNHO" ? "PEDIDO" : (c.status as StatusDaCompra), c.observacao, e.podeCancelar, "Cancelada: todas as peças saíram do pedido sem cobrança.", "Esta conferência");
  const novo = recalculo.status;
  let observacaoDaCompra = recalculo.observacao;
  // Sem registro de recebimento (nada chegou cobrado), a divergência fica na observação da compra, com a data.
  if (!recebimento && conferencia.divergencias.length > 0) observacaoDaCompra = [observacaoDaCompra, `Conferência de ${e.data.split("-").reverse().join("/")}: ${conferencia.divergencias.join(" ")}`].filter(Boolean).join("\n");
  await tx.compra.update({ where: { id: c.id }, data: { status: novo, observacao: observacaoDaCompra, dataPedido: c.dataPedido ?? comoData(hoje), atualizadoPorId: ctx.usuario.id } });

  let contaPagarId: string | null = null;
  if (e.contaPagar) {
    if (valorTotalComPreco <= 0) throw new ErroNegocio("Nenhum item recebido tem preço: não há valor para a conta a pagar.", { contaPagar: "Sem valor para gerar a conta." });
    const parcelas = Math.max(1, Math.min(60, e.contaPagar.parcelas));
    const r = await criarContasAPagar(
      tx,
      {
        descricao: `Compra ${numeroDaCompra(c.numero)} — ${c.fornecedor.razaoSocial}`,
        modo: parcelas > 1 ? "PARCELADA" : "UNICA",
        fornecedorId: c.fornecedorId,
        funcionarioId: null,
        favorecido: null,
        categoriaId: e.contaPagar.categoriaId,
        projetoId: c.destino === "OBRA" ? c.projetoId : null,
        valor: valorTotalComPreco,
        vencimento: e.contaPagar.vencimento,
        parcelas,
        periodicidade: "MENSAL",
        fimRecorrencia: null,
        forma: e.contaPagar.forma,
        observacao: null,
        compraId: c.id,
      },
      { usuario: ctx.usuario, ip: ctx.ip, agora: ctx.agora },
    );
    contaPagarId = r.primeiraId;
  }

  await registrarAuditoria(tx, {
    usuario: ctx.usuario,
    entidade: "Compra",
    entidadeId: c.id,
    acao: "RECEBER",
    // Esvaziar o pedido cancela a compra: o status de antes fica registrado (nos demais recebimentos a auditoria é a de sempre).
    ...(novo === "CANCELADO" ? { antes: { status: c.status } } : {}),
    depois: { numero: numeroDaCompra(c.numero), recebimentoId: recebimento?.id ?? null, data: e.data, status: novo, itens: linhas, valorCentavos: valorTotalComPreco, contaPagarId, ...(conferencia.divergencias.length > 0 ? { divergencias: conferencia.divergencias } : {}), ...(conferencia.reposicoes.length > 0 ? { reposicoes: conferencia.reposicoes.map((x) => x.numero) } : {}), ...(ajustes.length > 0 ? { ajustesDeFechamento: ajustes } : {}), ...(semAjuste.length > 0 ? { fechamentoSemAjuste: semAjuste } : {}) },
    ip: ctx.ip,
  });
  return { recebimentoId: recebimento?.id ?? null, status: novo, valorCentavos: valorTotalComPreco, contaPagarId, reposicoes: conferencia.reposicoes };
}

/**
 * Desfaz um recebimento: as entradas de estoque ganham o movimento inverso, a quantidade recebida volta e o status se recalcula.
 * Recusa se a compra tem conta a pagar ativa (cancele-a antes: o dinheiro pode já ter saído). O recebimento fica como excluído
 * (logicamente) e deixa de entrar no custo da obra.
 */
export async function estornarRecebimento(tx: Tx, recebimentoId: string, motivo: string, ctx: ContextoCompras) {
  if (motivo.trim().length < 3) throw new ErroNegocio("Informe o motivo do estorno.", { motivo: "Informe o motivo." });
  const r0 = await tx.recebimentoCompra.findFirst({ where: { id: recebimentoId, deletadoEm: null }, select: { compraId: true } });
  if (!r0) throw new ErroNegocio("Recebimento não encontrado.");
  const c = await travarCompra(tx, r0.compraId);
  const r = await tx.recebimentoCompra.findFirst({ where: { id: recebimentoId, deletadoEm: null }, include: { itens: { where: { deletadoEm: null } } } });
  if (!r) throw new ErroNegocio("Este recebimento já foi estornado.");
  const contasAtivas = await tx.contaPagar.count({ where: { compraId: c.id, deletadoEm: null, status: { not: "CANCELADA" } } });
  if (contasAtivas > 0) throw new ErroNegocio("Esta compra tem conta a pagar ativa: cancele a conta antes de estornar o recebimento.");

  const agora = ctx.agora ?? new Date();
  const hoje = dataLocalDoInstante(agora);
  for (const ir of r.itens) {
    const entradas = await tx.movimentoEstoque.findMany({ where: { itemRecebimentoId: ir.id, deletadoEm: null, estornadoPor: null }, select: { id: true, produtoId: true, quantidade: true, custoUnitarioCentavos: true } });
    for (const m of entradas) {
      await registrarMovimentoDeEstoque(tx, { produtoId: m.produtoId, tipo: "AJUSTE", sentido: -1, quantidadeMilesimos: Math.abs(milesimos(m.quantidade)), data: hoje, custoUnitarioCentavos: m.custoUnitarioCentavos, confirmarSemSaldo: true, justificativa: `Estorno do recebimento da compra ${numeroDaCompra(c.numero)}: ${motivo.trim()}`, estornoDeId: m.id }, ctx);
    }
    const item = c.itens.find((i) => i.id === ir.itemCompraId);
    if (item) await tx.itemCompra.update({ where: { id: item.id }, data: { quantidadeRecebida: decimal(Math.max(0, milesimos(item.quantidadeRecebida) - milesimos(ir.quantidadeCompra))), atualizadoPorId: ctx.usuario.id } });
    await tx.itemRecebimento.update({ where: { id: ir.id }, data: { deletadoEm: agora, atualizadoPorId: ctx.usuario.id } });
  }
  await tx.recebimentoCompra.update({ where: { id: r.id }, data: { deletadoEm: agora, observacao: [r.observacao, `Estornado: ${motivo.trim()}`].filter(Boolean).join("\n"), atualizadoPorId: ctx.usuario.id } });
  const depois = await tx.itemCompra.findMany({ where: { compraId: c.id, deletadoEm: null }, select: { quantidade: true, quantidadeRecebida: true } });
  const novo = statusAposRecebimento(c.status === "RASCUNHO" ? "PEDIDO" : (c.status as StatusDaCompra), depois.map((x) => ({ quantidadeMilesimos: milesimos(x.quantidade), recebidaMilesimos: milesimos(x.quantidadeRecebida) })));
  await tx.compra.update({ where: { id: c.id }, data: { status: novo, atualizadoPorId: ctx.usuario.id } });
  await registrarAuditoria(tx, { usuario: ctx.usuario, entidade: "Compra", entidadeId: c.id, acao: "ESTORNAR_RECEBIMENTO", depois: { numero: numeroDaCompra(c.numero), recebimentoId: r.id, motivo: motivo.trim(), status: novo }, ip: ctx.ip });
  return { status: novo };
}
