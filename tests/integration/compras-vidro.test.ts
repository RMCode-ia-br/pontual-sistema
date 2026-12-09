import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Prisma } from "@/generated/prisma/client";
import type { UsuarioSessao } from "@/lib/auth/sessao";
import { criarClientePrisma } from "@/lib/db/criar-cliente";
import { abrirReposicaoDeVidro, atualizarCompra, cancelarCompra, cancelarPecasPendentes, criarCompra, estornarRecebimento, fazerPedido, receberCompra, type EntradaDeCancelamentoDePecas, type EntradaDeCompra, type EntradaDeReposicao, type ItemDeCompraEntrada } from "@/modules/compras/servico";
import { totalDaLinhaDeVidroCentavos, peliculaAposRetirarPecasCentavos, type ConferenciaDePecas } from "@/lib/dominio/vidro-compra";
import { lerFiltroDeCompras, listarCompras, obterCompra } from "@/modules/compras/queries";
import { carregarCustoDaObra } from "@/modules/obras/queries-custo";
import { carregarMateriaisDaObra } from "@/modules/obras/queries-materiais";

import { comConexao, criarUsuarioDeTeste } from "./banco-teste";

/**
 * Compras de vidro (Bloco 3): trava de duplicidade por obra + fornecedor + peça (no servidor, com lock) e reposição de peça com
 * motivo. Só toca registros "Int Vid"/"INT-VID-"; o contador de compras volta ao que era; a espessura 92 mm é do próprio teste.
 */
const PREFIXO = "Int Vid";
const LOGIN = "int-compras-vidro";
const ESPESSURA = 92;
const prisma = criarClientePrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL);
const AGORA = new Date("2026-11-20T15:00:00Z");
const DIA = "2026-11-19";

let usuario: UsuarioSessao;
let fornecedorAId: string;
let fornecedorBId: string;
let obraId: string;
let outraObraId: string;
let tipoVidroId: string;
let medidaId: string;
let categoriaId: string;
let itemPropostaId: string;
let contadorAntes: number | null = null;

const tx = <T>(fn: (t: Prisma.TransactionClient) => Promise<T>) => prisma.$transaction(fn, { timeout: 30_000 });
const ctx = () => ({ usuario, ip: null, agora: AGORA });

/** Linha de vidro por peça: 1 peça de 1.200 × 2.100 mm, 2,520 m² cobrados, R$ 100,00 o m². */
const linha = (extra: Partial<ItemDeCompraEntrada> = {}): ItemDeCompraEntrada => {
  const pecas = extra.pecas ?? 1;
  const m2 = extra.m2CobradoPecaMilesimos ?? 2_520;
  return { produtoId: null, descricao: `${PREFIXO} Vidro`, unidadeCompra: "M2", pecas, m2CobradoPecaMilesimos: m2, quantidadeMilesimos: pecas * m2, precoUnitarioCentavos: 10_000, larguraMm: 1_200, alturaMm: 2_100, tipoVidroId, espessuraMm: ESPESSURA, ...extra };
};
const cabecalho = (itens: ItemDeCompraEntrada[], extra: Partial<EntradaDeCompra> = {}): EntradaDeCompra => ({ fornecedorId: fornecedorAId, tipo: "VIDRO", destino: "OBRA", projetoId: obraId, previsaoEntrega: null, condicoes: null, observacao: null, itens, ...extra });
const criar = (itens: ItemDeCompraEntrada[], extra: Partial<EntradaDeCompra> & { fazerPedido?: boolean } = {}) => tx((t) => criarCompra(t, { ...cabecalho(itens, extra), fazerPedido: extra.fazerPedido ?? false }, ctx()));
const receber = (compraId: string, itemCompraId: string, quantidadeCompraMilesimos: number) => tx((t) => receberCompra(t, { compraId, data: DIA, itens: [{ itemCompraId, quantidadeCompraMilesimos }] }, ctx()));
/** Linha de material comum (quantidade em un, sem peças). */
const item0 = (): ItemDeCompraEntrada => ({ produtoId: null, descricao: `${PREFIXO} Kit`, unidadeCompra: "UN", quantidadeMilesimos: 1_000, precoUnitarioCentavos: 8_000 });
const compraDe = (id: string) => prisma.compra.findUniqueOrThrow({ where: { id }, include: { itens: { where: { deletadoEm: null }, orderBy: { ordem: "asc" } } } });
const primeiraLinha = async (compraId: string) => (await compraDe(compraId)).itens[0];
const repor = (itemCompraId: string, extra: Partial<EntradaDeReposicao> = {}) => tx((t) => abrirReposicaoDeVidro(t, { itemCompraId, fornecedorId: fornecedorAId, motivo: "PECA_QUEBRADA", observacao: null, pecas: 1, ...extra }, ctx()));
/** Cria o pedido (PEDIDO) da peça e devolve a compra e a linha. */
async function pedido(extra: Partial<ItemDeCompraEntrada> = {}, cab: Partial<EntradaDeCompra> = {}) {
  const c = await criar([linha(extra)], { ...cab, fazerPedido: true });
  return { compra: c, item: await primeiraLinha(c.id) };
}

async function limpar() {
  await comConexao(async (c) => {
    const compras = `SELECT id FROM "Compra" WHERE "fornecedorId" IN (SELECT id FROM "Fornecedor" WHERE "razaoSocial" LIKE '${PREFIXO}%')`;
    await c.query(`DELETE FROM "LogAuditoria" WHERE "usuarioId" IN (SELECT id FROM "Usuario" WHERE login = $1)`, [LOGIN]);
    await c.query(`DELETE FROM "ContaPagar" WHERE "compraId" IN (${compras})`);
    await c.query(`DELETE FROM "HistoricoPreco" WHERE "compraId" IN (${compras})`);
    await c.query(`DELETE FROM "ItemRecebimento" WHERE "itemCompraId" IN (SELECT id FROM "ItemCompra" WHERE "compraId" IN (${compras}))`);
    await c.query(`DELETE FROM "RecebimentoCompra" WHERE "compraId" IN (${compras})`);
    // A reposição aponta para a peça original (FK RESTRICT): desfaz os vínculos antes de apagar as linhas.
    await c.query(`UPDATE "ItemCompra" SET "reposicaoDeId" = NULL, "motivoReposicao" = NULL WHERE "compraId" IN (${compras})`);
    await c.query(`DELETE FROM "ItemCompra" WHERE "compraId" IN (${compras})`);
    await c.query(`DELETE FROM "Compra" WHERE id IN (${compras})`);
    const propostas = `SELECT id FROM "Proposta" WHERE "projetoId" IN (SELECT id FROM "Projeto" WHERE titulo LIKE '${PREFIXO}%')`;
    await c.query(`DELETE FROM "ItemPropostaMedida" WHERE "itemId" IN (SELECT id FROM "ItemProposta" WHERE "propostaId" IN (${propostas}))`);
    await c.query(`DELETE FROM "ItemProposta" WHERE "propostaId" IN (${propostas})`);
    await c.query(`UPDATE "Proposta" SET "opcaoAprovadaId" = NULL WHERE id IN (${propostas})`);
    await c.query(`DELETE FROM "OpcaoProposta" WHERE "propostaId" IN (${propostas})`);
    await c.query(`DELETE FROM "Proposta" WHERE id IN (${propostas})`);
    await c.query(`DELETE FROM "CategoriaFinanceira" WHERE nome LIKE '${PREFIXO}%'`);
    await c.query(`DELETE FROM "TipoVidro" WHERE nome LIKE '${PREFIXO}%'`);
    await c.query(`DELETE FROM "EspessuraVidro" WHERE mm = ${ESPESSURA}`);
    await c.query(`DELETE FROM "Fornecedor" WHERE "razaoSocial" LIKE '${PREFIXO}%'`);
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
  fornecedorAId = (await prisma.fornecedor.create({ data: { razaoSocial: `${PREFIXO} Fornecedor A` } })).id;
  fornecedorBId = (await prisma.fornecedor.create({ data: { razaoSocial: `${PREFIXO} Fornecedor B` } })).id;
  categoriaId = (await prisma.categoriaFinanceira.create({ data: { nome: `${PREFIXO} Despesa`, tipo: "DESPESA", grupo: "CUSTOS_DIRETOS", grupoDre: "Custos diretos" } })).id;
  tipoVidroId = (await prisma.tipoVidro.create({ data: { nome: `${PREFIXO} Incolor`, ordem: 9999 } })).id;
  await prisma.espessuraVidro.create({ data: { mm: ESPESSURA, ordem: 9999 } });
  const clienteId = (await prisma.cliente.create({ data: { nome: `${PREFIXO} Cliente`, tipoPessoa: "PF" } })).id;
  const projeto = (titulo: string) => prisma.projeto.create({ data: { codigo: `P-0000-${randomUUID().slice(0, 8)}`, titulo: `${PREFIXO} ${titulo}`, clienteId, status: "APROVADO", responsavelId: usuario.id } });
  obraId = (await projeto("Obra")).id;
  outraObraId = (await projeto("Outra obra")).id;

  // Proposta aprovada da obra, com uma medida de vidro (para a ligação por medida e para a aba "Materiais e compras").
  const proposta = await prisma.proposta.create({
    data: {
      projetoId: obraId,
      numero: `INT-VID-${randomUUID().slice(0, 5)}`,
      numeroSequencial: 8_000_000 + Math.floor(Math.random() * 900_000),
      ano: 2026,
      data: new Date("2026-11-10T00:00:00Z"),
      clienteNome: `${PREFIXO} Cliente`,
      status: "APROVADA",
      aceitaEm: new Date("2026-11-12T00:00:00Z"),
      opcoes: { create: [{ nome: "Opção 1", ordem: 0 }] },
    },
    include: { opcoes: true },
  });
  await prisma.proposta.update({ where: { id: proposta.id }, data: { opcaoAprovadaId: proposta.opcoes[0].id } });
  const item = await prisma.itemProposta.create({
    data: { propostaId: proposta.id, opcaoId: proposta.opcoes[0].id, ordem: 0, descricao: "PORTA DE CORRER", modoPreco: "MANUAL", valorManualCentavos: 100_000, precoTotalCentavos: 100_000, tipoVidroId, espessuraVidroMm: ESPESSURA, medidas: { create: [{ larguraMm: 2_400, alturaMm: 2_100, quantidade: 1, ordem: 0, local: "Sala" }] } },
    include: { medidas: true },
  });
  itemPropostaId = item.id;
  medidaId = item.medidas[0].id;
});

afterAll(async () => {
  await limpar();
  await comConexao(async (c) => {
    const max = (await c.query(`SELECT coalesce(max(numero), 0)::int AS m FROM "Compra"`)).rows[0].m as number;
    if (contadorAntes === null && max === 0) await c.query(`DELETE FROM "ContadorSequencia" WHERE chave = 'compra'`);
    else await c.query(`UPDATE "ContadorSequencia" SET valor = $1 WHERE chave = 'compra'`, [Math.max(max, contadorAntes ?? 0)]);
  });
  await prisma.$disconnect();
});

describe("trava de duplicidade: mesma peça, mesmo fornecedor, mesma obra", () => {
  it("bloqueia a mesma peça pelo mesmo fornecedor na mesma obra, inclusive quando a primeira ainda é rascunho", async () => {
    const primeira = await criar([linha({ larguraMm: 1_201 })]); // rascunho
    await expect(criar([linha({ larguraMm: 1_201 })])).rejects.toThrow(/já está no pedido C-\d{4} deste fornecedor para esta obra/);
    await expect(criar([linha({ larguraMm: 1_201 })], { fazerPedido: true })).rejects.toThrow(/já está no pedido/);
    expect(await prisma.compra.count({ where: { fornecedorId: fornecedorAId, itens: { some: { larguraMm: 1_201, deletadoEm: null } } } })).toBe(1);
    expect(primeira.id).toBeTruthy();
  });

  it("bloqueia a mesma peça repetida em duas linhas da mesma compra (a orientação é somar as peças)", async () => {
    await expect(criar([linha({ larguraMm: 1_202 }), linha({ larguraMm: 1_202 })])).rejects.toThrow(/Some as peças numa linha só/);
  });

  it("fornecedor diferente passa (a trava é por fornecedor + peça) e outra obra também", async () => {
    await criar([linha({ larguraMm: 1_203 })]);
    const outroFornecedor = await criar([linha({ larguraMm: 1_203 })], { fornecedorId: fornecedorBId });
    const outraObra = await criar([linha({ larguraMm: 1_203 })], { projetoId: outraObraId });
    expect(outroFornecedor.id).toBeTruthy();
    expect(outraObra.id).toBeTruthy();
  });

  it("peças diferentes de um mesmo vão (a fixa e a de correr) passam: mudar largura, altura, tipo ou espessura é outra peça", async () => {
    const ligada = { itemPropostaId, itemPropostaMedidaId: medidaId };
    const fixa = await criar([linha({ ...ligada, larguraMm: 1_204 })]);
    const decorrer = await criar([linha({ ...ligada, larguraMm: 1_154 })]);
    expect(fixa.id).not.toBe(decorrer.id);
    // A mesma da fixa, ligada à mesma medida: duplicada.
    await expect(criar([linha({ ...ligada, larguraMm: 1_204 })])).rejects.toThrow(/já está no pedido/);
  });

  it("compra cancelada libera a peça para pedir de novo", async () => {
    const c = await criar([linha({ larguraMm: 1_205 })]);
    await expect(criar([linha({ larguraMm: 1_205 })])).rejects.toThrow(/já está no pedido/);
    await tx((t) => cancelarCompra(t, c.id, "Mudou a medida", ctx()));
    expect((await criar([linha({ larguraMm: 1_205 })])).id).toBeTruthy();
  });

  it("duas pessoas ao mesmo tempo: só uma compra da mesma peça nasce (a obra é travada)", async () => {
    const r = await Promise.allSettled([criar([linha({ larguraMm: 1_206 })]), criar([linha({ larguraMm: 1_206 })])]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(r.filter((x) => x.status === "rejected")).toHaveLength(1);
    expect(await prisma.itemCompra.count({ where: { larguraMm: 1_206, deletadoEm: null, compra: { fornecedorId: fornecedorAId, status: { not: "CANCELADO" } } } })).toBe(1);
  });

  it("edição: a própria linha continua valendo (só muda o preço) e igualar a peça de outra compra do mesmo fornecedor é bloqueado", async () => {
    const a = await criar([linha({ larguraMm: 1_207 })]);
    const b = await criar([linha({ larguraMm: 1_208 })]);
    const la = await primeiraLinha(a.id);
    const lb = await primeiraLinha(b.id);
    await tx((t) => atualizarCompra(t, a.id, cabecalho([linha({ id: la.id, larguraMm: 1_207, precoUnitarioCentavos: 11_000 })]), ctx()));
    expect((await primeiraLinha(a.id)).precoUnitarioCentavos).toBe(11_000);
    await expect(tx((t) => atualizarCompra(t, b.id, cabecalho([linha({ id: lb.id, larguraMm: 1_207 })]), ctx()))).rejects.toThrow(/já está no pedido/);
    expect((await primeiraLinha(b.id)).larguraMm).toBe(1_208);
  });
});

describe("reposição de peça: compra nova em rascunho, ligada à original, com motivo", () => {
  it("peça quebrada: nasce a compra nova (rascunho, mesma obra, mesmo fornecedor) com a medida da original, sem preço, e a original não muda", async () => {
    const { compra: original, item } = await pedido({ larguraMm: 1_301, pecas: 2, m2CobradoPecaMilesimos: 2_600 });
    const nova = await repor(item.id, { observacao: "Caiu na descarga" });
    const c = await compraDe(nova.id);
    expect(c).toMatchObject({ status: "RASCUNHO", tipo: "VIDRO", destino: "OBRA", projetoId: obraId, fornecedorId: fornecedorAId });
    expect(c.observacao).toMatch(/Reposição \(peça quebrada\) da peça do item 1 da compra C-\d{4}\. Caiu na descarga/);
    expect(c.itens).toHaveLength(1);
    expect(c.itens[0]).toMatchObject({ reposicaoDeId: item.id, motivoReposicao: "PECA_QUEBRADA", motivoReposicaoObs: "Caiu na descarga", pecas: 1, larguraMm: 1_301, alturaMm: 2_100, precoUnitarioCentavos: null, unidadeCompra: "M2" });
    expect(c.itens[0].m2CobradoPeca?.toString()).toBe("2.6");
    // A original ficou como estava.
    const depois = await compraDe(original.id);
    expect(depois.status).toBe("PEDIDO");
    expect(depois.itens[0]).toMatchObject({ pecas: 2, reposicaoDeId: null });
    expect(await prisma.logAuditoria.count({ where: { entidade: "Compra", entidadeId: original.id, acao: "ABRIR_REPOSICAO" } })).toBe(1);
  });

  it("a reposição é a EXCEÇÃO da trava: passa mesmo com a peça original ativa no mesmo fornecedor, mas pedir a mesma peça normalmente continua bloqueado", async () => {
    const { item } = await pedido({ larguraMm: 1_302 });
    await repor(item.id);
    await expect(criar([linha({ larguraMm: 1_302 })])).rejects.toThrow(/já está no pedido/);
  });

  it("reposição com outro fornecedor, e o fornecedor novo é validado", async () => {
    const { item } = await pedido({ larguraMm: 1_303 });
    const nova = await repor(item.id, { fornecedorId: fornecedorBId });
    expect((await compraDe(nova.id)).fornecedorId).toBe(fornecedorBId);
    const { item: outro } = await pedido({ larguraMm: 1_304 });
    await expect(repor(outro.id, { fornecedorId: "nao-existe" })).rejects.toThrow(/Fornecedor não encontrado/);
  });

  it("medida corrigida: usa a largura e a altura novas, com o m² cobrado na área real da medida nova", async () => {
    const { item } = await pedido({ larguraMm: 1_305 });
    const nova = await repor(item.id, { motivo: "MEDIDA_CORRIGIDA", larguraNovaMm: 1_195, alturaNovaMm: 2_100 });
    const l = (await compraDe(nova.id)).itens[0];
    expect(l).toMatchObject({ larguraMm: 1_195, alturaMm: 2_100, motivoReposicao: "MEDIDA_CORRIGIDA", reposicaoDeId: item.id });
    expect(l.m2CobradoPeca?.toString()).toBe("2.51"); // 1,195 × 2,100 = 2,5095 → 2,510 (3ª casa), sem arredondar para o múltiplo do fornecedor
    await expect(repor(item.id, { motivo: "MEDIDA_CORRIGIDA" })).rejects.toThrow(/largura corrigida/);
  });

  it("recusa: motivo 'outro' sem texto, peças fora do intervalo, medida igual à original e peça inexistente", async () => {
    const { item } = await pedido({ larguraMm: 1_306, pecas: 2, m2CobradoPecaMilesimos: 2_520 });
    await expect(repor(item.id, { motivo: "OUTRO" })).rejects.toThrow(/Descreva o motivo/);
    await expect(repor(item.id, { pecas: 3 })).rejects.toThrow(/de 1 a 2/);
    await expect(repor(item.id, { pecas: 0 })).rejects.toThrow(/de 1 a 2/);
    await expect(repor(item.id, { motivo: "MEDIDA_CORRIGIDA", larguraNovaMm: 1_306, alturaNovaMm: 2_100 })).rejects.toThrow(/igual à da peça original/);
    await expect(repor(item.id, { motivo: "QUALQUER" })).rejects.toThrow(/motivo/i);
    await expect(repor("nao-existe")).rejects.toThrow(/Peça não encontrada/);
  });

  it("só repõe peça de pedido já feito: rascunho se corrige na própria compra e compra cancelada se pede de novo", async () => {
    const rascunho = await criar([linha({ larguraMm: 1_307 })]);
    await expect(repor((await primeiraLinha(rascunho.id)).id)).rejects.toThrow(/ainda é rascunho/);
    const cancelada = await criar([linha({ larguraMm: 1_308 })]);
    await tx((t) => cancelarCompra(t, cancelada.id, "Teste", ctx()));
    await expect(repor((await primeiraLinha(cancelada.id)).id)).rejects.toThrow(/cancelada/);
  });

  it("uma peça não tem duas reposições em aberto: a segunda é bloqueada até a primeira chegar ou ser cancelada", async () => {
    const { item } = await pedido({ larguraMm: 1_309 });
    const primeira = await repor(item.id);
    await expect(repor(item.id)).rejects.toThrow(/reposição desta peça em aberto/);
    await tx((t) => cancelarCompra(t, primeira.id, "Fornecedor desistiu", ctx()));
    expect((await repor(item.id)).id).toBeTruthy();
  });

  it("duas pessoas abrindo a reposição ao mesmo tempo: só uma nasce", async () => {
    const { item } = await pedido({ larguraMm: 1_310 });
    const r = await Promise.allSettled([repor(item.id), repor(item.id)]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.itemCompra.count({ where: { reposicaoDeId: item.id, deletadoEm: null } })).toBe(1);
  });

  it("editar o rascunho da reposição (preço, peças) não perde o vínculo com a original e continua passando pela trava", async () => {
    const { item } = await pedido({ larguraMm: 1_311, pecas: 2, m2CobradoPecaMilesimos: 2_520 });
    const nova = await repor(item.id);
    const l = await primeiraLinha(nova.id);
    await tx((t) => atualizarCompra(t, nova.id, cabecalho([linha({ id: l.id, larguraMm: 1_311, pecas: 1, m2CobradoPecaMilesimos: 2_520, precoUnitarioCentavos: 12_500 })]), ctx()));
    const depois = await primeiraLinha(nova.id);
    expect(depois).toMatchObject({ reposicaoDeId: item.id, motivoReposicao: "PECA_QUEBRADA", precoUnitarioCentavos: 12_500 });
    await tx((t) => fazerPedido(t, nova.id, ctx()));
    expect((await compraDe(nova.id)).status).toBe("PEDIDO");
  });

  it("o custo da reposição entra na obra UMA vez, pelo recebimento dela, com a origem 'reposição da peça de C-xxxx (peça quebrada)'; o da original continua uma vez só", async () => {
    const antes = (await carregarCustoDaObra(obraId)).linhas.filter((x) => x.grupo === "COMPRAS_DA_OBRA").reduce((s, x) => s + (x.valorCentavos ?? 0), 0);
    const { compra: original, item } = await pedido({ larguraMm: 1_312, pecas: 2, m2CobradoPecaMilesimos: 2_000, precoUnitarioCentavos: 10_000 }); // 2 × 2,000 m² × R$ 100 = R$ 400,00
    await receber(original.id, item.id, 4_000);
    const nova = await repor(item.id, { pecas: 1 });
    const l = await primeiraLinha(nova.id);
    await tx((t) => atualizarCompra(t, nova.id, cabecalho([linha({ id: l.id, larguraMm: 1_312, pecas: 1, m2CobradoPecaMilesimos: 2_000, precoUnitarioCentavos: 13_000 })]), ctx())); // outro preço: 1 × 2,000 m² × R$ 130 = R$ 260,00
    await tx((t) => fazerPedido(t, nova.id, ctx()));
    await receber(nova.id, l.id, 2_000);

    const linhas = (await carregarCustoDaObra(obraId)).linhas.filter((x) => x.grupo === "COMPRAS_DA_OBRA");
    const soma = linhas.reduce((s, x) => s + (x.valorCentavos ?? 0), 0);
    expect(soma - antes).toBe(40_000 + 26_000);
    const daReposicao = linhas.filter((x) => /reposição da peça de C-\d{4} \(peça quebrada\)/.test(x.origem));
    expect(daReposicao).toHaveLength(1);
    expect(daReposicao[0].valorCentavos).toBe(26_000);
    // Vidro avulso: não mexe em histórico de preço nem em estoque.
    expect(await prisma.historicoPreco.count({ where: { compraId: { in: [original.id, nova.id] } } })).toBe(0);
  });

  it("a aba 'Materiais e compras' da obra mostra TODAS as compras da medida: o pedido e a reposição", async () => {
    const ligada = { itemPropostaId, itemPropostaMedidaId: medidaId };
    const { compra: original, item } = await pedido({ ...ligada, larguraMm: 1_313, alturaMm: 2_300 });
    const nova = await repor(item.id);
    const v = (await carregarMateriaisDaObra(obraId)).vidros.find((x) => x.medidaId === medidaId)!;
    const ids = v.compras.map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining([original.id, nova.id]));
    expect(v.compras.find((c) => c.id === nova.id)?.reposicao).toBe(true);
    expect(v.compras.find((c) => c.id === original.id)?.reposicao).toBe(false);
    expect(v.compra).not.toBeNull();
  });
});

describe("conferência do recebimento peça a peça", () => {
  const sem = { certas: 0, comProblema: 0, cobrarProblema: false, problema: null, problemaObs: null, faltaram: 0 } as const;
  type Conf = Partial<ConferenciaDePecas> & { abrirReposicao?: { fornecedorId: string | null } | null };
  /** O estado que a tela viu ao abrir a conferência: peças do pedido e peças já recebidas (lidos do banco, a menos que o teste passe um velho). */
  const estadoVisto = async (itemCompraId: string) => {
    const l = await prisma.itemCompra.findUniqueOrThrow({ where: { id: itemCompraId } });
    const m2 = Math.round(Number(l.m2CobradoPeca?.toString() ?? "0") * 1000);
    return { pecasDoPedido: l.pecas ?? 0, jaRecebidas: m2 > 0 ? Math.round(Math.round(Number(l.quantidadeRecebida.toString()) * 1000) / m2) : 0 };
  };
  const conferir = async (compraId: string, itemCompraId: string, p: Conf, visto?: { pecasDoPedido: number; jaRecebidas: number }) => {
    const esperado = visto ?? (await estadoVisto(itemCompraId));
    return tx((t) => receberCompra(t, { compraId, data: DIA, itens: [{ itemCompraId, quantidadeCompraMilesimos: 0, pecas: { ...sem, ...p, esperado } }] }, ctx()));
  };
  const entregas = (itemCompraId: string) => prisma.itemRecebimento.findMany({ where: { itemCompraId, deletadoEm: null }, orderBy: { criadoEm: "asc" } });
  const somaDas = async (itemCompraId: string) => (await entregas(itemCompraId)).reduce((s, x) => s + (x.valorCentavos ?? 0), 0);
  const custoDaCompra = async (compraId: string) => (await prisma.itemRecebimento.aggregate({ where: { deletadoEm: null, recebimento: { compraId, deletadoEm: null } }, _sum: { valorCentavos: true } }))._sum.valorCentavos ?? 0;

  /** Linha de 3 peças de 1,001 m² a R$ 33,33/m² + película R$ 10,00 (total R$ 110,09 antes de qualquer retirada). */
  const trêsPeças = (larguraMm: number) => pedido({ larguraMm, pecas: 3, m2CobradoPecaMilesimos: 1_001, precoUnitarioCentavos: 3_333, peliculaCentavos: 1_000 });
  // Total sobre as 2 peças que ficam: 2 × 1,001 m² × R$ 33,33 = 6.673 + película proporcional (1.000 × 2 ÷ 3 = 667) = 7.340.
  const TOTAL_DAS_QUE_FICARAM = totalDaLinhaDeVidroCentavos({ pecas: 2, m2CobradoPecaMilesimos: 1_001, precoM2Centavos: 3_333, peliculaCentavos: peliculaAposRetirarPecasCentavos(1_000, 3, 2) });

  /** (a) recebe 1 peça, retira outra NÃO cobrada e recebe a última. */
  async function sequenciaA(larguraMm: number) {
    const { compra, item } = await trêsPeças(larguraMm);
    const primeira = await conferir(compra.id, item.id, { certas: 1 });
    const retirada = await conferir(compra.id, item.id, { comProblema: 1, cobrarProblema: false, problema: "PECA_QUEBRADA" });
    const ultima = await conferir(compra.id, item.id, { certas: 1 });
    return { compra, item, primeira, retirada, ultima };
  }

  it("(a) recebe 1 peça, retira do pedido outra NÃO cobrada e recebe a última: o total da linha fecha ao centavo sobre as peças que ficaram", async () => {
    expect(TOTAL_DAS_QUE_FICARAM).toBe(7_340);
    const { compra, item, primeira, retirada, ultima } = await sequenciaA(1_401);
    expect(primeira.status).toBe("RECEBIDO_PARCIAL");
    // A retirada não é recebimento (nada chegou cobrado): não cria registro de recebimento e o pedido continua parcial.
    expect(retirada.recebimentoId).toBeNull();
    expect(retirada.status).toBe("RECEBIDO_PARCIAL");
    expect(ultima.status).toBe("RECEBIDO");
    const l = await primeiraLinha(compra.id);
    expect(l).toMatchObject({ pecas: 2, peliculaCentavos: 667 });
    expect(l.quantidade.toString()).toBe("2.002");
    const valores = (await entregas(item.id)).map((x) => x.valorCentavos);
    expect(valores).toEqual([3_670, 3_670]);
    expect(await somaDas(item.id)).toBe(TOTAL_DAS_QUE_FICARAM);
    expect(await custoDaCompra(compra.id)).toBe(TOTAL_DAS_QUE_FICARAM);
    // A divergência fica registrada na observação da compra (sem recebimento) e na auditoria.
    expect((await compraDe(compra.id)).observacao).toMatch(/Conferência de 19\/11\/2026: Item 1: 1 peça com problema \(peça quebrada\), não cobrada, saiu do pedido\./);
    expect(await prisma.logAuditoria.count({ where: { entidade: "Compra", entidadeId: compra.id, acao: "RECEBER" } })).toBe(3);
  });

  it("(b) estornar a segunda entrega dessa sequência e receber de novo: o total continua fechando e a retirada não volta", async () => {
    const { compra, item, ultima } = await sequenciaA(1_402);
    const estorno = await tx((t) => estornarRecebimento(t, ultima.recebimentoId as string, "Peça veio com defeito", ctx()));
    expect(estorno.status).toBe("RECEBIDO_PARCIAL");
    expect(await entregas(item.id)).toHaveLength(1);
    // O estorno desfaz a entrega, não a retirada do pedido: a linha segue com 2 peças.
    expect(await primeiraLinha(compra.id)).toMatchObject({ pecas: 2 });
    const de_novo = await conferir(compra.id, item.id, { certas: 1 });
    expect(de_novo.status).toBe("RECEBIDO");
    expect((await entregas(item.id)).map((x) => x.valorCentavos)).toEqual([3_670, 3_670]);
    expect(await somaDas(item.id)).toBe(TOTAL_DAS_QUE_FICARAM);
    expect(await custoDaCompra(compra.id)).toBe(TOTAL_DAS_QUE_FICARAM);
  });

  it("(c) reposição de reposição: a peça de reposição que quebra de novo gera outra reposição, e a trava de uma em aberto por peça continua valendo", async () => {
    const { item: original } = await pedido({ larguraMm: 1_403, precoUnitarioCentavos: 10_000 });
    const r1 = await repor(original.id);
    const linhaR1 = await primeiraLinha(r1.id);
    await tx((t) => atualizarCompra(t, r1.id, cabecalho([linha({ id: linhaR1.id, larguraMm: 1_403, precoUnitarioCentavos: 12_000 })]), ctx()));
    await tx((t) => fazerPedido(t, r1.id, ctx()));
    // A reposição (R1) está em aberto: a original não ganha outra, mas a reposição pode ter a sua.
    await expect(repor(original.id)).rejects.toThrow(/reposição desta peça em aberto/);
    const r2 = await repor(linhaR1.id, { motivo: "DEFEITO_FORNECEDOR" });
    const linhaR2 = await primeiraLinha(r2.id);
    expect(linhaR2).toMatchObject({ reposicaoDeId: linhaR1.id, motivoReposicao: "DEFEITO_FORNECEDOR", larguraMm: 1_403 });
    expect((await primeiraLinha(r1.id)).reposicaoDeId).toBe(original.id);
    // Uma só reposição em aberto por peça, também na cadeia.
    await expect(repor(linhaR1.id)).rejects.toThrow(/reposição desta peça em aberto/);
    // Pedir a mesma peça normalmente continua bloqueado (a reposição é a única exceção).
    await expect(criar([linha({ larguraMm: 1_403 })])).rejects.toThrow(/já está no pedido/);
    // Cada reposição entra no custo pelo recebimento dela, uma vez só.
    await tx((t) => atualizarCompra(t, r2.id, cabecalho([linha({ id: linhaR2.id, larguraMm: 1_403, precoUnitarioCentavos: 15_000 })]), ctx()));
    await tx((t) => fazerPedido(t, r2.id, ctx()));
    await receber(r1.id, linhaR1.id, 2_520);
    await receber(r2.id, linhaR2.id, 2_520);
    expect(await custoDaCompra(r1.id)).toBe(Math.round((2_520 * 12_000) / 1000));
    expect(await custoDaCompra(r2.id)).toBe(Math.round((2_520 * 15_000) / 1000));
  });

  it("(d) 'faltou': a peça fica pendente sem custo; conferência só com falta não cria recebimento nem muda o pedido", async () => {
    const { compra, item } = await pedido({ larguraMm: 1_404, pecas: 2, m2CobradoPecaMilesimos: 2_000, precoUnitarioCentavos: 10_000 }); // 2 × R$ 200,00
    const r = await conferir(compra.id, item.id, { certas: 1, faltaram: 1 });
    expect(r.status).toBe("RECEBIDO_PARCIAL");
    expect((await entregas(item.id)).map((x) => x.valorCentavos)).toEqual([20_000]);
    expect(await primeiraLinha(compra.id)).toMatchObject({ pecas: 2 });
    expect((await primeiraLinha(compra.id)).quantidadeRecebida.toString()).toBe("2");
    expect((await prisma.recebimentoCompra.findUniqueOrThrow({ where: { id: r.recebimentoId as string } })).observacao).toMatch(/1 peça não chegou \(continua pendente, sem custo\)/);

    const soFalta = await conferir(compra.id, item.id, { faltaram: 1 });
    expect(soFalta.recebimentoId).toBeNull();
    expect(soFalta.status).toBe("RECEBIDO_PARCIAL");
    expect(await entregas(item.id)).toHaveLength(1);
    expect(await custoDaCompra(compra.id)).toBe(20_000); // a peça que faltou não tem custo
    expect((await compraDe(compra.id)).observacao).toMatch(/Item 1: 1 peça não chegou/);
    // Quando a peça chega, o resto fecha o total (R$ 400,00).
    const chegou = await conferir(compra.id, item.id, { certas: 1 });
    expect(chegou.status).toBe("RECEBIDO");
    expect(await somaDas(item.id)).toBe(40_000);
  });

  it("(e1) a última peça pendente sai do pedido sem cobrança e NADA foi recebido: a linha sai, não resta linha viva e a compra é cancelada", async () => {
    const { compra, item } = await pedido({ larguraMm: 1_405, precoUnitarioCentavos: 10_000 });
    const r = await conferir(compra.id, item.id, { comProblema: 1, cobrarProblema: false, problema: "PECA_QUEBRADA" });
    expect(r).toMatchObject({ status: "CANCELADO", recebimentoId: null });
    const depois = await prisma.compra.findUniqueOrThrow({ where: { id: compra.id }, include: { itens: true } });
    expect(depois.status).toBe("CANCELADO");
    expect(depois.observacao).toMatch(/Cancelada: todas as peças saíram do pedido sem cobrança\./);
    expect(depois.itens).toHaveLength(1);
    expect(depois.itens[0].deletadoEm).not.toBeNull(); // exclusão lógica: nada some do banco
    expect(await custoDaCompra(compra.id)).toBe(0);
  });

  it("(e2) a última peça pendente sai sem cobrança mas OUTRA linha já foi recebida: a compra NUNCA é cancelada; o status é recalculado (RECEBIDO)", async () => {
    const c = await criar([linha({ larguraMm: 1_406, precoUnitarioCentavos: 10_000 }), linha({ larguraMm: 1_407, precoUnitarioCentavos: 10_000 })], { fazerPedido: true });
    const [l1, l2] = (await compraDe(c.id)).itens;
    expect((await conferir(c.id, l2.id, { certas: 1 })).status).toBe("RECEBIDO_PARCIAL");
    const r = await conferir(c.id, l1.id, { comProblema: 1, cobrarProblema: false, problema: "MEDIDA_ERRADA" });
    expect(r.status).toBe("RECEBIDO");
    const vivas = (await compraDe(c.id)).itens;
    expect(vivas).toHaveLength(1);
    expect(vivas[0].id).toBe(l2.id);
    expect((await compraDe(c.id)).observacao ?? "").not.toMatch(/Cancelada/);
    expect(await custoDaCompra(c.id)).toBe(Math.round((2_520 * 10_000) / 1000));
  });

  it("(e3) a última peça sai sem cobrança e outras peças DA MESMA LINHA já chegaram: a linha fica completa, o status é RECEBIDO e a última entrega absorve os centavos do fechamento", async () => {
    const { compra, item } = await pedido({ larguraMm: 1_408, pecas: 3, m2CobradoPecaMilesimos: 1_001, precoUnitarioCentavos: 3_333 }); // total 10.009
    await conferir(compra.id, item.id, { certas: 1 }); // 3.336
    await conferir(compra.id, item.id, { certas: 1 }); // 3.336
    const r = await conferir(compra.id, item.id, { comProblema: 1, cobrarProblema: false, problema: "DEFEITO_FORNECEDOR" });
    expect(r.status).toBe("RECEBIDO");
    // Sobre as 2 peças que ficaram o total é 6.673 (6.672 pelas duas entregas): a última entrega ganha o centavo que faltava.
    expect((await entregas(item.id)).map((x) => x.valorCentavos)).toEqual([3_336, 3_337]);
    expect(await somaDas(item.id)).toBe(6_673);
    expect(await custoDaCompra(compra.id)).toBe(6_673);
    expect(await prisma.logAuditoria.findFirst({ where: { entidade: "Compra", entidadeId: compra.id, acao: "RECEBER" }, orderBy: { criadoEm: "desc" } }).then((x) => JSON.stringify(x?.depois))).toMatch(/ajustesDeFechamento/);
  });

  it("peça com problema que o fornecedor COBRA conta como recebida e entra no custo; a que NÃO cobra não entra", async () => {
    const { compra, item } = await pedido({ larguraMm: 1_409, pecas: 3, m2CobradoPecaMilesimos: 2_000, precoUnitarioCentavos: 10_000 }); // 3 × R$ 200,00
    const r = await conferir(compra.id, item.id, { certas: 1, comProblema: 1, cobrarProblema: true, problema: "OUTRO", problemaObs: "Canto lascado" });
    expect(r.status).toBe("RECEBIDO_PARCIAL");
    expect(await custoDaCompra(compra.id)).toBe(40_000); // 2 de 3 peças (a certa e a com problema cobrada): 60.000 × 2 ÷ 3
    expect((await primeiraLinha(compra.id)).quantidadeRecebida.toString()).toBe("4");
    expect((await prisma.recebimentoCompra.findUniqueOrThrow({ where: { id: r.recebimentoId as string } })).observacao).toMatch(/1 peça com problema \(outro motivo: Canto lascado\), cobrada pelo fornecedor\./);
    const ultima = await conferir(compra.id, item.id, { comProblema: 1, cobrarProblema: false, problema: "PECA_QUEBRADA" });
    // A terceira peça sai do pedido (não cobrada): o total passa a valer só para as 2 peças que ficaram (R$ 400,00).
    expect(ultima.status).toBe("RECEBIDO");
    expect(await custoDaCompra(compra.id)).toBe(40_000);
  });

  it("abrir a reposição na própria conferência: nasce o rascunho ligado à peça (mesmo quando a peça sai do pedido) e a original só perde a peça", async () => {
    const { compra, item } = await pedido({ larguraMm: 1_410, precoUnitarioCentavos: 10_000 });
    const r = await conferir(compra.id, item.id, { comProblema: 1, cobrarProblema: false, problema: "PECA_QUEBRADA", problemaObs: "Caiu na descarga", abrirReposicao: { fornecedorId: null } });
    expect(r.reposicoes).toHaveLength(1);
    expect(r.status).toBe("CANCELADO"); // a original ficou sem peças e nada foi recebido
    const nova = await compraDe(r.reposicoes[0].id);
    expect(nova).toMatchObject({ status: "RASCUNHO", fornecedorId: fornecedorAId, projetoId: obraId });
    expect(nova.itens[0]).toMatchObject({ reposicaoDeId: item.id, motivoReposicao: "PECA_QUEBRADA", motivoReposicaoObs: "Caiu na descarga", larguraMm: 1_410, pecas: 1, precoUnitarioCentavos: null });
    // A tela da compra nova sabe que a peça original saiu do pedido (sem número de item) e aponta para a compra dela.
    const detalhe = await obterCompra(nova.id, DIA);
    expect(detalhe?.itens[0].reposicaoDe).toMatchObject({ compraId: compra.id, item: null });
    expect(await custoDaCompra(compra.id)).toBe(0);
    expect(await custoDaCompra(nova.id)).toBe(0);
  });

  it("recusa: passar das peças pendentes, linha sem nada, 'outro' sem texto e abrir reposição sem peça com problema; nada é gravado", async () => {
    const { compra, item } = await pedido({ larguraMm: 1_411, pecas: 2, m2CobradoPecaMilesimos: 1_000, precoUnitarioCentavos: 10_000 });
    await expect(conferir(compra.id, item.id, { certas: 3 })).rejects.toThrow(/faltam chegar 2 peças/);
    await expect(conferir(compra.id, item.id, { certas: 1, faltaram: 2 })).rejects.toThrow(/faltam chegar 2 peças/);
    await expect(conferir(compra.id, item.id, {})).rejects.toThrow(/Informe o que chegou/);
    await expect(conferir(compra.id, item.id, { comProblema: 1, problema: "OUTRO" })).rejects.toThrow(/Descreva o problema/);
    await expect(conferir(compra.id, item.id, { comProblema: 1 })).rejects.toThrow(/Escolha o problema/);
    await expect(conferir(compra.id, item.id, { certas: 1, abrirReposicao: { fornecedorId: null } })).rejects.toThrow(/para abrir a reposição, informe as peças com problema/);
    expect(await entregas(item.id)).toHaveLength(0);
    expect(await primeiraLinha(compra.id)).toMatchObject({ pecas: 2 });
    expect(await prisma.itemCompra.count({ where: { reposicaoDeId: item.id } })).toBe(0);
  });

  it("a conferência por peça só vale em linha de vidro por peça, e a linha comum segue recebendo por quantidade", async () => {
    const material = await criar([item0()], { tipo: "MATERIAL", destino: "OBRA", projetoId: obraId, fazerPedido: true });
    const l = await primeiraLinha(material.id);
    await expect(conferir(material.id, l.id, { certas: 1 })).rejects.toThrow(/só vale para linha de vidro por peça/);
    expect((await receber(material.id, l.id, 1_000)).status).toBe("RECEBIDO");
  });

  describe("revisão sênior: correções (cada teste falha sem a correção)", () => {
    const semConf = { certas: 0, comProblema: 0, cobrarProblema: false, problema: null, problemaObs: null, faltaram: 0 } as const;
    const entregasDe = (itemCompraId: string) => prisma.itemRecebimento.findMany({ where: { itemCompraId, deletadoEm: null }, orderBy: { criadoEm: "asc" } });
    const ultimaAuditoria = async (compraId: string) => (await prisma.logAuditoria.findFirst({ where: { entidade: "Compra", entidadeId: compraId, acao: "RECEBER" }, orderBy: { criadoEm: "desc" } }))!;

    it("linha por peça NÃO aceita valor digitado nem peça fracionada: o valor da entrega sai sempre da regra do vidro", async () => {
      const { compra, item } = await pedido({ larguraMm: 1_601, pecas: 3, m2CobradoPecaMilesimos: 1_500, precoUnitarioCentavos: 10_000 }); // 3 × R$ 150,00
      const receberComValor = (quantidadeCompraMilesimos: number, valorTotalCentavos: number | null) => tx((t) => receberCompra(t, { compraId: compra.id, data: DIA, itens: [{ itemCompraId: item.id, quantidadeCompraMilesimos, valorTotalCentavos }] }, ctx()));
      await expect(receberComValor(1_500, 12_345)).rejects.toThrow(/não aceita valor digitado/); // peça inteira, valor digitado
      await expect(receberComValor(2_000, 10_000)).rejects.toThrow(/não aceita valor digitado/); // peça fracionada com valor digitado
      await expect(receberComValor(2_000, null)).rejects.toThrow(/peças inteiras/); // peça fracionada sem valor
      expect(await prisma.itemRecebimento.count({ where: { itemCompraId: item.id } })).toBe(0);
      expect((await primeiraLinha(compra.id)).quantidadeRecebida.toString()).toBe("0");
      // O valor calculado continua valendo.
      await receberComValor(1_500, null);
      expect((await entregasDe(item.id))[0].valorCentavos).toBe(15_000);
    });

    it("fechar a linha pela retirada NÃO mexe numa entrega de recebimento anterior que já tem conta a pagar; a diferença fica na auditoria", async () => {
      const { compra, item } = await pedido({ larguraMm: 1_602, pecas: 3, m2CobradoPecaMilesimos: 1_001, precoUnitarioCentavos: 3_333 }); // total 10.009
      await tx((t) => receberCompra(t, { compraId: compra.id, data: DIA, itens: [{ itemCompraId: item.id, quantidadeCompraMilesimos: 1_001 }], contaPagar: { categoriaId, vencimento: "2026-12-10", parcelas: 1, forma: null } }, ctx())); // 3.336 + conta de 3.336
      await conferir(compra.id, item.id, { certas: 1 }); // 3.336
      const r = await conferir(compra.id, item.id, { comProblema: 1, cobrarProblema: false, problema: "PECA_QUEBRADA" }); // a linha fica completa com 2 peças: total 6.673, soma 6.672
      expect(r.status).toBe("RECEBIDO");
      // As entregas ficam como foram valoradas (a conta a pagar já saiu sobre elas): o centavo que falta fica REGISTRADO, não some.
      expect((await entregasDe(item.id)).map((x) => x.valorCentavos)).toEqual([3_336, 3_336]);
      expect(JSON.stringify((await ultimaAuditoria(compra.id)).depois)).toMatch(/fechamentoSemAjuste/);
      expect(await prisma.contaPagar.findFirstOrThrow({ where: { compraId: compra.id, deletadoEm: null } }).then((c) => c.valorCentavos)).toBe(3_336);
    });

    it("a reposição trava a compra da peça: se a compra é cancelada ao mesmo tempo, a reposição ESPERA e é recusada", async () => {
      const { compra, item } = await pedido({ larguraMm: 1_603 });
      let liberar!: () => void;
      const segura = new Promise<void>((resolve) => (liberar = resolve));
      const t1 = tx(async (t) => {
        await cancelarCompra(t, compra.id, "Cancelada no meio", ctx());
        await segura; // a compra fica travada e cancelada, sem commit
      });
      await new Promise((r) => setTimeout(r, 500));
      // A rejeição de t2 é tratada logo que nasce (sem "unhandled rejection" se ela falhar antes de t1 terminar).
      const r2 = repor(item.id).then(
        () => null,
        (erro: unknown) => erro as Error,
      );
      await new Promise((r) => setTimeout(r, 500));
      liberar();
      await t1;
      expect((await r2)?.message).toMatch(/cancelada/);
      expect(await prisma.itemCompra.count({ where: { reposicaoDeId: item.id } })).toBe(0);
    });

    it("duplo clique ou outra aba: a MESMA conferência (mesmo estado visto) não se aplica duas vezes", async () => {
      const { compra, item } = await trêsPeças(1_604); // 3 peças
      const visto = { pecasDoPedido: 3, jaRecebidas: 0 };
      await conferir(compra.id, item.id, { comProblema: 1, cobrarProblema: false, problema: "PECA_QUEBRADA" }, visto);
      await expect(conferir(compra.id, item.id, { comProblema: 1, cobrarProblema: false, problema: "PECA_QUEBRADA" }, visto)).rejects.toThrow(/mudou desde que você abriu/);
      expect(await primeiraLinha(compra.id)).toMatchObject({ pecas: 2 }); // saiu UMA peça, não duas
      // Receber a mesma peça certa duas vezes pelo mesmo gesto também não passa.
      const visto2 = { pecasDoPedido: 2, jaRecebidas: 0 };
      await conferir(compra.id, item.id, { certas: 1 }, visto2);
      await expect(conferir(compra.id, item.id, { certas: 1 }, visto2)).rejects.toThrow(/mudou desde que você abriu/);
      expect(await entregasDe(item.id)).toHaveLength(1);
    });

    it("quem não pode cancelar compras não esvazia o pedido pela conferência (que o cancelaria); o pedido fica como estava", async () => {
      const { compra, item } = await pedido({ larguraMm: 1_605 });
      const esvaziar = (podeCancelar: boolean) => tx(async (t) => receberCompra(t, { compraId: compra.id, data: DIA, podeCancelar, itens: [{ itemCompraId: item.id, quantidadeCompraMilesimos: 0, pecas: { ...semConf, comProblema: 1, cobrarProblema: false, problema: "PECA_QUEBRADA", esperado: { pecasDoPedido: 1, jaRecebidas: 0 } } }] }, ctx()));
      await expect(esvaziar(false)).rejects.toThrow(/só quem pode cancelar compras/);
      const depois = await prisma.compra.findUniqueOrThrow({ where: { id: compra.id }, include: { itens: true } });
      expect(depois.status).toBe("PEDIDO");
      expect(depois.itens.filter((i) => i.deletadoEm === null)).toHaveLength(1);
      // Quem pode cancelar faz, e a auditoria guarda o status de antes.
      expect((await esvaziar(true)).status).toBe("CANCELADO");
      expect(JSON.stringify((await ultimaAuditoria(compra.id)).antes)).toMatch(/PEDIDO/);
    });

    it("pedido em rascunho não se confere por peça (nem vira PEDIDO por uma conferência só com falta)", async () => {
      const rascunho = await criar([linha({ larguraMm: 1_606, precoUnitarioCentavos: 10_000 })]);
      const l = await primeiraLinha(rascunho.id);
      await expect(conferir(rascunho.id, l.id, { faltaram: 1 })).rejects.toThrow(/ainda é rascunho/);
      await expect(conferir(rascunho.id, l.id, { certas: 1 })).rejects.toThrow(/ainda é rascunho/);
      const depois = await compraDe(rascunho.id);
      expect(depois.status).toBe("RASCUNHO");
      expect(depois.dataPedido).toBeNull();
    });

    it("linha de vidro antiga (sem peças) não vira linha por peça numa edição", async () => {
      const c = await criar([linha({ larguraMm: 1_607 })]);
      const l = await primeiraLinha(c.id);
      // Faz a linha ficar como as de antes do pedido por peça (só quantidade em m²).
      await comConexao((conexao) => conexao.query(`UPDATE "ItemCompra" SET "pecas" = NULL, "m2CobradoPeca" = NULL, "peliculaCentavos" = NULL WHERE id = $1`, [l.id]));
      await expect(tx((t) => atualizarCompra(t, c.id, cabecalho([linha({ id: l.id, larguraMm: 1_607 })]), ctx()))).rejects.toThrow(/de antes do pedido por peça/);
      expect(await primeiraLinha(c.id)).toMatchObject({ pecas: null });
    });

    it("a coluna 'Película' da lista (e do CSV) soma só a de linha COM preço, como o total: linha sem preço não mostra valor solto", async () => {
      const c = await criar([linha({ larguraMm: 1_608, precoUnitarioCentavos: 10_000, peliculaCentavos: 1_250 }), linha({ larguraMm: 1_609, precoUnitarioCentavos: null, peliculaCentavos: 5_000 })], { fazerPedido: true });
      const numero = (await prisma.compra.findUniqueOrThrow({ where: { id: c.id }, select: { numero: true } })).numero;
      const { linhas } = await listarCompras(lerFiltroDeCompras({ aba: "todas", busca: "C-" + numero }), DIA, 50);
      const d = linhas.find((x) => x.id === c.id)!;
      expect(d.peliculaCentavos).toBe(1_250);
      expect(d.itensSemPreco).toBe(1);
      expect(d.totalCentavos).toBe(25_200 + 1_250); // só a linha com preço (2,520 m² × R$ 100,00 + película)
    });

    it("a aba da obra mostra 'sem valor' (null), não R$ 0,00, para o que foi recebido sem preço", async () => {
      const { compra, item } = await pedido({ larguraMm: 1_610, precoUnitarioCentavos: null });
      await receber(compra.id, item.id, 2_520);
      const m = await carregarMateriaisDaObra(obraId);
      expect(m.compras.find((x) => x.id === compra.id)?.recebidoCentavos).toBeNull();
    });
  });
  describe("cancelar peças pendentes (Bloco 6)", () => {
    const cancelarPecas = async (itemCompraId: string, p: Partial<EntradaDeCancelamentoDePecas> = {}, visto?: { pecasDoPedido: number; jaRecebidas: number }) => {
      const esperado = visto ?? (await estadoVisto(itemCompraId));
      return tx((t) => cancelarPecasPendentes(t, { itemCompraId, motivo: "NAO_VEM_MAIS", observacao: null, pecas: null, esperado, ...p }, ctx()));
    };
    const custoDaCompraB6 = async (compraId: string) => (await prisma.itemRecebimento.aggregate({ where: { deletadoEm: null, recebimento: { compraId, deletadoEm: null } }, _sum: { valorCentavos: true } }))._sum.valorCentavos ?? 0;
    const entregasB6 = (itemCompraId: string) => prisma.itemRecebimento.findMany({ where: { itemCompraId, deletadoEm: null }, orderBy: { criadoEm: "asc" } });
    const auditoriaB6 = (compraId: string) => prisma.logAuditoria.findFirst({ where: { entidade: "Compra", entidadeId: compraId, acao: "CANCELAR_PECAS" }, orderBy: { criadoEm: "desc" } });

    it("cancela 1 das 3 peças pendentes: a linha fica com 2 peças e a película proporcional, SEM custo e sem registro de recebimento; o motivo fica na observação e na auditoria", async () => {
      const { compra, item } = await trêsPeças(1_701); // 3 peças, película R$ 10,00
      const r = await cancelarPecas(item.id, { pecas: 1, motivo: "FORNECEDOR_NAO_FABRICOU", observacao: "Cor em falta" });
      expect(r).toMatchObject({ status: "PEDIDO", pecas: 1, compraCancelada: false });
      const l = await primeiraLinha(compra.id);
      expect(l).toMatchObject({ pecas: 2, peliculaCentavos: 667 });
      expect(l.quantidade.toString()).toBe("2.002");
      expect(await prisma.recebimentoCompra.count({ where: { compraId: compra.id } })).toBe(0);
      expect(await custoDaCompraB6(compra.id)).toBe(0);
      expect((await compraDe(compra.id)).observacao).toMatch(/Cancelamento de 20\/11\/2026: Item 1: 1 peça cancelada do pedido \(o fornecedor não fabricou: Cor em falta\), sem custo\./);
      const log = await auditoriaB6(compra.id);
      expect(JSON.stringify(log?.depois)).toMatch(/FORNECEDOR_NAO_FABRICOU/);
    });

    it("por padrão cancela TODAS as pendentes; com peça já recebida, a linha fica completa, o status vira RECEBIDO e a última entrega absorve o centavo do fechamento", async () => {
      const { compra, item } = await trêsPeças(1_702); // total 11.009
      await conferir(compra.id, item.id, { certas: 1 }); // entrega de 3.670 (11.009 ÷ 3)
      const r = await cancelarPecas(item.id, { motivo: "PEDIDO_MUDOU" });
      expect(r).toMatchObject({ status: "RECEBIDO", pecas: 2, compraCancelada: false });
      expect(await primeiraLinha(compra.id)).toMatchObject({ pecas: 1, peliculaCentavos: 333 });
      // Total das peças que ficaram: 1 × 1,001 m² × R$ 33,33 = 3.336 + película 333 = 3.669 (a entrega de 3.670 absorve o −1).
      expect((await entregasB6(item.id)).map((x) => x.valorCentavos)).toEqual([3_669]);
      expect(await custoDaCompraB6(compra.id)).toBe(3_669);
    });

    it("com conta a pagar ativa de um recebimento anterior NÃO mexe na entrega: a diferença fica na auditoria (a conta continua igual ao custo)", async () => {
      const { compra, item } = await trêsPeças(1_703);
      await tx((t) => receberCompra(t, { compraId: compra.id, data: DIA, itens: [{ itemCompraId: item.id, quantidadeCompraMilesimos: 1_001 }], contaPagar: { categoriaId, vencimento: "2026-12-10", parcelas: 1, forma: null } }, ctx()));
      await cancelarPecas(item.id, { motivo: "NAO_VEM_MAIS" });
      expect((await entregasB6(item.id)).map((x) => x.valorCentavos)).toEqual([3_670]);
      expect(JSON.stringify((await auditoriaB6(compra.id))?.depois)).toMatch(/fechamentoSemAjuste/);
    });

    it("a última peça do pedido, sem nada recebido, cancela a compra, mas só com permissão de cancelar; sem ela nada muda", async () => {
      const { compra, item } = await pedido({ larguraMm: 1_704, precoUnitarioCentavos: 10_000 });
      await expect(cancelarPecas(item.id, { podeCancelar: false })).rejects.toThrow(/só quem pode cancelar compras/);
      const intacta = await prisma.compra.findUniqueOrThrow({ where: { id: compra.id }, include: { itens: true } });
      expect(intacta.status).toBe("PEDIDO");
      expect(intacta.itens.filter((i) => i.deletadoEm === null)).toHaveLength(1);
      expect(await primeiraLinha(compra.id)).toMatchObject({ pecas: 1 });
      const r = await cancelarPecas(item.id, { podeCancelar: true });
      expect(r).toMatchObject({ status: "CANCELADO", compraCancelada: true });
      expect((await compraDe(compra.id)).observacao).toMatch(/Cancelada: todas as peças saíram do pedido sem custo\./);
    });

    it("NUNCA cancela a compra se algo já foi recebido: com outra linha recebida, ou com peça da própria linha recebida, o status é recalculado (RECEBIDO)", async () => {
      // (a) a linha cancelada some, mas a outra linha já foi recebida.
      const c = await criar([linha({ larguraMm: 1_705, precoUnitarioCentavos: 10_000 }), linha({ larguraMm: 1_706, precoUnitarioCentavos: 10_000 })], { fazerPedido: true });
      const [l1, l2] = (await compraDe(c.id)).itens;
      expect((await conferir(c.id, l2.id, { certas: 1 })).status).toBe("RECEBIDO_PARCIAL");
      const a = await cancelarPecas(l1.id, { podeCancelar: false }); // não esvazia: não precisa de permissão de cancelar
      expect(a).toMatchObject({ status: "RECEBIDO", compraCancelada: false });
      expect((await compraDe(c.id)).status).toBe("RECEBIDO");
      expect((await compraDe(c.id)).observacao ?? "").not.toMatch(/Cancelada:/);
      // (b) duas peças na linha, uma já chegou e a pendente é cancelada.
      const { compra, item } = await pedido({ larguraMm: 1_707, pecas: 2, m2CobradoPecaMilesimos: 1_000, precoUnitarioCentavos: 10_000 });
      await conferir(compra.id, item.id, { certas: 1 });
      expect((await cancelarPecas(item.id, { podeCancelar: false })).status).toBe("RECEBIDO");
      expect((await compraDe(compra.id)).status).toBe("RECEBIDO");
      expect(await custoDaCompraB6(compra.id)).toBe(10_000);
    });

    it("duplo clique ou outra aba: o MESMO cancelamento (mesmo estado visto) não se aplica duas vezes", async () => {
      const { compra, item } = await trêsPeças(1_708);
      const visto = { pecasDoPedido: 3, jaRecebidas: 0 };
      await cancelarPecas(item.id, { pecas: 1 }, visto);
      await expect(cancelarPecas(item.id, { pecas: 1 }, visto)).rejects.toThrow(/mudou desde que você abriu/);
      expect(await primeiraLinha(compra.id)).toMatchObject({ pecas: 2 }); // saiu UMA peça, não duas
    });

    it("o motivo é obrigatório ('outro' com texto) e as peças vão de 1 até as pendentes; nada é gravado nas recusas", async () => {
      const { compra, item } = await trêsPeças(1_709);
      await conferir(compra.id, item.id, { certas: 1 }); // pendentes: 2
      await expect(cancelarPecas(item.id, { motivo: null })).rejects.toThrow(/motivo/i);
      await expect(cancelarPecas(item.id, { motivo: "QUALQUER" })).rejects.toThrow(/motivo/i);
      await expect(cancelarPecas(item.id, { motivo: "OUTRO" })).rejects.toThrow(/Descreva o motivo/);
      await expect(cancelarPecas(item.id, { pecas: 0 })).rejects.toThrow(/de 1 a 2/);
      await expect(cancelarPecas(item.id, { pecas: 3 })).rejects.toThrow(/de 1 a 2/);
      expect(await primeiraLinha(compra.id)).toMatchObject({ pecas: 3 });
      expect((await compraDe(compra.id)).observacao ?? "").not.toMatch(/Cancelamento de/);
      expect(await prisma.logAuditoria.count({ where: { entidade: "Compra", entidadeId: compra.id, acao: "CANCELAR_PECAS" } })).toBe(0);
    });

    it("só em pedido já feito e não recebido por inteiro, e só linha de vidro por peça", async () => {
      const rascunho = await criar([linha({ larguraMm: 1_710, precoUnitarioCentavos: 10_000 })]);
      await expect(cancelarPecas((await primeiraLinha(rascunho.id)).id)).rejects.toThrow(/ainda é rascunho/);
      const { compra, item } = await pedido({ larguraMm: 1_711, precoUnitarioCentavos: 10_000 });
      await conferir(compra.id, item.id, { certas: 1 }); // recebida por inteiro
      await expect(cancelarPecas(item.id)).rejects.toThrow(/já foi recebida por inteiro/);
      const cancelada = await criar([linha({ larguraMm: 1_712 })], { fazerPedido: true });
      await tx((t) => cancelarCompra(t, cancelada.id, "Teste", ctx()));
      await expect(cancelarPecas((await primeiraLinha(cancelada.id)).id)).rejects.toThrow(/cancelada/);
      const material = await criar([item0()], { tipo: "MATERIAL", destino: "OBRA", projetoId: obraId, fazerPedido: true });
      await expect(cancelarPecas((await primeiraLinha(material.id)).id)).rejects.toThrow(/só a linha de vidro por peça/);
    });
  });
});

describe("lista de compras (e CSV): peças e película", () => {
  it("a linha da lista traz as peças e a película do vidro, e o total já inclui a película; compra de material fica com zero", async () => {
    const v = await criar([linha({ larguraMm: 1_501, pecas: 2, m2CobradoPecaMilesimos: 1_520, precoUnitarioCentavos: 10_000, peliculaCentavos: 5_000 }), linha({ larguraMm: 1_502, pecas: 3, m2CobradoPecaMilesimos: 1_000, precoUnitarioCentavos: 10_000, peliculaCentavos: 1_250 })], { fazerPedido: true });
    const kit = await criar([item0()], { tipo: "MATERIAL", destino: "OBRA", projetoId: obraId, fazerPedido: true });
    const lista = async (id: string) => {
      const numero = (await prisma.compra.findUniqueOrThrow({ where: { id }, select: { numero: true } })).numero;
      const { linhas } = await listarCompras(lerFiltroDeCompras({ aba: "todas", busca: `C-${numero}` }), DIA, 50);
      return linhas.find((x) => x.id === id)!;
    };
    const dv = await lista(v.id);
    expect(dv).toMatchObject({ tipo: "VIDRO", pecasDeVidro: 5, peliculaCentavos: 6_250, itens: 2, itensSemPreco: 0 });
    // 2 × 1,520 m² × R$ 100,00 + R$ 50,00 = 354,00 e 3 × 1,000 m² × R$ 100,00 + R$ 12,50 = 312,50.
    expect(dv.totalCentavos).toBe(35_400 + 31_250);
    expect(await lista(kit.id)).toMatchObject({ tipo: "MATERIAL", pecasDeVidro: 0, peliculaCentavos: 0, totalCentavos: 8_000 });
  });
});
