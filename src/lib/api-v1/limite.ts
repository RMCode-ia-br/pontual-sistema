import type { Prisma, PrismaClient } from "@/generated/prisma/client";

type Db = PrismaClient | Prisma.TransactionClient;

const MINUTO_MS = 60_000;

/** Início da janela de 1 minuto (UTC) que contém `agora`. */
export function janelaDoMinuto(agora: Date): Date {
  return new Date(Math.floor(agora.getTime() / MINUTO_MS) * MINUTO_MS);
}

export type VereditoDoLimite = { permitido: boolean; retryAfterSegundos: number };

/** `total` já conta a requisição atual. Acima do limite, diz em quantos segundos a janela vira. */
export function avaliarLimite(total: number, limite: number, agora: Date): VereditoDoLimite {
  const fimDaJanela = janelaDoMinuto(agora).getTime() + MINUTO_MS;
  return { permitido: total <= limite, retryAfterSegundos: Math.max(1, Math.ceil((fimDaJanela - agora.getTime()) / 1000)) };
}

/** Limite de tentativas SEM chave válida, por IP e por minuto (contra adivinhação de chave). */
export const LIMITE_FALHAS_POR_IP = 20;

/**
 * Conta mais uma requisição no alvo (`chave:<id>` ou `ip:<ip>`) e devolve o total da janela. Um único comando atômico
 * (INSERT ... ON CONFLICT DO UPDATE): vale com requisições simultâneas e em função sem servidor, sem memória compartilhada.
 * A janela vai como texto ISO convertido em UTC para a coluna `timestamp` (que o Prisma guarda em UTC, sem fuso).
 */
export async function contarRequisicao(db: Db, alvo: string, agora: Date): Promise<number> {
  const janela = janelaDoMinuto(agora).toISOString();
  const linhas = await db.$queryRaw<{ total: number }[]>`
    INSERT INTO "LimiteRequisicao" (alvo, janela, total)
    VALUES (${alvo}, (${janela}::timestamptz AT TIME ZONE 'UTC'), 1)
    ON CONFLICT (alvo, janela) DO UPDATE SET total = "LimiteRequisicao".total + 1
    RETURNING total`;
  return Number(linhas[0]!.total);
}

/** Lê o total da janela sem contar (usado para recusar IP que já estourou as tentativas). */
export async function lerContagem(db: Db, alvo: string, agora: Date): Promise<number> {
  const janela = janelaDoMinuto(agora).toISOString();
  const linhas = await db.$queryRaw<{ total: number }[]>`
    SELECT total FROM "LimiteRequisicao" WHERE alvo = ${alvo} AND janela = (${janela}::timestamptz AT TIME ZONE 'UTC')`;
  return linhas[0] ? Number(linhas[0].total) : 0;
}
