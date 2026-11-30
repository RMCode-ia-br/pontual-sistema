/**
 * Tipo REAL de um arquivo, pelos primeiros bytes (puro, sem dependências do servidor). O tipo que o navegador ou o agente declaram e a
 * extensão mentem: só a assinatura vale. Usado pela API do agente (Fase 8-A3) ao confirmar um envio.
 *
 * JPEG, PNG, WEBP, PDF e DWG são aceitos; HEIC é reconhecido só para dar uma mensagem clara (o Pontual não converte HEIC).
 */
export type TipoReal = "JPEG" | "PNG" | "WEBP" | "PDF" | "DWG" | "HEIC" | "DESCONHECIDO";

/** Tipo (mime) que cada tipo real aceito deve ter ao ser guardado. */
export const MIME_DO_TIPO_REAL: Readonly<Record<Exclude<TipoReal, "HEIC" | "DESCONHECIDO">, string>> = {
  JPEG: "image/jpeg",
  PNG: "image/png",
  WEBP: "image/webp",
  PDF: "application/pdf",
  DWG: "image/vnd.dwg",
};

const ASSINATURA_PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** Marcas (brands) do contêiner HEIF que a Apple usa nas fotos do iPhone. */
const MARCAS_HEIC = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"]);

function ascii(b: Uint8Array, inicio: number, fim: number): string {
  return String.fromCharCode(...Array.from(b.slice(inicio, fim)));
}

/**
 * DWG: o arquivo começa com a versão em texto, "AC10" mais dois dígitos (AC1009, AC1012, AC1014, AC1015, AC1018, AC1021, AC1024,
 * AC1027, AC1032...), e logo depois vêm cinco bytes ZERO (AutoCAD R13 em diante) ou, no R12, CR LF e o 0x1A do DOS. Exigir esse
 * cabeçalho (e não só o texto da versão) evita aceitar um texto qualquer que comece com "AC1032 ..." ou "AC1015" e uma quebra de linha.
 */
function ehDwg(b: Uint8Array): boolean {
  if (b.length < 9 || !/^AC10[0-9]{2}$/.test(ascii(b, 0, 6))) return false;
  const cincoZeros = b.length >= 11 && [6, 7, 8, 9, 10].every((i) => b[i] === 0);
  const formatoR12 = b[6] === 0x0d && b[7] === 0x0a && b[8] === 0x1a;
  return cincoZeros || formatoR12;
}

export function tipoRealDoArquivo(b: Uint8Array): TipoReal {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "JPEG";
  if (b.length >= 8 && ASSINATURA_PNG.every((v, i) => b[i] === v)) return "PNG";
  if (b.length >= 12 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP") return "WEBP";
  if (b.length >= 5 && ascii(b, 0, 5) === "%PDF-") return "PDF";
  if (b.length >= 12 && ascii(b, 4, 8) === "ftyp" && MARCAS_HEIC.has(ascii(b, 8, 12))) return "HEIC";
  if (ehDwg(b)) return "DWG";
  return "DESCONHECIDO";
}
