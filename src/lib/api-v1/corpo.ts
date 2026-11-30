import { ErroApi } from "./erros";

/** Limite padrão do corpo JSON de uma requisição da API v1. Arquivo nunca vai no corpo: sobe direto ao Storage (8-A3). */
export const LIMITE_DO_CORPO_BYTES = 64 * 1024;

/**
 * Lê o corpo JSON com corte: confere o `content-length` (recusa cedo) E conta os bytes do fluxo (quem mente no cabeçalho
 * ou usa `chunked` também é cortado). Acima do limite: 413 sem ler o resto. Vazio ou JSON mal formado: 400.
 */
export async function lerCorpoJson(requisicao: Request, limiteBytes = LIMITE_DO_CORPO_BYTES): Promise<unknown> {
  const declarado = Number(requisicao.headers.get("content-length"));
  if (Number.isFinite(declarado) && declarado > limiteBytes) throw corpoGrande(limiteBytes);

  const leitor = requisicao.body?.getReader();
  if (!leitor) throw new ErroApi("CORPO_INVALIDO", "Envie o corpo da requisição em JSON.");

  const partes: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    total += value.byteLength;
    if (total > limiteBytes) {
      await leitor.cancel().catch(() => undefined);
      throw corpoGrande(limiteBytes);
    }
    partes.push(value);
  }
  if (total === 0) throw new ErroApi("CORPO_INVALIDO", "Envie o corpo da requisição em JSON.");

  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(partes)));
  } catch {
    throw new ErroApi("CORPO_INVALIDO", "O corpo não é um JSON válido em UTF-8.");
  }
}

function corpoGrande(limiteBytes: number): ErroApi {
  return new ErroApi("CORPO_GRANDE", `O corpo passa do limite de ${Math.round(limiteBytes / 1024)} KB.`);
}
