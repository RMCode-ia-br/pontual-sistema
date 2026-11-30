import { z } from "zod";

import { MIMES_DO_AGENTE, TAMANHO_MAXIMO_DO_ANEXO_BYTES } from "@/lib/dominio/anexos-agente";

/**
 * Entradas das operações de anexo e linha do tempo da API do agente (Fase 8-A3; contrato em `docs/api/openapi.yaml`). ESTRITAS: campo
 * desconhecido é recusado (422). O arquivo nunca vai no corpo: sobe direto ao Storage (a Vercel aceita no máximo 4,5 MB de corpo).
 */
export const novoEnvioAnexoSchema = z.strictObject({
  nomeArquivo: z.string().trim().min(1).max(200),
  mimeType: z.enum(MIMES_DO_AGENTE),
  tamanhoBytes: z.number().int().min(1).max(TAMANHO_MAXIMO_DO_ANEXO_BYTES),
});
export type NovoEnvioAnexo = z.infer<typeof novoEnvioAnexoSchema>;

export const confirmacaoAnexoSchema = z.strictObject({
  envioId: z.string().trim().min(1).max(64),
});

/** O texto é guardado como dado (nunca interpretado como HTML) e NUNCA é cortado em silêncio: acima de 4.000 caracteres, 422. */
export const LIMITE_DO_RESUMO = 4000;
export const novoRegistroTimelineSchema = z.strictObject({
  tipo: z.literal("RESUMO_AGENTE"),
  texto: z.string().trim().min(1).max(LIMITE_DO_RESUMO),
});
