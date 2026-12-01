import { createHash } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/storage", () => ({ criarUrlDeDownload: vi.fn(), criarUrlsDeDownload: vi.fn() }));
vi.mock("@react-pdf/renderer", () => ({ renderToBuffer: vi.fn() }));
vi.mock("@/modules/propostas/servico-ciclo", () => ({ construirConteudo: vi.fn() }));
vi.mock("@/modules/propostas/pdf/proposta-pdf", () => ({ PropostaPdf: () => null }));
vi.mock("@/modules/propostas/pdf/producao-pdf", () => ({ ProducaoPdf: () => null }));

import { criarUrlsDeDownload } from "@/lib/storage";
import type { ConteudoProposta } from "@/modules/propostas/conteudo";
import { motivoDaFalhaDeTransporte, tipoDoErro } from "@/modules/propostas/pdf/falha-desenho";
import { carregarImagensDoDesenho } from "@/modules/propostas/pdf/gerar";
import { ErroDesenhoIndisponivel } from "@/modules/propostas/pdf/imagens";

/**
 * Pendência (a) da rodada de 30/11/2026: o 503 do PDF do desenho não dizia POR QUE a imagem não carregou. Agora cada falha deixa
 * uma linha de log com o motivo, o tipo do erro e o status HTTP, e nunca a URL assinada, o caminho, o hash nem dado do cliente.
 */
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("corpo-da-imagem")]);
const SHA_DO_PNG = createHash("sha256").update(PNG).digest("hex");
const SEGREDO = "SEGREDO-DA-URL-ASSINADA";
const URL_ASSINADA = `https://storage.invalid/sign/anexos/Item/cliente-maria-souza/desenho.png?token=${SEGREDO}`;
const CAMINHO = "Item/cliente-maria-souza/desenho.png";

function conteudo(sha = SHA_DO_PNG): ConteudoProposta {
  return { opcoes: [{ id: "o1", secoes: [{ itens: [{ numero: 3, desenhoImagem: { caminho: CAMINHO, sha256: sha } }] }] }] } as unknown as ConteudoProposta;
}

let erros: string[];
beforeEach(() => {
  erros = [];
  vi.spyOn(console, "error").mockImplementation((...partes: unknown[]) => void erros.push(partes.map(String).join(" ")));
  vi.mocked(criarUrlsDeDownload).mockResolvedValue(new Map([[CAMINHO, URL_ASSINADA]]));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const linhas = () => erros.map((e) => JSON.parse(e) as Record<string, unknown>);

/** A linha de log nunca carrega a URL assinada, o token, o caminho do arquivo, o hash nem texto do cliente. */
function semDadoSensivel() {
  const tudo = erros.join("\n");
  for (const proibido of [SEGREDO, "https://", "storage.invalid", CAMINHO, "maria", "Maria", SHA_DO_PNG, "desenho.png"]) expect(tudo, proibido).not.toContain(proibido);
}

describe("o PDF do desenho registra por que a imagem não carregou", () => {
  it("o Storage responde com erro: motivo http com o status, uma linha por tentativa, e o PDF falha legível", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nada", { status: 404 })));
    await expect(carregarImagensDoDesenho(conteudo())).rejects.toBeInstanceOf(ErroDesenhoIndisponivel);
    expect(linhas()).toEqual([
      { evento: "pdf.desenho_indisponivel", motivo: "http", status: 404, item: 3, tentativa: 1 },
      { evento: "pdf.desenho_indisponivel", motivo: "http", status: 404, item: 3, tentativa: 2 },
    ]);
    semDadoSensivel();
  });

  it("tempo esgotado: motivo timeout com o tipo TimeoutError", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new DOMException(`demorou ${URL_ASSINADA}`, "TimeoutError"))));
    await expect(carregarImagensDoDesenho(conteudo())).rejects.toBeInstanceOf(ErroDesenhoIndisponivel);
    expect(linhas().map((l) => [l.motivo, l.tipo, l.tentativa])).toEqual([
      ["timeout", "TimeoutError", 1],
      ["timeout", "TimeoutError", 2],
    ]);
    semDadoSensivel(); // a MENSAGEM do erro (que cita a URL) nunca vai ao log
  });

  it("falha de rede: motivo rede com o tipo do erro", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError(`fetch failed ${URL_ASSINADA}`))));
    await expect(carregarImagensDoDesenho(conteudo())).rejects.toBeInstanceOf(ErroDesenhoIndisponivel);
    expect(linhas().map((l) => [l.motivo, l.tipo])).toEqual([
      ["rede", "TypeError"],
      ["rede", "TypeError"],
    ]);
    semDadoSensivel();
  });

  it("arquivo que não é PNG nem JPG: motivo formato, sem nova tentativa", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>não sou imagem</html>", { status: 200 })));
    await expect(carregarImagensDoDesenho(conteudo())).rejects.toBeInstanceOf(ErroDesenhoIndisponivel);
    expect(linhas()).toEqual([{ evento: "pdf.desenho_indisponivel", motivo: "formato", item: 3, tentativa: 1 }]);
    semDadoSensivel();
  });

  it("imagem diferente da congelada no snapshot: motivo sha, sem nova tentativa", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(PNG), { status: 200 })));
    await expect(carregarImagensDoDesenho(conteudo("0".repeat(64)))).rejects.toBeInstanceOf(ErroDesenhoIndisponivel);
    expect(linhas()).toEqual([{ evento: "pdf.desenho_indisponivel", motivo: "sha", item: 3, tentativa: 1 }]);
    semDadoSensivel();
  });

  it("não gerar os links de download: motivo url_assinada com o tipo do erro", async () => {
    vi.mocked(criarUrlsDeDownload).mockRejectedValue(Object.assign(new Error(`falhou ${URL_ASSINADA}`), { name: "StorageApiError" }));
    await expect(carregarImagensDoDesenho(conteudo())).rejects.toBeInstanceOf(ErroDesenhoIndisponivel);
    expect(linhas()).toEqual([{ evento: "pdf.desenho_indisponivel", motivo: "url_assinada", tipo: "StorageApiError", item: 3 }]);
    semDadoSensivel();
  });

  it("o Storage não devolveu link para o arquivo: motivo arquivo_sumiu", async () => {
    vi.mocked(criarUrlsDeDownload).mockResolvedValue(new Map());
    await expect(carregarImagensDoDesenho(conteudo())).rejects.toBeInstanceOf(ErroDesenhoIndisponivel);
    expect(linhas()).toEqual([{ evento: "pdf.desenho_indisponivel", motivo: "arquivo_sumiu", item: 3 }]);
    semDadoSensivel();
  });

  it("caminho feliz: a imagem carrega e NADA é registrado", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(PNG), { status: 200 })));
    const imagens = await carregarImagensDoDesenho(conteudo());
    expect(Object.keys(imagens)).toEqual([SHA_DO_PNG]);
    expect(erros).toEqual([]);
  });

  it("uma falha que passa na segunda tentativa registra a primeira e carrega a imagem", async () => {
    const respostas = [new Response("erro", { status: 503 }), new Response(new Uint8Array(PNG), { status: 200 })];
    vi.stubGlobal("fetch", vi.fn(async () => respostas.shift()!));
    const imagens = await carregarImagensDoDesenho(conteudo());
    expect(Object.keys(imagens)).toEqual([SHA_DO_PNG]);
    expect(linhas()).toEqual([{ evento: "pdf.desenho_indisponivel", motivo: "http", status: 503, item: 3, tentativa: 1 }]);
  });
});

describe("classificação do erro (funções puras)", () => {
  it("só o NOME do erro vira tipo (nunca a mensagem)", () => {
    expect(tipoDoErro(new TypeError("fetch failed https://x?token=abc"))).toBe("TypeError");
    expect(tipoDoErro(new DOMException("x", "TimeoutError"))).toBe("TimeoutError");
    expect(tipoDoErro("texto solto")).toBe("string");
    expect(tipoDoErro(null)).toBe("object");
  });
  it("TimeoutError e AbortError são tempo esgotado; o resto é rede", () => {
    expect(motivoDaFalhaDeTransporte(new DOMException("x", "TimeoutError"))).toBe("timeout");
    expect(motivoDaFalhaDeTransporte(new DOMException("x", "AbortError"))).toBe("timeout");
    expect(motivoDaFalhaDeTransporte(new TypeError("x"))).toBe("rede");
    expect(motivoDaFalhaDeTransporte(undefined)).toBe("rede");
  });
});
