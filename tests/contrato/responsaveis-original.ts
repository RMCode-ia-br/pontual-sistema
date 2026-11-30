import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Cópia em ARQUIVO da lista REAL de responsáveis do agente (Fase 8-A2). Os testes trocam essa lista no banco compartilhado; se uma
 * rodada morrer no meio (Ctrl+C, queda de rede), o valor do dono não pode se perder: a próxima rodada o restaura ANTES de mexer, e o
 * valor original nunca é sobrescrito por um valor de teste. Fica em node_modules/.cache (fora do Git).
 *
 * A restauração NUNCA passa por cima de uma edição legítima do dono: só acontece se a lista que está no banco ainda é "de teste"
 * (vazia, ou só com usuários `int-*`/`e2e-*` ou que já não existem). Se o dono já pôs um usuário real, a cópia é descartada.
 */
/** `PONTUAL_TESTES_CACHE` troca a pasta (o teste unitário da própria cópia usa uma pasta temporária e nunca toca no arquivo real). */
const arquivo = () => join(process.env.PONTUAL_TESTES_CACHE ?? join(process.cwd(), "node_modules", ".cache", "pontual-testes"), "responsaveis-original.json");

export function lerOriginalGuardado(): string[] | null {
  if (!existsSync(arquivo())) return null;
  try {
    const lido = JSON.parse(readFileSync(arquivo(), "utf8")) as { ids?: unknown };
    return Array.isArray(lido.ids) && lido.ids.every((x) => typeof x === "string") ? (lido.ids as string[]) : null;
  } catch {
    return null;
  }
}

export function guardarOriginal(ids: string[]): void {
  mkdirSync(dirname(arquivo()), { recursive: true });
  writeFileSync(arquivo(), JSON.stringify({ ids, guardadoEm: new Date().toISOString() }), "utf8");
}

export function apagarOriginalGuardado(): void {
  rmSync(arquivo(), { force: true });
}

type Consulta = (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

/**
 * Chame no INÍCIO de qualquer teste que mexa na lista: se uma rodada anterior morreu no meio, devolve o valor do dono (quando a
 * lista do banco ainda é de teste) ou descarta a cópia (quando o dono já a corrigiu). Em qualquer caso, apaga o arquivo.
 */
export async function recuperarDeRodadaInterrompida(consultar: Consulta): Promise<void> {
  const guardado = lerOriginalGuardado();
  if (!guardado) return;
  const atual = ((await consultar(`SELECT "agenteResponsaveisIds" AS ids FROM "ConfiguracaoEmpresa" WHERE id = 'singleton'`)).rows[0]?.ids as string[] | null) ?? [];
  const reais = Number(
    (await consultar(`SELECT count(*)::int AS n FROM "Usuario" u WHERE u.id = ANY($1::text[]) AND u.login NOT LIKE 'int-%' AND u.login NOT LIKE 'e2e-%'`, [atual])).rows[0]?.n ?? 0,
  );
  if (reais === 0) {
    await consultar(`UPDATE "ConfiguracaoEmpresa" SET "agenteResponsaveisIds" = $1::text[] WHERE id = 'singleton'`, [guardado]);
  } else {
    console.warn("A lista de responsáveis do agente já foi corrigida pelo dono depois de uma rodada de testes interrompida: a cópia antiga foi descartada.");
  }
  apagarOriginalGuardado();
}
