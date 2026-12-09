import { describe, expect, it } from "vitest";

import { dataDoPedido, montarTextoDoPedido } from "../../src/lib/dominio/texto-pedido-compra";

describe("texto do pedido de compra", () => {
  it("lista os itens com quantidade, detalhes e preço só quando informado; usa o nome da empresa de Configurações", () => {
    const t = montarTextoDoPedido({
      empresa: "Pontual",
      fornecedor: "Vidraçaria X",
      numero: "C-0004",
      itens: [
        { descricao: "Vidro temperado 8 mm", quantidade: "2", unidade: "un", detalhe: "1180 × 980 mm · Temperado", preco: "R$ 195,00" },
        { descricao: "Perfil 25", quantidade: "30", unidade: "kg", detalhe: null, preco: null },
      ],
      previsaoEntrega: "01/12/2026",
      condicoes: "28 dias",
      observacao: null,
    });
    expect(t).toBe(
      [
        "Olá! Segue o pedido C-0004 da Pontual:",
        "",
        "1. Vidro temperado 8 mm — 2 un (1180 × 980 mm · Temperado · R$ 195,00 por un)",
        "2. Perfil 25 — 30 kg",
        "",
        "Previsão de entrega: 01/12/2026",
        "Condições: 28 dias",
        "",
        "Pode confirmar o recebimento e o prazo? Obrigado!",
      ].join("\n"),
    );
  });

  it("sem empresa, previsão, condições e observação, não inventa nada", () => {
    const t = montarTextoDoPedido({ empresa: null, fornecedor: "Y", numero: "C-0001", itens: [{ descricao: "Roldana", quantidade: "10", unidade: "un", detalhe: null, preco: null }], previsaoEntrega: null, condicoes: null, observacao: null });
    expect(t).not.toMatch(/Previsão|Condições|Obs\./);
    expect(t.startsWith("Olá! Segue o pedido C-0001:")).toBe(true);
  });
});

describe("data do pedido (fuso de São Paulo)", () => {
  it("mantém a data informada", () => {
    expect(dataDoPedido("2026-03-05", new Date("2026-03-10T12:00:00Z"))).toBe("2026-03-05");
  });

  // São Paulo é UTC−3: às 21h, 22h e 23h59 locais o dia em UTC já é o seguinte.
  it.each([
    ["21h", "2026-03-11T00:00:00Z"],
    ["22h", "2026-03-11T01:00:00Z"],
    ["23h59", "2026-03-11T02:59:00Z"],
  ])("sem data informada, às %s de 10/03 em São Paulo a data é 10/03 (não o dia seguinte em UTC)", (_hora, instante) => {
    expect(dataDoPedido(null, new Date(instante))).toBe("2026-03-10");
  });

  it("à 00h01 do dia 11 em São Paulo a data é 11/03", () => {
    expect(dataDoPedido(null, new Date("2026-03-11T03:01:00Z"))).toBe("2026-03-11");
  });
});

// ---- Revisão sênior das compras de vidro: texto do pedido ao fornecedor ----
import { detalheDaLinhaDoPedido, quantidadeDaLinhaDoPedido, subtotalDaLinhaDoPedidoCentavos, unidadeDoPedido, type LinhaDoPedido } from "@/lib/dominio/texto-pedido-compra";

/** O `formatarMoeda` usa espaço inseparável (U+00A0) entre R$ e o valor: o texto esperado é escrito com espaço comum. */
const semNbsp = (texto: string | null): string => (texto ?? "").split(String.fromCharCode(160)).join(" ");

describe("pedido de vidro por peça: o fornecedor entende a linha sem refazer a conta", () => {
  const vidro: LinhaDoPedido = { produtoId: null, descricao: "Vidro", unidadeCompra: "M2", quantidadeMilesimos: 3_040, precoUnitarioCentavos: 10_000, larguraMm: 1515, alturaMm: 1003, espessuraMm: 8, tipoVidro: "Temperado", beneficiamentos: null, pecas: 2, m2CobradoPecaMilesimos: 1_520, peliculaCentavos: 5_000 };

  it("na linha de vidro por peça o m² é 'm²' (nunca 'm2'); material em M2 e as demais unidades continuam em minúsculas, como sempre", () => {
    expect(unidadeDoPedido("M2", true)).toBe("m²");
    expect(unidadeDoPedido("M2")).toBe("m2"); // linha de material em m² (ou vidro antigo): o texto não muda
    expect(unidadeDoPedido("M2", false)).toBe("m2");
    expect(unidadeDoPedido("UN")).toBe("un");
    expect(unidadeDoPedido("KG")).toBe("kg");
    expect(unidadeDoPedido("M")).toBe("m");
    expect(unidadeDoPedido("BARRA")).toBe("barra");
  });

  it("a quantidade do vidro vem com 3 casas, como o m² cobrado por peça; a das demais linhas, como sempre", () => {
    expect(quantidadeDaLinhaDoPedido(vidro)).toBe("3,040");
    expect(quantidadeDaLinhaDoPedido({ pecas: null, quantidadeMilesimos: 2_500 })).toBe("2,5");
  });

  it("o detalhe traz peças, medida real, espessura, tipo, m² cobrado por peça e a película como VALOR DA LINHA", () => {
    expect(semNbsp(detalheDaLinhaDoPedido(vidro))).toBe("2 peças · 1515 × 1003 mm · 8 mm · Temperado · 1,520 m² cobrados por peça · película (valor da linha) R$ 50,00");
    expect(detalheDaLinhaDoPedido({ ...vidro, pecas: 1, peliculaCentavos: null })).toBe("1 peça · 1515 × 1003 mm · 8 mm · Temperado · 1,520 m² cobrados por peça");
  });

  it("sem preço do m² a linha é 'sem preço': a película não aparece (nenhum valor solto numa linha sem preço)", () => {
    const semPreco = { ...vidro, precoUnitarioCentavos: null };
    expect(detalheDaLinhaDoPedido(semPreco)).not.toMatch(/película|R\$/);
    expect(subtotalDaLinhaDoPedidoCentavos(semPreco)).toBeNull();
  });

  it("o subtotal da linha inclui a película e bate com a regra do vidro (3,040 m² × R$ 100,00 + R$ 50,00 = R$ 354,00)", () => {
    expect(subtotalDaLinhaDoPedidoCentavos(vidro)).toBe(35_400);
    expect(subtotalDaLinhaDoPedidoCentavos({ quantidadeMilesimos: 10_000, precoUnitarioCentavos: 1_200, peliculaCentavos: null })).toBe(12_000);
  });

  it("a mensagem do WhatsApp mostra a quantidade em m², o preço do m², a película e o total da linha", () => {
    const texto = montarTextoDoPedido({
      empresa: "Pontual",
      fornecedor: "Vidraçaria X",
      numero: "C-0123",
      itens: [{ descricao: "Vidro temperado", quantidade: quantidadeDaLinhaDoPedido(vidro), unidade: unidadeDoPedido("M2", true), detalhe: detalheDaLinhaDoPedido(vidro), preco: "R$ 100,00", subtotal: "R$ 354,00" }],
      previsaoEntrega: null,
      condicoes: null,
      observacao: null,
    });
    expect(semNbsp(texto)).toContain("1. Vidro temperado — 3,040 m² (2 peças · 1515 × 1003 mm · 8 mm · Temperado · 1,520 m² cobrados por peça · película (valor da linha) R$ 50,00 · R$ 100,00 por m² · total da linha R$ 354,00)");
    expect(texto).not.toMatch(/m2/);
  });
});

describe("pedido de material comum (como a compra real C-0050): o texto NÃO muda nenhum caractere", () => {
  const perfil: LinhaDoPedido = { produtoId: "p1", descricao: "Perfil", unidadeCompra: "M", quantidadeMilesimos: 12_500, precoUnitarioCentavos: 2_345, larguraMm: null, alturaMm: null, espessuraMm: null, tipoVidro: null, beneficiamentos: null, pecas: null, m2CobradoPecaMilesimos: null, peliculaCentavos: null };

  it("quantidade, unidade, detalhe e subtotal são os de sempre", () => {
    expect(quantidadeDaLinhaDoPedido(perfil)).toBe("12,5");
    expect(unidadeDoPedido(perfil.unidadeCompra)).toBe("m");
    expect(detalheDaLinhaDoPedido(perfil)).toBe("Perfil");
    expect(subtotalDaLinhaDoPedidoCentavos(perfil)).toBe(29_313); // round(12,5 × 23,45) = 293,125 → 293,13
  });

  it("a linha de material não ganha 'total da linha' na mensagem (só o vidro por peça)", () => {
    const texto = montarTextoDoPedido({ empresa: null, fornecedor: "F", numero: "C-0050", itens: [{ descricao: "Perfil", quantidade: "12,5", unidade: "m", detalhe: null, preco: "R$ 23,45" }], previsaoEntrega: null, condicoes: null, observacao: null });
    expect(texto).toContain("1. Perfil — 12,5 m (R$ 23,45 por m)");
    expect(texto).not.toContain("total da linha");
  });
});
