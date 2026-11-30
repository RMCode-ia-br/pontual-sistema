import { describe, expect, it, vi } from "vitest";

import { Prisma } from "@/generated/prisma/client";
import { ipDaRequisicao } from "@/lib/api-v1/ip";
import { naoEncontrada } from "@/lib/api-v1/nao-encontrada";
import { paraErroApi, respostaGuardavel } from "@/lib/api-v1/rota";

// A unidade não tem banco (e o CI também não): o cliente do Prisma é substituído.
vi.mock("@/lib/db", () => ({ prisma: {} }));

/** Defeitos achados na revisão sênior da 8-A1: cada um tem um teste que falha sem a correção. */

const cab = (valores: Record<string, string>) => ({ get: (n: string) => valores[n] ?? null });

describe("ipDaRequisicao: só vale o que a plataforma garante", () => {
  it("x-vercel-forwarded-for vence x-real-ip, que vence x-forwarded-for", () => {
    expect(ipDaRequisicao(cab({ "x-vercel-forwarded-for": "198.51.100.1", "x-real-ip": "198.51.100.2", "x-forwarded-for": "203.0.113.9" }))).toBe("198.51.100.1");
    expect(ipDaRequisicao(cab({ "x-real-ip": "198.51.100.2", "x-forwarded-for": "203.0.113.9" }))).toBe("198.51.100.2");
    expect(ipDaRequisicao(cab({ "x-forwarded-for": "203.0.113.9, 10.0.0.1" }))).toBe("203.0.113.9");
  });
  it("sem nenhum cabeçalho: nulo (nunca o balde comum 'desconhecido')", () => {
    expect(ipDaRequisicao(cab({}))).toBeNull();
    expect(ipDaRequisicao(cab({ "x-forwarded-for": "  " }))).toBeNull();
  });
  it("corta valor enorme", () => {
    expect(ipDaRequisicao(cab({ "x-real-ip": "a".repeat(200) }))).toHaveLength(64);
  });
});

describe("respostaGuardavel: o que o manipulador pode devolver", () => {
  it("200 e 201 com objeto; o corpo é o que o agente recebe (Date vira ISO, undefined some)", () => {
    expect(respostaGuardavel({ corpo: { a: 1 } })).toEqual({ status: 200, corpo: { a: 1 } });
    expect(respostaGuardavel({ status: 201, corpo: { quando: new Date("2026-12-02T12:00:00Z"), x: undefined } })).toEqual({ status: 201, corpo: { quando: "2026-12-02T12:00:00.000Z" } });
  });
  it("status de erro devolvido, ou corpo que não é objeto, é defeito de programação (lança, a transação desfaz)", () => {
    expect(() => respostaGuardavel({ status: 409 as never, corpo: {} })).toThrow(/200 ou 201/);
    expect(() => respostaGuardavel({ status: 204 as never, corpo: {} })).toThrow();
    for (const corpo of [null, undefined, [1], "texto", 3]) expect(() => respostaGuardavel({ corpo: corpo as never }), String(corpo)).toThrow(/objeto JSON/);
  });
});

describe("paraErroApi: banco ocupado é 503, não 500", () => {
  const prismaErro = (code: string) => new Prisma.PrismaClientKnownRequestError("x", { code, clientVersion: "test" });
  it("timeout da transação (P2028), fila do pool (P2024) e conexão (P1001) viram INDISPONIVEL com Retry-After", () => {
    for (const code of ["P2028", "P2024", "P1001", "P1002", "P1008", "P1017"]) {
      const e = paraErroApi(prismaErro(code));
      expect([code, e.codigo, e.status]).toEqual([code, "INDISPONIVEL", 503]);
      expect(e.cabecalhos["Retry-After"]).toBeTruthy();
    }
  });
  it("erro desconhecido vira ERRO_INTERNO genérico, sem a mensagem original", () => {
    const e = paraErroApi(new Error("senha do banco: abc123"));
    expect([e.codigo, e.status]).toEqual(["ERRO_INTERNO", 500]);
    expect(e.message).not.toContain("abc123");
  });
});

describe("naoEncontrada: caminho ou método inexistente tem o formato do contrato", () => {
  it("404 NAO_ENCONTRADO com requisicaoId igual ao cabeçalho, sem cache", async () => {
    const r = naoEncontrada();
    expect(r.status).toBe(404);
    const corpo = await r.json();
    expect(corpo).toEqual({ codigo: "NAO_ENCONTRADO", mensagem: expect.any(String), requisicaoId: r.headers.get("x-request-id") });
    expect(r.headers.get("cache-control")).toBe("no-store");
  });
});
