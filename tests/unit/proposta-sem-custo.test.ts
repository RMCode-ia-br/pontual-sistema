import { describe, expect, it } from "vitest";

import { semCustoNaProposta, type PropostaSer } from "@/modules/propostas/tipos";

/**
 * Fase 7C (revisão sênior, achado 2): sem "ver custo e margem" o editor da proposta não recebe custo estimado,
 * custo de material informado nem markup. O dado sai do servidor, não é só escondido na tela.
 */
describe("semCustoNaProposta", () => {
  const base = {
    id: "p",
    markupPb: 8000,
    opcoes: [{ id: "o1", custoMaterialInformadoCentavos: 12345, titulo: "A" }],
    itens: [{ id: "i1", markupPb: 10000, custoEstimadoCentavos: 5000, custoMaterialInformadoCentavos: 900, precoCentavos: 20000 }],
  } as unknown as PropostaSer;

  it("zera custo e markup da proposta, das opções e dos itens, e mantém o preço", () => {
    const r = semCustoNaProposta(base);
    expect(r.markupPb).toBeNull();
    expect(r.opcoes[0].custoMaterialInformadoCentavos).toBeNull();
    expect(r.itens[0].markupPb).toBeNull();
    expect(r.itens[0].custoEstimadoCentavos).toBeNull();
    expect(r.itens[0].custoMaterialInformadoCentavos).toBeNull();
    expect((r.itens[0] as unknown as { precoCentavos: number }).precoCentavos).toBe(20000);
    expect(JSON.stringify(r)).not.toMatch(/12345|5000,|8000/);
  });

  it("não altera o objeto original", () => {
    semCustoNaProposta(base);
    expect(base.markupPb).toBe(8000);
  });
});
