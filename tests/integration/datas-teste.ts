/**
 * Datas de teste SEM dia de calendário fixo (regra 121): cada teste escolhe uma base recente (o último dia da semana pedido, com
 * folga para ficar no passado) e expressa as outras datas como deslocamentos dela (`somarDias`). Assim o que o teste confere
 * (intervalos, dia da semana, "antes/depois do aceite") não muda com o tempo, e nada é suposto sobre feriados de um ano específico:
 * quem depende de feriado ou de dia útil lê a configuração real na hora, como os testes já fazem.
 */

const dia = (iso: string) => new Date(`${iso}T12:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** `iso` + `dias` dias corridos (pode ser negativo). */
export function somarDias(isoData: string, dias: number): string {
  const d = dia(isoData);
  d.setUTCDate(d.getUTCDate() + dias);
  return iso(d);
}

/** Último dia da semana `diaDaSemana` (0 = domingo … 6 = sábado) que seja ao menos `folgaDias` dias anterior a hoje. */
export function baseRecente(diaDaSemana: number, folgaDias = 30, hoje: Date = new Date()): string {
  const alvo = new Date(hoje.getTime());
  alvo.setUTCDate(alvo.getUTCDate() - folgaDias);
  while (alvo.getUTCDay() !== diaDaSemana) alvo.setUTCDate(alvo.getUTCDate() - 1);
  return iso(alvo);
}

/**
 * Como `baseRecente`, mas recua semana a semana até que NENHUMA das datas `base + deslocamento` seja feriado cadastrado
 * (o conjunto vem da configuração real, lida na hora): a base nunca cai numa sexta-feira santa, por exemplo.
 */
export function baseLivreDeFeriado(feriados: ReadonlySet<string>, diaDaSemana: number, deslocamentos: readonly number[], folgaDias = 30, hoje: Date = new Date()): string {
  let base = baseRecente(diaDaSemana, folgaDias, hoje);
  for (let tentativas = 0; tentativas < 60; tentativas++) {
    if (deslocamentos.every((n) => !feriados.has(somarDias(base, n)))) return base;
    base = somarDias(base, -7);
  }
  throw new Error("Não achei uma base de datas sem feriado nas últimas 60 semanas.");
}
