import type { Prisma, PrismaClient } from "@/generated/prisma/client";

type Db = PrismaClient | Prisma.TransactionClient;

/** Contadores de requisições com janela de mais de um dia já não servem a ninguém. */
const DIAS_DE_RETENCAO_DO_LIMITE = 1;

/**
 * Limpeza diária da API v1 (cron). IDEMPOTENTE: só apaga o que já venceu, então rodar atrasada ou duas vezes não muda nada
 * na segunda. Apaga (1) as respostas de Idempotency-Key vencidas e (2) os contadores de limite com janela de mais de um dia.
 * Nunca toca em chave de API.
 */
export async function limparDadosVencidosDaApi(db: Db, agora = new Date()): Promise<{ requisicoesIdempotentesRemovidas: number; limitesRemovidos: number }> {
  const corte = new Date(agora.getTime() - DIAS_DE_RETENCAO_DO_LIMITE * 24 * 60 * 60 * 1000);
  const idempotentes = await db.requisicaoIdempotente.deleteMany({ where: { expiraEm: { lt: agora } } });
  const limites = await db.limiteRequisicao.deleteMany({ where: { janela: { lt: corte } } });
  return { requisicoesIdempotentesRemovidas: idempotentes.count, limitesRemovidos: limites.count };
}
