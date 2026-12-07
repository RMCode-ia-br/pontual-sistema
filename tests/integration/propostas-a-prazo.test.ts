import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { nomeDoParcelamento, parcelaDoParcelamento } from "@/lib/dominio/alternativas-pagamento";
import { TITULO_PRAZO_NOVO } from "@/lib/dominio/texto-proposta";
import { criarClientePrisma } from "@/lib/db/criar-cliente";
import type { Periodo } from "@/lib/periodo";
import { vendidoNoPeriodo } from "@/modules/indicadores/vendas";
import { carregarCustoDaObra } from "@/modules/obras/queries-custo";
import { proximoCodigoDoProjeto } from "@/modules/projetos/servico";
import type { ConteudoProposta } from "@/modules/propostas/conteudo";
import { previaDaTroca } from "@/modules/propostas/previa-desfazer";
import { reservarNumeroDeProposta } from "@/modules/propostas/servico";
import { aprovarProposta, construirConteudo, copiarProposta, enviarProposta } from "@/modules/propostas/servico-ciclo";
import { desfazerAprovacao, trocarAprovacao } from "@/modules/propostas/servico-desfazer";

import { comConexao, criarUsuarioDeTeste } from "./banco-teste";
import { apagarModelosDeTeste, comModeloDeTeste, criarModeloDeTeste } from "./modelo-etapas-teste";

/**
 * Fase 3.6c, Bloco 4: o quadro "À prazo" (parcelamento no cartão com a parcela digitada) no ciclo da proposta. Cada linha é uma forma
 * de pagamento comum em total digitado; aqui se prova que aprovar, desfazer, trocar, revisar e o prazo congelado se comportam como
 * na 3.6a para o mesmo total. À vista R$ 3.480,00 (opção A) e R$ 4.200,00 (opção B); linhas 3x R$ 1.230,00, 6x R$ 630,00 e 10x R$ 395,00.
 * Tudo com prefixo "Int Apz", em julho de 2020 (o Vendido é conferido por DIFERENÇA). O contador de propostas é guardado no início e
 * devolvido no fim, sem condição (a regra do próximo número livre pula os ocupados: decisão 222).
 */
const PREFIXO = "Int Apz";
const LOGIN = "int-a-prazo";
const prisma = criarClientePrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL);
const JUL: Periodo = { de: "2020-07-01", ate: "2020-07-31" };
const ACEITE = "2020-07-14";

/** Modelo de etapas PRÓPRIO do teste (fora do padrão): a aprovação não lê o modelo editável do dono (regra 121). */
let modeloDeTeste: string;
let usuario: { id: string; nome: string };
let clienteId: string;
let contador: { proximo: number | null; ano: number | null };

async function limpar() {
  await comConexao(async (c) => {
    const projetos = `SELECT id FROM "Projeto" WHERE titulo LIKE $1`;
    const propostas = `SELECT id FROM "Proposta" WHERE "projetoId" IN (${projetos})`;
    await c.query(`DELETE FROM "LogAuditoria" WHERE "usuarioId" IN (SELECT id FROM "Usuario" WHERE login = $2) OR ("entidade" IN ('Proposta','Projeto') AND ("entidadeId" IN (${propostas}) OR "entidadeId" IN (${projetos})))`, [`${PREFIXO}%`, LOGIN]);
    await c.query(`DELETE FROM "ContaReceber" WHERE "projetoId" IN (${projetos})`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "EventoAgenda" WHERE "projetoId" IN (${projetos})`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "EtapaProjeto" WHERE "projetoId" IN (${projetos})`, [`${PREFIXO}%`]);
    await apagarModelosDeTeste(c, PREFIXO);
    await c.query(`DELETE FROM "ItemPropostaMedida" WHERE "itemId" IN (SELECT id FROM "ItemProposta" WHERE "propostaId" IN (${propostas}))`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "ItemProposta" WHERE "propostaId" IN (${propostas})`, [`${PREFIXO}%`]);
    await c.query(`UPDATE "Proposta" SET "alternativaAprovadaId" = NULL WHERE id IN (${propostas})`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "PropostaParcela" WHERE "propostaId" IN (${propostas})`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "AlternativaPagamentoTotal" WHERE "alternativaId" IN (SELECT id FROM "AlternativaPagamento" WHERE "propostaId" IN (${propostas}))`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "AlternativaPagamento" WHERE "propostaId" IN (${propostas})`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "GrupoProposta" WHERE "propostaId" IN (${propostas})`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "OpcaoProposta" WHERE "propostaId" IN (${propostas})`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "Proposta" WHERE "projetoId" IN (${projetos})`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "Interacao" WHERE "projetoId" IN (${projetos})`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "Tarefa" WHERE "projetoId" IN (${projetos})`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "HistoricoFaseProjeto" WHERE "projetoId" IN (${projetos})`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "Projeto" WHERE titulo LIKE $1`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "Cliente" WHERE nome LIKE $1`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "Usuario" WHERE login = $1`, [LOGIN]);
    await c.query(`UPDATE "ContadorSequencia" SET "valor" = coalesce((SELECT max(substring("codigo" from 8)::int) FROM "Projeto" WHERE "codigo" LIKE 'P-' || extract(year from now())::text || '-%'), 0) WHERE "chave" LIKE 'projeto:%'`);
  });
}

beforeAll(async () => {
  await limpar();
  // Guarda o contador de propostas AGORA e o devolve no fim, sem condição (as propostas daqui reservam número pela regra real).
  const cfg = await prisma.configuracaoEmpresa.findUniqueOrThrow({ where: { id: "singleton" }, select: { proximoNumeroProposta: true, anoNumeracaoProposta: true } });
  contador = { proximo: cfg.proximoNumeroProposta, ano: cfg.anoNumeracaoProposta };
  await criarUsuarioDeTeste(LOGIN, "senha-de-teste-123");
  usuario = await prisma.usuario.findUniqueOrThrow({ where: { login: LOGIN }, select: { id: true, nome: true } });
  clienteId = (await prisma.cliente.create({ data: { nome: `${PREFIXO} Cliente`, tipoPessoa: "PF" } })).id;
  modeloDeTeste = await criarModeloDeTeste(prisma, PREFIXO);
});

afterAll(async () => {
  await limpar();
  await comConexao((c) => c.query(`UPDATE "ConfiguracaoEmpresa" SET "proximoNumeroProposta" = $1, "anoNumeracaoProposta" = $2 WHERE id = 'singleton'`, [contador.proximo, contador.ano]));
  await prisma.$disconnect();
});

type Montada = { projetoId: string; propostaId: string; numero: string; opcaoA: string; opcaoB: string };
const LINHAS = [
  { vezes: 3, parcelaA: 123_000, parcelaB: 150_000 },
  { vezes: 6, parcelaA: 63_000, parcelaB: 78_000 },
  { vezes: 10, parcelaA: 39_500, parcelaB: 46_000 },
];

/** Rascunho com duas opções (A: 3.480,00; B: 4.200,00) e a forma principal "À vista" 50% + 50%; com as 3 linhas do "À prazo" por padrão. */
async function montar(titulo: string, o: { comNota?: boolean; valorA?: number; linhas?: typeof LINHAS | null } = {}): Promise<Montada> {
  const valorA = o.valorA ?? 348_000;
  const m = await prisma.$transaction(async (tx) => {
    const projeto = await tx.projeto.create({ data: { codigo: await proximoCodigoDoProjeto(tx), titulo: `${PREFIXO} ${titulo}`, clienteId, status: "ELABORANDO_PROPOSTA" } });
    const { numero, sequencial, ano } = await reservarNumeroDeProposta(tx);
    const proposta = await tx.proposta.create({
      data: {
        projetoId: projeto.id,
        numero,
        numeroSequencial: sequencial,
        ano,
        data: new Date(),
        clienteNome: `${PREFIXO} Cliente`,
        comNotaFiscal: o.comNota ?? false,
        acrescimoNotaPb: 500,
        nomePagamentoPrincipal: o.linhas === null ? null : "À vista",
        modoPrazo: "TOTAL",
        prazoTotalMinDias: 20,
        prazoTotalMaxDias: 35,
        opcoes: { create: [{ nome: "Linha Suprema", ordem: 0 }, { nome: "Linha Gold", ordem: 1 }] },
        parcelas: {
          create: [
            { ordem: 1, descricao: "Sinal", percentualPb: 5000, gatilho: "CONFIRMACAO", forma: "PIX" },
            { ordem: 2, descricao: "Instalação", percentualPb: 5000, gatilho: "ENTREGA_E_INSTALACAO" },
          ],
        },
      },
      include: { opcoes: { orderBy: { ordem: "asc" } } },
    });
    const valores = [valorA, 420_000];
    for (const [i, op] of proposta.opcoes.entries()) {
      await tx.itemProposta.create({ data: { propostaId: proposta.id, opcaoId: op.id, ordem: 0, descricao: "JANELA", modoPreco: "MANUAL", valorManualCentavos: valores[i], precoTotalCentavos: valores[i], medidas: { create: [{ larguraMm: 1000, alturaMm: 1000, quantidade: 1 }] } } });
    }
    return { projetoId: projeto.id, propostaId: proposta.id, numero, opcaoA: proposta.opcoes[0].id, opcaoB: proposta.opcoes[1].id };
  });
  if (o.linhas !== null) await adicionarLinhas(m, o.linhas ?? LINHAS);
  return m;
}

/** As linhas do "À prazo" exatamente como o editor as grava: total digitado (vezes × parcela) por opção, uma parcela de 100% no cartão, repasse ligado. */
async function adicionarLinhas(m: Montada, linhas: typeof LINHAS) {
  for (const [i, l] of linhas.entries()) {
    const alt = await prisma.alternativaPagamento.create({ data: { propostaId: m.propostaId, ordem: i + 1, nome: nomeDoParcelamento(l.vezes), modoAjuste: "TOTAL_DIGITADO", repasseCartao: true } });
    const p = parcelaDoParcelamento(l.vezes);
    await prisma.propostaParcela.create({ data: { propostaId: m.propostaId, alternativaId: alt.id, ordem: 1, descricao: p.descricao, percentualPb: p.percentualPb, gatilho: "CONFIRMACAO", forma: "CARTAO_CREDITO", parcelasCartao: l.vezes } });
    await prisma.alternativaPagamentoTotal.createMany({ data: [{ alternativaId: alt.id, opcaoId: m.opcaoA, baseCentavos: l.vezes * l.parcelaA }, { alternativaId: alt.id, opcaoId: m.opcaoB, baseCentavos: l.vezes * l.parcelaB }] });
  }
}

const enviar = (propostaId: string) => prisma.$transaction((tx) => enviarProposta(tx, { usuario, propostaId }), { timeout: 30_000 });
const revisar = (origemId: string) => prisma.$transaction((tx) => copiarProposta(tx, { usuarioId: usuario.id, origemId, modo: "REVISAO" }), { timeout: 30_000 });
const aprovar = (propostaId: string, opcaoId: string, formaPagamento?: string) =>
  prisma.$transaction((tx) => aprovarProposta(comModeloDeTeste(tx, modeloDeTeste), { usuario, propostaId, opcaoId, formaPagamento, forma: "WHATSAPP", aceitaEm: ACEITE }), { timeout: 30_000 });
const desfazer = (propostaId: string) => prisma.$transaction((tx) => desfazerAprovacao(tx, { usuario, propostaId, motivo: "engano do teste" }), { timeout: 30_000 });
const proposta = (id: string) => prisma.proposta.findUniqueOrThrow({ where: { id } });
const contas = (propostaId: string) => prisma.contaReceber.findMany({ where: { propostaId, deletadoEm: null }, orderBy: { ordem: "asc" } });
const camposDoAceite = (p: Awaited<ReturnType<typeof proposta>>) => ({ alternativaAprovadaId: p.alternativaAprovadaId, referencia: p.valorReferenciaAprovadoCentavos, ajuste: p.ajusteAprovadoCentavos, nota: p.acrescimoNotaAprovadoCentavos, cartao: p.repasseCartaoAprovadoCentavos });
const snapshotDe = async (id: string) => (await proposta(id)).snapshot as unknown as ConteudoProposta;
const VAZIO = { alternativaAprovadaId: null, referencia: null, ajuste: null, nota: null, cartao: null };

describe("prazo de entrega congelado no snapshot (decisão 225)", () => {
  it("o envio grava prazo.titulo (texto novo) no snapshot; o rascunho e a revisão também saem com o texto novo", async () => {
    const m = await montar("prazo titulo");
    expect((await construirConteudo(prisma, m.propostaId)).prazo.titulo).toBe(TITULO_PRAZO_NOVO); // rascunho: montado na hora
    await enviar(m.propostaId);
    const snap = await snapshotDe(m.propostaId);
    expect(snap.prazo.titulo).toBe(TITULO_PRAZO_NOVO);
    expect(snap.prazo).toMatchObject({ modo: "TOTAL", totalMinDias: 20, totalMaxDias: 35 });
    const rev = await revisar(m.propostaId);
    expect((await construirConteudo(prisma, rev.id)).prazo.titulo).toBe(TITULO_PRAZO_NOVO);
  });

  it("o snapshot enviado NÃO é reescrito: o título que ele guarda é o do envio, mesmo se o texto do sistema mudar depois", async () => {
    const m = await montar("prazo congelado");
    await enviar(m.propostaId);
    // Simula um snapshot de antes da 3.6c (sem o campo): a leitura dele segue com o texto antigo (o PDF usa `prazo.titulo ?? antigo`).
    const snap = await snapshotDe(m.propostaId);
    const { titulo: _t, ...prazoAntigo } = snap.prazo;
    await prisma.proposta.update({ where: { id: m.propostaId }, data: { snapshot: JSON.parse(JSON.stringify({ ...snap, prazo: prazoAntigo })) } });
    expect((await snapshotDe(m.propostaId)).prazo.titulo).toBeUndefined();
    await aprovar(m.propostaId, m.opcaoA, "À vista"); // aprovar não regrava o snapshot
    expect((await snapshotDe(m.propostaId)).prazo.titulo).toBeUndefined();
  });

  it("proposta sem formas extras: snapshot sem formasPagamento (igual a antes), com o prazo.titulo novo", async () => {
    const m = await montar("sem extras", { linhas: null });
    await enviar(m.propostaId);
    const snap = await snapshotDe(m.propostaId);
    expect(snap.formasPagamento).toBeUndefined();
    expect(snap.prazo.titulo).toBe(TITULO_PRAZO_NOVO);
  });
});

describe("linhas do 'À prazo' no snapshot e na aprovação", () => {
  it("o snapshot guarda a marca do parcelamento e a parcela digitada de cada opção; a principal não tem marca", async () => {
    const m = await montar("snapshot linhas");
    await enviar(m.propostaId);
    const formas = (await snapshotDe(m.propostaId)).formasPagamento!;
    expect(formas.map((f) => f.nome)).toEqual(["À vista", "Cartão 3x", "Cartão 6x", "Cartão 10x"]);
    expect(formas[0].parcelamento).toBeUndefined();
    expect(formas.slice(1).map((f) => f.parcelamento)).toEqual([{ vezes: 3 }, { vezes: 6 }, { vezes: 10 }]);
    expect(formas[1].porOpcao.map((o) => [o.opcaoId === m.opcaoA ? "A" : "B", o.parcelaCentavos, o.totalCentavos])).toEqual([["A", 123_000, 369_000], ["B", 150_000, 450_000]]);
  });

  for (const l of LINHAS) {
    const total = l.vezes * l.parcelaA;
    it(`aprovar a linha ${l.vezes}x: valor aprovado ${total}, uma conta no cartão, repasse = acréscimo, margem sem o repasse, Vendido = total`, async () => {
      const m = await montar(`aprovar ${l.vezes}x`);
      await enviar(m.propostaId);
      const antes = await vendidoNoPeriodo(JUL);
      const r = await aprovar(m.propostaId, m.opcaoA, nomeDoParcelamento(l.vezes));
      expect(r).toMatchObject({ valorAprovadoCentavos: total, parcelasGeradas: 1, formaPagamento: nomeDoParcelamento(l.vezes) });

      const p = await proposta(m.propostaId);
      const linha = await prisma.alternativaPagamento.findFirstOrThrow({ where: { propostaId: m.propostaId, nome: nomeDoParcelamento(l.vezes) } });
      expect(p.status).toBe("APROVADA");
      expect(camposDoAceite(p)).toEqual({ alternativaAprovadaId: linha.id, referencia: 348_000, ajuste: total - 348_000, nota: 0, cartao: total - 348_000 });

      const cs = await contas(m.propostaId);
      expect(cs).toHaveLength(1);
      expect(cs[0]).toMatchObject({ valorCentavos: total, forma: "CARTAO_CREDITO", parcelasCartao: l.vezes });

      const depois = await vendidoNoPeriodo(JUL);
      expect(depois.totalCentavos - antes.totalCentavos).toBe(total);
      expect(depois.repasseDeCartaoCentavos - antes.repasseDeCartaoCentavos).toBe(total - 348_000);
      const obra = await carregarCustoDaObra(m.projetoId);
      expect(obra.receitaFechadaCentavos).toBe(total);
      expect(obra.resultado.receitaDaMargemCentavos).toBe(348_000);
      expect(obra.resultado.repasseDeCartaoCentavos).toBe(total - 348_000);
    });
  }

  it("segunda opção de produto: a parcela e o total são os da opção escolhida", async () => {
    const m = await montar("opcao B");
    await enviar(m.propostaId);
    const r = await aprovar(m.propostaId, m.opcaoB, "Cartão 6x");
    expect(r.valorAprovadoCentavos).toBe(468_000); // 6 × R$ 780,00
    expect(camposDoAceite(await proposta(m.propostaId))).toMatchObject({ referencia: 420_000, ajuste: 48_000, cartao: 48_000 });
  });

  it("igual ao que a 3.6a calcula para o mesmo total: a linha do 'À prazo' e uma forma em total digitado montada à mão dão os mesmos campos do aceite", async () => {
    const a = await montar("igual 3.6a linha");
    const b = await montar("igual 3.6a mao", { linhas: [] });
    // Forma "à moda 3.6a": outro nome, mesma forma de gravar, mesmo total (3 × R$ 1.230,00 = R$ 3.690,00).
    const alt = await prisma.alternativaPagamento.create({ data: { propostaId: b.propostaId, ordem: 1, nome: "Três vezes", modoAjuste: "TOTAL_DIGITADO", repasseCartao: true } });
    await prisma.propostaParcela.create({ data: { propostaId: b.propostaId, alternativaId: alt.id, ordem: 1, descricao: "No cartão", percentualPb: 10000, gatilho: "CONFIRMACAO", forma: "CARTAO_CREDITO", parcelasCartao: 3 } });
    await prisma.alternativaPagamentoTotal.createMany({ data: [{ alternativaId: alt.id, opcaoId: b.opcaoA, baseCentavos: 369_000 }, { alternativaId: alt.id, opcaoId: b.opcaoB, baseCentavos: 450_000 }] });
    await enviar(a.propostaId);
    await enviar(b.propostaId);
    const ra = await aprovar(a.propostaId, a.opcaoA, "Cartão 3x");
    const rb = await aprovar(b.propostaId, b.opcaoA, "Três vezes");
    expect(ra.valorAprovadoCentavos).toBe(rb.valorAprovadoCentavos);
    const { alternativaAprovadaId: _x, ...ca } = camposDoAceite(await proposta(a.propostaId));
    const { alternativaAprovadaId: _y, ...cb } = camposDoAceite(await proposta(b.propostaId));
    expect(ca).toEqual(cb);
    expect((await contas(a.propostaId)).map((c) => [c.valorCentavos, c.forma, c.parcelasCartao])).toEqual((await contas(b.propostaId)).map((c) => [c.valorCentavos, c.forma, c.parcelasCartao]));
  });

  it("com nota fiscal: a parcela digitada é ANTES da nota; a nota vem por último sobre o total e o repasse de cartão é só o acréscimo", async () => {
    // Item de R$ 3.000,00; 3x R$ 1.000,04 = R$ 3.000,12 (acréscimo de cartão R$ 0,12); nota 5% = R$ 150,01; total R$ 3.150,13.
    const m = await montar("com nota", { comNota: true, valorA: 300_000, linhas: [{ vezes: 3, parcelaA: 100_004, parcelaB: 150_000 }] });
    await enviar(m.propostaId);
    const r = await aprovar(m.propostaId, m.opcaoA, "Cartão 3x");
    expect(r.valorAprovadoCentavos).toBe(315_013);
    expect(camposDoAceite(await proposta(m.propostaId))).toMatchObject({ referencia: 300_000, ajuste: 12, nota: 15_001, cartao: 12 });
    expect((await contas(m.propostaId)).map((c) => c.valorCentavos)).toEqual([315_013]);
    const obra = await carregarCustoDaObra(m.projetoId);
    expect(obra.resultado.receitaDaMargemCentavos).toBe(300_000);
    expect(obra.resultado.repasseDeImpostoCentavos).toBe(15_001);
    expect(obra.resultado.repasseDeCartaoCentavos).toBe(12);
  });

  it("sem formas extras: igual a antes (valor da opção, cronograma congelado, repasse zero)", async () => {
    const m = await montar("igual antes", { linhas: null, comNota: true });
    await enviar(m.propostaId);
    const r = await aprovar(m.propostaId, m.opcaoA);
    expect(r).toMatchObject({ valorAprovadoCentavos: 365_400, parcelasGeradas: 2, formaPagamento: null });
    expect(camposDoAceite(await proposta(m.propostaId))).toEqual({ alternativaAprovadaId: null, referencia: 348_000, ajuste: 0, nota: 17_400, cartao: 0 });
  });

  it("a forma é obrigatória quando há linhas no 'À prazo': nada é gravado sem ela", async () => {
    const m = await montar("obrigatoria");
    await enviar(m.propostaId);
    await expect(aprovar(m.propostaId, m.opcaoA)).rejects.toThrow(/Escolha a forma de pagamento/);
    expect(camposDoAceite(await proposta(m.propostaId))).toEqual(VAZIO);
    expect(await contas(m.propostaId)).toHaveLength(0);
  });
});

describe("revisão, desfazer e troca com as linhas do 'À prazo'", () => {
  it("criar revisão copia as linhas (nome, parcela de 100% no cartão, totais por opção) e a revisão enviada congela a marca", async () => {
    const m = await montar("revisao copia");
    await enviar(m.propostaId);
    const rev = await revisar(m.propostaId);
    const alts = await prisma.alternativaPagamento.findMany({ where: { propostaId: rev.id, deletadoEm: null }, orderBy: { ordem: "asc" }, include: { parcelas: true, totais: true } });
    expect(alts.map((a) => a.nome)).toEqual(["Cartão 3x", "Cartão 6x", "Cartão 10x"]);
    for (const [i, a] of alts.entries()) {
      expect(a).toMatchObject({ modoAjuste: "TOTAL_DIGITADO", repasseCartao: true });
      expect(a.parcelas.map((p) => [p.percentualPb, p.forma, p.parcelasCartao])).toEqual([[10000, "CARTAO_CREDITO", LINHAS[i].vezes]]);
      expect(a.totais.map((t) => t.baseCentavos).sort((x, y) => x - y)).toEqual([LINHAS[i].vezes * LINHAS[i].parcelaA, LINHAS[i].vezes * LINHAS[i].parcelaB]);
    }
    await enviar(rev.id);
    const snap = await snapshotDe(rev.id);
    const formas = snap.formasPagamento!;
    expect(formas.slice(1).map((f) => f.parcelamento)).toEqual([{ vezes: 3 }, { vezes: 6 }, { vezes: 10 }]);
    // "Cartão 6x" da revisão congela a parcela digitada de CADA opção (Linha Suprema: R$ 630,00; Linha Gold: R$ 780,00).
    expect(formas[2].nome).toBe("Cartão 6x");
    expect(formas[2].porOpcao.map((o) => [snap.opcoes.find((x) => x.id === o.opcaoId)?.nome, o.parcelaCentavos])).toEqual(expect.arrayContaining([["Linha Suprema", 63_000], ["Linha Gold", 78_000]]));
  });

  it("desfazer limpa o aceite; reaprovar com OUTRA linha dá o resultado de uma aprovação limpa e a venda desfeita não conta", async () => {
    const m = await montar("desfazer");
    await enviar(m.propostaId);
    const antes = await vendidoNoPeriodo(JUL);
    await aprovar(m.propostaId, m.opcaoA, "Cartão 3x");
    expect((await vendidoNoPeriodo(JUL)).totalCentavos - antes.totalCentavos).toBe(369_000);

    await desfazer(m.propostaId);
    const d = await proposta(m.propostaId);
    expect(d.status).toBe("ENVIADA");
    expect(camposDoAceite(d)).toEqual(VAZIO);
    expect(await contas(m.propostaId)).toHaveLength(0);
    const livre = await vendidoNoPeriodo(JUL);
    expect(livre.totalCentavos).toBe(antes.totalCentavos);
    expect(livre.repasseDeCartaoCentavos).toBe(antes.repasseDeCartaoCentavos);

    await aprovar(m.propostaId, m.opcaoA, "Cartão 10x");
    expect(camposDoAceite(await proposta(m.propostaId))).toMatchObject({ referencia: 348_000, ajuste: 47_000, cartao: 47_000 });
    expect((await contas(m.propostaId)).map((c) => [c.valorCentavos, c.parcelasCartao])).toEqual([[395_000, 10]]);
    const fim = await vendidoNoPeriodo(JUL);
    expect(fim.totalCentavos - antes.totalCentavos).toBe(395_000);
    expect(fim.repasseDeCartaoCentavos - antes.repasseDeCartaoCentavos).toBe(47_000);
  });

  const trocar = (deId: string, paraId: string, opcaoId: string, formaPagamento?: string) =>
    prisma.$transaction((tx) => trocarAprovacao(comModeloDeTeste(tx, modeloDeTeste), { usuario, deId, paraId, opcaoId, formaPagamento, forma: "WHATSAPP", aceitaEm: ACEITE, motivo: "o cliente fechou a revisão" }), { timeout: 30_000 });

  it("trocar de revisão: o nome gerado é estável (mesmo número de parcelas, mesmo nome), então a forma casa sozinha e a linha passa a ser a da revisão", async () => {
    const m = await montar("troca casa");
    await enviar(m.propostaId);
    const rev = await revisar(m.propostaId);
    await aprovar(m.propostaId, m.opcaoA, "Cartão 6x");
    expect((await proposta(rev.id)).status).toBe("SUBSTITUIDA");
    const opcaoRev = (await prisma.opcaoProposta.findFirstOrThrow({ where: { propostaId: rev.id, nome: "Linha Suprema" } })).id;

    const previa = await previaDaTroca(prisma, { deId: m.propostaId, paraId: rev.id });
    expect(previa.formas.map((f) => f.nome)).toEqual(["À vista", "Cartão 3x", "Cartão 6x", "Cartão 10x"]);
    expect(previa.formaEscolhida).toBe("Cartão 6x");
    expect(previa.parcelas.depois[0].valorCentavos).toBe(378_000);

    const r = await trocar(m.propostaId, rev.id, opcaoRev, "Cartão 6x");
    expect(r.valorAprovadoCentavos).toBe(378_000);
    const nova = await proposta(rev.id);
    expect(nova.status).toBe("APROVADA");
    expect((await prisma.alternativaPagamento.findUniqueOrThrow({ where: { id: nova.alternativaAprovadaId! } })).propostaId).toBe(rev.id);
    expect(camposDoAceite(nova)).toMatchObject({ referencia: 348_000, ajuste: 30_000, cartao: 30_000 });
    expect(camposDoAceite(await proposta(m.propostaId))).toEqual(VAZIO);
    expect((await contas(rev.id)).map((c) => c.valorCentavos)).toEqual([378_000]);
    expect(await contas(m.propostaId)).toHaveLength(0);
  });
});

describe("concorrência", () => {
  it("duas aprovações ao mesmo tempo com linhas diferentes do 'À prazo': só uma vale e o estado fica coerente", async () => {
    const m = await montar("concorrencia");
    await enviar(m.propostaId);
    const resultados = await Promise.allSettled([aprovar(m.propostaId, m.opcaoA, "Cartão 3x"), aprovar(m.propostaId, m.opcaoA, "Cartão 10x")]);
    expect(resultados.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const perdeu = resultados.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(String(perdeu.reason)).toMatch(/já foi aprovada|Outra revisão/);
    const p = await proposta(m.propostaId);
    expect(p.status).toBe("APROVADA");
    const cs = await contas(m.propostaId);
    expect(cs).toHaveLength(1);
    expect(cs[0].valorCentavos).toBe(p.valorAprovadoCentavos);
    expect([369_000, 395_000]).toContain(p.valorAprovadoCentavos);
    expect(p.repasseCartaoAprovadoCentavos).toBe(p.valorAprovadoCentavos! - 348_000);
  }, 60_000);
});
