/** Regras puras dos anexos da API do agente de atendimento (Fase 8-A3). */

/** Até quantos anexos do agente um projeto aceita (os já anexados mais os envios pendentes). */
export const LIMITE_DE_ANEXOS_DO_AGENTE = 30;

/** Depois deste prazo a confirmação do envio é recusada e o objeto não confirmado é removido pelo cron. */
export const PRAZO_DO_ENVIO_MINUTOS = 15;

export const TAMANHO_MAXIMO_DO_ANEXO_BYTES = 10 * 1024 * 1024;

/** Categoria do `Anexo` criado pelo agente. */
export const CATEGORIA_ANEXO_DO_AGENTE = "agente-whatsapp";

/** Tipos que o agente pode declarar (o contrato). HEIC não está aqui: é recusado com mensagem própria. */
export const MIMES_DO_AGENTE = ["image/jpeg", "image/png", "image/webp", "application/pdf", "image/vnd.dwg"] as const;
export type MimeDoAgente = (typeof MIMES_DO_AGENTE)[number];

export const EXTENSAO_DO_MIME: Readonly<Record<MimeDoAgente, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
  "image/vnd.dwg": "dwg",
};

/** Quantos envios ainda cabem no projeto. Nunca negativo. */
export function vagasNaCota(anexosVivos: number, enviosPendentes: number, limite = LIMITE_DE_ANEXOS_DO_AGENTE): number {
  return Math.max(0, limite - anexosVivos - enviosPendentes);
}

export function prazoDoEnvio(agora: Date): Date {
  return new Date(agora.getTime() + PRAZO_DO_ENVIO_MINUTOS * 60_000);
}
