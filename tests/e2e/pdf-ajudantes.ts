/**
 * Normalização ÚNICA de texto para comparar o que o PDF diz com o que o teste espera. O pdfjs entrega o texto em pedaços ("03", "x",
 * "de", "CRÉDITO", ";") e o helper os junta com espaço; então "03x de R$ 1.230,00 – CARTÃO DE CRÉDITO;" chega como
 * "03 x de R$ 1.230,00 – CARTÃO DE CRÉDITO ;". Esta função leva os DOIS lados ao mesmo formato: o texto lido do PDF
 * (`textoDoPdf` já a aplica) e o esperado do teste (`normalizarTexto("03x de …")`). Valores e números não mudam: só espaços.
 */
export function normalizarTexto(texto: string): string {
  return texto
    .replace(/[\s ]+/g, " ") // qualquer espaço (inclusive o sem quebra do "R$ 1.230,00") vira um só
    .replace(/(\d) x(?= |$)/g, "$1x") // "03 x de" → "03x de" (só o 'x' minúsculo depois de número; "2000 X 1200" não muda)
    .replace(/(\d) X(?= [A-ZÀ-Ú])/g, "$1X") // "10 X NO CARTÃO" → "10X NO CARTÃO" (maiúsculo seguido de LETRA; entre medidas o 'X' é seguido de número e não muda)
    .replace(/ ([;,.:)])/g, "$1") // sem espaço antes de ; , . : )
    .replace(/\( /g, "(") // sem espaço depois de (
    .trim();
}

/** Texto de um PDF lido com o pdfjs (sem renderizar): todas as páginas, normalizado por `normalizarTexto`. */
export async function textoDoPdf(pdf: Buffer): Promise<string> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const documento = await pdfjs.getDocument({ data: new Uint8Array(pdf), useSystemFonts: true, isEvalSupported: false }).promise;
  const paginas: string[] = [];
  for (let n = 1; n <= documento.numPages; n++) {
    const conteudo = await (await documento.getPage(n)).getTextContent();
    paginas.push(conteudo.items.map((i) => ("str" in i ? i.str : "")).join(" "));
  }
  return normalizarTexto(paginas.join(" "));
}
