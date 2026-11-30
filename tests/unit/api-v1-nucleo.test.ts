import { describe, expect, it } from "vitest";

import { jsonCanonico, resumoDoCorpo } from "@/lib/api-v1/canonico";
import { LIMITE_DO_CORPO_BYTES, lerCorpoJson } from "@/lib/api-v1/corpo";
import { CODIGOS_DE_ERRO, ErroApi, corpoDeErro, ehErroRepetivel } from "@/lib/api-v1/erros";
import { ESCOPOS, NOME_DO_ESCOPO, OPERACOES, escopoAbre } from "@/lib/api-v1/escopos";
import { lerChaveDeIdempotencia } from "@/lib/api-v1/idempotencia";
import { avaliarLimite, janelaDoMinuto } from "@/lib/api-v1/limite";

describe("JSON canônico e resumo do corpo", () => {
  it("a ordem das chaves não muda o resumo; valores diferentes mudam", () => {
    expect(resumoDoCorpo({ a: 1, b: { c: 2, d: [1, 2] } })).toBe(resumoDoCorpo({ b: { d: [1, 2], c: 2 }, a: 1 }));
    expect(resumoDoCorpo({ a: 1 })).not.toBe(resumoDoCorpo({ a: 2 }));
    expect(resumoDoCorpo({ a: [1, 2] })).not.toBe(resumoDoCorpo({ a: [2, 1] }));
    expect(resumoDoCorpo({ a: "1" })).not.toBe(resumoDoCorpo({ a: 1 }));
  });
  it("undefined some e null permanece", () => {
    expect(jsonCanonico({ a: undefined, b: null })).toBe('{"b":null}');
    expect(resumoDoCorpo(undefined)).toBe(resumoDoCorpo(undefined));
  });
});

describe("limite por minuto", () => {
  it("a janela é o início do minuto (UTC)", () => {
    expect(janelaDoMinuto(new Date("2026-11-29T22:10:37.500Z")).toISOString()).toBe("2026-11-29T22:10:00.000Z");
  });
  it("permite até o limite e recusa a partir do seguinte, dizendo quanto falta", () => {
    const agora = new Date("2026-11-29T22:10:45.000Z");
    expect(avaliarLimite(60, 60, agora)).toEqual({ permitido: true, retryAfterSegundos: 15 });
    expect(avaliarLimite(61, 60, agora)).toEqual({ permitido: false, retryAfterSegundos: 15 });
  });
  it("Retry-After nunca é menor que 1", () => {
    expect(avaliarLimite(99, 1, new Date("2026-11-29T22:10:59.999Z")).retryAfterSegundos).toBe(1);
  });
});

describe("Idempotency-Key", () => {
  it("aceita de 8 a 128 caracteres visíveis", () => {
    expect(lerChaveDeIdempotencia("abcd1234")).toBe("abcd1234");
    expect(lerChaveDeIdempotencia("a".repeat(128))).toHaveLength(128);
    expect(lerChaveDeIdempotencia("5511-lead:0001_x")).toBe("5511-lead:0001_x");
  });
  it("recusa ausente, vazia, curta, longa e com espaço ou controle", () => {
    for (const ruim of [null, "", "   ", "curta", "a".repeat(129), "tem espaço aqui", "tab\taqui1234", "acentuação1"]) {
      expect(() => lerChaveDeIdempotencia(ruim), String(ruim)).toThrowError(ErroApi);
    }
    try {
      lerChaveDeIdempotencia(null);
    } catch (e) {
      expect((e as ErroApi).codigo).toBe("CHAVE_IDEMPOTENCIA_INVALIDA");
      expect((e as ErroApi).status).toBe(400);
    }
  });
});

describe("erros e escopos", () => {
  it("cada código tem o status do contrato e o corpo leva o identificador da requisição", () => {
    expect(new ErroApi("NAO_AUTENTICADO", "x").status).toBe(401);
    expect(new ErroApi("HORARIO_INDISPONIVEL", "x").status).toBe(409);
    expect(new ErroApi("CORPO_GRANDE", "x").status).toBe(413);
    expect(corpoDeErro(new ErroApi("DADOS_INVALIDOS", "ruim"), "req-1")).toEqual({ codigo: "DADOS_INVALIDOS", mensagem: "ruim", requisicaoId: "req-1" });
    expect(new Set(Object.values(CODIGOS_DE_ERRO))).toEqual(new Set([400, 401, 403, 404, 409, 413, 422, 429, 500, 503]));
  });
  it("o agente repete só em 429 e 5xx", () => {
    for (const s of [429, 500, 503]) expect(ehErroRepetivel(s), String(s)).toBe(true);
    for (const s of [400, 401, 403, 404, 409, 413, 422]) expect(ehErroRepetivel(s), String(s)).toBe(false);
  });
  it("o escopo do agente abre todas as operações listadas e nada além", () => {
    for (const op of OPERACOES) expect(escopoAbre("AGENTE_ATENDIMENTO", op), op).toBe(true);
    expect(new Set(ESCOPOS.AGENTE_ATENDIMENTO)).toEqual(new Set(OPERACOES));
    expect(NOME_DO_ESCOPO.AGENTE_ATENDIMENTO).toBe("agente-atendimento");
  });
  it("escopo desconhecido não abre nada (falha fechada)", () => {
    expect(escopoAbre("OUTRO" as never, "buscarClientes")).toBe(false);
  });
});

function requisicao(corpo: BodyInit | ReadableStream<Uint8Array> | null, cabecalhos: Record<string, string> = {}): Request {
  return new Request("http://localhost/api/v1/x", {
    method: "POST",
    headers: cabecalhos,
    body: corpo,
    // @ts-expect-error: necessário no Node para corpo em fluxo
    duplex: "half",
  });
}

describe("lerCorpoJson", () => {
  it("lê um JSON válido em UTF-8 com acentos", async () => {
    await expect(lerCorpoJson(requisicao(JSON.stringify({ nome: "João da Conceição" })))).resolves.toEqual({ nome: "João da Conceição" });
  });
  it("recusa vazio, JSON quebrado e UTF-8 inválido com 400", async () => {
    for (const corpo of [null, "", "{nome:", "não é json"]) {
      await expect(lerCorpoJson(requisicao(corpo as never)), String(corpo)).rejects.toMatchObject({ codigo: "CORPO_INVALIDO", status: 400 });
    }
    await expect(lerCorpoJson(requisicao(new Uint8Array([0x7b, 0xff, 0xfe, 0x7d])))).rejects.toMatchObject({ codigo: "CORPO_INVALIDO" });
  });
  it("corpo acima do limite recebe 413, pelo content-length e pelo fluxo", async () => {
    const grande = JSON.stringify({ x: "a".repeat(LIMITE_DO_CORPO_BYTES) });
    await expect(lerCorpoJson(requisicao(grande, { "content-length": String(grande.length) }))).rejects.toMatchObject({ codigo: "CORPO_GRANDE", status: 413 });
    // Mentindo no cabeçalho: o fluxo é contado e cortado.
    await expect(lerCorpoJson(requisicao(grande, { "content-length": "10" }))).rejects.toMatchObject({ codigo: "CORPO_GRANDE" });
  });
  it("corta um fluxo (chunked) sem ler tudo", async () => {
    let enviados = 0;
    const fluxo = new ReadableStream<Uint8Array>({
      pull(controle) {
        enviados += 1;
        controle.enqueue(new TextEncoder().encode("a".repeat(16 * 1024)));
        if (enviados > 1000) controle.close();
      },
    });
    await expect(lerCorpoJson(requisicao(fluxo))).rejects.toMatchObject({ codigo: "CORPO_GRANDE" });
    expect(enviados).toBeLessThan(20);
  });
  it("aceita exatamente o limite", async () => {
    const corpo = JSON.stringify({ x: "a".repeat(LIMITE_DO_CORPO_BYTES - 8) });
    expect(corpo.length).toBe(LIMITE_DO_CORPO_BYTES);
    await expect(lerCorpoJson(requisicao(corpo))).resolves.toBeDefined();
  });
});
