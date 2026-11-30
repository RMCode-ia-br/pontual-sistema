import { randomUUID } from "node:crypto";

import { Client } from "pg";

import { apagarOriginalGuardado, guardarOriginal, lerOriginalGuardado } from "../contrato/responsaveis-original";

import { gerarHashSenha } from "../../src/lib/auth/senha";

/** Conexão direta (Session pooler) para preparar e limpar dados dos testes de integração. */
export async function comConexao<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const url = new URL(process.env.DIRECT_URL ?? process.env.DATABASE_URL ?? "");
  url.searchParams.delete("pgbouncer");
  const c = new Client({ connectionString: url.toString(), ssl: { rejectUnauthorized: false } });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

export const PREFIXO_LOGIN = "int-";
export const PREFIXO_IP = "198.51.100.2";

export async function criarUsuarioDeTeste(login: string, senha: string, email?: string): Promise<void> {
  const senhaHash = await gerarHashSenha(senha);
  await comConexao((c) =>
    c.query(
      `INSERT INTO "Usuario" (id, nome, login, email, "senhaHash", papel, "precisaTrocarSenha", "atualizadoEm")
       VALUES ($1, $2, $3, $4, $5, 'ADMIN', false, now())`,
      [randomUUID(), `Integração ${login}`, login, email ?? null, senhaHash],
    ),
  );
}

export async function falhasRegistradas(login: string): Promise<number> {
  return comConexao(async (c) => {
    const r = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM "TentativaLogin" WHERE identificador = $1 AND NOT sucesso`, [login]);
    return r.rows[0].n;
  });
}

export async function limparDadosDeIntegracao(): Promise<void> {
  await comConexao(async (c) => {
    await c.query(`DELETE FROM "TentativaLogin" WHERE identificador LIKE $1 OR ip LIKE $2`, [`${PREFIXO_LOGIN}%`, `${PREFIXO_IP}%`]);
    await c.query(`DELETE FROM "Usuario" WHERE login LIKE $1`, [`${PREFIXO_LOGIN}%`]);
  });
}

/**
 * Fase 8-A2: criar chave de API exige a lista de responsáveis do agente configurada. Os testes que criam chave guardam a lista REAL,
 * põem um usuário ativo (ou `ids`) no lugar e a devolvem ao fim (`restaurar`). Nunca deixam a configuração do dono alterada.
 * A cópia da lista real fica também em ARQUIVO (`tests/contrato/responsaveis-original.ts`): se uma rodada anterior morreu no meio, esta
 * restaura o valor do dono ANTES de mexer, e o original nunca é sobrescrito por valor de teste. `ids` = [] deixa a lista VAZIA.
 */
export async function configurarResponsaveisDoAgente(ids?: string[]): Promise<{ usuarioId: string; restaurar: () => Promise<void> }> {
  return comConexao(async (c) => {
    const guardado = lerOriginalGuardado();
    if (guardado) {
      await c.query(`UPDATE "ConfiguracaoEmpresa" SET "agenteResponsaveisIds" = $1::text[] WHERE id = 'singleton'`, [guardado]);
      apagarOriginalGuardado();
    }
    const original = (await c.query<{ ids: string[] | null }>(`SELECT "agenteResponsaveisIds" AS ids FROM "ConfiguracaoEmpresa" WHERE id = 'singleton'`)).rows[0]?.ids ?? [];
    guardarOriginal(original);
    const ativo = (await c.query<{ id: string }>(`SELECT id FROM "Usuario" WHERE ativo AND "deletadoEm" IS NULL ORDER BY "criadoEm" LIMIT 1`)).rows[0]!.id;
    const novo = ids ?? [ativo];
    await c.query(`UPDATE "ConfiguracaoEmpresa" SET "agenteResponsaveisIds" = $1::text[] WHERE id = 'singleton'`, [novo]);
    return {
      usuarioId: ativo,
      restaurar: () =>
        comConexao(async (c2) => {
          await c2.query(`UPDATE "ConfiguracaoEmpresa" SET "agenteResponsaveisIds" = $1::text[] WHERE id = 'singleton'`, [original]);
          apagarOriginalGuardado();
        }),
    };
  });
}
