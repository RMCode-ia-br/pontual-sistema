import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { chaveApiComFormatoValido, chaveDoCabecalho, gerarChaveApi, hashDoChaveApi } from "@/lib/api-v1/chave";
import { chaveAutentica, expiraEmDeValidade, situacaoDaChave } from "@/lib/dominio/chave-api";

describe("gerarChaveApi", () => {
  it("gera pnt_<prefixo>_<segredo> com o formato esperado", () => {
    const g = gerarChaveApi();
    expect(chaveApiComFormatoValido(g.chave)).toBe(true);
    expect(g.chave).toMatch(/^pnt_[a-km-np-z2-9]{8}_[A-Za-z0-9_-]{43}$/);
    expect(g.prefixo).toMatch(/^pnt_[a-km-np-z2-9]{8}$/);
    expect(g.chave.startsWith(`${g.prefixo}_`)).toBe(true);
  });

  it("guarda só o SHA-256 da chave inteira; o hash não contém a chave nem o segredo", () => {
    const g = gerarChaveApi();
    expect(g.hash).toBe(createHash("sha256").update(g.chave, "utf8").digest("hex"));
    expect(hashDoChaveApi(g.chave)).toBe(g.hash);
    const segredo = g.chave.slice(g.prefixo.length + 1);
    expect(g.hash).not.toContain(segredo);
    expect(g.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("o prefixo é independente do segredo: duas chaves nunca repetem prefixo nem hash em 500 sorteios", () => {
    const prefixos = new Set<string>();
    const hashes = new Set<string>();
    for (let i = 0; i < 500; i += 1) {
      const g = gerarChaveApi();
      prefixos.add(g.prefixo);
      hashes.add(g.hash);
    }
    expect(prefixos.size).toBe(500);
    expect(hashes.size).toBe(500);
  });
});

describe("chaveApiComFormatoValido", () => {
  it("recusa lixo antes de consultar o banco", () => {
    for (const ruim of ["", "pnt", "pnt_abc", "Bearer x", "pnt_AAAAAAAA_" + "a".repeat(43), "pnt_abcdefgh_" + "a".repeat(42), "pnt_abcdefgh_" + "a".repeat(44), "x_abcdefgh_" + "a".repeat(43), "pnt_abcdefgh_" + "!".repeat(43)]) {
      expect(chaveApiComFormatoValido(ruim), ruim).toBe(false);
    }
  });
});

describe("chaveDoCabecalho", () => {
  it("lê Authorization: Bearer", () => {
    expect(chaveDoCabecalho("Bearer abc")).toBe("abc");
    expect(chaveDoCabecalho("bearer   abc")).toBe("abc");
  });
  it("recusa ausente, vazio, outro esquema e valor com espaço", () => {
    for (const v of [null, undefined, "", "Bearer", "Bearer ", "Basic abc", "abc", "Bearer a b"]) expect(chaveDoCabecalho(v), String(v)).toBeNull();
  });
});

describe("situação da chave", () => {
  const agora = new Date("2026-11-29T12:00:00Z");
  it("ativa, expirada e revogada (revogada vence expirada)", () => {
    expect(situacaoDaChave({ revogadaEm: null, expiraEm: null }, agora)).toBe("ATIVA");
    expect(situacaoDaChave({ revogadaEm: null, expiraEm: new Date("2026-12-01T00:00:00Z") }, agora)).toBe("ATIVA");
    expect(situacaoDaChave({ revogadaEm: null, expiraEm: new Date("2026-11-29T12:00:00Z") }, agora)).toBe("EXPIRADA");
    expect(situacaoDaChave({ revogadaEm: null, expiraEm: new Date("2026-11-01T00:00:00Z") }, agora)).toBe("EXPIRADA");
    expect(situacaoDaChave({ revogadaEm: new Date("2026-11-28T00:00:00Z"), expiraEm: new Date("2026-11-01T00:00:00Z") }, agora)).toBe("REVOGADA");
  });
  it("só a ativa autentica", () => {
    expect(chaveAutentica({ revogadaEm: null, expiraEm: null }, agora)).toBe(true);
    expect(chaveAutentica({ revogadaEm: agora, expiraEm: null }, agora)).toBe(false);
    expect(chaveAutentica({ revogadaEm: null, expiraEm: new Date("2026-11-01T00:00:00Z") }, agora)).toBe(false);
  });
  it("validade em dias", () => {
    expect(expiraEmDeValidade(undefined, agora)).toBeNull();
    expect(expiraEmDeValidade(10, agora)?.toISOString()).toBe("2026-12-09T12:00:00.000Z");
  });
});
