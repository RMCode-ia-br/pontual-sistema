import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Fase 8-A: a chave de API do agente é uma identidade separada da sessão. Estes testes ESTÁTICOS garantem o isolamento:
 * só `rotaV1` autentica chave, nada de `/api/v1` lê sessão, e o proxy só libera `/api/v1` (não as outras rotas).
 * O teste que prova, no servidor de verdade, que a chave não abre nenhuma outra rota é o E2E `api-chave-escopo.spec.ts`.
 */
const RAIZ = process.cwd();

function arquivos(pasta: string, ext = /\.(ts|tsx)$/): string[] {
  return readdirSync(pasta).flatMap((nome) => {
    const caminho = join(pasta, nome);
    if (statSync(caminho).isDirectory()) return arquivos(caminho, ext);
    return ext.test(nome) ? [caminho] : [];
  });
}
const rel = (c: string) => relative(RAIZ, c).replace(/\\/g, "/");
const fontes = arquivos(join(RAIZ, "src")).map((c) => ({ caminho: rel(c), texto: readFileSync(c, "utf8") }));

describe("isolamento da chave de API", () => {
  it("só o embrulho rotaV1 autentica chave (ninguém mais importa autenticarChave)", () => {
    const usam = fontes.filter((f) => /autenticarChave|api-v1\/autenticacao/.test(f.texto)).map((f) => f.caminho);
    expect(usam.sort()).toEqual(["src/lib/api-v1/autenticacao.ts", "src/lib/api-v1/rota.ts"]);
  });

  it("nada de /api/v1 lê sessão nem Auth.js: a identidade é a chave", () => {
    for (const f of fontes.filter((x) => x.caminho.startsWith("src/lib/api-v1/") || x.caminho.startsWith("src/app/api/v1/"))) {
      expect(f.texto, f.caminho).not.toMatch(/auth\/sessao|next-auth|exigirSessao|sessaoParaApi|obterUsuarioAtual|auth\/modulo/);
    }
  });

  it("a chave não entra no login, na sessão nem nas Server Actions (só o módulo de Integrações e o núcleo da API tocam em ChaveApi)", () => {
    const tocam = fontes.filter((f) => /\bchaveApi\b|\bChaveApi\b/.test(f.texto) && !f.caminho.startsWith("src/generated/")).map((f) => f.caminho);
    const permitidos = (c: string) =>
      c.startsWith("src/lib/api-v1/") || c.startsWith("src/modules/integracoes/") || c === "src/lib/dominio/chave-api.ts" || c === "src/lib/dominio/permissoes.ts" || c === "src/lib/permissoes/index.ts" || c === "src/lib/auditoria/index.ts" || c === "src/lib/ator/index.ts";
    expect(tocam.filter((c) => !permitidos(c))).toEqual([]);
  });

  it("o proxy só libera /api/v1 para a API (nenhuma outra rota nova ficou pública)", () => {
    const config = readFileSync(join(RAIZ, "src/lib/auth/config.ts"), "utf8");
    const lista = /ROTAS_PUBLICAS\s*=\s*\[([^\]]*)\]/.exec(config)![1]!;
    const rotas = [...lista.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(rotas.sort()).toEqual(["/api/auth", "/api/cron", "/api/health", "/api/public", "/api/v1", "/login"].sort());
  });

  it("o cron e as demais rotas protegidas não leem a tabela de chaves", () => {
    const cron = readFileSync(join(RAIZ, "src/app/api/cron/diario/route.ts"), "utf8");
    expect(cron).not.toMatch(/chaveApi\./);
  });
});
