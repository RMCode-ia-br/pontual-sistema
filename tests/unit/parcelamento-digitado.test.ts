import { describe, expect, it } from "vitest";

import {
  calcularAlternativa,
  converterParaParcelamento,
  ehParcelamentoDigitado,
  montarFormasDePagamento,
  nomeDoParcelamento,
  parcelaDoParcelamento,
  parcelasDoCartao,
  totalDoParcelamento,
  vezesDoParcelamento,
  type FormaExtraEntrada,
  type ParcelaForma,
} from "@/lib/dominio/alternativas-pagamento";
import { MAXIMO_CENTAVOS } from "@/lib/dominio/preco";

const linha = (vezes: number, totais: { opcaoId: string; baseCentavos: number }[], resto: Partial<FormaExtraEntrada> = {}): FormaExtraEntrada => ({
  nome: nomeDoParcelamento(vezes),
  modoAjuste: "TOTAL_DIGITADO",
  ajustePb: 0,
  repasseCartao: true,
  textoLivre: null,
  parcelas: [parcelaDoParcelamento(vezes)],
  totais,
  ...resto,
});
const parcela = (p: Partial<ParcelaForma> = {}): ParcelaForma => ({ descricao: "Parcela", percentualPb: 10000, gatilho: "CONFIRMACAO", forma: null, diasApos: null, dataFixa: null, parcelasCartao: null, ...p });
const opcao = (id: string, base: number, nota = 0) => ({ id, nome: id.toUpperCase(), baseCentavos: base, acrescimoNotaCentavos: nota, totalCentavos: base + nota });
const principal = { textoLivre: null, parcelas: [parcela({ percentualPb: 5000 }), parcela({ percentualPb: 5000, gatilho: "ENTREGA_E_INSTALACAO" })] };

describe("totalDoParcelamento (parcela digitada → base)", () => {
  it.each([
    [3, 123_000, 369_000], // 3x R$ 1.230,00
    [6, 63_000, 378_000],
    [10, 39_500, 395_000],
    [1, 1, 1], // 1x e o menor valor (R$ 0,01)
    [12, 1, 12],
    [12, 99_999_999, 1_199_999_988],
  ])("%ix de %i centavos = %i", (vezes, parcela, base) => {
    expect(totalDoParcelamento(vezes, parcela)).toEqual({ ok: true, baseCentavos: base });
  });

  it("recusa parcela zero, negativa ou fracionária", () => {
    for (const p of [0, -1, 0.5, Number.NaN]) expect(totalDoParcelamento(3, p).ok).toBe(false);
  });

  it("recusa número de parcelas fora de 1 a 12", () => {
    for (const n of [0, 13, -3, 2.5]) expect(totalDoParcelamento(n, 1000).ok).toBe(false);
  });

  it("recusa total acima do limite do sistema", () => {
    expect(totalDoParcelamento(12, Math.floor(MAXIMO_CENTAVOS / 12) + 1).ok).toBe(false);
    expect(totalDoParcelamento(12, Math.floor(MAXIMO_CENTAVOS / 12)).ok).toBe(true);
  });

  it("o limite de ±50% sobre a referência da opção vale para o total resultante", () => {
    const ref = 348_000; // à vista R$ 3.480,00
    const base = (n: number, p: number) => {
      const t = totalDoParcelamento(n, p);
      if (!t.ok) throw new Error(t.erro);
      return calcularAlternativa({ referenciaCentavos: ref, modo: "TOTAL_DIGITADO", totalDigitadoCentavos: t.baseCentavos, comNotaFiscal: false, acrescimoNotaPb: 500 });
    };
    expect(base(3, 123_000)).toMatchObject({ ok: true, totalCentavos: 369_000, ajusteCentavos: 21_000 });
    expect(base(10, 52_200)).toMatchObject({ ok: true, totalCentavos: 522_000 }); // exatamente +50%
    expect(base(10, 52_201).ok).toBe(false); // R$ 0,10 a mais passa de 50%
    expect(base(2, 87_000)).toMatchObject({ ok: true, totalCentavos: 174_000 }); // exatamente −50%
    expect(base(2, 86_999).ok).toBe(false);
  });

  it("sem nota as parcelas são todas iguais, sem diferença de centavo na última", () => {
    const t = totalDoParcelamento(7, 12_345);
    expect(t.ok && parcelasDoCartao(t.baseCentavos, 7)).toEqual(Array(7).fill(12_345));
  });

  it("com nota a regra da nota fica intacta: nota sobre o total e centavo na última parcela", () => {
    const t = totalDoParcelamento(3, 123_000);
    if (!t.ok) throw new Error(t.erro);
    const r = calcularAlternativa({ referenciaCentavos: 348_000, modo: "TOTAL_DIGITADO", totalDigitadoCentavos: t.baseCentavos, comNotaFiscal: true, acrescimoNotaPb: 500 });
    expect(r).toMatchObject({ ok: true, baseAjustadaCentavos: 369_000, acrescimoNotaCentavos: 18_450, totalCentavos: 387_450 });
    expect(parcelasDoCartao(387_450, 3)).toEqual([129_150, 129_150, 129_150]);
    // um caso que deixa centavo: parcela 1.000,04 em 3x com nota de 5% (total 3.150,13)
    const t2 = totalDoParcelamento(3, 100_004);
    if (!t2.ok) throw new Error(t2.erro);
    const r2 = calcularAlternativa({ referenciaCentavos: 300_000, modo: "TOTAL_DIGITADO", totalDigitadoCentavos: t2.baseCentavos, comNotaFiscal: true, acrescimoNotaPb: 500 });
    if (!r2.ok) throw new Error(r2.erro);
    const ps = parcelasDoCartao(r2.totalCentavos, 3);
    expect(ps.reduce((a, b) => a + b, 0)).toBe(r2.totalCentavos);
    expect(ps[0]).toBe(ps[1]);
    expect(ps[2]).not.toBe(ps[0]);
  });
});

describe("nome gerado e reconhecimento da linha do 'À prazo'", () => {
  it("o nome é estável: mesmo número de parcelas, mesmo nome", () => {
    expect(nomeDoParcelamento(3)).toBe("Cartão 3x");
    expect(nomeDoParcelamento(3)).toBe(nomeDoParcelamento(3));
    expect(nomeDoParcelamento(10)).toBe("Cartão 10x");
  });

  it("reconhece a linha pelos dados", () => {
    expect(vezesDoParcelamento(linha(3, [{ opcaoId: "a", baseCentavos: 369_000 }]))).toBe(3);
    expect(ehParcelamentoDigitado(linha(12, [{ opcaoId: "a", baseCentavos: 12 }]))).toBe(true);
  });

  it.each([
    ["total não divisível pelas parcelas", linha(3, [{ opcaoId: "a", baseCentavos: 369_001 }])],
    ["uma opção sem divisão exata entre duas", linha(3, [{ opcaoId: "a", baseCentavos: 369_000 }, { opcaoId: "b", baseCentavos: 100 }])],
    ["sem totais", linha(3, [])],
    ["modo em porcentagem", linha(3, [{ opcaoId: "a", baseCentavos: 369_000 }], { modoAjuste: "PERCENTUAL" })],
    ["sem a marca de repasse", linha(3, [{ opcaoId: "a", baseCentavos: 369_000 }], { repasseCartao: false })],
    ["com texto livre", linha(3, [{ opcaoId: "a", baseCentavos: 369_000 }], { textoLivre: "a combinar" })],
    ["duas parcelas no cronograma", linha(3, [{ opcaoId: "a", baseCentavos: 369_000 }], { parcelas: [parcelaDoParcelamento(3), parcelaDoParcelamento(3)] })],
    ["parcela de 50%", linha(3, [{ opcaoId: "a", baseCentavos: 369_000 }], { parcelas: [{ ...parcelaDoParcelamento(3), percentualPb: 5000 }] })],
    ["gatilho que não é a confirmação", linha(3, [{ opcaoId: "a", baseCentavos: 369_000 }], { parcelas: [{ ...parcelaDoParcelamento(3), gatilho: "ENTREGA_MATERIAL" }] })],
    ["13 parcelas", linha(13, [{ opcaoId: "a", baseCentavos: 1300 }])],
    ["total zero", linha(3, [{ opcaoId: "a", baseCentavos: 0 }])],
  ])("não é linha do 'À prazo': %s", (_motivo, forma) => {
    expect(ehParcelamentoDigitado(forma)).toBe(false);
  });
});

describe("montarFormasDePagamento marca o parcelamento", () => {
  it("o caso do Marcelo: à vista 3.480,00 e 3x 1.230, 6x 630, 10x 395", () => {
    const r = montarFormasDePagamento({
      nomePrincipal: "À vista",
      principal,
      extras: [
        linha(3, [{ opcaoId: "a", baseCentavos: 369_000 }]),
        linha(6, [{ opcaoId: "a", baseCentavos: 378_000 }]),
        linha(10, [{ opcaoId: "a", baseCentavos: 395_000 }]),
      ],
      opcoes: [opcao("a", 348_000)],
      comNotaFiscal: false,
      acrescimoNotaPb: 500,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.formas[0].parcelamento).toBeUndefined();
    expect(r.formas.slice(1).map((f) => f.parcelamento)).toEqual([{ vezes: 3 }, { vezes: 6 }, { vezes: 10 }]);
    expect(r.formas.slice(1).map((f) => f.porOpcao[0].parcelaCentavos)).toEqual([123_000, 63_000, 39_500]);
    expect(r.formas.slice(1).map((f) => f.porOpcao[0].totalCentavos)).toEqual([369_000, 378_000, 395_000]);
    expect(r.formas.slice(1).every((f) => f.repasseCartao)).toBe(true);
  });

  it("com nota a parcela guardada é a digitada (antes da nota) e o total inclui a nota", () => {
    const r = montarFormasDePagamento({ nomePrincipal: null, principal, extras: [linha(3, [{ opcaoId: "a", baseCentavos: 369_000 }])], opcoes: [opcao("a", 348_000, 17_400)], comNotaFiscal: true, acrescimoNotaPb: 500 });
    expect(r.ok && r.formas[1].porOpcao[0]).toMatchObject({ parcelaCentavos: 123_000, baseCentavos: 369_000, acrescimoNotaCentavos: 18_450, totalCentavos: 387_450 });
  });

  it("duas opções de produto: parcela por opção", () => {
    const r = montarFormasDePagamento({
      nomePrincipal: "À vista",
      principal,
      extras: [linha(3, [{ opcaoId: "a", baseCentavos: 369_000 }, { opcaoId: "b", baseCentavos: 450_000 }])],
      opcoes: [opcao("a", 348_000), opcao("b", 420_000)],
      comNotaFiscal: false,
      acrescimoNotaPb: 500,
    });
    expect(r.ok && r.formas[1].porOpcao.map((o) => o.parcelaCentavos)).toEqual([123_000, 150_000]);
  });

  it("forma que não é linha do 'À prazo' não ganha marca nenhuma (snapshot igual ao de antes)", () => {
    const r = montarFormasDePagamento({ nomePrincipal: null, principal, extras: [linha(3, [{ opcaoId: "a", baseCentavos: 369_000 }], { modoAjuste: "PERCENTUAL", repasseCartao: false })], opcoes: [opcao("a", 348_000)], comNotaFiscal: false, acrescimoNotaPb: 500 });
    expect(r.ok && r.formas[1]).not.toHaveProperty("parcelamento");
    expect(r.ok && r.formas[1].porOpcao[0]).not.toHaveProperty("parcelaCentavos");
  });
});

describe("converterParaParcelamento (rascunho antigo)", () => {
  const antiga = (n: number, resto: Partial<FormaExtraEntrada> = {}) => ({ modoAjuste: "TOTAL_DIGITADO" as const, ajustePb: 0, textoLivre: null, parcelas: [parcela({ forma: "CARTAO_CREDITO", parcelasCartao: n })], totais: [{ opcaoId: "a", baseCentavos: 369_000 }], ...resto });

  it("total digitado divisível: vira linha com o mesmo total", () => {
    expect(converterParaParcelamento(antiga(3), [{ id: "a", referenciaCentavos: 348_000 }])).toEqual({ ok: true, vezes: 3, totais: [{ opcaoId: "a", baseCentavos: 369_000 }] });
  });

  it("ajuste em % também converte quando a base divide certo", () => {
    // 348.000 × 1,05 = 365.400; ÷ 3 = 121.800
    expect(converterParaParcelamento(antiga(3, { modoAjuste: "PERCENTUAL", ajustePb: 500, totais: [] }), [{ id: "a", referenciaCentavos: 348_000 }])).toEqual({ ok: true, vezes: 3, totais: [{ opcaoId: "a", baseCentavos: 365_400 }] });
  });

  it("não divisível: continua como estava", () => {
    expect(converterParaParcelamento(antiga(3, { totais: [{ opcaoId: "a", baseCentavos: 369_001 }] }), [{ id: "a", referenciaCentavos: 348_000 }]).ok).toBe(false);
  });

  it("uma opção que não divide recusa a forma inteira", () => {
    expect(converterParaParcelamento(antiga(3, { totais: [{ opcaoId: "a", baseCentavos: 369_000 }, { opcaoId: "b", baseCentavos: 450_001 }] }), [{ id: "a", referenciaCentavos: 348_000 }, { id: "b", referenciaCentavos: 420_000 }]).ok).toBe(false);
  });

  it("não converte o que não é uma parcela única de 100% no cartão", () => {
    const op = [{ id: "a", referenciaCentavos: 348_000 }];
    expect(converterParaParcelamento(antiga(3, { textoLivre: "a combinar" }), op).ok).toBe(false);
    expect(converterParaParcelamento(antiga(3, { parcelas: [parcela({ forma: "PIX" })] }), op).ok).toBe(false);
    expect(converterParaParcelamento(antiga(3, { parcelas: [parcela({ forma: "CARTAO_CREDITO", parcelasCartao: 3, percentualPb: 5000 }), parcela({ percentualPb: 5000 })] }), op).ok).toBe(false);
  });

  it("total digitado fora de ±50% não converte (continua recusado pelo cálculo)", () => {
    expect(converterParaParcelamento(antiga(3, { totais: [{ opcaoId: "a", baseCentavos: 900_000 }] }), [{ id: "a", referenciaCentavos: 348_000 }]).ok).toBe(false);
  });
});

// ----- Revisão sênior 3.6c (passes 1 e 2): o quadro "À PRAZO" do PDF só agrupa a linha com o NOME GERADO e uma vez por nº de parcelas -----
import { vezesDaLinhaSalva } from "@/lib/dominio/alternativas-pagamento";

describe("montarFormasDePagamento: só a linha de nome gerado e única por número de parcelas vira 'À PRAZO'", () => {
  const monta = (extras: FormaExtraEntrada[]) => montarFormasDePagamento({ nomePrincipal: "À vista", principal, extras, opcoes: [opcao("a", 348_000)], comNotaFiscal: false, acrescimoNotaPb: 500 });

  it("forma montada à mão com OUTRO nome (mesmo formato) fica em quadro próprio, com o nome que a pessoa digitou", () => {
    const r = monta([linha(3, [{ opcaoId: "a", baseCentavos: 369_000 }]), linha(3, [{ opcaoId: "a", baseCentavos: 360_000 }], { nome: "Promo Black Friday 3x" })]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.formas.map((f) => [f.nome, f.parcelamento?.vezes ?? null])).toEqual([["À vista", null], ["Cartão 3x", 3], ["Promo Black Friday 3x", null]]);
    expect(r.formas[2].porOpcao[0]).not.toHaveProperty("parcelaCentavos");
  });

  it("rascunho da 3.6a enviado sem abrir o editor ('10x no cartão', total digitado divisível): mantém o nome e não é reagrupado", () => {
    const r = monta([linha(10, [{ opcaoId: "a", baseCentavos: 395_000 }], { nome: "10x no cartão" })]);
    expect(r.ok && r.formas[1]).toMatchObject({ nome: "10x no cartão" });
    expect(r.ok && r.formas[1]).not.toHaveProperty("parcelamento");
  });

  it("duas formas com o mesmo número de parcelas: só a primeira (de nome gerado) é a linha do quadro", () => {
    const r = monta([linha(3, [{ opcaoId: "a", baseCentavos: 369_000 }]), linha(3, [{ opcaoId: "a", baseCentavos: 363_000 }], { nome: "cartao 3x" })]);
    expect(r.ok && r.formas.filter((f) => f.parcelamento)).toHaveLength(1);
  });
});

describe("vezesDaLinhaSalva: a linha já salva do 'À prazo' é reconhecida mesmo se uma opção ainda não tem parcela", () => {
  const salva = (extra: Partial<FormaExtraEntrada> = {}) => linha(3, [{ opcaoId: "a", baseCentavos: 369_000 }], extra);

  it("reconhece pelo nome gerado + formato, com totais só de parte das opções", () => {
    expect(vezesDaLinhaSalva(salva())).toBe(3);
  });

  it("não reconhece nome diferente do gerado, formato diferente, total zero ou não divisível", () => {
    expect(vezesDaLinhaSalva(salva({ nome: "Promo 3x" }))).toBeNull();
    expect(vezesDaLinhaSalva(salva({ modoAjuste: "PERCENTUAL" }))).toBeNull();
    expect(vezesDaLinhaSalva(salva({ repasseCartao: false }))).toBeNull();
    expect(vezesDaLinhaSalva(salva({ totais: [] }))).toBeNull();
    expect(vezesDaLinhaSalva(salva({ totais: [{ opcaoId: "a", baseCentavos: 369_001 }] }))).toBeNull();
    expect(vezesDaLinhaSalva(salva({ totais: [{ opcaoId: "a", baseCentavos: 0 }] }))).toBeNull();
  });
});

describe("montarFormasDePagamento: o mesmo nome gerado duas vezes (defesa): só a primeira é a linha do quadro", () => {
  it("duas entradas 'Cartão 3x' idênticas: só uma recebe a marca", () => {
    const r = montarFormasDePagamento({
      nomePrincipal: "À vista", principal,
      extras: [linha(3, [{ opcaoId: "a", baseCentavos: 369_000 }]), linha(3, [{ opcaoId: "a", baseCentavos: 369_000 }])],
      opcoes: [opcao("a", 348_000)], comNotaFiscal: false, acrescimoNotaPb: 500,
    });
    expect(r.ok && r.formas.filter((f) => f.parcelamento)).toHaveLength(1);
    expect(r.ok && r.formas[2]).not.toHaveProperty("parcelamento");
  });
});
