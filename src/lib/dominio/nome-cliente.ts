/**
 * Nome de cliente para a API do agente (Fase 8-A2). Funções puras.
 *
 * "Nome equivalente" = o PRIMEIRO nome igual, sem acento, sem maiúsculas e sem pontuação: "Maria José" e "maria" são o mesmo;
 * "Zé" e "José" não são (viram clientes separados, com aviso). Separar nunca mistura os dados de duas pessoas.
 * Funciona com qualquer alfabeto (letras e dígitos Unicode); nome sem nenhuma letra ("???", emoji) compara o texto inteiro.
 */

const TEM_LETRA_OU_DIGITO = /[\p{L}\p{N}]/u;

/**
 * O primeiro nome como foi escrito: pula o que não tem letra nem dígito ("-", "...") e entende "Sobrenome, Nome" (vírgula no fim do
 * primeiro termo = ordem invertida; o nome é o termo seguinte). Vazio se não houver nenhum termo com letra.
 */
function primeiroNomeBruto(nome: string): string {
  const termos = nome
    .trim()
    .split(/\s+/)
    .filter((t) => TEM_LETRA_OU_DIGITO.test(t));
  if (termos.length === 0) return "";
  if (termos[0]!.endsWith(",") && termos.length > 1) return termos[1]!;
  return termos[0]!;
}

/** Primeiro nome normalizado (sem acento, minúsculo, só letras e dígitos). Vazio se não houver nome com letra. */
export function primeiroNomeNormalizado(nome: string): string {
  return (
    primeiroNomeBruto(nome)
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      // \p{M}: as marcas combinantes de outros alfabetos (devanágari, tailandês) fazem parte da letra; só as do latim saem acima.
      .replace(/[^\p{L}\p{N}\p{M}]/gu, "")
  );
}

export function nomesEquivalentes(a: string, b: string): boolean {
  const x = primeiroNomeNormalizado(a);
  const y = primeiroNomeNormalizado(b);
  if (x !== "" && y !== "") return x === y;
  // Sem letra em um dos nomes ("???", emoji): último recurso, o texto inteiro igual (o mesmo contato não vira dois clientes).
  const bruto = (n: string) => n.trim().toLowerCase();
  return bruto(a) !== "" && bruto(a) === bruto(b);
}

/** Só o primeiro nome, como foi escrito (é o único dado de nome que a API devolve de um cliente existente). */
export function primeiroNomeParaExibir(nome: string): string {
  const primeiro = primeiroNomeBruto(nome).replace(/[,;]+$/, "");
  return Array.from(primeiro || "Cliente")
    .slice(0, 40)
    .join("");
}
