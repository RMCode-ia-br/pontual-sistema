import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { ErroNegocio } from "@/lib/acoes";
import {
  EXTENSAO_DO_MIME,
  LIMITE_DE_ANEXOS_DO_AGENTE,
  LIMITE_DE_FOTOS_PADRAO,
  MIMES_DO_AGENTE,
  PRAZO_DO_ENVIO_MINUTOS,
  ehMimeDeFoto,
  nomeFinalDoAnexo,
  prazoDoEnvio,
  vagasDeFoto,
  vagasNaCota,
} from "@/lib/dominio/anexos-agente";
import { processarFotoDoAgente } from "@/lib/imagem/foto-agente";
import { MIME_DO_TIPO_REAL, tipoRealDoArquivo } from "@/lib/storage/tipo-real";

const bytes = (...partes: (string | number[])[]) => Uint8Array.from(partes.flatMap((p) => (typeof p === "string" ? [...Buffer.from(p, "latin1")] : p)));
const zeros = (n: number) => new Array<number>(n).fill(0);

describe("tipoRealDoArquivo: assinatura pelos primeiros bytes", () => {
  it("JPEG, PNG, WEBP e PDF", () => {
    expect(tipoRealDoArquivo(bytes([0xff, 0xd8, 0xff, 0xe0], zeros(12)))).toBe("JPEG");
    expect(tipoRealDoArquivo(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], zeros(8)))).toBe("PNG");
    expect(tipoRealDoArquivo(bytes("RIFF", [1, 2, 3, 4], "WEBPVP8 "))).toBe("WEBP");
    expect(tipoRealDoArquivo(bytes("%PDF-1.7\n"))).toBe("PDF");
  });

  it("DWG recente (AC1032, AutoCAD 2018 em diante) e antigo (AC1015, AutoCAD 2000)", () => {
    // Cabeçalho real: versão em texto, cinco bytes zero e a versão de manutenção.
    expect(tipoRealDoArquivo(bytes("AC1032", zeros(5), [0x01, 0x1d, 0x00]))).toBe("DWG");
    expect(tipoRealDoArquivo(bytes("AC1015", zeros(5), [0x06, 0x01, 0x00]))).toBe("DWG");
  });

  it("outras versões do DWG (R12 a 2027) também", () => {
    for (const versao of ["AC1009", "AC1012", "AC1014", "AC1018", "AC1021", "AC1024", "AC1027"]) {
      expect(tipoRealDoArquivo(bytes(versao, zeros(5), [0x00])), versao).toBe("DWG");
    }
    // Versão antiga com CR/LF logo depois do texto da versão (byte de controle).
    expect(tipoRealDoArquivo(bytes("AC1009", [0x0d, 0x0a, 0x1a, 0x00]))).toBe("DWG");
  });

  it("texto que só COMEÇA como um DWG não passa (falso positivo)", () => {
    expect(tipoRealDoArquivo(bytes("AC1032 isto é um texto qualquer"))).toBe("DESCONHECIDO");
    expect(tipoRealDoArquivo(bytes("AC1015\n"))).toBe("DESCONHECIDO"); // só a versão e uma quebra de linha: não é cabeçalho de DWG
    expect(tipoRealDoArquivo(bytes("AC1015\r\ntexto qualquer depois"))).toBe("DESCONHECIDO");
    expect(tipoRealDoArquivo(bytes("AC1032", zeros(4), [0x01, 0x02]))).toBe("DESCONHECIDO"); // só quatro zeros
    expect(tipoRealDoArquivo(bytes("AC10XX", zeros(5)))).toBe("DESCONHECIDO");
    expect(tipoRealDoArquivo(bytes("AC103", zeros(5)))).toBe("DESCONHECIDO");
    expect(tipoRealDoArquivo(bytes("ac1032", zeros(5)))).toBe("DESCONHECIDO");
    expect(tipoRealDoArquivo(bytes("AC1032"))).toBe("DESCONHECIDO"); // sem nenhum byte depois
  });

  it("HEIC (foto do iPhone) é reconhecido para a mensagem clara, mesmo declarado como JPEG", () => {
    for (const marca of ["heic", "heix", "mif1", "msf1", "hevc"]) {
      expect(tipoRealDoArquivo(bytes([0, 0, 0, 0x18], "ftyp", marca, zeros(4))), marca).toBe("HEIC");
    }
    // Outros contêineres ftyp (mp4, mov) NÃO são HEIC nem aceitos.
    expect(tipoRealDoArquivo(bytes([0, 0, 0, 0x18], "ftypisom", zeros(4)))).toBe("DESCONHECIDO");
  });

  it("executável, texto, vazio e truncado são desconhecidos", () => {
    expect(tipoRealDoArquivo(bytes("MZ", zeros(30)))).toBe("DESCONHECIDO");
    expect(tipoRealDoArquivo(bytes([0x7f], "ELF", zeros(12)))).toBe("DESCONHECIDO");
    expect(tipoRealDoArquivo(new Uint8Array())).toBe("DESCONHECIDO");
    expect(tipoRealDoArquivo(bytes([0xff, 0xd8]))).toBe("DESCONHECIDO");
    expect(tipoRealDoArquivo(bytes("RIFF", [0, 0, 0, 0], "WAVE"))).toBe("DESCONHECIDO");
    expect(tipoRealDoArquivo(bytes("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBe("DESCONHECIDO");
  });

  it("cada tipo aceito tem o mime certo, e o contrato inteiro está coberto", () => {
    expect(MIME_DO_TIPO_REAL).toEqual({ JPEG: "image/jpeg", PNG: "image/png", WEBP: "image/webp", PDF: "application/pdf", DWG: "image/vnd.dwg" });
    expect([...MIMES_DO_AGENTE].sort()).toEqual(Object.values(MIME_DO_TIPO_REAL).sort());
    for (const mime of MIMES_DO_AGENTE) expect(EXTENSAO_DO_MIME[mime], mime).toMatch(/^[a-z]{3,4}$/);
  });
});

describe("cota de anexos do agente por projeto", () => {
  it("o limite é 30; vivos e pendentes contam juntos; nunca negativo", () => {
    expect(LIMITE_DE_ANEXOS_DO_AGENTE).toBe(30);
    expect(vagasNaCota(0, 0)).toBe(30);
    expect(vagasNaCota(29, 0)).toBe(1);
    expect(vagasNaCota(25, 5)).toBe(0);
    expect(vagasNaCota(30, 0)).toBe(0);
    expect(vagasNaCota(28, 1)).toBe(1);
    expect(vagasNaCota(40, 10)).toBe(0);
    expect(vagasNaCota(2, 1, 3)).toBe(0);
  });
  it("o envio vale 15 minutos", () => {
    expect(PRAZO_DO_ENVIO_MINUTOS).toBe(15);
    expect(prazoDoEnvio(new Date("2026-11-30T12:00:00Z")).toISOString()).toBe("2026-11-30T12:15:00.000Z");
  });
});

async function imagem(formato: "jpeg" | "png" | "webp", largura: number, altura: number, opcoes: { exif?: boolean; orientacao?: number; alfa?: boolean } = {}) {
  let img = sharp({ create: { width: largura, height: altura, channels: opcoes.alfa ? 4 : 3, background: opcoes.alfa ? { r: 255, g: 0, b: 0, alpha: 0.5 } : { r: 10, g: 120, b: 200 } } });
  if (opcoes.exif) img = img.withExif({ IFD0: { Copyright: "SEGREDO-GPS-DO-CLIENTE" } });
  if (opcoes.orientacao) img = img.withMetadata({ orientation: opcoes.orientacao });
  return formato === "jpeg" ? img.jpeg().toBuffer() : formato === "png" ? img.png().toBuffer() : img.webp().toBuffer();
}

describe("processarFotoDoAgente", () => {
  it("reduz para 1600 no maior lado, nunca amplia, e não deixa nenhum metadado (EXIF/GPS saem)", async () => {
    const grande = await imagem("jpeg", 4000, 3000, { exif: true });
    expect((await sharp(grande).metadata()).exif).toBeDefined(); // a entrada TEM exif
    const r = await processarFotoDoAgente(grande, "jpeg");
    expect([r.larguraPx, r.alturaPx]).toEqual([1600, 1200]);
    const meta = await sharp(r.bytes).metadata();
    expect(meta.exif).toBeUndefined();
    expect(r.bytes.includes(Buffer.from("SEGREDO-GPS-DO-CLIENTE"))).toBe(false);
    expect(r.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect([r.mime, r.extensao]).toEqual(["image/jpeg", "jpg"]);

    const pequena = await processarFotoDoAgente(await imagem("jpeg", 300, 200), "jpeg");
    expect([pequena.larguraPx, pequena.alturaPx]).toEqual([300, 200]);
  });

  it("aplica a orientação do EXIF antes de descartá-la (foto de celular de lado vem em pé)", async () => {
    const r = await processarFotoDoAgente(await imagem("jpeg", 400, 200, { orientacao: 6 }), "jpeg");
    expect([r.larguraPx, r.alturaPx]).toEqual([200, 400]);
  });

  it("PNG (com transparência vira fundo branco, sem canal alfa) e WEBP mantêm o formato", async () => {
    const png = await processarFotoDoAgente(await imagem("png", 500, 300, { alfa: true }), "png");
    expect(png.mime).toBe("image/png");
    expect((await sharp(png.bytes).metadata()).hasAlpha).toBe(false);
    const webp = await processarFotoDoAgente(await imagem("webp", 800, 600), "webp");
    expect([webp.mime, webp.extensao, (await sharp(webp.bytes).metadata()).format]).toEqual(["image/webp", "webp", "webp"]);
  });

  it("recusa o que não é do tipo esperado, arquivo truncado e lixo (ErroNegocio, nunca estoura)", async () => {
    const png = await imagem("png", 100, 100);
    await expect(processarFotoDoAgente(png, "jpeg")).rejects.toBeInstanceOf(ErroNegocio);
    const jpeg = await imagem("jpeg", 800, 600);
    await expect(processarFotoDoAgente(jpeg.subarray(0, 200), "jpeg")).rejects.toBeInstanceOf(ErroNegocio);
    await expect(processarFotoDoAgente(Buffer.from("isto não é uma imagem"), "png")).rejects.toBeInstanceOf(ErroNegocio);
    await expect(processarFotoDoAgente(new Uint8Array(), "webp")).rejects.toBeInstanceOf(ErroNegocio);
  });

  it("WEBP animado é recusado (nunca achatado em silêncio no primeiro quadro)", async () => {
    // Três quadros de 40x40 empilhados e gravados como WEBP animado.
    const quadro = (r: number) => Buffer.alloc(40 * 40 * 3, r);
    const animado = await sharp(Buffer.concat([quadro(0), quadro(120), quadro(240)]), { raw: { width: 40, height: 120, channels: 3, pageHeight: 40 } })
      .webp({ loop: 0, delay: [100, 100, 100] })
      .toBuffer();
    expect((await sharp(animado, { animated: true }).metadata()).pages).toBe(3);
    await expect(processarFotoDoAgente(animado, "webp")).rejects.toBeInstanceOf(ErroNegocio);
  });
});

describe("nomeFinalDoAnexo (nome guardado do anexo do agente)", () => {
  it("a extensão é a do tipo REAL, nunca a declarada", () => {
    expect(nomeFinalDoAnexo("planta.html", "pdf")).toBe("planta.pdf");
    expect(nomeFinalDoAnexo("virus.exe", "pdf")).toBe("virus.pdf");
    expect(nomeFinalDoAnexo("sem-extensao", "jpg")).toBe("sem-extensao.jpg");
    expect(nomeFinalDoAnexo("foto.final.png", "jpg")).toBe("foto.final.jpg");
  });
  it("sem caminho, sem controle, sem direção (RLO) e sem invisíveis", () => {
    expect(nomeFinalDoAnexo("../../etc/passwd", "pdf")).toBe("passwd.pdf");
    expect(nomeFinalDoAnexo("C:\\pasta\\a.pdf", "pdf")).toBe("a.pdf");
    expect(nomeFinalDoAnexo("a\u0000b\u007fc\u0085d.pdf", "pdf")).toBe("abcd.pdf");
    expect(nomeFinalDoAnexo("fatura\u202Efdp.exe", "pdf")).toBe("faturafdp.pdf");
    expect(nomeFinalDoAnexo("\u200b\u200e.pdf", "pdf")).toBe("arquivo.pdf");
    expect(nomeFinalDoAnexo("", "pdf")).toBe("arquivo.pdf");
  });
  it("nome enorme é cortado sem partir um par de substitutos", () => {
    const nome = nomeFinalDoAnexo("😀".repeat(300) + ".pdf", "pdf");
    expect(Array.from(nome.replace(/\.pdf$/, ""))).toHaveLength(100);
    expect(nome).not.toContain("\ufffd");
    expect(Array.from(nome.replace(/\.pdf$/, "")).every((c) => c === "😀")).toBe(true);
  });
});

describe("imagem acima do limite de pixels", () => {
  it("é recusada com mensagem clara (megapixels), não como 'danificada'", async () => {
    const enorme = await sharp({ create: { width: 7000, height: 7000, channels: 3, background: "#fff" } }).png().toBuffer(); // 49 MP
    const erro = await processarFotoDoAgente(enorme, "png").catch((e) => e);
    expect(erro).toBeInstanceOf(ErroNegocio);
    expect((erro as Error).message).toMatch(/megapixels/);
  });
});

describe("temCaractereNul (corpo da API)", () => {
  it("acha NUL em valor, chave, lista e objeto aninhado; texto comum passa", async () => {
    const { temCaractereNul } = await import("@/lib/api-v1/corpo");
    expect(temCaractereNul({ texto: "a\u0000b" })).toBe(true);
    expect(temCaractereNul({ a: { b: ["ok", "x\u0000"] } })).toBe(true);
    expect(temCaractereNul({ ["k\u0000"]: 1 })).toBe(true);
    // JSON bem profundo (cabe nos 64 KB): nunca estoura a pilha.
    const fundo = JSON.parse("[".repeat(20000) + '"x"' + "]".repeat(20000)) as unknown;
    expect(temCaractereNul(fundo)).toBe(false);
    expect(temCaractereNul(JSON.parse("[".repeat(20000) + '"x\\u0000"' + "]".repeat(20000)))).toBe(true);
    expect(temCaractereNul({ texto: "normal \\u0000 escapado como texto literal", n: 1, b: true, z: null })).toBe(false);
  });
});

describe("limite de fotos por pedido (8-A4, B6)", () => {
  it("só JPEG, PNG e WEBP contam; PDF e DWG não", () => {
    for (const m of ["image/jpeg", "image/png", "image/webp"]) expect(ehMimeDeFoto(m)).toBe(true);
    for (const m of ["application/pdf", "image/vnd.dwg", "image/heic", "image/gif", ""]) expect(ehMimeDeFoto(m)).toBe(false);
  });

  it("vagas = limite − fotos vivas − envios de foto pendentes, nunca negativo (padrão 6)", () => {
    expect(LIMITE_DE_FOTOS_PADRAO).toBe(6);
    expect(vagasDeFoto(0, 0)).toBe(6);
    expect(vagasDeFoto(5, 0)).toBe(1); // a 6ª passa
    expect(vagasDeFoto(6, 0)).toBe(0); // a 7ª não
    expect(vagasDeFoto(4, 2)).toBe(0); // envios pendentes ocupam vaga
    expect(vagasDeFoto(9, 3)).toBe(0);
    expect(vagasDeFoto(1, 1, 3)).toBe(1);
  });
});
