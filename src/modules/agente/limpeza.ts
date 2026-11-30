import "server-only";

import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { removerObjeto } from "@/lib/storage";

type Db = PrismaClient | Prisma.TransactionClient;

/** Quantos envios vencidos o cron trata por rodada (o resto fica para a próxima; nada acumula, é por dia). */
const POR_RODADA = 200;

/**
 * Limpeza diária (cron) dos envios de anexo da API: o objeto que subiu ao Storage e NUNCA foi confirmado, depois que o prazo de 15
 * minutos passou, é removido do bucket e o envio é marcado como removido. IDEMPOTENTE: só trata o que ainda não foi removido, então
 * rodar atrasada ou duas vezes não muda nada na segunda. Nunca toca em envio confirmado nem em anexo.
 */
export async function removerEnviosVencidosDeAnexo(db: Db, agora = new Date()): Promise<{ enviosRemovidos: number }> {
  const vencidos = await db.envioAnexoApi.findMany({
    where: { confirmadoEm: null, removidoEm: null, expiraEm: { lt: agora } },
    select: { id: true, caminho: true },
    orderBy: { expiraEm: "asc" },
    take: POR_RODADA,
  });
  let removidos = 0;
  for (const envio of vencidos) {
    await removerObjeto(envio.caminho); // sem erro se o arquivo nunca chegou a subir
    const { count } = await db.envioAnexoApi.updateMany({ where: { id: envio.id, removidoEm: null, confirmadoEm: null }, data: { removidoEm: agora } });
    removidos += count;
  }
  return { enviosRemovidos: removidos };
}
