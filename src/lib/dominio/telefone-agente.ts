/**
 * Telefone brasileiro para a API do agente (Fase 8-A2). Função pura.
 *
 * Entrada: dígitos (a API só recebe dígitos, mas a função também tolera máscara, parênteses e traços). Aceita com ou sem o
 * código do país (55) e, nos celulares antigos, sem o 9. Saída: E.164 brasileiro (`+55` + DDD + número) e as VARIANTES com e sem
 * o 9 com que o mesmo aparelho pode ter sido cadastrado (a busca procura todas). Número que não é brasileiro: `null`.
 */
export type TelefoneDoAgente = {
  /** Forma canônica gravada: celular sempre com o 9 (`+5522999583288`). */
  e164: string;
  /** Formas sob as quais o mesmo número pode estar cadastrado (inclui a canônica). Celular: com e sem o 9. */
  variantes: string[];
};

export function telefoneBrasileiroParaAgente(entrada: string): TelefoneDoAgente | null {
  // Zero de tronco ("022 99958-3288", "0 22 ...") e prefixo internacional "00 55" não fazem parte do número.
  const digitos = entrada.replace(/\D/g, "").replace(/^0+/, "");
  let nacional: string;
  if ((digitos.length === 12 || digitos.length === 13) && digitos.startsWith("55")) nacional = digitos.slice(2);
  else if (digitos.length === 10 || digitos.length === 11) nacional = digitos;
  else return null;

  const ddd = nacional.slice(0, 2);
  // DDD brasileiro: 11 a 99, sem zero em nenhum dos dois dígitos.
  if (!/^[1-9][1-9]$/.test(ddd)) return null;
  const local = nacional.slice(2);

  if (nacional.length === 11) {
    // Celular com o 9: o número local começa por 9.
    if (local[0] !== "9") return null;
    return montar(ddd, local);
  }
  // 10 dígitos: fixo (começa por 2 a 5) ou celular antigo sem o 9 (começa por 6 a 9): este ganha o 9.
  if (/^[6-9]/.test(local)) return montar(ddd, `9${local}`);
  if (/^[2-5]/.test(local)) return { e164: `+55${nacional}`, variantes: [`+55${nacional}`] };
  return null;
}

function montar(ddd: string, localComNove: string): TelefoneDoAgente {
  const e164 = `+55${ddd}${localComNove}`;
  const semNove = `+55${ddd}${localComNove.slice(1)}`;
  return { e164, variantes: [e164, semNove] };
}
