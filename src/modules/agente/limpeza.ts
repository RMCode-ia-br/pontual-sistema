import "server-only";

import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { removerObjetoOuFalhar } from "@/lib/storage";

type Db = PrismaClient | Prisma.TransactionClient;

/** Quantos envios o cron trata por rodada (o resto fica para a próxima; nada acumula, é por dia). */
const POR_RODADA = 200;

/**
 * Limpeza diária (cron) dos objetos de envio da API que não são o anexo final:
 *  - envio NUNCA confirmado, depois dos 15 minutos de prazo (o objeto que subiu e ficou);
 *  - envio confirmado cujo anexo aponta para OUTRO objeto (foto reduzida e sem metadados): o original, com EXIF e GPS, sai daqui.
 * O envio só é marcado como removido se o Storage confirmou a remoção; se falhar, fica para a próxima rodada (um item com erro não
 * trava os demais). IDEMPOTENTE: rodar atrasada ou duas vezes não muda nada na segunda. Nunca toca no objeto que É o anexo.
 */
export async function removerEnviosVencidosDeAnexo(db: Db, agora = new Date()): Promise<{ enviosRemovidos: number; falhas: number }> {
  const pendentes = await db.$queryRaw<{ id: string; caminho: string }[]>`
    SELECT e.id, e.caminho
      FROM "EnvioAnexoApi" e
      LEFT JOIN "Anexo" a ON a.id = e."anexoId"
     WHERE e."removidoEm" IS NULL
       AND ((e."confirmadoEm" IS NULL AND e."expiraEm" < ${agora})
         OR (e."anexoId" IS NOT NULL AND a.caminho <> e.caminho))
     ORDER BY e."expiraEm" ASC
     LIMIT ${POR_RODADA}`;
  let removidos = 0;
  let falhas = 0;
  for (const envio of pendentes) {
    try {
      await removerObjetoOuFalhar(envio.caminho); // sem erro se o arquivo nunca chegou a subir
      const { count } = await db.envioAnexoApi.updateMany({ where: { id: envio.id, removidoEm: null }, data: { removidoEm: agora } });
      removidos += count;
    } catch {
      falhas += 1;
    }
  }
  return { enviosRemovidos: removidos, falhas };
}
