import { createHash } from "node:crypto";

import sharp from "sharp";

import { ErroNegocio } from "@/lib/acoes";

import { dimensoesReduzidas, LADO_MAXIMO_REDUZIDO_PX, LIMITE_LADO_PX, LIMITE_PIXELS } from "./validar";

/** Foto enviada pelo agente (Fase 8-A3): JPEG, PNG ou WEBP (a assinatura já foi conferida por quem chama). */
export type FormatoDeFoto = "jpeg" | "png" | "webp";

export type FotoProcessada = {
  bytes: Buffer;
  formato: FormatoDeFoto;
  mime: string;
  extensao: string;
  larguraPx: number;
  alturaPx: number;
  sha256: string;
};

const MIME: Record<FormatoDeFoto, string> = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
const EXTENSAO: Record<FormatoDeFoto, string> = { jpeg: "jpg", png: "png", webp: "webp" };

/**
 * Normaliza a foto do agente (SOMENTE servidor), no mesmo espírito do desenho da proposta (`processarImagemDeDesenho`):
 * decodifica de verdade (arquivo truncado ou corrompido é recusado), recusa imagem animada, aplica a orientação do EXIF e converte para
 * sRGB ANTES de descartar os metadados, reduz para no máximo 1600 px no maior lado (nunca amplia), põe fundo branco na transparência e
 * regrava no mesmo formato SEM nenhum metadado (EXIF, GPS e perfil de cor saem; o GPS da foto de um cliente não fica guardado).
 */
export async function processarFotoDoAgente(original: Uint8Array, esperado: FormatoDeFoto): Promise<FotoProcessada> {
  try {
    const entrada = sharp(original, { limitInputPixels: LIMITE_PIXELS, failOn: "error", animated: false });
    const meta = await entrada.metadata();
    if (meta.format !== esperado) throw new ErroNegocio("O conteúdo da imagem não corresponde ao tipo do arquivo.");
    // Com `animated: false` o sharp enxerga uma página só; o número real de quadros vem de uma leitura que aceita animação.
    const quadros = (await sharp(original, { limitInputPixels: LIMITE_PIXELS, failOn: "error", animated: true }).metadata()).pages ?? 1;
    if (quadros > 1) throw new ErroNegocio("Imagem animada não é aceita.");
    const largura = meta.width ?? 0;
    const altura = meta.height ?? 0;
    if (largura < 1 || altura < 1 || largura > LIMITE_LADO_PX || altura > LIMITE_LADO_PX) throw new ErroNegocio("As dimensões da imagem não são aceitas.");

    let pipeline = entrada
      .rotate() // aplica a orientação do EXIF
      .toColourspace("srgb")
      .resize({ width: LADO_MAXIMO_REDUZIDO_PX, height: LADO_MAXIMO_REDUZIDO_PX, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" });
    pipeline = esperado === "png" ? pipeline.png({ compressionLevel: 9 }) : esperado === "webp" ? pipeline.webp({ quality: 85 }) : pipeline.jpeg({ quality: 85 });

    const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
    const girou = (meta.orientation ?? 1) >= 5;
    const reduzido = dimensoesReduzidas(girou ? altura : largura, girou ? largura : altura);
    if (Math.abs(info.width - reduzido.larguraPx) > 1 || Math.abs(info.height - reduzido.alturaPx) > 1) {
      throw new Error("Tamanho da imagem processada diferente do esperado.");
    }
    return {
      bytes: data,
      formato: esperado,
      mime: MIME[esperado],
      extensao: EXTENSAO[esperado],
      larguraPx: info.width,
      alturaPx: info.height,
      sha256: createHash("sha256").update(data).digest("hex"),
    };
  } catch (erro) {
    if (erro instanceof ErroNegocio) throw erro;
    if (/pixel limit/i.test(erro instanceof Error ? erro.message : "")) {
      throw new ErroNegocio("Imagem grande demais (máximo de 40 megapixels). Reduza a foto ou encaminhe à equipe.");
    }
    throw new ErroNegocio("Não consegui ler a imagem: o arquivo parece incompleto ou danificado.");
  }
}
