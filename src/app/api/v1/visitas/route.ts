import { naoEncontrada } from "@/lib/api-v1/nao-encontrada";
import { rotaV1 } from "@/lib/api-v1/rota";
import { consultaVisitasSchema, novaVisitaSchema } from "@/modules/agente/schemas-visitas";
import { agendarVisita, listarVisitas } from "@/modules/agente/servico-visitas";

export const dynamic = "force-dynamic";

/**
 * `listarVisitas`: visitas de um dia, de um estado ou as que mudaram desde um instante (`atualizadasDesde`, até 200 em ordem de
 * `statusAtualizadoEm`). Sem webhook: é por aqui que o agente descobre a confirmação, a recusa e o prazo vencido.
 */
export const GET = rotaV1({ operacao: "listarVisitas", consulta: consultaVisitasSchema }, async ({ db, consulta }) => ({
  corpo: await listarVisitas(db as Parameters<typeof listarVisitas>[0], consulta),
}));

/** `agendarVisita`: reserva a visita como PENDENTE_CONFIRMACAO (código e prazo na resposta). Sob bloqueio: um horário, uma visita. */
export const POST = rotaV1({ operacao: "agendarVisita", idempotente: true, corpo: novaVisitaSchema }, async ({ db, ator, corpo, ip }) => ({
  corpo: await agendarVisita(db as Parameters<typeof agendarVisita>[0], ator, corpo, { ip }),
}));

export const PUT = naoEncontrada;
export const PATCH = naoEncontrada;
export const DELETE = naoEncontrada;
