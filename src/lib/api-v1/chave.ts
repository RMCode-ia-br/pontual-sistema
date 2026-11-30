/**
 * Formato e hash das chaves de API (Fase 8-A). Bloco genérico, só para o servidor.
 *
 * Chave: `pnt_<prefixo>_<segredo>`. O `prefixo` (8 caracteres) é um identificador aleatório SEPARADO do segredo, visível
 * na tela para o dono reconhecer a chave. O segredo tem 256 bits. No banco fica só o SHA-256 da chave inteira; a busca é
 * pelo hash (índice único), então não há comparação de texto secreto que vaze por tempo de resposta.
 */
import { randomBytes } from "node:crypto";

import { hashDoToken } from "@/lib/tokens";

const MARCA = "pnt";
const ALFABETO = "abcdefghijkmnpqrstuvwxyz23456789";

/** `pnt_` + 8 letras/dígitos + `_` + 43 caracteres base64url (32 bytes). */
const FORMATO = /^pnt_[a-km-np-z2-9]{8}_[A-Za-z0-9_-]{43}$/;

export type ChaveGerada = {
  /** A chave em claro. Só existe aqui: mostrada uma vez e nunca guardada. */
  chave: string;
  prefixo: string;
  hash: string;
};

function prefixoAleatorio(): string {
  const bytes = randomBytes(8);
  let texto = "";
  for (const b of bytes) texto += ALFABETO[b % ALFABETO.length];
  return texto;
}

export function gerarChaveApi(): ChaveGerada {
  const prefixoCurto = prefixoAleatorio();
  const segredo = randomBytes(32).toString("base64url");
  const chave = `${MARCA}_${prefixoCurto}_${segredo}`;
  return { chave, prefixo: `${MARCA}_${prefixoCurto}`, hash: hashDoChaveApi(chave) };
}

export function hashDoChaveApi(chave: string): string {
  return hashDoToken(chave);
}

/** Rejeita lixo antes de consultar o banco. */
export function chaveApiComFormatoValido(chave: string): boolean {
  return FORMATO.test(chave);
}

/** Extrai a chave do cabeçalho `Authorization: Bearer <chave>`; nulo se faltar ou vier em outro esquema. */
export function chaveDoCabecalho(autorizacao: string | null | undefined): string | null {
  if (!autorizacao) return null;
  const achado = /^Bearer\s+(\S+)$/i.exec(autorizacao.trim());
  return achado ? achado[1]! : null;
}
