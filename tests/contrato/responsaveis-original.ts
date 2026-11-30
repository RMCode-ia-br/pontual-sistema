import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Cópia em ARQUIVO da lista REAL de responsáveis do agente (Fase 8-A2). Os testes trocam essa lista no banco compartilhado; se uma
 * rodada morrer no meio (Ctrl+C, queda de rede), o valor do dono não pode se perder: a próxima rodada o restaura ANTES de mexer, e o
 * valor original nunca é sobrescrito por um valor de teste. Fica em node_modules/.cache (fora do Git).
 */
const ARQUIVO = join(process.cwd(), "node_modules", ".cache", "pontual-testes", "responsaveis-original.json");

export function lerOriginalGuardado(): string[] | null {
  if (!existsSync(ARQUIVO)) return null;
  try {
    const lido = JSON.parse(readFileSync(ARQUIVO, "utf8")) as { ids?: unknown };
    return Array.isArray(lido.ids) && lido.ids.every((x) => typeof x === "string") ? (lido.ids as string[]) : null;
  } catch {
    return null;
  }
}

export function guardarOriginal(ids: string[]): void {
  mkdirSync(dirname(ARQUIVO), { recursive: true });
  writeFileSync(ARQUIVO, JSON.stringify({ ids, guardadoEm: new Date().toISOString() }), "utf8");
}

export function apagarOriginalGuardado(): void {
  rmSync(ARQUIVO, { force: true });
}
