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

/** Controles, DEL e C1, invisíveis e marcas de direção (RLO) e os caracteres que não valem em nome de arquivo. Montada por código (U+XXXX) para o fonte não esconder caractere invisível. */
const FAIXAS_PROIBIDAS: ReadonlyArray<readonly [number, number]> = [
  [0x0000, 0x001f], [0x007f, 0x009f], [0x200b, 0x200f], [0x202a, 0x202e], [0x2060, 0x2069], [0xfeff, 0xfeff], [0x00ad, 0x00ad], [0x061c, 0x061c], [0x2028, 0x2029],
];
const CARACTERES_PROIBIDOS_NO_NOME = new RegExp(
  `[${FAIXAS_PROIBIDAS.map(([a, b]) => `${String.fromCharCode(a)}-${String.fromCharCode(b)}`).join("")}<>:\"|?*]`,
  "g",
);
/**
 * Nome com que o anexo fica guardado: a extensão passa a ser a do TIPO REAL do arquivo (o que o agente declarou no nome não vale: um PDF
 * chamado "x.html" ou "x.exe" seria baixado com essa extensão) e saem controles, DEL e C1, marcas de direção (RLO engana a extensão na
 * tela) e invisíveis. Nunca cortado no meio de um par de substitutos.
 */
export function nomeFinalDoAnexo(nomeDeclarado: string, extensaoReal: string): string {
  const semCaminho = nomeDeclarado.split(/[\\/]/).pop() ?? "";
  const limpo = Array.from(semCaminho.replace(CARACTERES_PROIBIDOS_NO_NOME, "").trim());
  const ponto = limpo.lastIndexOf(".");
  const base = (ponto >= 0 ? limpo.slice(0, ponto) : limpo).join("").trim() || "arquivo";
  return `${Array.from(base).slice(0, 100).join("")}.${extensaoReal}`;
}

/** Fotos por pedido (projeto) que o agente pode enviar, por padrão (Marcelo, 2026-11-30). O valor vivo está em Configurações > Integrações. */
export const LIMITE_DE_FOTOS_PADRAO = 6;

/** Só estes tipos contam no limite de fotos: PDF e DWG ficam de fora (o teto de 30 anexos continua valendo para tudo). */
export const MIMES_DE_FOTO = ["image/jpeg", "image/png", "image/webp"] as const;

export function ehMimeDeFoto(mime: string): boolean {
  return (MIMES_DE_FOTO as readonly string[]).includes(mime);
}

/** Quantas fotos ainda cabem no pedido (as já anexadas mais os envios de foto pendentes). Nunca negativo. */
export function vagasDeFoto(fotosVivas: number, enviosDeFotoPendentes: number, limite = LIMITE_DE_FOTOS_PADRAO): number {
  return Math.max(0, limite - fotosVivas - enviosDeFotoPendentes);
}

/** Quantos envios ainda cabem no projeto. Nunca negativo. */
export function vagasNaCota(anexosVivos: number, enviosPendentes: number, limite = LIMITE_DE_ANEXOS_DO_AGENTE): number {
  return Math.max(0, limite - anexosVivos - enviosPendentes);
}

export function prazoDoEnvio(agora: Date): Date {
  return new Date(agora.getTime() + PRAZO_DO_ENVIO_MINUTOS * 60_000);
}
