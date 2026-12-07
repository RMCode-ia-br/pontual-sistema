import { describe, expect, it } from "vitest";

import { alternativaPropostaSchema, lerAlternativas } from "@/modules/propostas/schemas";
import {
  alternativasParaSalvar,
  entradaDeParcelamento,
  limiteDeFormasAtingido,
  ordenarParcelamentos,
  problemaDoParcelamento,
  proximoVezesLivre,
  separarFormas,
  type LinhaParcelamento,
} from "@/modules/propostas/parcelamento-editor";
import type { AlternativaSer } from "@/modules/propostas/tipos";

const opcoes = [{ id: "a", nome: "Linha Suprema" }];
const duas = [{ id: "a", nome: "Linha Suprema" }, { id: "b", nome: "Linha Gold" }];
const refs = { a: 348_000, b: 420_000 };

const cartao = (n: number, percentualPb = 10000) => ({ descricao: "No cartão", percentualPb, gatilho: "CONFIRMACAO", forma: "CARTAO_CREDITO", diasApos: null, dataFixa: null, parcelasCartao: n });
const antiga = (n: number, resto: Partial<AlternativaSer> = {}): AlternativaSer => ({
  id: `alt${n}`,
  nome: `${n}x no cartão`,
  condicaoId: null,
  textoLivre: null,
  modoAjuste: "TOTAL_DIGITADO",
  ajustePb: 0,
  repasseCartao: true,
  parcelas: [cartao(n)],
  totais: [{ opcaoId: "a", baseCentavos: 369_000 }],
  ...resto,
});
const linha = (vezes: string, parcelas: Record<string, string>): LinhaParcelamento => ({ chave: `k${vezes}`, vezes, parcelas });

describe("separarFormas (rascunho aberto no novo editor)", () => {
  it("cartão com total digitado divisível vira linha do 'À prazo', com o mesmo total", () => {
    const r = separarFormas([antiga(3)], opcoes, refs);
    expect(r.convertidas).toBe(1);
    expect(r.extras).toHaveLength(0);
    expect(r.parcelamentos).toMatchObject([{ vezes: "3", parcelas: { a: "1.230,00" } }]);
  });

  it("ajuste em % também converte; o nome de antes é substituído pelo nome gerado", () => {
    const r = separarFormas([antiga(3, { nome: "Cartão em 3 vezes", modoAjuste: "PERCENTUAL", ajustePb: 500, totais: [] })], opcoes, refs);
    expect(r.parcelamentos).toMatchObject([{ vezes: "3", parcelas: { a: "1.218,00" } }]); // 348.000 × 1,05 ÷ 3
    expect(entradaDeParcelamento(r.parcelamentos[0], opcoes).nome).toBe("Cartão 3x");
  });

  it("não divisível fica em 'Outras formas', com o aviso", () => {
    const r = separarFormas([antiga(3, { totais: [{ opcaoId: "a", baseCentavos: 369_001 }] })], opcoes, refs);
    expect(r.convertidas).toBe(0);
    expect(r.parcelamentos).toHaveLength(0);
    expect(r.extras).toHaveLength(1);
    expect(r.extras[0].avisoCartaoAntigo).toBe(true);
    expect(r.extras[0].totais).toEqual({ a: "3.690,01" }); // nada se perde
  });

  it("o mesmo número de parcelas duas vezes: a primeira converte, a segunda fica com o aviso", () => {
    const r = separarFormas([antiga(3), antiga(3, { id: "outra", nome: "Outra 3x" })], opcoes, refs);
    expect(r.parcelamentos).toHaveLength(1);
    expect(r.extras.map((e) => e.nome)).toEqual(["Outra 3x"]);
    expect(r.extras[0].avisoCartaoAntigo).toBe(true);
  });

  it("forma que não é cartão em uma parcela de 100% não muda e não leva aviso", () => {
    const pix: AlternativaSer = antiga(1, { id: "pix", nome: "Pix com desconto", modoAjuste: "PERCENTUAL", ajustePb: -500, repasseCartao: false, totais: [], parcelas: [{ ...cartao(1), forma: "PIX", parcelasCartao: null }] });
    const meio: AlternativaSer = antiga(3, { id: "meio", nome: "50% + 50%", parcelas: [cartao(3, 5000), cartao(3, 5000)] });
    const livre: AlternativaSer = antiga(1, { id: "livre", nome: "A combinar", textoLivre: "a combinar", parcelas: [], totais: [], modoAjuste: "PERCENTUAL" });
    const r = separarFormas([pix, meio, livre], opcoes, refs);
    expect(r.convertidas).toBe(0);
    expect(r.extras.map((e) => [e.nome, !!e.avisoCartaoAntigo])).toEqual([["Pix com desconto", false], ["50% + 50%", false], ["A combinar", false]]);
  });

  it("duas opções: converte só se a base de TODAS divide certo", () => {
    const ok = separarFormas([antiga(3, { totais: [{ opcaoId: "a", baseCentavos: 369_000 }, { opcaoId: "b", baseCentavos: 450_000 }] })], duas, refs);
    expect(ok.parcelamentos).toMatchObject([{ vezes: "3", parcelas: { a: "1.230,00", b: "1.500,00" } }]);
    const nao = separarFormas([antiga(3, { totais: [{ opcaoId: "a", baseCentavos: 369_000 }, { opcaoId: "b", baseCentavos: 450_001 }] })], duas, refs);
    expect(nao.parcelamentos).toHaveLength(0);
    expect(nao.extras[0].avisoCartaoAntigo).toBe(true);
  });

  it("linha já salva no formato novo (nome gerado) aparece no quadro sem aviso de conversão", () => {
    const salva = antiga(3, { nome: "Cartão 3x" });
    const r = separarFormas([salva, antiga(6, { totais: [{ opcaoId: "a", baseCentavos: 378_000 }] })], opcoes, refs);
    expect(r.parcelamentos.map((p) => p.vezes)).toEqual(["3", "6"]);
    expect(r.convertidas).toBe(1); // só a de 6x, que tinha outro nome
  });

  it("sem a marca de repasse não converte (ligar a marca mudaria a margem), mas avisa", () => {
    const r = separarFormas([antiga(3, { repasseCartao: false })], opcoes, refs);
    expect(r.parcelamentos).toHaveLength(0);
    expect(r.extras[0]).toMatchObject({ repasseCartao: false, avisoCartaoAntigo: true });
  });

  it("as linhas saem em ordem crescente de parcelas", () => {
    const r = separarFormas([antiga(10, { totais: [{ opcaoId: "a", baseCentavos: 395_000 }] }), antiga(3), antiga(6, { totais: [{ opcaoId: "a", baseCentavos: 378_000 }] })], opcoes, refs);
    expect(r.parcelamentos.map((p) => p.vezes)).toEqual(["3", "6", "10"]);
  });
});

describe("entradaDeParcelamento (o que vai ao servidor)", () => {
  it("o caso do Marcelo: parcela digitada vira total digitado e passa pelo schema e pela leitura do servidor", () => {
    const entradas = alternativasParaSalvar([linha("10", { a: "395,00" }), linha("3", { a: "1.230,00" }), linha("6", { a: "630,00" })], [], opcoes);
    expect(entradas.map((e) => e.nome)).toEqual(["Cartão 3x", "Cartão 6x", "Cartão 10x"]);
    expect(entradas.map((e) => e.totais)).toEqual([[{ opcaoId: "a", total: "3.690,00" }], [{ opcaoId: "a", total: "3.780,00" }], [{ opcaoId: "a", total: "3.950,00" }]]);
    const lidas = lerAlternativas(entradas.map((e) => alternativaPropostaSchema.parse(e)), "À vista");
    expect("alternativas" in lidas).toBe(true);
    if (!("alternativas" in lidas)) return;
    expect(lidas.alternativas.map((a) => a.totais[0].baseCentavos)).toEqual([369_000, 378_000, 395_000]);
    expect(lidas.alternativas.every((a) => a.modoAjuste === "TOTAL_DIGITADO" && a.repasseCartao && a.parcelas.length === 1 && a.parcelas[0].percentualPb === 10000 && a.parcelas[0].forma === "CARTAO_CREDITO")).toBe(true);
    expect(lidas.alternativas.map((a) => a.parcelas[0].parcelasCartao)).toEqual([3, 6, 10]);
  });

  it("duas linhas com o mesmo número de parcelas são recusadas pelo servidor (nome repetido)", () => {
    const entradas = alternativasParaSalvar([linha("3", { a: "1.230,00" }), linha("3", { a: "1.000,00" })], [], opcoes);
    const r = lerAlternativas(entradas.map((e) => alternativaPropostaSchema.parse(e)), "À vista");
    expect("erro" in r).toBe(true);
  });

  it("parcela vazia fica de fora do total e é apontada antes de salvar", () => {
    expect(entradaDeParcelamento(linha("3", {}), opcoes).totais).toEqual([]);
    expect(problemaDoParcelamento(linha("3", {}), opcoes)).toBe("Cartão 3x: digite o valor da parcela.");
    expect(problemaDoParcelamento(linha("3", { a: "0,00" }), opcoes)).toContain("valor da parcela");
    expect(problemaDoParcelamento(linha("", { a: "10,00" }), opcoes)).toBe("Escolha o número de parcelas.");
    expect(problemaDoParcelamento(linha("3", { a: "1.230,00" }), opcoes)).toBeNull();
  });

  it("com duas opções, aponta a opção que falta", () => {
    expect(problemaDoParcelamento(linha("6", { a: "630,00" }), duas)).toBe("Cartão 6x, Linha Gold: digite o valor da parcela.");
  });

  it("lê a parcela pela leitura única de dinheiro ('1230', '1.230,00', '1230,5')", () => {
    expect(entradaDeParcelamento(linha("3", { a: "1230,50" }), opcoes).totais).toEqual([{ opcaoId: "a", total: "3.691,50" }]);
  });
});

describe("sugestão, ordem e limite", () => {
  it("sugere 3, 6 e 10 primeiro e depois os outros números livres", () => {
    expect(proximoVezesLivre([])).toBe("3");
    expect(proximoVezesLivre([3])).toBe("6");
    expect(proximoVezesLivre([3, 6, 10])).toBe("2");
    expect(proximoVezesLivre([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])).toBe("");
  });

  it("ordena por número de parcelas e deixa a linha sem número no fim", () => {
    expect(ordenarParcelamentos([linha("10", {}), linha("", {}), linha("3", {})]).map((p) => p.vezes)).toEqual(["3", "10", ""]);
  });

  it("o limite de 5 formas conta a principal, o 'À prazo' e as outras", () => {
    expect(limiteDeFormasAtingido(3, 0)).toBe(false); // principal + 3 = 4
    expect(limiteDeFormasAtingido(3, 1)).toBe(true); // principal + 4 = 5
    expect(limiteDeFormasAtingido(0, 4)).toBe(true);
    expect(limiteDeFormasAtingido(2, 1)).toBe(false);
  });
});

// ----- Revisão sênior 3.6c (passes 1 e 2) -----
import { abreComAlteracaoPendente } from "@/modules/propostas/parcelamento-editor";

describe("separarFormas: a linha JÁ SALVA do 'À prazo' volta ao quadro mesmo quando uma opção não valida", () => {
  const salva = (n: number, totais: { opcaoId: string; baseCentavos: number }[]) => antiga(n, { nome: `Cartão ${n}x`, totais });

  it("opção B ainda sem itens (referência 0) e sem parcela: a linha segue no quadro, sem aviso de conversão", () => {
    const r = separarFormas([salva(3, [{ opcaoId: "a", baseCentavos: 369_000 }])], duas, { a: 348_000, b: 0 });
    expect(r.parcelamentos).toMatchObject([{ vezes: "3", parcelas: { a: "1.230,00" } }]);
    expect(r.parcelamentos[0].parcelas.b).toBeUndefined();
    expect(r.extras).toHaveLength(0);
    expect(r.convertidas).toBe(0);
  });

  it("opção criada depois das linhas (sem total): a linha segue no quadro com a parcela dessa opção vazia", () => {
    const r = separarFormas([salva(6, [{ opcaoId: "a", baseCentavos: 378_000 }])], duas, refs);
    expect(r.parcelamentos.map((p) => p.vezes)).toEqual(["6"]);
    expect(r.extras).toHaveLength(0);
  });

  it("o preço dos itens caiu e o total passou de ±50%: a linha segue no quadro (o erro aparece no quadro, não um aviso falso)", () => {
    const r = separarFormas([salva(3, [{ opcaoId: "a", baseCentavos: 369_000 }])], opcoes, { a: 100_000 });
    expect(r.parcelamentos).toHaveLength(1);
    expect(r.extras).toHaveLength(0);
    expect(r.convertidas).toBe(0);
  });

  it("o seletor do quadro não libera de novo o número de parcelas de uma linha salva (sem 'duas formas com o nome Cartão 3x')", () => {
    const r = separarFormas([salva(3, [{ opcaoId: "a", baseCentavos: 369_000 }])], duas, { a: 348_000, b: 0 });
    const usadas = r.parcelamentos.map((p) => Number(p.vezes));
    expect(usadas).toContain(3);
  });
});

describe("separarFormas em proposta somente leitura (enviada/aprovada): não converte nem avisa", () => {
  it("com converter: false as formas ficam como estão e sem aviso", () => {
    const r = separarFormas([antiga(10, { nome: "10x no cartão", totais: [{ opcaoId: "a", baseCentavos: 395_000 }] })], opcoes, refs, { converter: false });
    expect(r.parcelamentos).toHaveLength(0);
    expect(r.convertidas).toBe(0);
    expect(r.extras.map((e) => [e.nome, !!e.avisoCartaoAntigo])).toEqual([["10x no cartão", false]]);
  });

  it("a linha já salva (nome gerado) volta ao quadro também em somente leitura", () => {
    const r = separarFormas([antiga(3, { nome: "Cartão 3x" })], opcoes, refs, { converter: false });
    expect(r.parcelamentos.map((p) => p.vezes)).toEqual(["3"]);
  });
});

describe("abreComAlteracaoPendente: o editor abre 'alterado' quando houve conversão (para o Salvar ficar habilitado)", () => {
  it("só quando alguma forma antiga foi trazida para o quadro", () => {
    expect(abreComAlteracaoPendente(separarFormas([antiga(10, { nome: "10x no cartão", totais: [{ opcaoId: "a", baseCentavos: 395_000 }] })], opcoes, refs))).toBe(true);
    expect(abreComAlteracaoPendente(separarFormas([antiga(3, { nome: "Cartão 3x" })], opcoes, refs))).toBe(false);
    expect(abreComAlteracaoPendente(separarFormas([], opcoes, refs))).toBe(false);
  });
});

// ----- Revisão sênior 3.6c, passe 3 -----
describe("problemaDoParcelamento: opção sem itens (referência 0) não exige parcela, como o servidor (que pula a base 0)", () => {
  it("a linha só com a parcela da opção que tem valor está pronta para salvar", () => {
    expect(problemaDoParcelamento(linha("3", { a: "1.230,00" }), duas, { a: 348_000, b: 0 })).toBeNull();
  });

  it("a opção COM valor continua obrigatória", () => {
    expect(problemaDoParcelamento(linha("3", { b: "1.500,00" }), duas, { a: 348_000, b: 420_000 })).toBe("Cartão 3x, Linha Suprema: digite o valor da parcela.");
  });

  it("sem as referências, o comportamento é o de antes (todas as opções exigem parcela)", () => {
    expect(problemaDoParcelamento(linha("3", { a: "1.230,00" }), duas)).toBe("Cartão 3x, Linha Gold: digite o valor da parcela.");
  });
});

describe("separarFormas: a forma com NOME PRÓPRIO não é renomeada nem perde a descrição na abertura (só nome genérico converte)", () => {
  const um = [{ id: "a" }];
  const converte = (nome: string, vezes = 3) => separarFormas([antiga(vezes, { nome })], um, refs).parcelamentos.length === 1;

  it.each(["3x no cartão", "Cartão 3x", "Cartão em 3 vezes", "3x", "3X NO CARTÃO", "3x no crédito", "cartao 3x sem juros", "3 vezes"])("nome genérico '%s' converte", (nome) => {
    expect(converte(nome)).toBe(true);
  });

  it.each(["Promo Black Friday 3x", "Cartão Gold 3x", "3x Black Friday", "Parcelado da Maria 3x", "Cartão 6x", "Pix"])("nome próprio '%s' fica em 'Outras formas', com o nome e sem conversão", (nome) => {
    const r = separarFormas([antiga(3, { nome })], um, refs);
    expect(r.parcelamentos).toHaveLength(0);
    expect(r.convertidas).toBe(0);
    expect(r.extras.map((e) => e.nome)).toEqual([nome]);
  });

  it("o editor não abre 'alterado' por causa de uma forma de nome próprio", () => {
    expect(abreComAlteracaoPendente(separarFormas([antiga(3, { nome: "Promo Black Friday 3x" })], um, refs))).toBe(false);
  });
});

describe("separarFormas: não depende da ordem das formas", () => {
  it("uma forma antiga conversível em 3x gravada ANTES da linha salva 'Cartão 3x' não toma o número dela", () => {
    const velha = antiga(3, { id: "velha", nome: "3x no cartão", modoAjuste: "PERCENTUAL", ajustePb: 500, totais: [] });
    const salva = antiga(3, { id: "salva", nome: "Cartão 3x" });
    const r = separarFormas([velha, salva], opcoes, refs);
    expect(r.parcelamentos).toHaveLength(1);
    expect(r.parcelamentos[0].parcelas.a).toBe("1.230,00"); // é a linha salva (3.690,00 ÷ 3), não a conversão em %
    expect(r.extras.map((e) => e.nome)).toEqual(["3x no cartão"]);
    expect(r.convertidas).toBe(0);
  });
});
