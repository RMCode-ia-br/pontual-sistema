import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { expect, request, test, type APIRequestContext } from "@playwright/test";
import { config } from "dotenv";
import { Client } from "pg";

import { ipFalso } from "./dados";

config({ path: ".env.local", quiet: true });

/**
 * Fase 8-A1: a chave de API do agente abre SÓ `/api/v1`. Contra o servidor de produção, com a chave certa, nenhuma outra rota
 * devolve dado (redireciona para o login, nega ou não existe), e chave desligada recebe 401 na hora. Só toca a chave "E2E Api ".
 */
const NOME = `E2E Api escopo ${randomUUID().slice(0, 8)}`;
const ALFABETO = "abcdefghijkmnpqrstuvwxyz23456789";
let chave = "";
let chaveId = "";

async function sql<T = unknown>(consulta: string, params: unknown[] = []): Promise<T[]> {
  const url = new URL(process.env.DIRECT_URL ?? process.env.DATABASE_URL ?? "");
  url.searchParams.delete("pgbouncer");
  const c = new Client({ connectionString: url.toString(), ssl: { rejectUnauthorized: false } });
  await c.connect();
  try {
    return (await c.query(consulta, params)).rows as T[];
  } finally {
    await c.end();
  }
}

/** Mesmo formato e mesmo hash do servidor (pnt_<8>_<43>; SHA-256 da chave inteira): confere o contrato por fora. */
function novaChave() {
  const prefixoCurto = Array.from(randomBytes(8), (b) => ALFABETO[b % ALFABETO.length]).join("");
  const completa = `pnt_${prefixoCurto}_${randomBytes(32).toString("base64url")}`;
  return { completa, prefixo: `pnt_${prefixoCurto}`, hash: createHash("sha256").update(completa, "utf8").digest("hex") };
}

function rotasForaDeV1(pasta = join(process.cwd(), "src/app/api"), base = ""): string[] {
  return readdirSync(pasta).flatMap((nome) => {
    const caminho = join(pasta, nome);
    if (statSync(caminho).isDirectory()) return nome === "v1" && base === "" ? [] : rotasForaDeV1(caminho, `${base}/${nome}`);
    if (nome !== "route.ts") return [];
    return [`/api${base}`.replace(/\[\.\.\.[^\]]+\]/g, "x").replace(/\[[^\]]+\]/g, "x")];
  });
}

test.beforeAll(async () => {
  const k = novaChave();
  chave = k.completa;
  chaveId = randomUUID();
  await sql(`INSERT INTO "ChaveApi" (id, nome, prefixo, hash, escopo, "atualizadoEm") VALUES ($1, $2, $3, $4, 'AGENTE_ATENDIMENTO', now())`, [chaveId, NOME, k.prefixo, k.hash]);
});

test.afterAll(async () => {
  await sql(`DELETE FROM "LogAuditoria" WHERE "chaveApiId" = $1`, [chaveId]);
  await sql(`DELETE FROM "RequisicaoIdempotente" WHERE "chaveApiId" = $1`, [chaveId]);
  await sql(`DELETE FROM "LimiteRequisicao" WHERE alvo = $1 OR alvo LIKE $2`, [`chave:${chaveId}`, `ip:${ipFalso(0).replace(/\.\d+$/, "")}.%`]);
  await sql(`DELETE FROM "ChaveApi" WHERE id = $1`, [chaveId]);
});

async function cliente(baseURL: string | undefined, ip: string): Promise<APIRequestContext> {
  return request.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${chave}`, "x-forwarded-for": ip } });
}

test("a chave abre /api/v1 e só ela: ping responde e a revogação vale na hora", async ({ baseURL }) => {
  const api = await cliente(baseURL, ipFalso(120));
  const ok = await api.get("/api/v1/ping");
  expect(ok.status()).toBe(200);
  const corpo = await ok.json();
  expect(corpo).toMatchObject({ ok: true, escopo: "agente-atendimento", chave: { nome: NOME } });
  expect(ok.headers()["x-request-id"]).toBeTruthy();

  // Caminho ou método que não existe em /api/v1: erro no formato do contrato (nunca o 404/405 em HTML do Next).
  for (const [metodo, caminho] of [["GET", "/api/v1/inexistente"], ["POST", "/api/v1/ping"], ["DELETE", "/api/v1/clientes/x/y"], ["GET", "/api/v1"], ["GET", "/api/v1/"]] as const) {
    const r = await api.fetch(caminho, { method: metodo });
    expect(r.status(), `${metodo} ${caminho}`).toBe(404);
    expect(await r.json()).toMatchObject({ codigo: "NAO_ENCONTRADO", requisicaoId: r.headers()["x-request-id"] });
  }

  const semChave = await request.newContext({ baseURL, extraHTTPHeaders: { "x-forwarded-for": ipFalso(121) } });
  const negada = await semChave.get("/api/v1/ping");
  expect(negada.status()).toBe(401);
  expect((await negada.json()).codigo).toBe("NAO_AUTENTICADO");

  await sql(`UPDATE "ChaveApi" SET "revogadaEm" = now() WHERE id = $1`, [chaveId]);
  const revogada = await api.get("/api/v1/ping");
  expect(revogada.status()).toBe(401);
  await sql(`UPDATE "ChaveApi" SET "revogadaEm" = NULL WHERE id = $1`, [chaveId]);
  await api.dispose();
  await semChave.dispose();
});

test("com a chave certa, nenhuma rota fora de /api/v1 devolve dado (nem GET nem POST)", async ({ baseURL }) => {
  const api = await cliente(baseURL, ipFalso(122));
  const rotas = rotasForaDeV1();
  expect(rotas.length).toBeGreaterThanOrEqual(30);
  const abertas: string[] = [];
  for (const rota of rotas) {
    for (const metodo of ["GET", "POST"] as const) {
      const r = await api.fetch(rota, { method: metodo, maxRedirects: 0, failOnStatusCode: false });
      const status = r.status();
      // Só o health é aberto por desenho (não expõe dado). O resto: redireciona ao login, nega, não existe ou não aceita o método.
      const aberta = status >= 200 && status < 300 && !(rota === "/api/health" && metodo === "GET");
      if (aberta) abertas.push(`${metodo} ${rota} -> ${status}`);
    }
  }
  expect(abertas).toEqual([]);
  await api.dispose();
});

test("com a chave certa, as páginas do sistema continuam pedindo login", async ({ baseURL }) => {
  const api = await cliente(baseURL, ipFalso(123));
  for (const pagina of ["/", "/clientes", "/projetos", "/financeiro", "/configuracoes/integracoes"]) {
    const r = await api.get(pagina, { maxRedirects: 0 });
    expect(r.status(), pagina).toBeGreaterThanOrEqual(300);
    expect(r.status(), pagina).toBeLessThan(400);
    expect(r.headers().location ?? "", pagina).toContain("/login");
  }
  await api.dispose();
});
