/**
 * Nome de cliente para a API do agente (Fase 8-A2). Funções puras.
 *
 * "Nome equivalente" = o PRIMEIRO nome igual, sem acento, sem maiúsculas e sem pontuação: "Maria José" e "maria" são o mesmo;
 * "Zé" e "José" não são (viram clientes separados, com aviso). Separar nunca mistura os dados de duas pessoas.
 */

/** Primeiro nome normalizado (sem acento, minúsculo, só letras e dígitos). Vazio se não houver nome. */
export function primeiroNomeNormalizado(nome: string): string {
  const semAcento = nome.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  for (const parte of semAcento.split(/\s+/)) {
    const limpo = parte.replace(/[^a-z0-9]/g, "");
    if (limpo) return limpo;
  }
  return "";
}

export function nomesEquivalentes(a: string, b: string): boolean {
  const x = primeiroNomeNormalizado(a);
  return x !== "" && x === primeiroNomeNormalizado(b);
}

/** Só o primeiro nome, como foi escrito (é o único dado de nome que a API devolve de um cliente existente). */
export function primeiroNomeParaExibir(nome: string): string {
  const primeiro = nome.trim().split(/\s+/)[0] ?? "";
  return primeiro.slice(0, 40);
}
