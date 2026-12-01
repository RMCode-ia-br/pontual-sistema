import { naoEncontrada } from "@/lib/api-v1/nao-encontrada";
import { rotaV1 } from "@/lib/api-v1/rota";
import { respostaDoResponsavelSchema } from "@/modules/agente/schemas-visitas";
import { confirmarVisita } from "@/modules/agenda/confirmacao-visita";

export const dynamic = "force-dynamic";

/**
 * `confirmarVisita`: o Marcelo respondeu "OK <código>" no WhatsApp. Confere o remetente (celular de um responsável; o número do agente
 * é recusado), o código, o estado e o prazo. Já confirmada, por qualquer via, devolve a mesma visita.
 */
export const POST = rotaV1({ operacao: "confirmarVisita", idempotente: true, corpo: respostaDoResponsavelSchema }, async ({ db, ator, corpo, params, ip }) => ({
  corpo: await confirmarVisita(db as Parameters<typeof confirmarVisita>[0], params.visitaId!, { via: "AGENTE_WHATSAPP", ator, remetenteTelefone: corpo.remetenteTelefone, codigo: corpo.codigo }, { ip }),
}));

export const GET = naoEncontrada;
export const PUT = naoEncontrada;
export const PATCH = naoEncontrada;
export const DELETE = naoEncontrada;
