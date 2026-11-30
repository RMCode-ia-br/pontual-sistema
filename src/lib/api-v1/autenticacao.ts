import { timingSafeEqual } from "node:crypto";

import type { EscopoChaveApi, Prisma, PrismaClient } from "@/generated/prisma/client";
import { chaveAutentica } from "@/lib/dominio/chave-api";

import { chaveApiComFormatoValido, chaveDoCabecalho, hashDoChaveApi } from "./chave";
import { ErroApi } from "./erros";

type Db = PrismaClient | Prisma.TransactionClient;

export type ChaveAutenticada = { id: string; nome: string; prefixo: string; escopo: EscopoChaveApi; limitePorMinuto: number };

/** Mesma resposta para chave ausente, mal formada, desconhecida, revogada ou expirada: nada ajuda a adivinhar. */
function naoAutenticado(): ErroApi {
  return new ErroApi("NAO_AUTENTICADO", "Chave de API ausente, inválida ou desligada.");
}

function hashesIguais(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Autentica `Authorization: Bearer <chave>`. Lê o banco a CADA requisição (sem cache): chave revogada recebe 401 na hora.
 * A busca é pelo SHA-256 (índice único) e os hashes ainda são comparados em tempo constante.
 */
export async function autenticarChave(db: Db, autorizacao: string | null, agora: Date): Promise<ChaveAutenticada> {
  const chave = chaveDoCabecalho(autorizacao);
  if (!chave || !chaveApiComFormatoValido(chave)) throw naoAutenticado();
  const hash = hashDoChaveApi(chave);

  const linha = await db.chaveApi.findUnique({
    where: { hash },
    select: { id: true, nome: true, prefixo: true, hash: true, escopo: true, limitePorMinuto: true, revogadaEm: true, expiraEm: true, deletadoEm: true },
  });
  if (!linha || linha.deletadoEm || !hashesIguais(linha.hash, hash) || !chaveAutentica(linha, agora)) throw naoAutenticado();
  return { id: linha.id, nome: linha.nome, prefixo: linha.prefixo, escopo: linha.escopo, limitePorMinuto: linha.limitePorMinuto };
}

/** Anota o último uso e o último IP, no máximo uma escrita por minuto por chave (não pesa em cada requisição). */
export async function registrarUso(db: Db, chaveId: string, ip: string | null, agora: Date): Promise<void> {
  await db.chaveApi.updateMany({
    where: { id: chaveId, OR: [{ ultimoUsoEm: null }, { ultimoUsoEm: { lt: new Date(agora.getTime() - 60_000) } }] },
    data: { ultimoUsoEm: agora, ultimoIp: ip },
  });
}
