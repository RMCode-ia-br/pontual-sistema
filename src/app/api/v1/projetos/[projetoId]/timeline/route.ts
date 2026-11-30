import { naoEncontrada } from "@/lib/api-v1/nao-encontrada";
import { rotaV1 } from "@/lib/api-v1/rota";
import { novoRegistroTimelineSchema } from "@/modules/agente/schemas";
import { registrarResumoDoAgente } from "@/modules/agente/servico-timeline";

export const dynamic = "force-dynamic";

/** `registrarNaLinhaDoTempo`: registra o resumo da conversa do agente no projeto, como dado (nunca interpretado como HTML). */
export const POST = rotaV1({ operacao: "registrarNaLinhaDoTempo", idempotente: true, corpo: novoRegistroTimelineSchema }, async ({ db, ator, corpo, params, ip }) => ({
  corpo: await registrarResumoDoAgente(db as Parameters<typeof registrarResumoDoAgente>[0], ator, params.projetoId!, corpo.texto, { ip }),
}));

export const GET = naoEncontrada;
export const PUT = naoEncontrada;
export const PATCH = naoEncontrada;
export const DELETE = naoEncontrada;
