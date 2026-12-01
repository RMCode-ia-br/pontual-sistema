import { naoEncontrada } from "@/lib/api-v1/nao-encontrada";
import { rotaV1 } from "@/lib/api-v1/rota";
import { corpoVazioSchema } from "@/modules/agente/schemas-visitas";
import { marcarLembreteDeConfirmacaoEnviado } from "@/modules/agente/servico-visitas";

export const dynamic = "force-dynamic";

/** `marcarLembreteDeConfirmacaoEnviado`: o agente já lembrou o Marcelo da visita pendente. Idempotente. */
export const POST = rotaV1({ operacao: "marcarLembreteDeConfirmacaoEnviado", idempotente: true, corpo: corpoVazioSchema }, async ({ db, ator, params, ip }) => ({
  corpo: await marcarLembreteDeConfirmacaoEnviado(db as Parameters<typeof marcarLembreteDeConfirmacaoEnviado>[0], ator, params.visitaId!, { ip }),
}));

export const GET = naoEncontrada;
export const PUT = naoEncontrada;
export const PATCH = naoEncontrada;
export const DELETE = naoEncontrada;
