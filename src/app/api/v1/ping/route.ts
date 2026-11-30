import { NOME_DO_ESCOPO } from "@/lib/api-v1/escopos";
import { naoEncontrada } from "@/lib/api-v1/nao-encontrada";
import { rotaV1 } from "@/lib/api-v1/rota";

export const dynamic = "force-dynamic";

/**
 * Operação `verificarConexao`: o agente confere se a chave, a URL e o relógio estão certos antes de operar. Não lê dado do
 * sistema: devolve só o nome e o prefixo da própria chave, o escopo e a hora do servidor.
 */
export const GET = rotaV1({ operacao: "verificarConexao" }, async ({ chave, agora }) => ({
  corpo: { ok: true, chave: { nome: chave.nome, prefixo: chave.prefixo }, escopo: NOME_DO_ESCOPO[chave.escopo], horaDoServidor: agora.toISOString() },
}));

// Outros métodos: erro no formato do contrato (nunca o 405 em HTML do Next).
export const POST = naoEncontrada;
export const PUT = naoEncontrada;
export const PATCH = naoEncontrada;
export const DELETE = naoEncontrada;
