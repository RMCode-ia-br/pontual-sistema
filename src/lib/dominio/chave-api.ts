/** Regras puras das chaves de API (Fase 8-A). */

export const MAXIMO_DE_CHAVES_ATIVAS = 5;
export const LIMITE_PADRAO_POR_MINUTO = 60;

export type SituacaoDaChave = "ATIVA" | "EXPIRADA" | "REVOGADA";

/** Situação DERIVADA na hora da consulta (nunca guardada): revogada vence expirada. */
export function situacaoDaChave(chave: { revogadaEm: Date | null; expiraEm: Date | null }, agora: Date): SituacaoDaChave {
  if (chave.revogadaEm) return "REVOGADA";
  if (chave.expiraEm && chave.expiraEm.getTime() <= agora.getTime()) return "EXPIRADA";
  return "ATIVA";
}

/** Só a chave ATIVA autentica. */
export function chaveAutentica(chave: { revogadaEm: Date | null; expiraEm: Date | null }, agora: Date): boolean {
  return situacaoDaChave(chave, agora) === "ATIVA";
}

/** Data de expiração a partir de uma validade em dias (vazio = sem expiração). */
export function expiraEmDeValidade(validadeDias: number | undefined, agora: Date): Date | null {
  if (!validadeDias) return null;
  return new Date(agora.getTime() + validadeDias * 24 * 60 * 60 * 1000);
}
