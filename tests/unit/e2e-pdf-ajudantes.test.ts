import { describe, expect, it } from "vitest";

import { normalizarTexto } from "../e2e/pdf-ajudantes";

/**
 * Prova do helper do E2E SEM banco: o trecho dos termos comerciais como o pdfjs o devolveu na rodada de 07/12/2026 (só o que
 * interessa, dados fictícios; cada pedaço do PDF separado por espaço, "03 x de", " ;" e " )" soltos).
 */
const DO_PDFJS =
  "TERMOS COMERCIAIS 1.0 FORMA DE PAGAMENTO: À VISTA 50% ( R$ 6.400,00) — SINAL — PIX ; 50% ( R$ 6.400,00) — ENTREGA E INSTALAÇÃO — PIX ; VALOR TOTAL R$ 12.800,00 " +
  "À PRAZO 03 x de R$ 4.480,00 – CARTÃO DE CRÉDITO ; Total R$ 13.440,00 06 x de R$ 2.300,00 – CARTÃO DE CRÉDITO ; Total R$ 13.800,00 " +
  "10 x de R$ 1.408,00 – CARTÃO DE CRÉDITO ; Total R$ 14.080,00 • PRAZO DE ENTREGA (APÓS CONFIRMAÇÃO DO PEDIDO): Prazo total de 35 dias úteis ; • Validade da proposta: Até alteração dos fornecedores.";

const linhas = [
  "03x de R$ 4.480,00 – CARTÃO DE CRÉDITO; Total R$ 13.440,00",
  "06x de R$ 2.300,00 – CARTÃO DE CRÉDITO; Total R$ 13.800,00",
  "10x de R$ 1.408,00 – CARTÃO DE CRÉDITO; Total R$ 14.080,00",
];

describe("normalizarTexto: o texto do pdfjs e o esperado do teste chegam ao mesmo formato", () => {
  const lido = normalizarTexto(DO_PDFJS);

  it("as três linhas do À PRAZO (parcela e total) e o prazo são achados pelo texto esperado, escrito como a proposta imprime", () => {
    for (const l of linhas) expect(lido).toContain(normalizarTexto(l));
    expect(lido).toContain(normalizarTexto("À PRAZO 03x de R$ 4.480,00"));
    expect(lido).toContain(normalizarTexto("PRAZO DE ENTREGA (APÓS CONFIRMAÇÃO DO PEDIDO): Prazo total de 35 dias úteis;"));
    expect(lido).toContain(normalizarTexto("50% (R$ 6.400,00) — SINAL — PIX; 50% (R$ 6.400,00) — ENTREGA E INSTALAÇÃO — PIX; VALOR TOTAL R$ 12.800,00"));
    expect(lido.match(/À PRAZO/g)).toHaveLength(1);
  });

  it("FALHA se o TOTAL de uma linha estiver errado (13.800,00 → 13.900,00)", () => {
    const errado = normalizarTexto(DO_PDFJS.replace("Total R$ 13.800,00", "Total R$ 13.900,00"));
    expect(errado).not.toContain(normalizarTexto(linhas[1]));
    expect(errado).toContain(normalizarTexto(linhas[0])); // as outras linhas seguem achadas: o erro é só dessa
    expect(errado).toContain(normalizarTexto(linhas[2]));
  });

  it("FALHA se a PARCELA de uma linha estiver errada (2.300,00 → 2.400,00) ou o número de parcelas trocado", () => {
    expect(normalizarTexto(DO_PDFJS.replace("06 x de R$ 2.300,00", "06 x de R$ 2.400,00"))).not.toContain(normalizarTexto(linhas[1]));
    expect(normalizarTexto(DO_PDFJS.replace("06 x de R$ 2.300,00", "05 x de R$ 2.300,00"))).not.toContain(normalizarTexto(linhas[1]));
  });

  it("FALHA se o total de uma linha vier colado na parcela de OUTRA (a linha e o total andam juntos)", () => {
    const trocado = normalizarTexto(DO_PDFJS.replace("Total R$ 13.440,00 06 x", "Total R$ 13.800,00 06 x").replace("CRÉDITO ; Total R$ 13.800,00 10 x", "CRÉDITO ; Total R$ 13.440,00 10 x"));
    expect(trocado).not.toContain(normalizarTexto(linhas[0]));
    expect(trocado).not.toContain(normalizarTexto(linhas[1]));
  });

  it("FALHA se o prazo antigo aparecer no lugar do novo", () => {
    const antigo = normalizarTexto(DO_PDFJS.replace("APÓS CONFIRMAÇÃO DO PEDIDO", "APÓS MEDIÇÃO EXATA PARA PRODUÇÃO"));
    expect(antigo).not.toContain(normalizarTexto("PRAZO DE ENTREGA (APÓS CONFIRMAÇÃO DO PEDIDO):"));
  });

  it("'10 X NO CARTÃO' (título do quadro em maiúsculas) vira '10X NO CARTÃO'; 'X' entre medidas, seguido de número, NÃO muda", () => {
    expect(normalizarTexto("10 X NO CARTÃO 10x de R$ 1.408,00")).toBe("10X NO CARTÃO 10x de R$ 1.408,00");
    expect(normalizarTexto("06 X CARTÃO DE CRÉDITO")).toBe("06X CARTÃO DE CRÉDITO");
    // medidas: o 'X' separa largura e altura e vem seguido de NÚMERO (ou o 'X' é seguido de ' =' etc.)
    expect(normalizarTexto("MED. 2000 X 1200 = 01")).toBe("MED. 2000 X 1200 = 01");
    expect(normalizarTexto("MED. 2000 X 1200 = 01 1500 X 800 = 02 LOCAL")).toBe("MED. 2000 X 1200 = 01 1500 X 800 = 02 LOCAL");
    expect(normalizarTexto("JANELA 1000 X 1000 X 3 FOLHAS")).toBe("JANELA 1000 X 1000 X 3 FOLHAS");
    // o texto do PDF e o esperado chegam ao mesmo formato
    expect(normalizarTexto("10 X NO CARTÃO")).toBe(normalizarTexto("10X NO CARTÃO"));
  });

  it("só mexe em espaços: valores, medidas ('2000 X 1200') e o texto já normalizado não mudam", () => {
    expect(normalizarTexto("R$ 1.234,56   total")).toBe("R$ 1.234,56 total");
    expect(normalizarTexto("MED. 2000 X 1200 = 01")).toBe("MED. 2000 X 1200 = 01");
    expect(normalizarTexto("12 x de R$ 100,00")).toBe("12x de R$ 100,00");
    const uma = normalizarTexto(DO_PDFJS);
    expect(normalizarTexto(uma)).toBe(uma); // aplicar duas vezes não muda nada
  });
});
