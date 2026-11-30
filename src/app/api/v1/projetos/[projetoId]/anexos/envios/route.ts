import { naoEncontrada } from "@/lib/api-v1/nao-encontrada";
import { rotaV1 } from "@/lib/api-v1/rota";
import { novoEnvioAnexoSchema } from "@/modules/agente/schemas";
import { iniciarEnvio } from "@/modules/agente/servico-anexos";

export const dynamic = "force-dynamic";

/**
 * `iniciarEnvioAnexo`, passo 1: autoriza o envio de uma foto ou documento e devolve a URL de envio de uso único, direto no Storage
 * (o arquivo nunca passa pelo corpo da requisição: a Vercel aceita no máximo 4,5 MB). Cota de 30 anexos do agente por projeto.
 */
export const POST = rotaV1({ operacao: "iniciarEnvioAnexo", idempotente: true, corpo: novoEnvioAnexoSchema }, async ({ db, ator, corpo, params, ip, agora }) => ({
  corpo: await iniciarEnvio(db as Parameters<typeof iniciarEnvio>[0], ator, params.projetoId!, corpo, { ip, agora }),
}));

export const GET = naoEncontrada;
export const PUT = naoEncontrada;
export const PATCH = naoEncontrada;
export const DELETE = naoEncontrada;
