import { naoEncontrada } from "@/lib/api-v1/nao-encontrada";
import { rotaV1 } from "@/lib/api-v1/rota";
import { recusaDoResponsavelSchema } from "@/modules/agente/schemas-visitas";
import { recusarVisita } from "@/modules/agenda/confirmacao-visita";

export const dynamic = "force-dynamic";

/**
 * `recusarVisita`: o Marcelo respondeu "NAO <código>". `motivo` HORARIO_INDISPONIVEL (padrão) libera o horário e o projeto não muda;
 * NAO_ATENDEMOS libera o horário e ENCERRA o pedido (projeto perdido) quando está no início do funil, sem proposta e sem outra visita aberta.
 */
export const POST = rotaV1({ operacao: "recusarVisita", idempotente: true, corpo: recusaDoResponsavelSchema }, async ({ db, ator, corpo, params, ip }) => ({
  corpo: await recusarVisita(db as Parameters<typeof recusarVisita>[0], params.visitaId!, { via: "AGENTE_WHATSAPP", ator, remetenteTelefone: corpo.remetenteTelefone, codigo: corpo.codigo }, corpo.motivo ?? "HORARIO_INDISPONIVEL", { ip }),
}));

export const GET = naoEncontrada;
export const PUT = naoEncontrada;
export const PATCH = naoEncontrada;
export const DELETE = naoEncontrada;
