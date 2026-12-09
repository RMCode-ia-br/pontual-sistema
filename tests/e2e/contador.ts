/**
 * Regras puras do restauro do contador de propostas na rodada de E2E (decisão 226), separadas do banco para serem provadas por
 * teste unitário. Ver `guardarContadorDePropostas` / `devolverContadorDePropostas` em `banco.ts`.
 */

/**
 * O valor a devolver no fim da rodada: o que foi guardado no início, mas NUNCA abaixo de (maior número emitido + 1). Quando só o
 * E2E criou propostas, elas já foram apagadas e vale o guardado. Se alguém criou proposta REAL durante a rodada (ex.: a 2018), o
 * contador não volta para 2016: a próxima proposta real seguiria fora de ordem, com número menor que a anterior.
 * `guardado` NULO é o valor original (configuração sem número): devolve NULO. "Não havia arquivo" é outra coisa e nem chega aqui.
 */
export function contadorADevolver(guardado: number | null, maiorNumeroEmitido: number | null): number | null {
  if (guardado === null) return null;
  return maiorNumeroEmitido === null ? guardado : Math.max(guardado, maiorNumeroEmitido + 1);
}

/**
 * Contador de COMPRAS (`ContadorSequencia` chave "compra"): guarda o ÚLTIMO número usado (o de propostas guarda o próximo). O valor a
 * devolver é o guardado no início da rodada, mas NUNCA abaixo do maior número de compra que existe (uma compra real feita durante a
 * rodada não pode ficar com número maior que o contador). `guardado` NULO = a linha do contador não existia: se não sobrou nenhuma
 * compra, devolve NULO (a linha é removida, como estava); se sobrou, devolve o maior número.
 */
export function contadorDeComprasADevolver(guardado: number | null, maiorNumeroExistente: number | null): number | null {
  if (guardado === null) return maiorNumeroExistente;
  return maiorNumeroExistente === null ? guardado : Math.max(guardado, maiorNumeroExistente);
}

/** Horas depois das quais o arquivo guardado é considerado esquecido: o dono pode ter mudado o contador em Configurações desde então. */
export const HORAS_ATE_O_ARQUIVO_VENCER = 24;

/** O arquivo vence depois de 24 horas, ou se a data não existe ou é ilegível. */
export function arquivoVencido(guardadoEm: string | undefined, agora: Date = new Date()): boolean {
  const t = guardadoEm ? Date.parse(guardadoEm) : Number.NaN;
  return Number.isNaN(t) || agora.getTime() - t > HORAS_ATE_O_ARQUIVO_VENCER * 3_600_000;
}

/**
 * Guarda o contador só se NÃO existe arquivo ou ele está vencido. O arquivo RECENTE de uma rodada interrompida tem o valor ORIGINAL
 * (o atual já foi avançado pelos testes); sobrescrevê-lo perderia números da sequência real. Duas rodadas na mesma pasta também não
 * se sobrescrevem. O vencido (mais de 24 h) é substituído, para não desfazer uma mudança que o dono fez no contador depois.
 */
export const deveGuardarContador = (arquivoJaExiste: boolean, vencido: boolean): boolean => !arquivoJaExiste || vencido;

/**
 * Devolução do contador na ordem segura: RESTAURAR, CONFERIR e só então APAGAR o arquivo. Se a restauração falhar, ou se ela "der
 * certo" mas o valor lido de volta não conferir (por exemplo, o UPDATE não afetou nenhuma linha), o arquivo é MANTIDO e o erro sobe:
 * o valor original continua guardado para uma nova tentativa. As operações são injetadas para esta regra ser provada sem banco.
 */
export async function restaurarConferirEApagar(d: { restaurar: () => Promise<void>; conferir: () => Promise<boolean>; apagarArquivo: () => void }, qual = "propostas"): Promise<void> {
  await d.restaurar();
  if (!(await d.conferir())) throw new Error(`O contador de ${qual} não conferiu depois de restaurado: o arquivo do contador foi mantido para uma nova tentativa.`);
  d.apagarArquivo();
}
