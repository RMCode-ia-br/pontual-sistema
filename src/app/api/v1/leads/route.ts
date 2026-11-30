import { naoEncontrada } from "@/lib/api-v1/nao-encontrada";
import { rotaV1 } from "@/lib/api-v1/rota";
import { novoLeadSchema } from "@/modules/leads/schemas";
import { registrarLead } from "@/modules/leads/servico";

export const dynamic = "force-dynamic";

/**
 * `registrarLead`: cria o cliente (se novo) e o projeto, com linha do tempo, tarefas e notificações. Idempotente pela
 * `Idempotency-Key`: cada chave diferente é UM PROJETO NOVO; repetir a mesma devolve o mesmo resultado.
 */
export const POST = rotaV1({ operacao: "registrarLead", idempotente: true, corpo: novoLeadSchema }, async ({ db, ator, corpo, ip, agora }) => ({
  corpo: await registrarLead(db as Parameters<typeof registrarLead>[0], ator, corpo, { ip, agora }),
}));

export const GET = naoEncontrada;
export const PUT = naoEncontrada;
export const PATCH = naoEncontrada;
export const DELETE = naoEncontrada;
