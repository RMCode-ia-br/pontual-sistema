import { describe, expect, it, vi } from "vitest";

import { atorDeChaveApi, atorDeUsuario, chaveApiIdDoAtor, rotuloDoAtor, usuarioIdDoAtor } from "@/lib/ator";
import { registrarAuditoria, sanitizarParaAuditoria } from "@/lib/auditoria";

function dbFalso() {
  const create = vi.fn().mockResolvedValue({});
  return { create, db: { logAuditoria: { create } } as never };
}

describe("ator", () => {
  it("pessoa: id de usuário, sem chave", () => {
    const a = atorDeUsuario({ id: "u1", nome: "Marcelo" });
    expect(usuarioIdDoAtor(a)).toBe("u1");
    expect(chaveApiIdDoAtor(a)).toBeNull();
    expect(rotuloDoAtor(a)).toBe("Marcelo");
  });
  it("chave de API: sem usuário (nunca cria usuário falso), com id da chave", () => {
    const a = atorDeChaveApi({ id: "k1", nome: "Agente (produção)" });
    expect(usuarioIdDoAtor(a)).toBeNull();
    expect(chaveApiIdDoAtor(a)).toBe("k1");
    expect(rotuloDoAtor(a)).toBe("Chave de API: Agente (produção)");
  });
});

describe("registrarAuditoria com ator", () => {
  it("chave de API: grava chaveApiId, usuarioId nulo e o nome da chave", async () => {
    const { create, db } = dbFalso();
    await registrarAuditoria(db, { usuario: null, ator: atorDeChaveApi({ id: "k1", nome: "Agente" }), entidade: "Projeto", entidadeId: "p1", acao: "CRIAR", depois: { titulo: "x" } });
    const dados = create.mock.calls[0]![0].data;
    expect(dados.usuarioId).toBeNull();
    expect(dados.usuarioNome).toBe("Chave de API: Agente");
    expect(dados.chaveApiId).toBe("k1");
  });
  it("pessoa pelo campo antigo `usuario`: igual a antes, sem chaveApiId", async () => {
    const { create, db } = dbFalso();
    await registrarAuditoria(db, { usuario: { id: "u1", nome: "Régis" }, entidade: "Projeto", entidadeId: "p1", acao: "CRIAR" });
    const dados = create.mock.calls[0]![0].data;
    expect(dados.usuarioId).toBe("u1");
    expect(dados.usuarioNome).toBe("Régis");
    expect(dados.chaveApiId).toBeNull();
  });
  it("pessoa pelo ator: grava o usuário, sem chaveApiId", async () => {
    const { create, db } = dbFalso();
    await registrarAuditoria(db, { usuario: null, ator: atorDeUsuario({ id: "u2", nome: "Luan" }), entidade: "Projeto", entidadeId: "p1", acao: "CRIAR" });
    const dados = create.mock.calls[0]![0].data;
    expect(dados.usuarioId).toBe("u2");
    expect(dados.chaveApiId).toBeNull();
  });
  it("nunca grava o hash da chave", () => {
    expect(sanitizarParaAuditoria({ nome: "x", hash: "abc", prefixo: "pnt_aaaaaaaa" })).toEqual({ nome: "x", prefixo: "pnt_aaaaaaaa" });
  });
});
