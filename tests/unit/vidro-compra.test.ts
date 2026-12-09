import { describe, expect, it } from "vitest";

import { totalDoPedido } from "@/lib/dominio/compras";
import {
  areaRealMilesimosM2,
  chaveDaPeca,
  conferirPedidoDeReposicao,
  cobradoMenorQueAreaReal,
  conferirLinhaDeVidro,
  dividirMeioParaCima,
  formatarM2,
  peliculaAposRetirarPecasCentavos,
  quantidadeDaLinhaMilesimos,
  totalDaLinhaDeVidroCentavos,
  valorDaEntregaDeVidroCentavos,
} from "@/lib/dominio/vidro-compra";

describe("área real da peça (referência; o sistema não calcula arredondamento do fornecedor)", () => {
  it("L × A em milésimos de m², sem arredondar para múltiplo de 10 cm nem presumir folga", () => {
    expect(areaRealMilesimosM2(1000, 1000)).toBe(1000);
    expect(areaRealMilesimosM2(1180, 980)).toBe(1156); // 1,1564 m²
    // O exemplo do fornecedor: 1,51 m viraria 1,60 m na cobrança; a área REAL continua a de 1,51 (nada de arredondar sozinho).
    expect(areaRealMilesimosM2(1510, 1000)).toBe(1510);
    expect(areaRealMilesimosM2(1515, 1003)).toBe(1520); // 1,519545 → 3ª casa
  });

  it("meio milésimo arredonda para cima; medida ausente ou inválida = sem área", () => {
    expect(areaRealMilesimosM2(1001, 1500)).toBe(1502); // 1,5015 → 1,502
    expect(areaRealMilesimosM2(null, 1000)).toBeNull();
    expect(areaRealMilesimosM2(1000, undefined)).toBeNull();
    expect(areaRealMilesimosM2(0, 1000)).toBeNull();
    expect(areaRealMilesimosM2(-5, 1000)).toBeNull();
    expect(areaRealMilesimosM2(1000.5, 1000)).toBeNull();
  });

  it("aviso só quando o m² cobrado digitado é MENOR que a área real; igual ou maior não avisa, e sem medida não avisa", () => {
    expect(cobradoMenorQueAreaReal(1519, 1515, 1003)).toBe(true);
    expect(cobradoMenorQueAreaReal(1520, 1515, 1003)).toBe(false);
    expect(cobradoMenorQueAreaReal(1600, 1515, 1003)).toBe(false);
    expect(cobradoMenorQueAreaReal(1000, null, 1003)).toBe(false);
    expect(cobradoMenorQueAreaReal(null, 1515, 1003)).toBe(false);
    expect(cobradoMenorQueAreaReal(0, 1515, 1003)).toBe(false);
  });

  it("formata em vírgula brasileira com três casas", () => {
    expect(formatarM2(1520)).toBe("1,520");
    expect(formatarM2(5)).toBe("0,005");
    expect(formatarM2(1234567)).toBe("1.234,567");
    expect(formatarM2(0)).toBe("0,000");
  });
});

describe("total da linha: m² cobrado × preço do m² + película, arredondado UMA vez por linha", () => {
  it("2 peças de 1,520 m² a R$ 100,00/m² + película R$ 50,00", () => {
    expect(totalDaLinhaDeVidroCentavos({ pecas: 2, m2CobradoPecaMilesimos: 1520, precoM2Centavos: 10_000, peliculaCentavos: 5_000 })).toBe(35_400);
  });

  it("sem película vale só o vidro; película zero também", () => {
    expect(totalDaLinhaDeVidroCentavos({ pecas: 2, m2CobradoPecaMilesimos: 1520, precoM2Centavos: 10_000 })).toBe(30_400);
    expect(totalDaLinhaDeVidroCentavos({ pecas: 2, m2CobradoPecaMilesimos: 1520, precoM2Centavos: 10_000, peliculaCentavos: 0 })).toBe(30_400);
  });

  it("meio centavo arredonda para cima, e o arredondamento é por LINHA, não por peça", () => {
    expect(totalDaLinhaDeVidroCentavos({ pecas: 1, m2CobradoPecaMilesimos: 1, precoM2Centavos: 1500 })).toBe(2); // 1,5 → 2
    expect(totalDaLinhaDeVidroCentavos({ pecas: 1, m2CobradoPecaMilesimos: 1, precoM2Centavos: 1499 })).toBe(1); // 1,499 → 1
    // 3 × (1,001 m² × R$ 33,33): por linha = 10.008,999 → 10.009; arredondando peça a peça seriam 3 × 3.336 = 10.008.
    expect(totalDaLinhaDeVidroCentavos({ pecas: 3, m2CobradoPecaMilesimos: 1001, precoM2Centavos: 3333 })).toBe(10_009);
    expect(3 * Math.round((1001 * 3333) / 1000)).toBe(10_008);
  });

  it("sem preço do m² a linha é 'sem preço' (null), nunca zero, mesmo com película", () => {
    expect(totalDaLinhaDeVidroCentavos({ pecas: 2, m2CobradoPecaMilesimos: 1520, precoM2Centavos: null, peliculaCentavos: 5_000 })).toBeNull();
  });

  it("recusa valores que não são inteiros positivos (nunca lê errado em silêncio)", () => {
    expect(() => totalDaLinhaDeVidroCentavos({ pecas: 0, m2CobradoPecaMilesimos: 1520, precoM2Centavos: 100 })).toThrow();
    expect(() => totalDaLinhaDeVidroCentavos({ pecas: 1.5, m2CobradoPecaMilesimos: 1520, precoM2Centavos: 100 })).toThrow();
    expect(() => totalDaLinhaDeVidroCentavos({ pecas: 1, m2CobradoPecaMilesimos: 0, precoM2Centavos: 100 })).toThrow();
    expect(() => totalDaLinhaDeVidroCentavos({ pecas: 1, m2CobradoPecaMilesimos: 1000, precoM2Centavos: 0 })).toThrow();
    expect(() => totalDaLinhaDeVidroCentavos({ pecas: 1, m2CobradoPecaMilesimos: 1000, precoM2Centavos: 100, peliculaCentavos: -1 })).toThrow();
  });

  it("não perde precisão com valores grandes (BigInt)", () => {
    // 1.000 peças × 9.999,999 m² × R$ 99.999,99/m²: passa de 2^53 no produto bruto.
    const total = totalDaLinhaDeVidroCentavos({ pecas: 1000, m2CobradoPecaMilesimos: 9_999_999, precoM2Centavos: 9_999_999 });
    expect(total).toBe(Number((BigInt(1000) * BigInt(9_999_999) * BigInt(9_999_999) * BigInt(2) + BigInt(1000)) / BigInt(2000)));
  });

  it("a quantidade da linha (m²) é peças × m² cobrado por peça, exata", () => {
    expect(quantidadeDaLinhaMilesimos(2, 1520)).toBe(3040);
  });

  it("totalDoPedido (lista, tela, PDF) dá o mesmo número que a regra da linha, com película", () => {
    const linhas = [
      { pecas: 2, m2CobradoPecaMilesimos: 1520, precoM2Centavos: 10_000, peliculaCentavos: 5_000 },
      { pecas: 3, m2CobradoPecaMilesimos: 1001, precoM2Centavos: 3333, peliculaCentavos: 0 },
      { pecas: 1, m2CobradoPecaMilesimos: 1, precoM2Centavos: 1500, peliculaCentavos: 250 },
    ];
    const esperado = linhas.reduce((s, l) => s + (totalDaLinhaDeVidroCentavos(l) as number), 0);
    const t = totalDoPedido(linhas.map((l) => ({ quantidadeMilesimos: quantidadeDaLinhaMilesimos(l.pecas, l.m2CobradoPecaMilesimos), precoUnitarioCentavos: l.precoM2Centavos, peliculaCentavos: l.peliculaCentavos })));
    expect(t).toEqual({ totalCentavos: esperado, itensSemPreco: 0 });
  });

  it("totalDoPedido: item de material continua como antes e linha sem preço é contada à parte (a película dela não entra)", () => {
    expect(totalDoPedido([{ quantidadeMilesimos: 10_000, precoUnitarioCentavos: 1200 }])).toEqual({ totalCentavos: 12_000, itensSemPreco: 0 });
    expect(totalDoPedido([{ quantidadeMilesimos: 3040, precoUnitarioCentavos: null, peliculaCentavos: 5_000 }])).toEqual({ totalCentavos: 0, itensSemPreco: 1 });
  });
});

describe("valor de cada entrega: a que completa a linha leva o resto (a soma fecha o total ao centavo)", () => {
  const total = 10_009;
  const base = { pecasDoPedido: 3, totalDaLinhaCentavos: total };

  it("três entregas de uma peça somam exatamente o total (3.336 + 3.336 + 3.337)", () => {
    const e1 = valorDaEntregaDeVidroCentavos({ ...base, pecasJaRecebidas: 0, valorJaRecebidoCentavos: 0, pecasAgora: 1 });
    const e2 = valorDaEntregaDeVidroCentavos({ ...base, pecasJaRecebidas: 1, valorJaRecebidoCentavos: e1, pecasAgora: 1 });
    const e3 = valorDaEntregaDeVidroCentavos({ ...base, pecasJaRecebidas: 2, valorJaRecebidoCentavos: e1 + e2, pecasAgora: 1 });
    expect([e1, e2, e3]).toEqual([3336, 3336, 3337]);
    expect(e1 + e2 + e3).toBe(total);
  });

  it("recebimento de tudo de uma vez vale o total da linha, película inclusa", () => {
    expect(valorDaEntregaDeVidroCentavos({ ...base, pecasJaRecebidas: 0, valorJaRecebidoCentavos: 0, pecasAgora: 3 })).toBe(total);
  });

  it("depois de estornar uma entrega, a última continua fechando o total (usa só as entregas ativas)", () => {
    // Recebeu 1 (3.336), recebeu 1 (3.336), estornou a segunda: restam 1 recebida; agora chegam as 2 que faltam.
    expect(valorDaEntregaDeVidroCentavos({ ...base, pecasJaRecebidas: 1, valorJaRecebidoCentavos: 3336, pecasAgora: 2 })).toBe(total - 3336);
  });

  it("recusa entrega que passa das peças do pedido ou entrega sem peça", () => {
    expect(() => valorDaEntregaDeVidroCentavos({ ...base, pecasJaRecebidas: 2, valorJaRecebidoCentavos: 6672, pecasAgora: 2 })).toThrow(/passa das peças/);
    expect(() => valorDaEntregaDeVidroCentavos({ ...base, pecasJaRecebidas: 0, valorJaRecebidoCentavos: 0, pecasAgora: 0 })).toThrow();
  });
});

describe("película quando peças saem do pedido sem cobrança", () => {
  it("fica proporcional às peças que restam, meio centavo para cima", () => {
    expect(peliculaAposRetirarPecasCentavos(500, 4, 3)).toBe(375);
    expect(peliculaAposRetirarPecasCentavos(100, 3, 2)).toBe(67);
    expect(peliculaAposRetirarPecasCentavos(100, 2, 1)).toBe(50);
    expect(peliculaAposRetirarPecasCentavos(0, 3, 1)).toBe(0);
    expect(peliculaAposRetirarPecasCentavos(500, 4, 0)).toBe(0);
  });
  it("recusa mais peças depois do que antes", () => {
    expect(() => peliculaAposRetirarPecasCentavos(500, 2, 3)).toThrow();
  });
});

describe("conferência da linha de vidro por peça", () => {
  const ok = { pecas: 2, m2CobradoPecaMilesimos: 1520, larguraMm: 1180, alturaMm: 980, espessuraMm: 8, tipoVidroId: "t1", precoM2Centavos: 10_000, peliculaCentavos: 0 };
  it("linha completa não tem erro; preço e película vazios são permitidos (sem preço / sem película)", () => {
    expect(conferirLinhaDeVidro(ok)).toEqual({});
    expect(conferirLinhaDeVidro({ ...ok, precoM2Centavos: null, peliculaCentavos: null })).toEqual({});
  });
  it("medida real, espessura, tipo, peças e m² cobrado são obrigatórios", () => {
    const e = conferirLinhaDeVidro({ pecas: null, m2CobradoPecaMilesimos: null, larguraMm: null, alturaMm: null, espessuraMm: null, tipoVidroId: null, precoM2Centavos: null, peliculaCentavos: null });
    expect(Object.keys(e).sort()).toEqual(["alturaMm", "espessuraMm", "larguraMm", "m2Cobrado", "pecas", "tipoVidroId"]);
  });
  it("recusa peças zero, preço zero e película negativa", () => {
    expect(conferirLinhaDeVidro({ ...ok, pecas: 0 }).pecas).toBeDefined();
    expect(conferirLinhaDeVidro({ ...ok, precoM2Centavos: 0 }).preco).toBeDefined();
    expect(conferirLinhaDeVidro({ ...ok, peliculaCentavos: -1 }).pelicula).toBeDefined();
  });
});

describe("dividirMeioParaCima", () => {
  it("meio sobe, abaixo de meio desce, e denominador inválido falha", () => {
    expect(dividirMeioParaCima(BigInt(3), BigInt(2))).toBe(BigInt(2));
    expect(dividirMeioParaCima(BigInt(7), BigInt(3))).toBe(BigInt(2));
    expect(dividirMeioParaCima(BigInt(5), BigInt(3))).toBe(BigInt(2));
    expect(dividirMeioParaCima(BigInt(4), BigInt(3))).toBe(BigInt(1));
    expect(dividirMeioParaCima(BigInt(0), BigInt(5))).toBe(BigInt(0));
    expect(() => dividirMeioParaCima(BigInt(1), BigInt(0))).toThrow();
  });
});

describe("reposição de peça", () => {
  const base = { motivo: "PECA_QUEBRADA", observacao: null, pecas: 1, pecasDaOriginal: 2, larguraOriginalMm: 1200, alturaOriginalMm: 2100, larguraNovaMm: null, alturaNovaMm: null };

  it("peça quebrada, medida errada e defeito do fornecedor repetem a medida da original e não pedem texto", () => {
    for (const motivo of ["PECA_QUEBRADA", "MEDIDA_ERRADA", "DEFEITO_FORNECEDOR"]) expect(conferirPedidoDeReposicao({ ...base, motivo })).toEqual({});
  });

  it("'outro' exige o texto do motivo", () => {
    expect(conferirPedidoDeReposicao({ ...base, motivo: "OUTRO" }).observacao).toBeDefined();
    expect(conferirPedidoDeReposicao({ ...base, motivo: "OUTRO", observacao: "  " }).observacao).toBeDefined();
    expect(conferirPedidoDeReposicao({ ...base, motivo: "OUTRO", observacao: "Furo no lugar errado" })).toEqual({});
  });

  it("'medida corrigida' exige largura e altura novas e diferentes da original", () => {
    const e = conferirPedidoDeReposicao({ ...base, motivo: "MEDIDA_CORRIGIDA" });
    expect(e.larguraMm).toBeDefined();
    expect(e.alturaMm).toBeDefined();
    expect(conferirPedidoDeReposicao({ ...base, motivo: "MEDIDA_CORRIGIDA", larguraNovaMm: 1200, alturaNovaMm: 2100 }).larguraMm).toMatch(/igual/);
    expect(conferirPedidoDeReposicao({ ...base, motivo: "MEDIDA_CORRIGIDA", larguraNovaMm: 1195, alturaNovaMm: 2100 })).toEqual({});
  });

  it("motivo inválido e peças fora de 1 até as da original são recusados", () => {
    expect(conferirPedidoDeReposicao({ ...base, motivo: "QUALQUER" }).motivo).toBeDefined();
    expect(conferirPedidoDeReposicao({ ...base, motivo: null }).motivo).toBeDefined();
    expect(conferirPedidoDeReposicao({ ...base, pecas: 0 }).pecas).toBeDefined();
    expect(conferirPedidoDeReposicao({ ...base, pecas: 3 }).pecas).toBeDefined();
    expect(conferirPedidoDeReposicao({ ...base, pecas: null }).pecas).toBeDefined();
    expect(conferirPedidoDeReposicao({ ...base, pecas: 2 })).toEqual({});
  });
});

describe("chave da mesma peça (trava de duplicidade)", () => {
  const p = { itemPropostaMedidaId: "m1", larguraMm: 1200, alturaMm: 2100, tipoVidroId: "t1", espessuraMm: 8 };
  it("igual em tudo é a mesma peça; mudar qualquer campo é outra peça", () => {
    expect(chaveDaPeca(p)).toBe(chaveDaPeca({ ...p }));
    expect(chaveDaPeca(p)).not.toBe(chaveDaPeca({ ...p, larguraMm: 1150 }));
    expect(chaveDaPeca(p)).not.toBe(chaveDaPeca({ ...p, alturaMm: 2000 }));
    expect(chaveDaPeca(p)).not.toBe(chaveDaPeca({ ...p, tipoVidroId: "t2" }));
    expect(chaveDaPeca(p)).not.toBe(chaveDaPeca({ ...p, espessuraMm: 10 }));
    expect(chaveDaPeca(p)).not.toBe(chaveDaPeca({ ...p, itemPropostaMedidaId: "m2" }));
    expect(chaveDaPeca(p)).not.toBe(chaveDaPeca({ ...p, itemPropostaMedidaId: null }));
  });
  it("campo ausente não colide com o valor 0 nem com outro campo", () => {
    expect(chaveDaPeca({ ...p, itemPropostaMedidaId: null })).toBe(chaveDaPeca({ ...p, itemPropostaMedidaId: undefined }));
    expect(chaveDaPeca({ itemPropostaMedidaId: null, larguraMm: 1, alturaMm: null, tipoVidroId: null, espessuraMm: null })).not.toBe(chaveDaPeca({ itemPropostaMedidaId: null, larguraMm: null, alturaMm: 1, tipoVidroId: null, espessuraMm: null }));
  });
});
