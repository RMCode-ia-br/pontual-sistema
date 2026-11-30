import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { apagarOriginalGuardado, guardarOriginal, lerOriginalGuardado, recuperarDeRodadaInterrompida } from "../contrato/responsaveis-original";

/**
 * A cópia em arquivo da lista REAL de responsáveis do agente (usada pelos testes de integração e E2E) só restaura se a lista do banco
 * ainda é "de teste": nunca passa por cima de uma edição legítima do dono. Pasta temporária: nunca toca no arquivo real.
 */
const pasta = mkdtempSync(join(tmpdir(), "pontual-resp-"));
process.env.PONTUAL_TESTES_CACHE = pasta;

afterAll(() => {
  delete process.env.PONTUAL_TESTES_CACHE;
  rmSync(pasta, { recursive: true, force: true });
});
beforeEach(() => apagarOriginalGuardado());

/** Banco falso: `atual` é a lista guardada hoje; `reais` quantos usuários dela NÃO são de teste. */
function bancoFalso(atual: string[], reais: number) {
  const gravacoes: string[][] = [];
  const consultar = vi.fn(async (sql: string, params?: unknown[]) => {
    if (sql.includes('SELECT "agenteResponsaveisIds"')) return { rows: [{ ids: atual }] };
    if (sql.includes("SELECT count(*)")) return { rows: [{ n: reais }] };
    if (sql.includes("UPDATE")) gravacoes.push(params![0] as string[]);
    return { rows: [] };
  });
  return { consultar, gravacoes };
}

describe("cópia em arquivo da lista real de responsáveis do agente", () => {
  it("guarda, lê e apaga", () => {
    expect(lerOriginalGuardado()).toBeNull();
    guardarOriginal(["marcelo", "luan"]);
    expect(lerOriginalGuardado()).toEqual(["marcelo", "luan"]);
    apagarOriginalGuardado();
    expect(lerOriginalGuardado()).toBeNull();
  });

  it("sem cópia, não faz nada", async () => {
    const { consultar, gravacoes } = bancoFalso([], 0);
    await recuperarDeRodadaInterrompida(consultar);
    expect(gravacoes).toEqual([]);
    expect(consultar).not.toHaveBeenCalled();
  });

  it("rodada interrompida (a lista do banco ainda é de teste): devolve o valor do dono e apaga a cópia", async () => {
    guardarOriginal(["marcelo"]);
    const { consultar, gravacoes } = bancoFalso(["id-de-um-usuario-de-teste"], 0);
    await recuperarDeRodadaInterrompida(consultar);
    expect(gravacoes).toEqual([["marcelo"]]);
    expect(lerOriginalGuardado()).toBeNull();
  });

  it("o dono JÁ corrigiu a lista (há usuário real nela): a cópia antiga é DESCARTADA e nada é gravado por cima", async () => {
    guardarOriginal(["valor-antigo-do-dono"]);
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { consultar, gravacoes } = bancoFalso(["luan"], 1);
    await recuperarDeRodadaInterrompida(consultar);
    expect(gravacoes).toEqual([]);
    expect(lerOriginalGuardado()).toBeNull();
    expect(aviso).toHaveBeenCalled();
    aviso.mockRestore();
  });

  it("arquivo corrompido é ignorado (nunca grava lixo no banco)", async () => {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(pasta, "responsaveis-original.json"), "{ não é json", "utf8");
    const { consultar, gravacoes } = bancoFalso([], 0);
    await recuperarDeRodadaInterrompida(consultar);
    expect(gravacoes).toEqual([]);
  });
});
