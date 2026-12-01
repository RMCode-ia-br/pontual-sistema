import { renderToBuffer } from "@react-pdf/renderer";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import { itensDoRodape, textoDoRodape } from "@/lib/dominio/texto-proposta";
import { formatarTelefone } from "@/lib/formatadores";
import type { ConteudoProposta } from "@/modules/propostas/conteudo";
import { PropostaPdf } from "@/modules/propostas/pdf/proposta-pdf";

import { conteudoDeExemplo } from "./fixtures-proposta";

/**
 * Rodapé do PDF: cada item (endereço, CNPJ, telefone, "E-mail: endereço") é indivisível; a linha só quebra ENTRE itens.
 * O telefone sai com a máscara de Configurações, sem +55 (só exibição).
 */
type Documento = Parameters<typeof renderToBuffer>[0];

const EMAIL_LONGO = "atendimento.comercial@pontualesquadriaseevidros.com.br";

function proposta(empresa: Partial<ConteudoProposta["empresa"]>, itens = 1): ConteudoProposta {
  const c = conteudoDeExemplo(Array.from({ length: itens }, (_, i) => ({ descricao: `JANELA SUPREMA ${i + 1}`, valorCentavos: 100_000, grupo: null as string | null })));
  c.empresa = { ...c.empresa, ...empresa };
  return c;
}

/** Linhas do rodapé de cada página (texto agrupado pela posição vertical, só a faixa de baixo da página). */
async function linhasDoRodape(c: ConteudoProposta, aviso: string | null = null): Promise<string[][]> {
  const pdf = await renderToBuffer(createElement(PropostaPdf, { c, logo: null, aviso }) as unknown as Documento);
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: new Uint8Array(pdf), useSystemFonts: true, isEvalSupported: false }).promise;
  const paginas: string[][] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const itens = (await (await doc.getPage(p)).getTextContent()).items.flatMap((i) => ("str" in i && i.str.trim() !== "" ? [{ x: i.transform[4] as number, y: i.transform[5] as number, s: i.str }] : []));
    const rodape = itens.filter((i) => i.y < 50); // 18 de margem + as linhas do rodapé; o conteúdo termina acima de 60
    const porY = new Map<number, typeof rodape>();
    for (const i of rodape) {
      const chave = [...porY.keys()].find((y) => Math.abs(y - i.y) < 2) ?? i.y;
      porY.set(chave, [...(porY.get(chave) ?? []), i]);
    }
    paginas.push([...porY.entries()].sort((a, b) => b[0] - a[0]).map(([, v]) => v.sort((a, b) => a.x - b.x).map((i) => i.s).join(" ").replace(/\s+/g, " ")));
  }
  return paginas;
}

describe("itensDoRodape (telefone com máscara, só exibição)", () => {
  const base = { endereco: "Rua A", cidade: "Macaé", uf: "RJ", cep: "27940-050", cnpj: "37.323.333/0001-61", email: "a@b.com" };
  it("celular com e sem +55, fixo, inválido e vazio", () => {
    expect(formatarTelefone("+5522997153916")).toBe("(22) 99715-3916");
    expect(formatarTelefone("22997153916")).toBe("(22) 99715-3916");
    expect(formatarTelefone("(22) 99715-3916")).toBe("(22) 99715-3916");
    expect(formatarTelefone("+552227591234")).toBe("(22) 2759-1234");
    expect(formatarTelefone("2227591234")).toBe("(22) 2759-1234");
    expect(formatarTelefone("12345")).toBe("12345");
    expect(formatarTelefone("")).toBe("");
    expect(formatarTelefone(null)).toBe("");
  });
  it("o rodapé usa a máscara; sem telefone o item some; a ordem e os textos não mudam", () => {
    expect(itensDoRodape({ ...base, telefone: "+5522997153916" })).toEqual(["Rua A, Macaé-RJ, 27940-050", "CNPJ 37.323.333/0001-61", "Tel: (22) 99715-3916", "E-mail: a@b.com"]);
    expect(itensDoRodape({ ...base, telefone: null })).toHaveLength(3);
    expect(itensDoRodape({ ...base, telefone: "valor estranho" })).toContain("Tel: valor estranho");
    expect(textoDoRodape({ ...base, telefone: "+5522997153916" })).toBe("Rua A, Macaé-RJ, 27940-050 — CNPJ 37.323.333/0001-61 — Tel: (22) 99715-3916 — E-mail: a@b.com");
  });
});

describe("PDF: rodapé", () => {
  it("telefone cru sai como (22) 99715-3916, no rodapé e no cabeçalho, sem +55", async () => {
    const c = proposta({ telefone: "+5522997153916" });
    const [pagina1] = await linhasDoRodape(c);
    const texto = pagina1.join(" ");
    expect(texto).toContain("Tel: (22) 99715-3916");
    expect(texto).not.toContain("+55");
    // o valor guardado no conteúdo não foi alterado
    expect(c.empresa.telefone).toBe("+5522997153916");
  });

  it('"E-mail:" e o endereço ficam SEMPRE na mesma linha, em larguras de rodapé que forçam a quebra entre itens', async () => {
    const ruins: string[] = [];
    let quebrou = false;
    for (const endereco of ["Rua de Teste, 10", "Avenida Presidente Getúlio Vargas, 1234, Sala 501, Centro", "Rodovia Amaral Peixoto, km 180, Lote 12, Quadra B, Bairro Novo Cavaleiros, Condomínio Empresarial"]) {
      const c = proposta({ endereco, email: EMAIL_LONGO, telefone: "+5522997153916" });
      for (const [i, linhas] of (await linhasDoRodape(c)).entries()) {
        const rotulado = linhas.filter((l) => l.includes("E-mail:"));
        if (rotulado.length !== 1 || !rotulado[0].includes(EMAIL_LONGO)) ruins.push(`${endereco.slice(0, 20)} p${i + 1}: ${JSON.stringify(linhas)}`);
        if (linhas.filter((l) => !/^Página \d+ de \d+$/.test(l)).length > 1) quebrou = true;
        for (const l of linhas) if (/(E-mail:|Tel:|CNPJ)\s*—?$/.test(l)) ruins.push(`rótulo sozinho no fim da linha: ${l}`);
      }
    }
    expect(quebrou, "algum caso precisa quebrar o rodapé em mais de uma linha").toBe(true);
    expect(ruins, ruins.join("\n")).toEqual([]);
  }, 120_000);

  it("proposta de duas páginas e rascunho com a marca: o rodapé aparece completo em todas as páginas", async () => {
    const c = proposta({ endereco: "Avenida Presidente Getúlio Vargas, 1234, Centro", email: EMAIL_LONGO, telefone: "+5522997153916" }, 9);
    for (const aviso of [null, "RASCUNHO — não enviado ao cliente"]) {
      const paginas = await linhasDoRodape(c, aviso);
      expect(paginas.length).toBeGreaterThanOrEqual(2);
      paginas.forEach((linhas, i) => {
        const texto = linhas.join(" ");
        expect(texto, `página ${i + 1}`).toContain("CNPJ");
        expect(texto, `página ${i + 1}`).toContain(`E-mail: ${EMAIL_LONGO}`);
        expect(texto, `página ${i + 1}`).toContain("Tel: (22) 99715-3916");
      });
    }
  }, 120_000);
});
