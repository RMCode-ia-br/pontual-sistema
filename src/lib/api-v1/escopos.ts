import type { EscopoChaveApi } from "@/generated/prisma/client";

/**
 * Todas as operações da API v1 (`operationId` do `docs/api/openapi.yaml`). Toda rota declara uma delas em `rotaV1`.
 */
export const OPERACOES = [
  "verificarConexao",
  "buscarClientes",
  "registrarLead",
  "iniciarEnvioAnexo",
  "anexarArquivo",
  "registrarNaLinhaDoTempo",
  "consultarDisponibilidade",
  "agendarVisita",
  "listarVisitas",
  "alterarVisita",
  "confirmarVisita",
  "recusarVisita",
  "marcarLembreteDeConfirmacaoEnviado",
] as const;

export type Operacao = (typeof OPERACOES)[number];

/**
 * Escopo → operações que ele abre. A chave do agente ("agente-atendimento") só abre as operações deste mapa: operação fora
 * dele recebe 403, e nenhuma rota fora de `/api/v1` aceita chave de API. Escopo novo = decisão explícita aqui.
 */
export const ESCOPOS: Readonly<Record<EscopoChaveApi, readonly Operacao[]>> = {
  AGENTE_ATENDIMENTO: OPERACOES,
};

/** Nome do escopo como o contrato e a tela o mostram. */
export const NOME_DO_ESCOPO: Readonly<Record<EscopoChaveApi, string>> = {
  AGENTE_ATENDIMENTO: "agente-atendimento",
};

export function escopoAbre(escopo: EscopoChaveApi, operacao: Operacao): boolean {
  return ESCOPOS[escopo]?.includes(operacao) ?? false;
}
