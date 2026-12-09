import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Prisma } from "@/generated/prisma/client";
import type { UsuarioSessao } from "@/lib/auth/sessao";
import { criarClientePrisma } from "@/lib/db/criar-cliente";
import { totalDoPedido } from "@/lib/dominio/compras";
import { atualizarCompra, cancelarCompra, criarCompra, estornarRecebimento, fazerPedido, receberCompra, type EntradaDeCompra, type EntradaDeRecebimento, type ItemDeCompraEntrada } from "@/modules/compras/servico";

import { comConexao, criarUsuarioDeTeste } from "./banco-teste";

/** Compras e recebimento (Fase 6, Bloco 5). Só toca registros "Int Cmp"/"INT-CMP-"; o contador C-0001 volta ao que era. */
const PREFIXO = "Int Cmp";
const LOGIN = "int-compras";
const prisma = criarClientePrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL);
const AGORA = new Date("2026-11-20T15:00:00Z");

let usuario: UsuarioSessao;
let fornecedorId: string;
let obraId: string;
let leadId: string;
let obra5EtapasId: string;
let obra9EtapasId: string;
let acabamentoId: string;
let categoriaId: string;
let tipoVidroId: string;
let tipoVidroInativoId: string;
let contadorAntes: number | null = null;
// Espessuras de catálogo do PRÓPRIO teste (o dono edita as de verdade): 97 ativa, 96 inativa. Só estas duas são apagadas.
const ESPESSURA_ATIVA = 97;
const ESPESSURA_INATIVA = 96;

const tx = <T>(fn: (t: Prisma.TransactionClient) => Promise<T>) => prisma.$transaction(fn, { timeout: 30_000 });
const ctx = () => ({ usuario, ip: null, agora: AGORA });
const dia = "2026-11-19";

async function produto(nome: string, extra: Partial<Prisma.ProdutoUncheckedCreateInput> = {}) {
  return prisma.produto.create({ data: { codigo: `INT-CMP-${randomUUID().slice(0, 8)}`, descricao: `${PREFIXO} ${nome}`, unidade: "UN", ...extra } });
}
const perfilKg = (nome: string) => produto(nome, { unidade: "BARRA", custoPorKg: true, acabamentoId, pesoKgPorMetro: "0.5", comprimentoBarraMm: 6000 });
const item = (p: Partial<ItemDeCompraEntrada> & Pick<ItemDeCompraEntrada, "quantidadeMilesimos">): ItemDeCompraEntrada => ({ produtoId: null, descricao: `${PREFIXO} item`, unidadeCompra: "UN", precoUnitarioCentavos: null, ...p });
const cabecalho = (itens: ItemDeCompraEntrada[], extra: Partial<EntradaDeCompra> = {}): EntradaDeCompra => ({ fornecedorId, tipo: "MATERIAL", destino: "ESTOQUE", projetoId: null, previsaoEntrega: null, condicoes: null, observacao: null, itens, ...extra });
const criar = (itens: ItemDeCompraEntrada[], extra: Partial<EntradaDeCompra> & { fazerPedido?: boolean } = {}) => tx((t) => criarCompra(t, { ...cabecalho(itens, extra), fazerPedido: extra.fazerPedido ?? true }, ctx()));
/** Recebimento com itens que chegaram: o registro de recebimento sempre existe (só a conferência sem entrega devolve `null`). */
const receber = async (compraId: string, itens: EntradaDeRecebimento["itens"], extra: Partial<EntradaDeRecebimento> = {}) => {
  const r = await tx((t) => receberCompra(t, { compraId, data: dia, itens, ...extra }, ctx()));
  return { ...r, recebimentoId: r.recebimentoId as string };
};
/**
 * Linha de vidro POR PEÇA (a única forma de linha nova numa compra de vidro): 1 peça de 1 m² por padrão. Cada chamada usa uma LARGURA
 * diferente por padrão: a trava de duplicidade barra a mesma peça duas vezes no mesmo fornecedor e obra (passe `larguraMm` para fixar).
 */
let seqPeca = 0;
const vidro = (extra: Partial<ItemDeCompraEntrada> = {}): ItemDeCompraEntrada =>
  item({ descricao: `${PREFIXO} Vidro`, unidadeCompra: "M2", pecas: 1, m2CobradoPecaMilesimos: 1_000, quantidadeMilesimos: (extra.pecas ?? 1) * (extra.m2CobradoPecaMilesimos ?? 1_000), larguraMm: 1_000 + (seqPeca += 1), alturaMm: 1_000, tipoVidroId, espessuraMm: ESPESSURA_ATIVA, ...extra });
const compraDe = (id: string) => prisma.compra.findUniqueOrThrow({ where: { id }, include: { itens: { where: { deletadoEm: null }, orderBy: { ordem: "asc" } } } });
const produtoDe = (id: string) => prisma.produto.findUniqueOrThrow({ where: { id } });
const saldo = async (id: string) => Number((await produtoDe(id)).saldoCache.toString());

async function limpar() {
  await comConexao(async (c) => {
    const compras = `SELECT id FROM "Compra" WHERE "fornecedorId" IN (SELECT id FROM "Fornecedor" WHERE "razaoSocial" LIKE '${PREFIXO}%')`;
    const produtos = `SELECT id FROM "Produto" WHERE codigo LIKE 'INT-CMP-%'`;
    await c.query(`DELETE FROM "LogAuditoria" WHERE "usuarioId" IN (SELECT id FROM "Usuario" WHERE login = $1)`, [LOGIN]);
    await c.query(`DELETE FROM "ContaPagar" WHERE "compraId" IN (${compras})`);
    await c.query(`DELETE FROM "HistoricoPrecoKg" WHERE "compraId" IN (${compras}) OR "precoKgId" IN (SELECT id FROM "PrecoKgAluminio" WHERE "acabamentoId" IN (SELECT id FROM "AcabamentoAluminio" WHERE nome LIKE '${PREFIXO}%'))`);
    await c.query(`DELETE FROM "HistoricoPreco" WHERE "compraId" IN (${compras}) OR "produtoId" IN (${produtos})`);
    await c.query(`UPDATE "MovimentoEstoque" SET "estornoDeId" = NULL WHERE "produtoId" IN (${produtos})`);
    await c.query(`DELETE FROM "MovimentoEstoque" WHERE "produtoId" IN (${produtos})`);
    await c.query(`DELETE FROM "ItemRecebimento" WHERE "itemCompraId" IN (SELECT id FROM "ItemCompra" WHERE "compraId" IN (${compras}))`);
    await c.query(`DELETE FROM "RecebimentoCompra" WHERE "compraId" IN (${compras})`);
    await c.query(`DELETE FROM "ItemCompra" WHERE "compraId" IN (${compras})`);
    await c.query(`DELETE FROM "Compra" WHERE id IN (${compras})`);
    await c.query(`DELETE FROM "TipoVidro" WHERE nome LIKE '${PREFIXO}%'`);
    await c.query(`DELETE FROM "EspessuraVidro" WHERE mm IN (${ESPESSURA_ATIVA}, ${ESPESSURA_INATIVA})`);
    await c.query(`DELETE FROM "PrecoKgAluminio" WHERE "acabamentoId" IN (SELECT id FROM "AcabamentoAluminio" WHERE nome LIKE '${PREFIXO}%')`);
    await c.query(`DELETE FROM "Produto" WHERE codigo LIKE 'INT-CMP-%'`);
    await c.query(`DELETE FROM "AcabamentoAluminio" WHERE nome LIKE '${PREFIXO}%'`);
    await c.query(`DELETE FROM "CategoriaFinanceira" WHERE nome LIKE '${PREFIXO}%'`);
    await c.query(`DELETE FROM "Fornecedor" WHERE "razaoSocial" LIKE '${PREFIXO}%'`);
    await c.query(`DELETE FROM "EtapaProjeto" WHERE "projetoId" IN (SELECT id FROM "Projeto" WHERE titulo LIKE '${PREFIXO}%')`);
    await c.query(`DELETE FROM "Projeto" WHERE titulo LIKE '${PREFIXO}%'`);
    await c.query(`DELETE FROM "Cliente" WHERE nome LIKE '${PREFIXO}%'`);
    await c.query(`DELETE FROM "Usuario" WHERE login = $1`, [LOGIN]);
  });
}

beforeAll(async () => {
  await limpar();
  contadorAntes = await comConexao(async (c) => (await c.query(`SELECT valor FROM "ContadorSequencia" WHERE chave = 'compra'`)).rows[0]?.valor ?? null);
  await criarUsuarioDeTeste(LOGIN, "senha-de-teste-123");
  const u = await prisma.usuario.findUniqueOrThrow({ where: { login: LOGIN } });
  usuario = { id: u.id, nome: u.nome, login: u.login, email: u.email, papel: "ADMIN", precisaTrocarSenha: false };
  fornecedorId = (await prisma.fornecedor.create({ data: { razaoSocial: `${PREFIXO} Fornecedor` } })).id;
  acabamentoId = (await prisma.acabamentoAluminio.create({ data: { nome: `${PREFIXO} Acabamento` } })).id;
  categoriaId = (await prisma.categoriaFinanceira.create({ data: { nome: `${PREFIXO} Despesa`, tipo: "DESPESA", grupo: "CUSTOS_DIRETOS", grupoDre: "Custos diretos" } })).id;
  tipoVidroId = (await prisma.tipoVidro.create({ data: { nome: `${PREFIXO} Vidro tipo`, ordem: 9999 } })).id;
  tipoVidroInativoId = (await prisma.tipoVidro.create({ data: { nome: `${PREFIXO} Vidro tipo inativo`, ativo: false, ordem: 9999 } })).id;
  await prisma.espessuraVidro.create({ data: { mm: ESPESSURA_ATIVA, ordem: 9999 } });
  await prisma.espessuraVidro.create({ data: { mm: ESPESSURA_INATIVA, ativo: false, ordem: 9999 } });
  const clienteId = (await prisma.cliente.create({ data: { nome: `${PREFIXO} Cliente`, tipoPessoa: "PF" } })).id;
  const projeto = (titulo: string, status: "APROVADO" | "NOVO_LEAD") => prisma.projeto.create({ data: { codigo: `P-0000-${randomUUID().slice(0, 8)}`, titulo: `${PREFIXO} ${titulo}`, clienteId, status, responsavelId: usuario.id } });
  obraId = (await projeto("Obra", "APROVADO")).id;
  leadId = (await projeto("Lead", "NOVO_LEAD")).id;
  // Modelo de etapas de hoje (5) e o antigo (9): o pedido de vidro não depende de etapa nenhuma.
  const etapas = async (projetoId: string, tipos: string[]) => prisma.etapaProjeto.createMany({ data: tipos.map((tipo, ordem) => ({ projetoId, tipo: tipo as "OUTRA", nome: `${PREFIXO} ${tipo}`, ordem })) });
  obra5EtapasId = (await projeto("Obra 5 etapas", "APROVADO")).id;
  await etapas(obra5EtapasId, ["MEDICAO_EXATA", "PEDIDO_MATERIAL", "FABRICACAO", "INSTALACAO_ESQUADRIAS", "ACABAMENTO"]);
  obra9EtapasId = (await projeto("Obra 9 etapas", "APROVADO")).id;
  await etapas(obra9EtapasId, ["MEDICAO_EXATA", "PEDIDO_MATERIAL", "FABRICACAO", "INSTALACAO_ESQUADRIAS", "MEDICAO_VIDROS", "PEDIDO_VIDROS", "INSTALACAO_VIDROS", "ACABAMENTO", "ENTREGA"]);
});

afterAll(async () => {
  await limpar();
  // Devolve o contador de compras ao maior número que sobrou (as compras de teste foram apagadas).
  await comConexao(async (c) => {
    const max = (await c.query(`SELECT coalesce(max(numero), 0)::int AS m FROM "Compra"`)).rows[0].m as number;
    if (contadorAntes === null && max === 0) await c.query(`DELETE FROM "ContadorSequencia" WHERE chave = 'compra'`);
    else await c.query(`UPDATE "ContadorSequencia" SET valor = $1 WHERE chave = 'compra'`, [Math.max(max, contadorAntes ?? 0)]);
  });
  await prisma.$disconnect();
});

describe("criar, pedir e validar a compra", () => {
  it("nasce em rascunho (ou já pedida) com número sequencial; fazer o pedido só vale uma vez", async () => {
    const p = await produto("Roldana", { custoUnitarioCentavos: 1000 });
    const a = await criar([item({ produtoId: p.id, descricao: null, quantidadeMilesimos: 10_000, precoUnitarioCentavos: 1200 })], { fazerPedido: false });
    const b = await criar([item({ quantidadeMilesimos: 1_000 })], { fazerPedido: false });
    expect(a.status).toBe("RASCUNHO");
    expect(b.numero).toBe(a.numero + 1);
    await tx((t) => fazerPedido(t, a.id, ctx()));
    const depois = await compraDe(a.id);
    expect(depois.status).toBe("PEDIDO");
    expect(depois.dataPedido?.toISOString().slice(0, 10)).toBe("2026-11-20");
    await expect(tx((t) => fazerPedido(t, a.id, ctx()))).rejects.toThrow(/rascunho/);
    expect(await prisma.logAuditoria.count({ where: { entidade: "Compra", entidadeId: a.id } })).toBe(2);
  });

  it("recusa destino obra sem obra ou com obra não aprovada, estoque com obra, fornecedor inexistente e compra sem item", async () => {
    await expect(criar([item({ quantidadeMilesimos: 1_000 })], { destino: "OBRA" })).rejects.toThrow(/Escolha a obra/);
    await expect(criar([item({ quantidadeMilesimos: 1_000 })], { destino: "OBRA", projetoId: leadId })).rejects.toThrow(/aprovadas/);
    await expect(criar([item({ quantidadeMilesimos: 1_000 })], { destino: "ESTOQUE", projetoId: obraId })).rejects.toThrow(/Tire a obra|não tem obra/);
    await expect(criar([item({ quantidadeMilesimos: 1_000 })], { fornecedorId: "nao-existe" })).rejects.toThrow(/Fornecedor não encontrado/);
    await expect(criar([])).rejects.toThrow(/ao menos um item/);
  });

  it("recusa item sem produto nem descrição, quantidade ou preço inválidos e unidade incoerente com o produto", async () => {
    const un = await produto("Parafuso");
    await expect(criar([item({ descricao: null, quantidadeMilesimos: 1_000 })])).rejects.toThrow(/escolha um produto ou descreva/);
    await expect(criar([item({ quantidadeMilesimos: 0 })])).rejects.toThrow(/quantidade/);
    await expect(criar([item({ quantidadeMilesimos: 1_000, precoUnitarioCentavos: 0 })])).rejects.toThrow(/preço/);
    await expect(criar([item({ produtoId: un.id, descricao: null, quantidadeMilesimos: 1_000, unidadeCompra: "KG" })])).rejects.toThrow(/é comprado em un/);
    await expect(criar([item({ produtoId: "nao-existe", descricao: null, quantidadeMilesimos: 1_000 })])).rejects.toThrow(/produto não encontrado/);
  });
});

describe("receber: estoque, custo congelado e último custo", () => {
  it("destino ESTOQUE: entrada com o custo da entrega, produto passa ao último custo (histórico COMPRA), status recebida", async () => {
    const p = await produto("Ferragem", { custoUnitarioCentavos: 1000 });
    const c = await criar([item({ produtoId: p.id, descricao: null, quantidadeMilesimos: 10_000, precoUnitarioCentavos: 1200 })]);
    const r = await receber(c.id, [{ itemCompraId: (await compraDe(c.id)).itens[0].id, quantidadeCompraMilesimos: 10_000 }]);
    expect(r).toMatchObject({ status: "RECEBIDO", valorCentavos: 12_000 });

    expect(await saldo(p.id)).toBe(10);
    const mov = await prisma.movimentoEstoque.findFirstOrThrow({ where: { produtoId: p.id } });
    expect(mov).toMatchObject({ tipo: "ENTRADA_COMPRA", custoUnitarioCentavos: 1200 });
    expect(mov.itemRecebimentoId).not.toBeNull();
    expect((await produtoDe(p.id)).custoUnitarioCentavos).toBe(1200);
    const hist = await prisma.historicoPreco.findFirstOrThrow({ where: { produtoId: p.id } });
    expect(hist).toMatchObject({ origem: "COMPRA", compraId: c.id, custoAnteriorCentavos: 1000, custoNovoCentavos: 1200, fornecedorId });
    const ir = await prisma.itemRecebimento.findFirstOrThrow({ where: { itemCompra: { compraId: c.id } } });
    expect(ir).toMatchObject({ valorCentavos: 12_000, custoUnitarioCentavos: 1200 });
    expect((await compraDe(c.id)).itens[0].quantidadeRecebida.toString()).toBe("10");
  });

  it("recebimento parcial → recebida em parte; depois o resto → recebida; nunca passa do pedido", async () => {
    const p = await produto("Parcial");
    const c = await criar([item({ produtoId: p.id, descricao: null, quantidadeMilesimos: 10_000, precoUnitarioCentavos: 500 })]);
    const itemId = (await compraDe(c.id)).itens[0].id;
    expect((await receber(c.id, [{ itemCompraId: itemId, quantidadeCompraMilesimos: 4_000 }])).status).toBe("RECEBIDO_PARCIAL");
    await expect(receber(c.id, [{ itemCompraId: itemId, quantidadeCompraMilesimos: 6_001 }])).rejects.toThrow(/Passa do pedido: faltam receber 6/);
    expect((await receber(c.id, [{ itemCompraId: itemId, quantidadeCompraMilesimos: 6_000 }])).status).toBe("RECEBIDO");
    expect(await saldo(p.id)).toBe(10);
    await expect(receber(c.id, [{ itemCompraId: itemId, quantidadeCompraMilesimos: 1_000 }])).rejects.toThrow(/já foi recebida/);
  });

  it("dois recebimentos simultâneos do mesmo item nunca passam do pedido (a compra é travada)", async () => {
    const p = await produto("Concorrente");
    const c = await criar([item({ produtoId: p.id, descricao: null, quantidadeMilesimos: 5_000, precoUnitarioCentavos: 100 })]);
    const itemId = (await compraDe(c.id)).itens[0].id;
    const r = await Promise.allSettled([receber(c.id, [{ itemCompraId: itemId, quantidadeCompraMilesimos: 4_000 }]), receber(c.id, [{ itemCompraId: itemId, quantidadeCompraMilesimos: 4_000 }])]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await saldo(p.id)).toBe(4);
  });

  it("destino OBRA não passa pelo estoque: sem movimento, mas o valor fica congelado para o custo da obra", async () => {
    const p = await produto("Direto na obra", { custoUnitarioCentavos: 700 });
    const c = await criar([item({ produtoId: p.id, descricao: null, quantidadeMilesimos: 3_000, precoUnitarioCentavos: 900 })], { destino: "OBRA", projetoId: obraId });
    await receber(c.id, [{ itemCompraId: (await compraDe(c.id)).itens[0].id, quantidadeCompraMilesimos: 3_000 }]);
    expect(await prisma.movimentoEstoque.count({ where: { produtoId: p.id } })).toBe(0);
    expect(await saldo(p.id)).toBe(0);
    const ir = await prisma.itemRecebimento.findFirstOrThrow({ where: { itemCompra: { compraId: c.id } } });
    expect(ir.valorCentavos).toBe(2_700);
  });

  it("item sem preço entra 'sem custo' (null, nunca o custo antigo nem zero) e não mexe no custo do produto", async () => {
    const p = await produto("Sem preço", { custoUnitarioCentavos: 800 });
    const c = await criar([item({ produtoId: p.id, descricao: null, quantidadeMilesimos: 2_000, precoUnitarioCentavos: null })]);
    const r = await receber(c.id, [{ itemCompraId: (await compraDe(c.id)).itens[0].id, quantidadeCompraMilesimos: 2_000 }]);
    expect(r.valorCentavos).toBe(0);
    const mov = await prisma.movimentoEstoque.findFirstOrThrow({ where: { produtoId: p.id } });
    expect(mov.custoUnitarioCentavos).toBeNull();
    expect((await produtoDe(p.id)).custoUnitarioCentavos).toBe(800);
    const ir = await prisma.itemRecebimento.findFirstOrThrow({ where: { itemCompra: { compraId: c.id } } });
    expect(ir).toMatchObject({ valorCentavos: null, custoUnitarioCentavos: null });
  });

  it("o valor digitado vale no lugar de quantidade × preço (pesou diferente) em item comum e sem produto, que não vai ao estoque; a linha de vidro por peça NÃO aceita valor digitado", async () => {
    // Item avulso comum (2 un a R$ 100,00): o valor digitado da entrega (R$ 195,00) vale no lugar de 2 × R$ 100,00.
    const c = await criar([item({ descricao: `${PREFIXO} Item avulso`, quantidadeMilesimos: 2_000, precoUnitarioCentavos: 10_000 })], { destino: "OBRA", projetoId: obraId });
    await receber(c.id, [{ itemCompraId: (await compraDe(c.id)).itens[0].id, quantidadeCompraMilesimos: 2_000, valorTotalCentavos: 19_500 }]);
    const ir = await prisma.itemRecebimento.findFirstOrThrow({ where: { itemCompra: { compraId: c.id } } });
    expect(ir.valorCentavos).toBe(19_500);
    // Vidro por peça: o valor é o da regra do vidro; o digitado é recusado.
    const v = await criar([vidro({ pecas: 2, m2CobradoPecaMilesimos: 1_000, quantidadeMilesimos: 2_000, precoUnitarioCentavos: 10_000 })], { tipo: "VIDRO", destino: "OBRA", projetoId: obraId });
    await expect(receber(v.id, [{ itemCompraId: (await compraDe(v.id)).itens[0].id, quantidadeCompraMilesimos: 2_000, valorTotalCentavos: 19_500 }])).rejects.toThrow(/não aceita valor digitado/);
  });

});

describe("vidro: tipo e espessura vêm do catálogo (ativos)", () => {
  const criarVidro = (extra: Partial<ItemDeCompraEntrada>) => criar([vidro(extra)], { tipo: "VIDRO", destino: "OBRA", projetoId: obraId, fazerPedido: false });

  it("aceita tipo e espessura ativos do catálogo, inclusive 3 mm quando cadastrada (a espessura vem do cadastro, não de uma lista fixa)", async () => {
    const c = await criarVidro({ tipoVidroId, espessuraMm: ESPESSURA_ATIVA });
    expect((await compraDe(c.id)).itens[0]).toMatchObject({ tipoVidroId, espessuraMm: ESPESSURA_ATIVA });
  });

  it("recusa espessura que não está no catálogo e espessura inativa, sem criar a compra", async () => {
    const antes = await prisma.compra.count({ where: { fornecedorId } });
    await expect(criarVidro({ espessuraMm: 95 })).rejects.toThrow(/espessura de 95 mm não está no catálogo/);
    await expect(criarVidro({ espessuraMm: ESPESSURA_INATIVA })).rejects.toThrow(/não está no catálogo/);
    expect(await prisma.compra.count({ where: { fornecedorId } })).toBe(antes);
  });

  it("recusa tipo de vidro inativo ou inexistente", async () => {
    await expect(criarVidro({ tipoVidroId: tipoVidroInativoId })).rejects.toThrow(/tipo de vidro não está no catálogo/);
    await expect(criarVidro({ tipoVidroId: "nao-existe" })).rejects.toThrow(/tipo de vidro não está no catálogo/);
  });

  it("edição: valor que já estava na linha continua aceito depois de inativado no catálogo; valor trocado por inativo é recusado", async () => {
    const c = await criarVidro({ tipoVidroId, espessuraMm: ESPESSURA_ATIVA });
    const linha = (await compraDe(c.id)).itens[0];
    await prisma.espessuraVidro.update({ where: { mm: ESPESSURA_ATIVA }, data: { ativo: false } });
    try {
      const mesma = vidro({ id: linha.id, tipoVidroId, espessuraMm: ESPESSURA_ATIVA, larguraMm: 1100 });
      await tx((t) => atualizarCompra(t, c.id, cabecalho([mesma], { tipo: "VIDRO", destino: "OBRA", projetoId: obraId }), ctx()));
      expect((await compraDe(c.id)).itens[0].larguraMm).toBe(1100);
      const trocada = vidro({ id: linha.id, tipoVidroId, espessuraMm: ESPESSURA_INATIVA });
      await expect(tx((t) => atualizarCompra(t, c.id, cabecalho([trocada], { tipo: "VIDRO", destino: "OBRA", projetoId: obraId }), ctx()))).rejects.toThrow(/não está no catálogo/);
    } finally {
      await prisma.espessuraVidro.update({ where: { mm: ESPESSURA_ATIVA }, data: { ativo: true } });
    }
  });
});

describe("vidro por peça: total com película, recebimento por peças e custo na obra", () => {
  const criarEmObra = (itens: ItemDeCompraEntrada[], projetoId = obraId, extra: Partial<EntradaDeCompra> & { fazerPedido?: boolean } = {}) => criar(itens, { tipo: "VIDRO", destino: "OBRA", projetoId, ...extra });
  const linhaDe = async (compraId: string) => (await compraDe(compraId)).itens[0];
  const entregas = (itemCompraId: string) => prisma.itemRecebimento.findMany({ where: { itemCompraId, deletadoEm: null }, orderBy: { criadoEm: "asc" } });

  it("grava peças, m² cobrado e película; a quantidade (m²) é peças × m² cobrado e o total da linha soma a película", async () => {
    const c = await criarEmObra([vidro({ pecas: 2, m2CobradoPecaMilesimos: 1_520, quantidadeMilesimos: 3_040, precoUnitarioCentavos: 10_000, peliculaCentavos: 5_000, larguraMm: 1_515, alturaMm: 1_003 })]);
    const linha = await linhaDe(c.id);
    expect(linha).toMatchObject({ pecas: 2, peliculaCentavos: 5_000, unidadeCompra: "M2", precoUnitarioCentavos: 10_000, larguraMm: 1_515, alturaMm: 1_003 });
    expect(linha.m2CobradoPeca?.toString()).toBe("1.52");
    expect(linha.quantidade.toString()).toBe("3.04");
    // Total do pedido (lista e detalhe): 3,040 m² × R$ 100,00 + película R$ 50,00 = R$ 354,00.
    expect(totalDoPedido([{ quantidadeMilesimos: 3_040, precoUnitarioCentavos: 10_000, peliculaCentavos: 5_000 }]).totalCentavos).toBe(35_400);
  });

  it("recebimento de tudo: o valor congelado é o total da linha com a película, e entra no custo da obra uma única vez", async () => {
    const c = await criarEmObra([vidro({ pecas: 2, m2CobradoPecaMilesimos: 1_520, quantidadeMilesimos: 3_040, precoUnitarioCentavos: 10_000, peliculaCentavos: 5_000 })]);
    const linha = await linhaDe(c.id);
    const r = await receber(c.id, [{ itemCompraId: linha.id, quantidadeCompraMilesimos: 3_040 }]);
    expect(r).toMatchObject({ status: "RECEBIDO", valorCentavos: 35_400 });
    const e = await entregas(linha.id);
    expect(e).toHaveLength(1);
    expect(e[0].valorCentavos).toBe(35_400);
    // O vidro avulso não vai ao estoque nem mexe em histórico de preço (decisão 114).
    expect(await prisma.historicoPreco.count({ where: { compraId: c.id } })).toBe(0);
    expect(await prisma.movimentoEstoque.count({ where: { itemRecebimento: { itemCompra: { compraId: c.id } } } })).toBe(0);
  });

  it("peça a peça: três entregas de uma peça fecham o total ao centavo (3.336 + 3.336 + 3.337 = 10.009)", async () => {
    const c = await criarEmObra([vidro({ pecas: 3, m2CobradoPecaMilesimos: 1_001, quantidadeMilesimos: 3_003, precoUnitarioCentavos: 3_333 })]);
    const linha = await linhaDe(c.id);
    const uma = { itemCompraId: linha.id, quantidadeCompraMilesimos: 1_001 };
    expect((await receber(c.id, [uma])).status).toBe("RECEBIDO_PARCIAL");
    expect((await receber(c.id, [uma])).status).toBe("RECEBIDO_PARCIAL");
    expect((await receber(c.id, [uma])).status).toBe("RECEBIDO");
    const valores = (await entregas(linha.id)).map((x) => x.valorCentavos);
    expect(valores).toEqual([3_336, 3_336, 3_337]);
    expect(valores.reduce<number>((s, v) => s + (v ?? 0), 0)).toBe(10_009);
  });

  it("recebimento parcial com película: a soma das entregas é o total da linha, sem contar a película duas vezes", async () => {
    const c = await criarEmObra([vidro({ pecas: 2, m2CobradoPecaMilesimos: 1_000, quantidadeMilesimos: 2_000, precoUnitarioCentavos: 10_000, peliculaCentavos: 1_001 })]);
    const linha = await linhaDe(c.id);
    await receber(c.id, [{ itemCompraId: linha.id, quantidadeCompraMilesimos: 1_000 }]);
    await receber(c.id, [{ itemCompraId: linha.id, quantidadeCompraMilesimos: 1_000 }]);
    const valores = (await entregas(linha.id)).map((x) => x.valorCentavos ?? 0);
    expect(valores.reduce((s, v) => s + v, 0)).toBe(21_001); // 2 m² × R$ 100,00 + R$ 10,01
    expect(valores).toEqual([10_501, 10_500]); // metade (arredondada para cima) e o resto
  });

  it("depois de estornar uma entrega, a última continua fechando o total da linha", async () => {
    const c = await criarEmObra([vidro({ pecas: 3, m2CobradoPecaMilesimos: 1_001, quantidadeMilesimos: 3_003, precoUnitarioCentavos: 3_333 })]);
    const linha = await linhaDe(c.id);
    const uma = { itemCompraId: linha.id, quantidadeCompraMilesimos: 1_001 };
    await receber(c.id, [uma]);
    const segunda = await receber(c.id, [uma]);
    await tx((t) => estornarRecebimento(t, segunda.recebimentoId, "Peça veio errada", ctx()));
    await receber(c.id, [{ itemCompraId: linha.id, quantidadeCompraMilesimos: 2_002 }]);
    const valores = (await entregas(linha.id)).map((x) => x.valorCentavos ?? 0);
    expect(valores.reduce((s, v) => s + v, 0)).toBe(10_009);
  });

  it("recusa quantidade que não é número inteiro de peças e passar das peças do pedido", async () => {
    const c = await criarEmObra([vidro({ pecas: 2, m2CobradoPecaMilesimos: 1_520, quantidadeMilesimos: 3_040, precoUnitarioCentavos: 10_000 })]);
    const linha = await linhaDe(c.id);
    await expect(receber(c.id, [{ itemCompraId: linha.id, quantidadeCompraMilesimos: 2_000 }])).rejects.toThrow(/peças inteiras/);
    await expect(receber(c.id, [{ itemCompraId: linha.id, quantidadeCompraMilesimos: 4_560 }])).rejects.toThrow(/Passa do pedido/);
    expect(await prisma.itemRecebimento.count({ where: { itemCompraId: linha.id } })).toBe(0);
  });

  it("sem preço do m² a linha entra 'sem custo' (null, nunca zero)", async () => {
    const c = await criarEmObra([vidro({ pecas: 1, m2CobradoPecaMilesimos: 1_000, quantidadeMilesimos: 1_000, precoUnitarioCentavos: null, peliculaCentavos: 500 })]);
    const linha = await linhaDe(c.id);
    await receber(c.id, [{ itemCompraId: linha.id, quantidadeCompraMilesimos: 1_000 }]);
    expect((await entregas(linha.id))[0].valorCentavos).toBeNull();
  });

  it("peças diferentes de um mesmo vão (a fixa e a de correr) são linhas diferentes da mesma compra", async () => {
    const c = await criarEmObra([vidro({ descricao: `${PREFIXO} Fixa`, larguraMm: 1_200, alturaMm: 2_100 }), vidro({ descricao: `${PREFIXO} De correr`, larguraMm: 1_150, alturaMm: 2_100, pecas: 2, m2CobradoPecaMilesimos: 2_500, quantidadeMilesimos: 5_000 })]);
    const itens = (await compraDe(c.id)).itens;
    expect(itens.map((i) => [i.larguraMm, i.alturaMm, i.pecas])).toEqual([[1_200, 2_100, 1], [1_150, 2_100, 2]]);
  });

  it("vidro e kit de fornecedores diferentes na mesma obra são compras separadas, e cada uma entra no custo dela", async () => {
    const outro = (await prisma.fornecedor.create({ data: { razaoSocial: `${PREFIXO} Fornecedor do kit` } })).id;
    const v = await criarEmObra([vidro({ precoUnitarioCentavos: 10_000 })]);
    const kit = await criar([item({ descricao: `${PREFIXO} Kit de ferragens`, quantidadeMilesimos: 1_000, precoUnitarioCentavos: 8_000 })], { fornecedorId: outro, tipo: "MATERIAL", destino: "OBRA", projetoId: obraId });
    expect(v.id).not.toBe(kit.id);
    const daObra = await prisma.compra.findMany({ where: { id: { in: [v.id, kit.id] } }, select: { fornecedorId: true, tipo: true, projetoId: true } });
    expect(daObra.map((x) => x.projetoId)).toEqual([obraId, obraId]);
    expect(new Set(daObra.map((x) => x.fornecedorId)).size).toBe(2);
  });

  it("funciona igual em obra de 5 etapas e em obra de 9 etapas (o pedido não depende de etapa)", async () => {
    for (const projetoId of [obra5EtapasId, obra9EtapasId]) {
      const c = await criarEmObra([vidro({ precoUnitarioCentavos: 10_000 })], projetoId);
      const linha = await linhaDe(c.id);
      const r = await receber(c.id, [{ itemCompraId: linha.id, quantidadeCompraMilesimos: 1_000 }]);
      expect(r).toMatchObject({ status: "RECEBIDO", valorCentavos: 10_000 });
    }
  });

  it("vidro sob medida exige destino obra, linha por peça com medidas reais, tipo e espessura, e não aceita peça em compra de material", async () => {
    await expect(criar([vidro()], { tipo: "VIDRO", destino: "ESTOQUE" })).rejects.toThrow(/custo direto de uma obra/);
    await expect(criarEmObra([vidro({ larguraMm: null })])).rejects.toThrow(/largura real/);
    await expect(criarEmObra([vidro({ alturaMm: null })])).rejects.toThrow(/altura real/);
    await expect(criarEmObra([vidro({ tipoVidroId: null })])).rejects.toThrow(/tipo de vidro/);
    await expect(criarEmObra([vidro({ espessuraMm: null })])).rejects.toThrow(/espessura/i);
    await expect(criarEmObra([vidro({ pecas: 0, quantidadeMilesimos: 0 })])).rejects.toThrow();
    await expect(criarEmObra([vidro({ quantidadeMilesimos: 999 })])).rejects.toThrow(/peças × m² cobrado/);
    await expect(criarEmObra([item({ descricao: `${PREFIXO} sem peças`, quantidadeMilesimos: 1_000 })])).rejects.toThrow(/cada linha informa as peças/);
    await expect(criar([vidro()], { tipo: "MATERIAL", destino: "OBRA", projetoId: obraId })).rejects.toThrow(/só do vidro sob medida/);
  });

  it("depois do pedido feito, peças, medidas, tipo e espessura travam; m² cobrado, preço e película seguem editáveis até chegar peça; depois travam também", async () => {
    const c = await criarEmObra([vidro({ pecas: 2, m2CobradoPecaMilesimos: 1_000, quantidadeMilesimos: 2_000, precoUnitarioCentavos: 10_000 })]);
    const linha = await linhaDe(c.id);
    const cab = (it: ItemDeCompraEntrada) => cabecalho([it], { tipo: "VIDRO", destino: "OBRA", projetoId: obraId });
    const editar = (it: ItemDeCompraEntrada) => tx((t) => atualizarCompra(t, c.id, cab(it), ctx()));
    const base = (extra: Partial<ItemDeCompraEntrada>) => vidro({ id: linha.id, larguraMm: linha.larguraMm, pecas: 2, m2CobradoPecaMilesimos: 1_000, quantidadeMilesimos: 2_000, precoUnitarioCentavos: 10_000, ...extra });
    await expect(editar(base({ larguraMm: 1_100 }))).rejects.toThrow(/abra uma reposição/);
    await expect(editar(base({ pecas: 3, quantidadeMilesimos: 3_000 }))).rejects.toThrow(/abra uma reposição/);
    // Enquanto nada chegou: preço, m² cobrado e película mudam.
    await editar(base({ precoUnitarioCentavos: 12_000, m2CobradoPecaMilesimos: 1_100, quantidadeMilesimos: 2_200, peliculaCentavos: 700 }));
    expect(await linhaDe(c.id)).toMatchObject({ precoUnitarioCentavos: 12_000, peliculaCentavos: 700 });
    // Depois de chegar uma peça: o valor trava.
    await receber(c.id, [{ itemCompraId: linha.id, quantidadeCompraMilesimos: 1_100 }]);
    await expect(editar(base({ precoUnitarioCentavos: 9_000, m2CobradoPecaMilesimos: 1_100, quantidadeMilesimos: 2_200, peliculaCentavos: 700 }))).rejects.toThrow(/já chegou peça/);
  });

  it("rascunho: tudo muda, inclusive medida e peças", async () => {
    const c = await criarEmObra([vidro({ pecas: 1 })], obraId, { fazerPedido: false });
    const linha = await linhaDe(c.id);
    await tx((t) => atualizarCompra(t, c.id, cabecalho([vidro({ id: linha.id, pecas: 4, quantidadeMilesimos: 4_000, larguraMm: 900, alturaMm: 1_900 })], { tipo: "VIDRO", destino: "OBRA", projetoId: obraId }), ctx()));
    expect(await linhaDe(c.id)).toMatchObject({ pecas: 4, larguraMm: 900, alturaMm: 1_900 });
  });
});

describe("alumínio por kg: conversão para barras e preço do kg", () => {
  it("compra em kg exige informar as barras que entraram; 30 kg a R$ 52,00 viram 10 barras de R$ 156,00; marcado, atualiza o preço do kg (COMPRA)", async () => {
    const p = await perfilKg("Perfil A");
    const c = await criar([item({ produtoId: p.id, descricao: null, unidadeCompra: "KG", quantidadeMilesimos: 30_000, precoUnitarioCentavos: 5_200 })]);
    const itemId = (await compraDe(c.id)).itens[0].id;
    await expect(receber(c.id, [{ itemCompraId: itemId, quantidadeCompraMilesimos: 30_000 }])).rejects.toThrow(/informe quantas barras entraram/);
    expect(await saldo(p.id)).toBe(0);

    await receber(c.id, [{ itemCompraId: itemId, quantidadeCompraMilesimos: 30_000, quantidadeEstoqueMilesimos: 10_000, atualizarPrecoKg: true }]);
    expect(await saldo(p.id)).toBe(10);
    const ir = await prisma.itemRecebimento.findFirstOrThrow({ where: { itemCompra: { compraId: c.id } } });
    expect(ir).toMatchObject({ valorCentavos: 156_000, custoUnitarioCentavos: 15_600 });
    expect(ir.quantidadeCompra.toString()).toBe("30");
    expect(ir.quantidadeEstoque.toString()).toBe("10");
    // O preço do kg do acabamento passou a ser o da compra (histórico COMPRA) e o perfil acompanha: 5200 × 0,5 × 6 = 15.600.
    const preco = await prisma.precoKgAluminio.findFirstOrThrow({ where: { acabamentoId, linhaId: null } });
    expect(preco.custoKgCentavos).toBe(5_200);
    const h = await prisma.historicoPrecoKg.findFirstOrThrow({ where: { precoKgId: preco.id, origem: "COMPRA" } });
    expect(h.compraId).toBe(c.id);
    expect((await produtoDe(p.id)).custoUnitarioCentavos).toBe(15_600);
  });

  it("sem marcar o preço do kg, o último custo do perfil vira o custo por barra da entrega", async () => {
    const p = await perfilKg("Perfil B");
    const c = await criar([item({ produtoId: p.id, descricao: null, unidadeCompra: "KG", quantidadeMilesimos: 6_000, precoUnitarioCentavos: 4_800 })]);
    await receber(c.id, [{ itemCompraId: (await compraDe(c.id)).itens[0].id, quantidadeCompraMilesimos: 6_000, quantidadeEstoqueMilesimos: 2_000 }]);
    expect((await produtoDe(p.id)).custoUnitarioCentavos).toBe(14_400); // 28.800 ÷ 2 barras
    expect(await saldo(p.id)).toBe(2);
  });
});

describe("conta a pagar nascida da compra (e o custo da obra lendo só a compra)", () => {
  it("gera a conta com o valor do que foi recebido, ligada à compra e à obra; parcelada vira várias, todas com o compraId", async () => {
    const p = await produto("Com conta");
    const c = await criar([item({ produtoId: p.id, descricao: null, quantidadeMilesimos: 10_000, precoUnitarioCentavos: 1_000 }), item({ quantidadeMilesimos: 1_000, precoUnitarioCentavos: null })], { destino: "OBRA", projetoId: obraId });
    const itens = (await compraDe(c.id)).itens;
    const r = await receber(c.id, itens.map((i) => ({ itemCompraId: i.id, quantidadeCompraMilesimos: Number(i.quantidade) * 1000 })), { contaPagar: { categoriaId, vencimento: "2026-12-10", parcelas: 3, forma: "BOLETO" } });
    expect(r.valorCentavos).toBe(10_000);
    const contas = await prisma.contaPagar.findMany({ where: { compraId: c.id }, orderBy: { vencimento: "asc" } });
    expect(contas).toHaveLength(3);
    expect(contas.reduce((s, x) => s + x.valorCentavos, 0)).toBe(10_000); // a última parcela absorve a diferença
    expect(contas.every((x) => x.projetoId === obraId && x.fornecedorId === fornecedorId && x.categoriaId === categoriaId)).toBe(true);
    expect(contas[0].descricao).toContain("C-");
  });

  it("sem nenhum item com preço não há o que lançar: recusa e desfaz o recebimento inteiro", async () => {
    const p = await produto("Sem valor");
    const c = await criar([item({ produtoId: p.id, descricao: null, quantidadeMilesimos: 1_000, precoUnitarioCentavos: null })]);
    const itemId = (await compraDe(c.id)).itens[0].id;
    await expect(receber(c.id, [{ itemCompraId: itemId, quantidadeCompraMilesimos: 1_000 }], { contaPagar: { categoriaId, vencimento: "2026-12-10", parcelas: 1, forma: null } })).rejects.toThrow(/Nenhum item recebido tem preço/);
    expect(await saldo(p.id)).toBe(0);
    expect((await compraDe(c.id)).status).toBe("PEDIDO");
    expect(await prisma.recebimentoCompra.count({ where: { compraId: c.id } })).toBe(0);
  });
});

describe("estornar recebimento, cancelar e editar", () => {
  it("estorno devolve o estoque, a quantidade recebida e o status; recusa se há conta a pagar ativa", async () => {
    const p = await produto("Estorno");
    const c = await criar([item({ produtoId: p.id, descricao: null, quantidadeMilesimos: 5_000, precoUnitarioCentavos: 1_000 })]);
    const itemId = (await compraDe(c.id)).itens[0].id;
    const r = await receber(c.id, [{ itemCompraId: itemId, quantidadeCompraMilesimos: 5_000 }], { contaPagar: { categoriaId, vencimento: "2026-12-10", parcelas: 1, forma: null } });
    expect(await saldo(p.id)).toBe(5);
    await expect(tx((t) => estornarRecebimento(t, r.recebimentoId, "Veio errado", ctx()))).rejects.toThrow(/conta a pagar ativa/);

    await prisma.contaPagar.updateMany({ where: { compraId: c.id }, data: { status: "CANCELADA" } });
    await expect(tx((t) => estornarRecebimento(t, r.recebimentoId, " ", ctx()))).rejects.toThrow(/motivo/);
    expect((await tx((t) => estornarRecebimento(t, r.recebimentoId, "Veio errado", ctx()))).status).toBe("PEDIDO");
    expect(await saldo(p.id)).toBe(0);
    expect((await compraDe(c.id)).itens[0].quantidadeRecebida.toString()).toBe("0");
    expect((await prisma.recebimentoCompra.findUniqueOrThrow({ where: { id: r.recebimentoId } })).deletadoEm).not.toBeNull();
    await expect(tx((t) => estornarRecebimento(t, r.recebimentoId, "de novo", ctx()))).rejects.toThrow(/Recebimento não encontrado/);
    // Dá para receber de novo depois do estorno.
    expect((await receber(c.id, [{ itemCompraId: itemId, quantidadeCompraMilesimos: 5_000 }])).status).toBe("RECEBIDO");
  });

  it("cancelar só sem recebimento, com motivo; cancelada não recebe", async () => {
    const p = await produto("Cancelar");
    const a = await criar([item({ produtoId: p.id, descricao: null, quantidadeMilesimos: 1_000 })]);
    await expect(tx((t) => cancelarCompra(t, a.id, " ", ctx()))).rejects.toThrow(/motivo/);
    await tx((t) => cancelarCompra(t, a.id, "Desisti", ctx()));
    expect((await compraDe(a.id)).status).toBe("CANCELADO");
    await expect(receber(a.id, [{ itemCompraId: (await compraDe(a.id)).itens[0].id, quantidadeCompraMilesimos: 1_000 }])).rejects.toThrow(/cancelada/);
    await expect(tx((t) => cancelarCompra(t, a.id, "de novo", ctx()))).rejects.toThrow(/já está cancelada/);

    const b = await criar([item({ produtoId: p.id, descricao: null, quantidadeMilesimos: 2_000 })]);
    await receber(b.id, [{ itemCompraId: (await compraDe(b.id)).itens[0].id, quantidadeCompraMilesimos: 1_000 }]);
    await expect(tx((t) => cancelarCompra(t, b.id, "tarde", ctx()))).rejects.toThrow(/Já houve recebimento/);
  });

  it("editar: sem recebimento tudo muda (itens novos, alterados e removidos); com recebimento trava o que já chegou", async () => {
    const p = await produto("Editar");
    const c = await criar([item({ produtoId: p.id, descricao: null, quantidadeMilesimos: 4_000, precoUnitarioCentavos: 100 }), item({ quantidadeMilesimos: 1_000, descricao: `${PREFIXO} a remover` })], { fazerPedido: false });
    const [i1, i2] = (await compraDe(c.id)).itens;
    await tx((t) => atualizarCompra(t, c.id, cabecalho([{ ...item({ produtoId: p.id, descricao: null, quantidadeMilesimos: 6_000, precoUnitarioCentavos: 150 }), id: i1.id }, item({ quantidadeMilesimos: 2_000, descricao: `${PREFIXO} novo` })], { previsaoEntrega: "2026-12-01", observacao: "Urgente" }), ctx()));
    const editada = await compraDe(c.id);
    expect(editada.itens).toHaveLength(2);
    expect(editada.itens.map((i) => [i.ordem, i.quantidade.toString()])).toEqual([[1, "6"], [2, "2"]]);
    expect(editada.itens[0].id).toBe(i1.id);
    expect(editada.itens.some((i) => i.id === i2.id)).toBe(false); // removido
    expect(editada.previsaoEntrega?.toISOString().slice(0, 10)).toBe("2026-12-01");

    await tx((t) => fazerPedido(t, c.id, ctx()));
    await receber(c.id, [{ itemCompraId: i1.id, quantidadeCompraMilesimos: 3_000 }]);
    const base = (q: number, extra: Partial<EntradaDeCompra> = {}) => cabecalho([{ ...item({ produtoId: p.id, descricao: null, quantidadeMilesimos: q, precoUnitarioCentavos: 150 }), id: i1.id }], extra);
    await expect(tx((t) => atualizarCompra(t, c.id, base(2_000), ctx()))).rejects.toThrow(/abaixo do que já chegou/); // item 1 recebido: 3
    await expect(tx((t) => atualizarCompra(t, c.id, cabecalho([item({ quantidadeMilesimos: 1_000 })]), ctx()))).rejects.toThrow(/já foi recebido e não pode ser removido/);
    await expect(tx((t) => atualizarCompra(t, c.id, base(6_000, { destino: "OBRA", projetoId: obraId }), ctx()))).rejects.toThrow(/Já houve recebimento/);
    // Aumentar o pedido (chegou mais) é permitido e continua parcial.
    await tx((t) => atualizarCompra(t, c.id, base(8_000, { observacao: "Chegou mais" }), ctx()));
    expect((await compraDe(c.id)).status).toBe("RECEBIDO_PARCIAL");
    expect((await compraDe(c.id)).itens[0].quantidade.toString()).toBe("8");
  });
});
