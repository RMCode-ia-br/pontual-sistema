import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Prisma } from "@/generated/prisma/client";
import type { UsuarioSessao } from "@/lib/auth/sessao";
import { criarClientePrisma } from "@/lib/db/criar-cliente";
import { abrirReposicaoDeVidro, atualizarCompra, cancelarCompra, criarCompra, fazerPedido, receberCompra, type EntradaDeCompra, type EntradaDeReposicao, type ItemDeCompraEntrada } from "@/modules/compras/servico";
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
