import { naoEncontrada } from "@/lib/api-v1/nao-encontrada";
import { rotaV1 } from "@/lib/api-v1/rota";
import { alteracaoVisitaSchema } from "@/modules/agente/schemas-visitas";
import { alterarVisita } from "@/modules/agente/servico-visitas";

export const dynamic = "force-dynamic";

/**
 * `alterarVisita`: remarca (volta a pendente, com novo código e prazo), cancela ou registra a confirmação de presença do cliente.
 * Só visita criada pela chave do agente (outra: 403) e ainda em aberto.
 */
export const PATCH = rotaV1({ operacao: "alterarVisita", idempotente: true, corpo: alteracaoVisitaSchema }, async ({ db, ator, corpo, params, ip }) => ({
  corpo: await alterarVisita(db as Parameters<typeof alterarVisita>[0], ator, params.visitaId!, corpo, { ip }),
}));

export const GET = naoEncontrada;
export const POST = naoEncontrada;
export const PUT = naoEncontrada;
export const DELETE = naoEncontrada;
