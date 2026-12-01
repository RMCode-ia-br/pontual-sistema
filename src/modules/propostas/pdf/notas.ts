import { notasNumeradas } from "@/lib/dominio/texto-proposta";

/**
 * Altura útil de uma página A4 do PDF da proposta (842 − 36 de cima − 60 de baixo). O react-pdf CORTA (some texto) um bloco
 * `wrap={false}` mais alto que a página inteira; por isso o bloco das notas só é indivisível quando é seguramente menor.
 */
const ALTURA_UTIL_PT = 746;
/** Limite de segurança: 80% da página. Como a estimativa já passa do real (ver abaixo), o bloco real fica bem abaixo de uma página. */
const LIMITE_PT = ALTURA_UTIL_PT * 0.8;
/** Caracteres por linha de papel, de propósito abaixo do real (~125 medidos em Geist 8,5 pt na largura útil): superestima a altura. */
const CARACTERES_POR_LINHA = 100;
const ALTURA_DA_LINHA_PT = 11;
const ESPACO_ENTRE_NOTAS_PT = 3;
/** Título em caixa cinza + margens do bloco. */
const ALTURA_DO_TITULO_PT = 32;

/** Altura estimada (conservadora) do bloco "NOTAS IMPORTANTES", em pontos. */
export function alturaEstimadaDasNotas(notas: string[]): number {
  let total = ALTURA_DO_TITULO_PT;
  for (const n of notasNumeradas(notas)) {
    const linhas = n.split("\n").reduce((soma, l) => soma + Math.max(1, Math.ceil(l.length / CARACTERES_POR_LINHA)), 0);
    total += linhas * ALTURA_DA_LINHA_PT + ESPACO_ENTRE_NOTAS_PT;
  }
  return total;
}

/** Notas "curtas": o bloco inteiro vai junto para a página seguinte se não couber. Acima do limite quebra como antes (nunca corta). */
export function notasIndivisiveis(notas: string[]): boolean {
  return notasNumeradas(notas).length > 0 && alturaEstimadaDasNotas(notas) <= LIMITE_PT;
}
