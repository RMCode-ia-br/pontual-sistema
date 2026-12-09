import { describe, expect, it } from "vitest";

import { lerRecebimento, recebimentoSchema } from "@/modules/compras/schemas";

/** Leitura do formulário de recebimento com a conferência por peça: texto vira número inteiro, nunca "zero em silêncio". */
const base = { compraId: "c1", data: "2026-11-19", observacao: "", gerarConta: false, contaVencimento: "", contaParcelas: "", contaCategoriaId: "", contaForma: "" };
const linha = (extra: Record<string, unknown>) => ({ itemCompraId: "i1", quantidade: "", ...extra });
const ler = (itens: unknown[]) => {
  const d = recebimentoSchema.parse({ ...base, itens });
  return lerRecebimento(d);
};

describe("recebimento: leitura da conferência por peça", () => {
  it("lê peças certas, com problema (cobrado ou não), faltas e o pedido de reposição", () => {
    const r = ler([linha({ pecasCertas: "2", pecasComProblema: "1", problemaCobrar: false, problema: "PECA_QUEBRADA", problemaObs: " caiu ", pecasFaltaram: "", abrirReposicao: true, reposicaoFornecedorId: null })]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.entrada.itens).toEqual([
      { itemCompraId: "i1", quantidadeCompraMilesimos: 0, pecas: { certas: 2, comProblema: 1, cobrarProblema: false, problema: "PECA_QUEBRADA", problemaObs: "caiu", faltaram: 0, abrirReposicao: { fornecedorId: null } } },
    ]);
  });

  it("vazio vale zero e linha sem nada agora não entra; sem nenhuma linha com algo é recusado", () => {
    const r = ler([linha({ pecasCertas: "", pecasComProblema: "", pecasFaltaram: "" }), linha({ itemCompraId: "i2", pecasCertas: "1" })]);
    expect(r.ok && r.entrada.itens.map((x) => x.itemCompraId)).toEqual(["i2"]);
    const vazio = ler([linha({ pecasCertas: "0", pecasComProblema: "0", pecasFaltaram: "0" })]);
    expect(vazio.ok).toBe(false);
  });

  it("recusa texto que não é número inteiro, em vez de ler como zero", () => {
    for (const ruim of ["1,5", "1.5", "abc", "-1", "2p"]) {
      const r = ler([linha({ pecasCertas: ruim })]);
      expect(r.ok, ruim).toBe(false);
      if (!r.ok) expect(Object.keys(r.campos)).toContain("item:0:certas");
    }
    const r2 = ler([linha({ pecasCertas: "1", pecasFaltaram: "x" })]);
    expect(r2.ok).toBe(false);
  });

  it("o schema é estrito: campo desconhecido e problema fora da lista são recusados", () => {
    expect(recebimentoSchema.safeParse({ ...base, itens: [linha({ pecasCertas: "1" })], extra: 1 }).success).toBe(false);
    expect(recebimentoSchema.safeParse({ ...base, itens: [linha({ pecasCertas: "1", campoNovo: "x" })] }).success).toBe(false);
    expect(recebimentoSchema.safeParse({ ...base, itens: [linha({ pecasComProblema: "1", problema: "MEDIDA_CORRIGIDA" })] }).success).toBe(false);
    expect(recebimentoSchema.safeParse({ ...base, itens: [linha({ pecasComProblema: "1", problema: "QUEBRADA" })] }).success).toBe(false);
  });

  it("linha comum continua lida por quantidade (sem conferência por peça)", () => {
    const r = ler([linha({ quantidade: "2,5", valorTotal: "195,00" })]);
    expect(r.ok && r.entrada.itens[0]).toMatchObject({ itemCompraId: "i1", quantidadeCompraMilesimos: 2500, valorTotalCentavos: 19500 });
  });
});
