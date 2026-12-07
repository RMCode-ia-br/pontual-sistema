/**
 * Regras puras do restauro do contador de propostas na rodada de E2E (decisão 226), separadas do banco para serem provadas por
 * teste unitário. Ver `guardarContadorDePropostas` / `devolverContadorDePropostas` em `banco.ts`.
 */

/**
 * O valor a devolver no fim da rodada: o que foi guardado no início, mas NUNCA abaixo de (maior número emitido + 1). Quando só o
 * E2E criou propostas, elas já foram apagadas e vale o guardado. Se alguém criou proposta REAL durante a rodada (ex.: a 2018), o
 * contador não volta para 2016: a próxima proposta real seguiria fora de ordem, com número menor que a anterior.
 * `guardado` nulo = nada foi guardado: não mexe em nada.
 */
export function contadorADevolver(guardado: number | null, maiorNumeroEmitido: number | null): number | null {
  if (guardado === null) return null;
  return maiorNumeroEmitido === null ? guardado : Math.max(guardado, maiorNumeroEmitido + 1);
}

/**
 * Guarda o contador só se NÃO existe arquivo. O arquivo de uma rodada interrompida tem o valor ORIGINAL (o atual já foi avançado pelos
 * testes); sobrescrevê-lo perderia números da sequência real. Duas rodadas na mesma pasta também não se sobrescrevem.
 */
export const deveGuardarContador = (arquivoJaExiste: boolean): boolean => !arquivoJaExiste;
