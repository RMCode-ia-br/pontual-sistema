import { renderToBuffer } from "@react-pdf/renderer";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import { montarFormasDePagamento } from "@/lib/dominio/alternativas-pagamento";
import type { ConteudoProposta } from "@/modules/propostas/conteudo";
import { alturaEstimadaDasNotas, notasIndivisiveis } from "@/modules/propostas/pdf/notas";
import { PropostaPdf } from "@/modules/propostas/pdf/proposta-pdf";

import { conteudoDeExemplo } from "./fixtures-proposta";

/**
 * Ajuste de layout (Marcelo, 01/12/2026): o bloco "NOTAS IMPORTANTES" nunca quebra entre duas páginas; se não couber no fim da
 * página, vai inteiro para a seguinte. Acima de um limite de tamanho o bloco volta a quebrar (um bloco indivisível mais alto que
 * a página seria CORTADO pelo react-pdf), e nenhum texto pode sumir.
 */
type Documento = Parameters<typeof renderToBuffer>[0];

const NOTAS_12 = [
  "Este serviço está sob os termos e condições da empresa.",
  "Não nos responsabilizamos por serviços de alvenaria ou de terceiros.",
  "Medidas finais conferidas na medição exata para produção.",
  "O prazo de entrega começa após a medição exata e a confirmação do sinal.",
  "Alterações de projeto após a produção iniciada serão orçadas à parte.",
  "A instalação depende do local liberado e sem interferências de outras obras.",
  "Os vidros temperados não podem ser cortados nem furados depois de produzidos.",
  "Pequenas variações de tonalidade do alumínio e do vidro são normais.",
  "A garantia cobre defeitos de fabricação e instalação, não o mau uso.",
  "Limpeza final da obra fica a cargo do contratante.",
  "Pontos de energia e acabamentos de alvenaria não fazem parte do escopo.",
  "Confirmando o pedido, a contratante concorda com os termos desta proposta.",
].map((n, i) => `${n} Medidas finais e condições conferidas na medição exata para produção, conforme combinado com o contratante (nota ${i + 1})`);

/** Proposta como a do Marcelo: uma opção, à vista R$ 3.480,00 em 50% + 50% e três parcelamentos no cartão. */
function propostaDoMarcelo(linhasDoCabecalho: number, notas = NOTAS_12): ConteudoProposta {
  const c = conteudoDeExemplo([{ descricao: "JANELA DE CORRER COM 02 FOLHAS EM ALUMÍNIO LINHA SUPREMA", valorCentavos: 348_000, grupo: null as string | null }], [{ nome: "Opção 1" }], { notas });
  c.cliente.nome = "Cliente de Teste" + " Sobrenome Comprido da Silva Pereira".repeat(linhasDoCabecalho);
  const bases = c.opcoes.map((o) => ({ id: o.id, nome: o.nome, baseCentavos: o.totais.itensCentavos - o.totais.descontoCentavos, acrescimoNotaCentavos: 0, totalCentavos: o.totais.totalCentavos }));
  const parcela = (descricao: string, gatilho: string, forma: string | null, n: number | null, pb: number) => ({ descricao, percentualPb: pb, gatilho, forma, diasApos: null, dataFixa: null, parcelasCartao: n });
  const cartao = (n: number) => [parcela("No cartão", "CONFIRMACAO", "CARTAO_CREDITO", n, 10000)];
  const total = (acresc: number) => bases.map((b) => ({ opcaoId: b.id, baseCentavos: Math.round((b.baseCentavos * (100 + acresc)) / 100) }));
  const r = montarFormasDePagamento({
    nomePrincipal: "À vista",
    principal: { textoLivre: null, parcelas: [parcela("Sinal", "CONFIRMACAO", "PIX", null, 5000), parcela("Restante", "ENTREGA_E_INSTALACAO", null, null, 5000)] },
    extras: [3, 6, 10].map((n, i) => ({ nome: `Cartão ${n}x`, modoAjuste: "TOTAL_DIGITADO" as const, ajustePb: 0, repasseCartao: true, textoLivre: null, parcelas: cartao(n), totais: total(5 + i * 4) })),
    opcoes: bases,
    comNotaFiscal: false,
    acrescimoNotaPb: 500,
  });
  if (!r.ok) throw new Error(r.problemas.join(" "));
  c.formasPagamento = r.formas;
  return c;
}

async function paginas(c: ConteudoProposta, aviso: string | null = null): Promise<string[]> {
  const pdf = await renderToBuffer(createElement(PropostaPdf, { c, logo: null, aviso }) as unknown as Documento);
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: new Uint8Array(pdf), useSystemFonts: true, isEvalSupported: false }).promise;
  const textos: string[] = [];
  for (let p = 1; p <= doc.numPages; p++) textos.push((await (await doc.getPage(p)).getTextContent()).items.map((i) => ("str" in i ? i.str : "")).join(" ").replace(/\s+/g, " "));
  return textos;
}

describe("notasIndivisiveis (limite de segurança)", () => {
  it("sem notas não há bloco; notas normais são indivisíveis", () => {
    expect(notasIndivisiveis([])).toBe(false);
    expect(notasIndivisiveis(["", "   "])).toBe(false);
    expect(notasIndivisiveis(NOTAS_12)).toBe(true);
  });
  it("conta cada linha digitada e a quebra por tamanho, de forma conservadora", () => {
    expect(alturaEstimadaDasNotas(["a\nb\nc"])).toBeGreaterThan(alturaEstimadaDasNotas(["a"]));
    expect(alturaEstimadaDasNotas(["x".repeat(400)])).toBeGreaterThan(alturaEstimadaDasNotas(["x".repeat(40)]));
  });
  it("notas muito longas (acima de 80% da página) voltam a poder quebrar", () => {
    expect(notasIndivisiveis(Array.from({ length: 30 }, () => "y".repeat(300)))).toBe(false);
  });
});

describe("PDF: NOTAS IMPORTANTES nunca se divide entre páginas", () => {
  it("caso do Marcelo, em várias posições do bloco perto do fim da página 1: título e as 12 notas ficam na MESMA página", async () => {
    const ruins: string[] = [];
    let viuDuasPaginas = false;
    let viuSalto = false; // notas que, sem o ajuste, começariam no pé da página 1: agora vão inteiras para a 2
    for (let linhas = 0; linhas <= 14; linhas++) {
      const pgs = await paginas(propostaDoMarcelo(linhas));
      if (pgs.length >= 2) viuDuasPaginas = true;
      if (pgs.length >= 2 && pgs[0].includes("ESCOPO DO SERVIÇO") && !pgs[0].includes("NOTAS IMPORTANTES")) viuSalto = true;
      const onde = new Set<number>();
      for (let k = 1; k <= 12; k++) {
        const p = pgs.findIndex((t) => t.includes(`(nota ${k})`));
        if (p < 0) ruins.push(`cabeçalho=${linhas}: nota ${k} sumiu`);
        onde.add(p);
      }
      const titulo = pgs.findIndex((t) => t.includes("NOTAS IMPORTANTES"));
      onde.add(titulo);
      if (onde.size !== 1) ruins.push(`cabeçalho=${linhas}: título e notas em páginas [${[...onde]}]`);
    }
    expect(viuDuasPaginas, "o cenário precisa gerar propostas de duas páginas").toBe(true);
    expect(viuSalto, "o cenário precisa incluir o salto do bloco inteiro para a página 2").toBe(true);
    expect(ruins, ruins.join("\n")).toEqual([]);
  }, 300_000);

  it("termos comerciais, prazo e assinatura: TERMOS COMERCIAIS nunca fica sozinho no pé e a assinatura acompanha a validade", async () => {
    const ruins: string[] = [];
    for (let linhas = 0; linhas <= 12; linhas++) {
      const pgs = await paginas(propostaDoMarcelo(linhas));
      pgs.forEach((t, i) => {
        if (/TERMOS COMERCIAIS\s*(1\.0 FORMA DE PAGAMENTO:)?\s*Página \d+ de \d+/.test(t)) ruins.push(`cabeçalho=${linhas}: termos sozinhos no pé da página ${i + 1}`);
      });
      const comAssinatura = pgs.findIndex((t) => t.includes("CONSULTOR TESTE") && t.includes("Att,"));
      const comValidade = pgs.findIndex((t) => t.includes("Validade da proposta"));
      if (comAssinatura !== comValidade) ruins.push(`cabeçalho=${linhas}: assinatura (pág. ${comAssinatura + 1}) separada da validade (pág. ${comValidade + 1})`);
    }
    expect(ruins, ruins.join("\n")).toEqual([]);
  }, 300_000);

  it("proposta curta: as notas cabem na página 1 e nada muda; rascunho com aviso também mostra tudo", async () => {
    const curta = conteudoDeExemplo([{ descricao: "JANELA SUPREMA 1", valorCentavos: 100_000, grupo: null as string | null }]);
    const pgs = await paginas(curta);
    expect(pgs[0]).toContain("NOTAS IMPORTANTES");
    expect(pgs[0]).toContain("Confirmando o pedido");
    const rascunho = await paginas(curta, "RASCUNHO — sem valor para o cliente");
    expect(rascunho.join(" ")).toContain("RASCUNHO");
    expect(rascunho.join(" ")).toContain("Confirmando o pedido");
  }, 60_000);

  it("notas MUITO longas (maiores que uma página): nenhum texto some", async () => {
    const longas = Array.from({ length: 40 }, (_, i) => `Nota longa número ${i + 1} fim${i + 1}. ` + "texto de enchimento para ocupar várias linhas do papel ".repeat(8));
    expect(notasIndivisiveis(longas)).toBe(false);
    const pgs = await paginas(propostaDoMarcelo(0, longas));
    const tudo = pgs.join(" ");
    for (let i = 1; i <= 40; i++) expect(tudo, `nota ${i}`).toContain(`fim${i}.`);
    expect(tudo).toContain("Validade da proposta");
  }, 120_000);
});
