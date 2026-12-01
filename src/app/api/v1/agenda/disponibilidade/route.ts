import { naoEncontrada } from "@/lib/api-v1/nao-encontrada";
import { rotaV1 } from "@/lib/api-v1/rota";
import { consultaDisponibilidadeSchema } from "@/modules/agente/schemas-visitas";
import { consultarDisponibilidade } from "@/modules/agente/servico-visitas";

export const dynamic = "force-dynamic";

/**
 * `consultarDisponibilidade`: janelas livres de visita (segunda a sexta, sem almoço, só a partir do dia útil seguinte e com folga de
 * expediente, fora de feriado e de bloqueio de agenda). Horário reservado por visita pendente de QUALQUER conversa não aparece.
 */
export const GET = rotaV1({ operacao: "consultarDisponibilidade", consulta: consultaDisponibilidadeSchema }, async ({ db, consulta }) => ({
  corpo: await consultarDisponibilidade(db as Parameters<typeof consultarDisponibilidade>[0], consulta),
}));

export const POST = naoEncontrada;
export const PUT = naoEncontrada;
export const PATCH = naoEncontrada;
export const DELETE = naoEncontrada;
