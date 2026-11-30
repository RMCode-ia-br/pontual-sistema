import { naoEncontrada } from "@/lib/api-v1/nao-encontrada";
import { rotaV1 } from "@/lib/api-v1/rota";
import { consultaClientesSchema } from "@/modules/leads/schemas";
import { buscarClientesParaAgente } from "@/modules/leads/queries";

export const dynamic = "force-dynamic";

/** `buscarClientes`: procura clientes pelo telefone, com os projetos e o status de cada um (dado mínimo: sem valor nem documento). */
export const GET = rotaV1({ operacao: "buscarClientes", consulta: consultaClientesSchema }, async ({ db, consulta, agora }) => ({
  corpo: await buscarClientesParaAgente(db, consulta.telefone, agora),
}));

export const POST = naoEncontrada;
export const PUT = naoEncontrada;
export const PATCH = naoEncontrada;
export const DELETE = naoEncontrada;
