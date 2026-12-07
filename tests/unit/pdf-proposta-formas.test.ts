import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { renderToBuffer } from "@react-pdf/renderer";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import { montarFormasDePagamento, nomeDoParcelamento, parcelaDoParcelamento, type FormaExtraEntrada, type FormaPagamentoConteudo } from "@/lib/dominio/alternativas-pagamento";
import { TITULO_PRAZO_ANTIGO, TITULO_PRAZO_NOVO } from "@/lib/dominio/texto-proposta";
import { PropostaPdf } from "@/modules/propostas/pdf/proposta-pdf";
import type { ConteudoProposta } from "@/modules/propostas/conteudo";

import { conteudoDeExemplo } from "./fixtures-proposta";

type Documento = Parameters<typeof renderToBuffer>[0];
const pdftotext = ["pdftotext", "C:/Program Files/Git/ucrt64/bin/pdftotext.exe"].find((c) => spawnSync(c, ["-v"], { stdio: "ignore" }).error === undefined);
const GOLDEN = join(__dirname, "golden");

/** Texto do PDF (uma linha do papel por linha; "\f" separa as páginas), como `pdftotext` o extrai. */
async function textoDoPdf(c: ConteudoProposta): Promise<string> {
  const pdf = await renderToBuffer(createElement(PropostaPdf, { c, logo: null }) as unknown as Documento);
  const dir = mkdtempSync(join(tmpdir(), "pdf-formas-"));
  try {
    const arquivo = join(dir, "proposta.pdf");
    writeFileSync(arquivo, pdf);
    return execFileSync(pdftotext!, ["-raw", "-enc", "UTF-8", arquivo, "-"], { encoding: "utf8" }).replace(/\r\n/g, "\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Compara com o texto gravado ANTES da Fase 3.6a (`GRAVAR_GOLDEN=1` regrava; só use isso numa versão sem formas extras). */
function conferirComGolden(nome: string, texto: string) {
  const arquivo = join(GOLDEN, `${nome}.txt`);
  if (process.env.GRAVAR_GOLDEN) {
    mkdirSync(GOLDEN, { recursive: true });
    writeFileSync(arquivo, texto, "utf8");
    return;
  }
  expect(existsSync(arquivo), `falta o texto gravado ${nome}.txt`).toBe(true);
  expect(texto).toBe(readFileSync(arquivo, "utf8"));
}

/** Propostas "antigas" (sem formas extras), cobrindo cada ramo do bloco de pagamento de hoje. */
const CASOS: Record<string, () => ConteudoProposta> = {
  "uma-opcao-50-25-25": () =>
    conteudoDeExemplo([
      { descricao: "BOX FRONTAL EM VIDROS TEMPERADOS INCOLOR DE 8MM", valorCentavos: 413000, tipoDesenho: "BOX_FRONTAL", grupo: "BOX" },
      { descricao: "GUARDA CORPO EM VIDROS TEMPERADOS INCOLOR DE 10MM", valorCentavos: 270000, tipoDesenho: "GUARDA_CORPO", grupo: "GUARDA CORPO" },
    ]),
  "duas-opcoes-com-nota-e-desconto": () => conteudoDeExemplo([{ descricao: "PORTA", valorCentavos: 100000 }], [{ nome: "Linha Suprema" }, { nome: "Linha Gold", descontoCentavos: 5000 }], { comNotaFiscal: true }),
  "texto-livre-a-combinar": () => {
    const c = conteudoDeExemplo([{ descricao: "JANELA", valorCentavos: 250000 }]);
    c.pagamento = { ...c.pagamento, condicaoNome: "A combinar", textoLivre: "A combinar", parcelas: [] };
    return c;
  },
  "cartao-ate-12x": () => {
    const c = conteudoDeExemplo([{ descricao: "JANELA", valorCentavos: 250000 }]);
    c.pagamento = { ...c.pagamento, condicaoNome: "Cartão", parcelas: [{ descricao: "No cartão", percentualPb: 10000, gatilho: "CONFIRMACAO", forma: "CARTAO_CREDITO", diasApos: null, dataFixa: null, parcelasCartao: 12 }] };
    return c;
  },
};

describe.skipIf(pdftotext === undefined)("PDF sem formas extras é IDÊNTICO ao de antes da Fase 3.6a (texto extraído igual)", () => {
  for (const [nome, montar] of Object.entries(CASOS)) {
    it(nome, async () => {
      conferirComGolden(nome, await textoDoPdf(montar()));
    }, 60_000);
  }

  it("snapshot antigo (sem o campo novo) e snapshot com a lista vazia saem iguais", async () => {
    for (const [nome, montar] of Object.entries(CASOS)) {
      const antigo = montar();
      expect("formasPagamento" in antigo, nome).toBe(false);
      const vazio = { ...montar(), formasPagamento: [] } as ConteudoProposta;
      expect(await textoDoPdf(vazio), nome).toBe(await textoDoPdf(antigo));
    }
  }, 120_000);
});

// ----- Com formas extras: quadros verticais em no máximo duas colunas, com quebra de página -----

type Palavra = { pagina: number; x: number; y: number; texto: string };

/**
 * Palavras do PDF com a posição aproximada: `pdftotext -layout` mantém as colunas lado a lado, então o deslocamento da palavra na
 * linha (x), o número da linha (y) e a página (quebra de pagina separa) dizem em que coluna e página cada uma caiu, sem olhar o desenho.
 */
function palavrasDoPdf(pdf: Buffer): Palavra[] {
  const dir = mkdtempSync(join(tmpdir(), "pdf-layout-"));
  try {
    const arquivo = join(dir, "proposta.pdf");
    writeFileSync(arquivo, pdf);
    const texto = execFileSync(pdftotext!, ["-layout", "-enc", "UTF-8", arquivo, "-"], { encoding: "utf8" }).replace(/\r\n/g, "\n");
    const palavras: Palavra[] = [];
    texto.split("\f").forEach((pagina, p) => {
      pagina.split("\n").forEach((linha, y) => {
        for (const m of linha.matchAll(/\S+/g)) palavras.push({ pagina: p + 1, x: m.index ?? 0, y, texto: m[0] });
      });
    });
    return palavras;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Agrupa posições próximas (até 8 caracteres de diferença) em colunas. */
function colunasDe(xs: number[]): number[][] {
  const ordenadas = [...xs].sort((a, b) => a - b);
  const grupos: number[][] = [];
  for (const x of ordenadas) {
    const ultimo = grupos[grupos.length - 1];
    if (ultimo && x - ultimo[ultimo.length - 1] <= 8) ultimo.push(x);
    else grupos.push([x]);
  }
  return grupos;
}

const FORMAS_5 = [
  // Primeira palavra do nome de cada forma, como o PDF a escreve (maiúsculas).
  { nome: "À vista", marca: "VISTA" },
  { nome: "Transferência", marca: "TRANSFERÊNCIA" },
  { nome: "Cartão-3x", marca: "CARTÃO-3X" },
  { nome: "Cartão-10x", marca: "CARTÃO-10X" },
  { nome: "Boleto", marca: "BOLETO" },
];

/** 2 opções de produto (A: R$ 15.360,00; B: R$ 15.000,00 com desconto) e 5 formas de pagamento, com `itens` itens no escopo. */
function propostaCom5Formas(itens: number, antigo = false): ConteudoProposta {
  const lista = Array.from({ length: itens }, (_, i) => ({ descricao: `JANELA DE CORRER COM 02 FOLHAS EM ALUMÍNIO LINHA SUPREMA ${i + 1}`, valorCentavos: i === 0 ? 1_536_000 : 0, grupo: null as string | null }));
  const c = conteudoDeExemplo(lista, [{ nome: "Linha Suprema" }, { nome: "Linha Gold", descontoCentavos: 36_000 }]);
  const bases = c.opcoes.map((o) => ({ id: o.id, nome: o.nome, baseCentavos: o.totais.itensCentavos - o.totais.descontoCentavos, acrescimoNotaCentavos: 0, totalCentavos: o.totais.totalCentavos }));
  const cartao = (n: number) => [{ descricao: "No cartão", percentualPb: 10000, gatilho: "CONFIRMACAO", forma: "CARTAO_CREDITO", diasApos: null, dataFixa: null, parcelasCartao: n }];
  const digitados = (porcentagem: number) => bases.map((b) => ({ opcaoId: b.id, baseCentavos: Math.round((b.baseCentavos * (100 + porcentagem)) / 100) }));
  const r = montarFormasDePagamento({
    nomePrincipal: "À vista",
    principal: { textoLivre: null, parcelas: c.pagamento.parcelas.slice(0, 1).map((p) => ({ ...p, percentualPb: 5000 })).concat([{ ...c.pagamento.parcelas[2], percentualPb: 5000 }]) },
    extras: [
      { nome: "Transferência", modoAjuste: "PERCENTUAL", ajustePb: -500, repasseCartao: false, textoLivre: null, parcelas: [{ descricao: "No Pix", percentualPb: 10000, gatilho: "CONFIRMACAO", forma: "PIX", diasApos: null, dataFixa: null, parcelasCartao: null }], totais: [] },
      { nome: "Cartão-3x", modoAjuste: "TOTAL_DIGITADO", ajustePb: 0, repasseCartao: true, textoLivre: null, parcelas: cartao(3), totais: digitados(5) },
      { nome: "Cartão-10x", modoAjuste: "TOTAL_DIGITADO", ajustePb: 0, repasseCartao: true, textoLivre: null, parcelas: cartao(10), totais: digitados(13) },
      { nome: "Boleto", modoAjuste: "PERCENTUAL", ajustePb: 0, repasseCartao: false, textoLivre: "A combinar com o consultor", parcelas: [], totais: [] },
    ],
    opcoes: bases,
    comNotaFiscal: false,
    acrescimoNotaPb: 500,
  });
  if (!r.ok) throw new Error(r.problemas.join(" "));
  c.formasPagamento = antigo ? semMarcaDeParcelamento(r.formas) : r.formas;
  return c;
}

/** Snapshot ANTIGO (enviado antes da 3.6c): as formas de cartão não têm `parcelamento` nem `parcelaCentavos`, e seguem em quadros próprios. */
function semMarcaDeParcelamento(formas: FormaPagamentoConteudo[]): FormaPagamentoConteudo[] {
  return formas.map(({ parcelamento: _p, porOpcao, ...f }) => ({ ...f, porOpcao: porOpcao.map(({ parcelaCentavos: _q, ...t }) => t) }));
}

describe.skipIf(pdftotext === undefined)("PDF com 5 formas de pagamento e 2 opções de produto (snapshot antigo: cada forma no seu quadro)", () => {
  it("quadros em no máximo DUAS colunas, cada forma nas duas opções, valores certos e nenhum quadro partido entre páginas", async () => {
    const pdf = await renderToBuffer(createElement(PropostaPdf, { c: propostaCom5Formas(3, true), logo: null }) as unknown as Documento);
    if (process.env.SALVAR_PDF) writeFileSync(join(process.cwd(), "test-results", "pdf-formas-5x2.pdf"), pdf);
    const palavras = palavrasDoPdf(pdf);
    const texto = palavras.map((p) => p.texto).join(" ");

    // Cada forma aparece uma vez por opção de produto (2x), e "VALOR TOTAL" 10 vezes (5 formas × 2 opções).
    for (const f of FORMAS_5) expect(palavras.filter((p) => p.texto === f.marca), f.nome).toHaveLength(2);
    expect(palavras.filter((p) => p.texto === "VALOR")).toHaveLength(10);

    // No máximo duas colunas: a posição horizontal dos nomes das formas forma no máximo 2 grupos (nunca 3).
    const colunas = colunasDe(FORMAS_5.flatMap((f) => palavras.filter((p) => p.texto === f.marca).map((p) => p.x)));
    expect(colunas.length).toBeLessThanOrEqual(2);
    expect(colunas.length).toBe(2);

    // Valores: cartões da opção A (R$ 15.360,00): 3x +5% = 16.128,00 → 03X de 5.376,00; 10x +13% = 17.356,80 → 10X de 1.735,68.
    expect(texto).toContain("03x de R$ 5.376,00 – CARTÃO DE CRÉDITO");
    expect(texto).toContain("10x de R$ 1.735,68 – CARTÃO DE CRÉDITO");
    expect(texto).toContain("A COMBINAR COM O CONSULTOR");
    expect(texto).toContain("TOTAL R$ 14.592,00"); // Pix −5% sobre 15.360,00
  }, 60_000);

  it("com muitos itens o escopo empurra as formas para a quebra de página: nenhum quadro se parte (nome e valor na mesma página)", async () => {
    let achou = false;
    for (let itens = 6; itens <= 20 && !achou; itens++) {
      const pdf = await renderToBuffer(createElement(PropostaPdf, { c: propostaCom5Formas(itens, true), logo: null }) as unknown as Documento);
      const palavras = palavrasDoPdf(pdf);
      const paginasDasFormas = new Set(FORMAS_5.flatMap((f) => palavras.filter((p) => p.texto === f.marca).map((p) => p.pagina)));
      // Mesmo quando passa de uma página, cada nome de forma é seguido de "VALOR" na MESMA página.
      for (const f of FORMAS_5) {
        for (const nome of palavras.filter((p) => p.texto === f.marca)) {
          const seguinte = palavras.find((p) => p.texto === "VALOR" && (p.pagina > nome.pagina || (p.pagina === nome.pagina && p.y > nome.y)));
          expect(seguinte?.pagina, `${f.nome} com ${itens} itens`).toBe(nome.pagina);
        }
      }
      if (paginasDasFormas.size >= 2) {
        achou = true;
        if (process.env.SALVAR_PDF) writeFileSync(join(process.cwd(), "test-results", "pdf-formas-5x2-quebra.pdf"), pdf);
      }
    }
    expect(achou, "nenhuma quantidade de itens fez as formas atravessarem a quebra de página").toBe(true);
  }, 120_000);

  it("dados para pagamento e chave Pix continuam em peso normal e copiáveis, também com formas extras", async () => {
    const c = propostaCom5Formas(3);
    c.pagamento.dadosPagamento = "Favorecido: Pontual Soluções\nChave Pix: exemplo@pontual.com.br";
    const pdf = await renderToBuffer(createElement(PropostaPdf, { c, logo: null }) as unknown as Documento);
    const palavras = palavrasDoPdf(pdf).map((p) => p.texto);
    expect(palavras).toContain("exemplo@pontual.com.br");
    expect(palavras).toContain("Favorecido:");
  }, 60_000);
});

// ----- Casos reais do Marcelo: o PDF do sistema diz o que o PDF dele diz, sem diferença de centavo -----

describe.skipIf(pdftotext === undefined)("PDF das propostas 1260-26 e 1261-26: os mesmos valores do PDF do Marcelo", () => {
  const sinal = (percentualPb: number, gatilho: string) => ({ descricao: gatilho === "CONFIRMACAO" ? "Sinal na confirmação" : "Restante na instalação", percentualPb, gatilho, forma: null, diasApos: null, dataFixa: null, parcelasCartao: null });
  const cartao = (n: number) => [{ descricao: "No cartão", percentualPb: 10000, gatilho: "CONFIRMACAO", forma: "CARTAO_CREDITO", diasApos: null, dataFixa: null, parcelasCartao: n }];

  async function pdfDoCaso(itens: number[], cartoes: { n: number; total: number }[], antigo = false) {
    const c = conteudoDeExemplo(itens.map((valorCentavos, i) => ({ descricao: `ITEM ${i + 1}`, valorCentavos, grupo: null })));
    const op = c.opcoes[0];
    const r = montarFormasDePagamento({
      nomePrincipal: "À vista",
      principal: { textoLivre: null, parcelas: [sinal(5000, "CONFIRMACAO"), sinal(5000, "ENTREGA_E_INSTALACAO")] },
      extras: cartoes.map((k) => ({ nome: `Cartão ${k.n}x`, modoAjuste: "TOTAL_DIGITADO" as const, ajustePb: 0, repasseCartao: true, textoLivre: null, parcelas: cartao(k.n), totais: [{ opcaoId: op.id, baseCentavos: k.total }] })),
      opcoes: [{ id: op.id, nome: op.nome, baseCentavos: op.totais.itensCentavos - op.totais.descontoCentavos, acrescimoNotaCentavos: 0, totalCentavos: op.totais.totalCentavos }],
      comNotaFiscal: false,
      acrescimoNotaPb: 500,
    });
    if (!r.ok) throw new Error(r.problemas.join(" "));
    c.formasPagamento = antigo ? semMarcaDeParcelamento(r.formas) : r.formas;
    return (await textoDoPdf(c)).replace(/\s/g, " ");
  }

  it("1260-26: valor total R$ 16.200,00 em 3x de 5.400,00, 6x de 2.775,00, 10x de 1.735,00 e à vista R$ 15.360,00 com sinal de 50%", async () => {
    const t = await pdfDoCaso([12 * 98_000, 255_000, 105_000], [{ n: 3, total: 1_620_000 }, { n: 6, total: 1_665_000 }, { n: 10, total: 1_735_000 }]);
    // Quadro único "À PRAZO": uma linha por parcelamento, cada uma com o total do próprio parcelamento; o à vista, com o total no pé.
    for (const esperado of ["À PRAZO", "03x de R$ 5.400,00 – CARTÃO DE CRÉDITO", "Total R$ 16.200,00", "06x de R$ 2.775,00 – CARTÃO DE CRÉDITO", "Total R$ 16.650,00", "10x de R$ 1.735,00 – CARTÃO DE CRÉDITO", "Total R$ 17.350,00", "VALOR TOTAL R$ 15.360,00", "50% (R$ 7.680,00)"]) expect(t, esperado).toContain(esperado);
    expect(t).not.toContain("CARTÃO 3X"); // as linhas moram no quadro único, não em quadros próprios
    expect(t).not.toContain("(última"); // as parcelas do Marcelo são exatas: nenhuma diferença de centavo para a última
    expect(t.match(/50% \(R\$ 7\.680,00\)/g)).toHaveLength(2); // sinal e restante
  }, 60_000);

  it("1261-26: valor total R$ 10.620,00 em 3x de 3.540,00, 6x de 1.815,00, 10x de 1.135,00 e à vista R$ 10.050,00 com sinal de 50%", async () => {
    const t = await pdfDoCaso([465_000, 430_000, 110_000], [{ n: 3, total: 1_062_000 }, { n: 6, total: 1_089_000 }, { n: 10, total: 1_135_000 }]);
    for (const esperado of ["À PRAZO", "03x de R$ 3.540,00 – CARTÃO DE CRÉDITO", "Total R$ 10.620,00", "06x de R$ 1.815,00 – CARTÃO DE CRÉDITO", "Total R$ 10.890,00", "10x de R$ 1.135,00 – CARTÃO DE CRÉDITO", "Total R$ 11.350,00", "VALOR TOTAL R$ 10.050,00", "50% (R$ 5.025,00)"]) expect(t, esperado).toContain(esperado);
    expect(t).not.toContain("(última");
    expect(t.match(/50% \(R\$ 5\.025,00\)/g)).toHaveLength(2);
  }, 60_000);

  it("snapshot antigo dos mesmos casos (sem a marca de parcelamento): cada cartão no seu quadro, com o total no pé e os mesmos valores", async () => {
    const t = await pdfDoCaso([12 * 98_000, 255_000, 105_000], [{ n: 3, total: 1_620_000 }, { n: 6, total: 1_665_000 }, { n: 10, total: 1_735_000 }], true);
    for (const esperado of ["CARTÃO 3X", "VALOR TOTAL R$ 16.200,00", "03x de R$ 5.400,00 – CARTÃO DE CRÉDITO", "VALOR TOTAL R$ 16.650,00", "06x de R$ 2.775,00 – CARTÃO DE CRÉDITO", "VALOR TOTAL R$ 17.350,00", "10x de R$ 1.735,00 – CARTÃO DE CRÉDITO", "VALOR TOTAL R$ 15.360,00"]) expect(t, esperado).toContain(esperado);
    expect(t).not.toContain("À PRAZO");
  }, 60_000);
});

// ----- Fase 3.6c: quadro único "À PRAZO", prazo congelado, dados para pagamentos -----

const sinalDe = (percentualPb: number, gatilho: string) => ({ descricao: gatilho === "CONFIRMACAO" ? "Sinal na confirmação do pedido" : "Restante na entrega e instalação", percentualPb, gatilho, forma: "PIX", diasApos: null, dataFixa: null, parcelasCartao: null });
const linhaAPrazo = (vezes: number, parcelaCentavos: number, opcaoIds: string[]): FormaExtraEntrada => ({
  nome: nomeDoParcelamento(vezes), modoAjuste: "TOTAL_DIGITADO", ajustePb: 0, repasseCartao: true, textoLivre: null, parcelas: [parcelaDoParcelamento(vezes)],
  totais: opcaoIds.map((opcaoId) => ({ opcaoId, baseCentavos: vezes * parcelaCentavos })),
});

/** Proposta fictícia com os números do pedido do Marcelo: à vista R$ 3.480,00 (50% + 50%); 3x R$ 1.230,00; 6x R$ 630,00; 10x R$ 395,00. */
function propostaDoMarcelo(extra: Partial<ConteudoProposta> = {}, opcoes: { nome: string }[] = [{ nome: "Opção 1" }]): ConteudoProposta {
  const c = conteudoDeExemplo([{ descricao: "JANELA DE CORRER 02 FOLHAS", valorCentavos: 348_000, tipoDesenho: "JANELA_CORRER", grupo: null }], opcoes, { notas: ["Este serviço está sob os termos e condições da empresa."], ...extra });
  const bases = c.opcoes.map((o) => ({ id: o.id, nome: o.nome, baseCentavos: o.totais.itensCentavos - o.totais.descontoCentavos, acrescimoNotaCentavos: o.totais.acrescimoNotaCentavos, totalCentavos: o.totais.totalCentavos }));
  const ids = bases.map((b) => b.id);
  const r = montarFormasDePagamento({
    nomePrincipal: "À vista",
    principal: { textoLivre: null, parcelas: [sinalDe(5000, "CONFIRMACAO"), sinalDe(5000, "ENTREGA_E_INSTALACAO")] },
    extras: [linhaAPrazo(3, 123_000, ids), linhaAPrazo(6, 63_000, ids), linhaAPrazo(10, 39_500, ids)],
    opcoes: bases,
    comNotaFiscal: c.comNotaFiscal,
    acrescimoNotaPb: c.acrescimoNotaPb,
  });
  if (!r.ok) throw new Error(r.problemas.join(" "));
  c.formasPagamento = r.formas;
  return c;
}

describe.skipIf(pdftotext === undefined)("PDF 3.6c: quadro único À PRAZO", () => {
  it("à vista com o total no pé e À PRAZO com uma linha por parcelamento, cada uma com o próprio total (sem total único)", async () => {
    const t = (await textoDoPdf(propostaDoMarcelo())).replace(/\s+/g, " ");
    expect(t).toContain("À VISTA 50% (R$ 1.740,00) — SINAL NA CONFIRMAÇÃO DO PEDIDO — PIX; 50% (R$ 1.740,00) — RESTANTE NA ENTREGA E INSTALAÇÃO — PIX; VALOR TOTAL R$ 3.480,00");
    expect(t).toContain("À PRAZO 03x de R$ 1.230,00 – CARTÃO DE CRÉDITO; Total R$ 3.690,00 06x de R$ 630,00 – CARTÃO DE CRÉDITO; Total R$ 3.780,00 10x de R$ 395,00 – CARTÃO DE CRÉDITO; Total R$ 3.950,00");
    expect(t.match(/À PRAZO/g)).toHaveLength(1);
    expect(t).not.toContain("CARTÃO 3X");
    expect(t).not.toContain("VALOR TOTAL R$ 3.690,00"); // o total do parcelamento é "Total", logo abaixo da linha dele
  }, 60_000);

  it("o nome da forma principal sai como o usuário digitou (só em maiúsculas), sem correção", async () => {
    const c = propostaDoMarcelo();
    c.formasPagamento![0] = { ...c.formasPagamento![0], nome: "Á vista no Pix" };
    const t = (await textoDoPdf(c)).replace(/\s+/g, " ");
    expect(t).toContain("Á VISTA NO PIX");
  }, 60_000);

  it("com nota fiscal: a linha mostra o que o cliente paga por parcela (com a nota) e o total, com o centavo na última", async () => {
    const c = conteudoDeExemplo([{ descricao: "ESPELHO", valorCentavos: 300_000, tipoDesenho: "ESPELHO", grupo: null }], [{ nome: "Opção 1" }], { comNotaFiscal: true, notas: [] });
    const o = c.opcoes[0];
    const r = montarFormasDePagamento({
      nomePrincipal: "À vista",
      principal: { textoLivre: null, parcelas: [sinalDe(10000, "CONFIRMACAO")] },
      extras: [linhaAPrazo(3, 100_004, [o.id])],
      opcoes: [{ id: o.id, nome: o.nome, baseCentavos: o.totais.itensCentavos, acrescimoNotaCentavos: o.totais.acrescimoNotaCentavos, totalCentavos: o.totais.totalCentavos }],
      comNotaFiscal: true,
      acrescimoNotaPb: c.acrescimoNotaPb,
    });
    if (!r.ok) throw new Error(r.problemas.join(" "));
    expect(r.formas[1].porOpcao[0]).toMatchObject({ parcelaCentavos: 100_004, baseCentavos: 300_012, acrescimoNotaCentavos: 15_001, totalCentavos: 315_013 });
    c.formasPagamento = r.formas;
    const t = (await textoDoPdf(c)).replace(/\s+/g, " ");
    // 315.013 ÷ 3 = 105.004,33: duas parcelas de R$ 1.050,04 e a última de R$ 1.050,05; o total inclui a nota.
    expect(t).toContain("03x de R$ 1.050,04 (última R$ 1.050,05) – CARTÃO DE CRÉDITO; Total R$ 3.150,13 (com nota fiscal)");
  }, 60_000);

  it("duas opções de produto: o quadro À PRAZO aparece uma vez por opção, com as parcelas de cada uma", async () => {
    const c = propostaDoMarcelo({}, [{ nome: "Linha Suprema" }, { nome: "Linha Gold" }]);
    const t = (await textoDoPdf(c)).replace(/\s+/g, " ");
    expect(t.match(/À PRAZO/g)).toHaveLength(2);
    expect(t.match(/03x de R\$ 1\.230,00 – CARTÃO DE CRÉDITO; Total R\$ 3\.690,00/g)).toHaveLength(2);
    expect(t).toContain("• LINHA SUPREMA:");
    expect(t).toContain("• LINHA GOLD:");
  }, 60_000);

  it("o quadro À PRAZO nunca se parte entre páginas, em nenhuma quantidade de itens", async () => {
    let atravessou = false;
    for (let itens = 2; itens <= 12; itens++) {
      const lista = Array.from({ length: itens }, (_, i) => ({ descricao: `JANELA DE CORRER COM 02 FOLHAS EM ALUMÍNIO LINHA SUPREMA ${i + 1}`, valorCentavos: i === 0 ? 348_000 : 0, grupo: null as string | null }));
      const c = conteudoDeExemplo(lista);
      const o = c.opcoes[0];
      const r = montarFormasDePagamento({
        nomePrincipal: "À vista",
        principal: { textoLivre: null, parcelas: [sinalDe(5000, "CONFIRMACAO"), sinalDe(5000, "ENTREGA_E_INSTALACAO")] },
        extras: [linhaAPrazo(3, 123_000, [o.id]), linhaAPrazo(6, 63_000, [o.id]), linhaAPrazo(10, 39_500, [o.id])],
        opcoes: [{ id: o.id, nome: o.nome, baseCentavos: o.totais.itensCentavos, acrescimoNotaCentavos: 0, totalCentavos: o.totais.totalCentavos }],
        comNotaFiscal: false,
        acrescimoNotaPb: 500,
      });
      if (!r.ok) throw new Error(r.problemas.join(" "));
      c.formasPagamento = r.formas;
      const palavras = palavrasDoPdf(await renderToBuffer(createElement(PropostaPdf, { c, logo: null }) as unknown as Documento));
      const de = (t: string) => palavras.filter((p) => p.texto === t);
      // as três linhas do quadro (03x, 06x, 10x) e o "TOTAL" da última caem na mesma página; o título dos termos não fica sozinho no pé
      const paginaDe = (t: string) => new Set(de(t).map((p) => p.pagina));
      expect(paginaDe("03x").size, `${itens} itens`).toBe(1);
      expect([...paginaDe("06x")], `${itens} itens`).toEqual([...paginaDe("03x")]);
      expect([...paginaDe("10x")], `${itens} itens`).toEqual([...paginaDe("03x")]);
      expect([...new Set(de("COMERCIAIS").map((p) => p.pagina))], `${itens} itens`).toEqual([...paginaDe("03x")]);
      if (new Set(palavras.map((p) => p.pagina)).size >= 2) atravessou = true;
    }
    expect(atravessou, "nenhuma quantidade de itens passou da primeira página").toBe(true);
  }, 180_000);
});

describe.skipIf(pdftotext === undefined)("PDF 3.6c: prazo de entrega congelado e dados para pagamentos", () => {
  const base = () => conteudoDeExemplo([{ descricao: "JANELA", valorCentavos: 250_000 }]);
  const noTexto = async (c: ConteudoProposta) => (await textoDoPdf(c)).replace(/\s+/g, " ");

  it("snapshot SEM prazo.titulo (enviado antes da 3.6c) segue com o texto antigo; com o título novo, sai o novo", async () => {
    expect(await noTexto(base())).toContain(TITULO_PRAZO_ANTIGO);
    expect(await noTexto(base())).not.toContain("APÓS CONFIRMAÇÃO DO PEDIDO");
    const novo = base();
    novo.prazo = { ...novo.prazo, titulo: TITULO_PRAZO_NOVO };
    const t = await noTexto(novo);
    expect(t).toContain("PRAZO DE ENTREGA (APÓS CONFIRMAÇÃO DO PEDIDO):");
    expect(t).not.toContain("APÓS MEDIÇÃO EXATA");
  }, 60_000);

  it("o título dos dados bancários só aparece quando há dados, e as linhas continuam como digitadas", async () => {
    const c = base();
    c.pagamento.dadosPagamento = "Favorecido: Fulano de Teste\nChave Pix: teste@exemplo.com";
    const t = await noTexto(c);
    expect(t).toContain("• DADOS PARA PAGAMENTOS: Favorecido: Fulano de Teste Chave Pix: teste@exemplo.com");
    const sem = base();
    sem.pagamento.dadosPagamento = null;
    expect(await noTexto(sem)).not.toContain("DADOS PARA PAGAMENTOS");
  }, 60_000);

  it("proposta sem formas extras mantém a ordem de sempre: VALOR TOTAL antes das linhas (só ganha o título dos dados)", async () => {
    const t = await noTexto(base());
    expect(t.indexOf("• VALOR TOTAL")).toBeLessThan(t.indexOf("50% (R$ 1.250,00)"));
    expect(t).not.toContain("À PRAZO");
  }, 60_000);

  // Golden NOVOS (3.6c): o texto do PDF com os números do pedido do Marcelo e a proposta nova com o prazo novo.
  it("golden: à vista 3.480,00 e À PRAZO 3x 1.230,00, 6x 630,00, 10x 395,00", async () => {
    const c = propostaDoMarcelo();
    c.prazo = { ...c.prazo, modo: "TOTAL", totalMinDias: 20, totalMaxDias: 35, titulo: TITULO_PRAZO_NOVO };
    conferirComGolden("a-vista-a-prazo-marcelo", await textoDoPdf(c));
  }, 60_000);

  it("golden: proposta nova sem formas extras com o prazo novo (só o título do prazo difere do golden de mesma base)", async () => {
    const c = conteudoDeExemplo([
      { descricao: "BOX FRONTAL EM VIDROS TEMPERADOS INCOLOR DE 8MM", valorCentavos: 413000, tipoDesenho: "BOX_FRONTAL", grupo: "BOX" },
      { descricao: "GUARDA CORPO EM VIDROS TEMPERADOS INCOLOR DE 10MM", valorCentavos: 270000, tipoDesenho: "GUARDA_CORPO", grupo: "GUARDA CORPO" },
    ]);
    c.prazo = { ...c.prazo, titulo: TITULO_PRAZO_NOVO };
    conferirComGolden("prazo-texto-novo", await textoDoPdf(c));
  }, 60_000);
});
