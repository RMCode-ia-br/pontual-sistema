import { describe, expect, it } from "vitest";

import { montarFormasDePagamento, nomeDoParcelamento, parcelaDoParcelamento, type FormaExtraEntrada } from "@/lib/dominio/alternativas-pagamento";
import { compararRevisoes } from "@/lib/dominio/ciclo-proposta";
import { formasParaComparar } from "@/modules/propostas/comparacao";
import type { ConteudoProposta } from "@/modules/propostas/conteudo";

import { conteudoDeExemplo } from "./fixtures-proposta";

/** Revisão sênior 3.6c: a comparação mostra a parcela que o CLIENTE paga (com a nota), a mesma do PDF e do aceite. */
const linha = (vezes: number, parcelaCentavos: number, opcaoId: string): FormaExtraEntrada => ({
  nome: nomeDoParcelamento(vezes), modoAjuste: "TOTAL_DIGITADO", ajustePb: 0, repasseCartao: true, textoLivre: null, parcelas: [parcelaDoParcelamento(vezes)],
  totais: [{ opcaoId, baseCentavos: vezes * parcelaCentavos }],
});

function proposta(comNota: boolean, parcelaCentavos: number): ConteudoProposta {
  const c = conteudoDeExemplo([{ descricao: "JANELA", valorCentavos: 348_000 }], [{ nome: "Opção 1" }], { comNotaFiscal: comNota });
  const o = c.opcoes[0];
  const r = montarFormasDePagamento({
    nomePrincipal: "À vista",
    principal: { textoLivre: null, parcelas: [{ descricao: "Sinal", percentualPb: 10000, gatilho: "CONFIRMACAO", forma: "PIX", diasApos: null, dataFixa: null, parcelasCartao: null }] },
    extras: [linha(3, parcelaCentavos, o.id)],
    opcoes: [{ id: o.id, nome: o.nome, baseCentavos: o.totais.itensCentavos, acrescimoNotaCentavos: o.totais.acrescimoNotaCentavos, totalCentavos: o.totais.totalCentavos }],
    comNotaFiscal: comNota,
    acrescimoNotaPb: c.acrescimoNotaPb,
  });
  if (!r.ok) throw new Error(r.problemas.join(" "));
  c.formasPagamento = r.formas;
  return c;
}

const comparavel = (c: ConteudoProposta) => ({ numero: c.numero, revisao: c.revisao, comNotaFiscal: c.comNotaFiscal, opcoes: [], formas: formasParaComparar(c) });

describe("formasParaComparar", () => {
  it("sem nota: a parcela comparável é a digitada", () => {
    const f = formasParaComparar(proposta(false, 123_000)).find((x) => x.nome === "Cartão 3x")!;
    expect(f.parcelamento).toBe(true);
    expect(f.totais[0]).toMatchObject({ totalCentavos: 369_000, parcelaCentavos: 123_000 });
  });

  it("COM nota (5%): a parcela comparável é a que o cliente paga, R$ 1.291,50 (e não os R$ 1.230,00 de antes da nota)", () => {
    const f = formasParaComparar(proposta(true, 123_000)).find((x) => x.nome === "Cartão 3x")!;
    expect(f.totais[0]).toMatchObject({ totalCentavos: 387_450, parcelaCentavos: 129_150 });
    expect(3 * 129_150).toBe(f.totais[0].totalCentavos);
  });

  it("a diferença entre revisões com nota mostra as parcelas do PDF (1.291,50 → 1.365,00), coerentes com o total", () => {
    const r = compararRevisoes(comparavel(proposta(true, 123_000)), comparavel(proposta(true, 130_000)));
    const m = r.formas.find((f) => f.nome === "Cartão 3x")!.mudancas[0];
    expect(m).toMatchObject({ antesCentavos: 387_450, depoisCentavos: 409_500, parcelaAntesCentavos: 129_150, parcelaDepoisCentavos: 136_500 });
  });

  it("snapshot antigo (sem marca de parcelamento): sem parcela, só o total", () => {
    const c = proposta(false, 123_000);
    c.formasPagamento = c.formasPagamento!.map(({ parcelamento: _p, porOpcao, ...f }) => ({ ...f, porOpcao: porOpcao.map(({ parcelaCentavos: _q, ...t }) => t) }));
    const f = formasParaComparar(c).find((x) => x.nome === "Cartão 3x")!;
    expect(f.parcelamento).toBe(false);
    expect(f.totais[0].parcelaCentavos).toBeNull();
  });
});
