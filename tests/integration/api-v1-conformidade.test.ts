import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { GET as ping } from "@/app/api/v1/ping/route";
import { rotaV1 } from "@/lib/api-v1/rota";
import { atorDeUsuario } from "@/lib/ator";
import { criarClientePrisma } from "@/lib/db/criar-cliente";
import { emitirChaveApi } from "@/modules/integracoes/servico";

import { conferirContrato, operacoesDoContrato } from "../contrato/conferir";
import { comConexao } from "./banco-teste";

/**
 * Fase 8-A1: (1) as respostas REAIS da API seguem o OpenAPI; (2) esqueleto da varredura de dado mínimo: nenhuma resposta traz
 * valor, custo, documento nem endereço, e cada operação com rota real PRECISA constar de `COBERTAS` (quem cria uma rota nova
 * é obrigado a incluí-la aqui, com os dados de teste dela). Só toca registros "Int Api ".
 */
const PREFIXO = "Int Api Conf ";
const IP = "198.51.100.200";
const prisma = criarClientePrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL);
const dono = atorDeUsuario({ id: `int-api-${randomUUID()}`, nome: "Int Api Dono" });
let chave = "";

/** Operações com rota real já cobertas pela varredura de dado mínimo (cada subfase acrescenta as suas). */
const COBERTAS = new Set(["verificarConexao"]);

async function limpar() {
  await comConexao(async (c) => {
    const minhas = `SELECT id FROM "ChaveApi" WHERE nome LIKE $1`;
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'ChaveApi' AND "entidadeId" IN (${minhas})`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "RequisicaoIdempotente" WHERE "chaveApiId" IN (${minhas})`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "LimiteRequisicao" WHERE alvo LIKE $1`, [`ip:${IP}%`]);
    await c.query(`DELETE FROM "LimiteRequisicao" WHERE alvo LIKE 'chave:%' AND substring(alvo from 7) IN (${minhas})`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "ChaveApi" WHERE nome LIKE $1`, [`${PREFIXO}%`]);
  });
}

beforeAll(async () => {
  await limpar();
  // Nunca revoga chave real: só cria a sua (há espaço enquanto o dono não tiver 5 chaves ativas).
  chave = (await prisma.$transaction((tx) => emitirChaveApi(tx, dono, { nome: `${PREFIXO}principal` }, null))).chave;
});
afterAll(async () => {
  await limpar();
  await prisma.$disconnect();
});

function pedido(opcoes: { chave?: string; corpo?: unknown; bruto?: string; idempotencia?: string; ip?: string } = {}): NextRequest {
  const h: Record<string, string> = { "x-forwarded-for": opcoes.ip ?? IP };
  if (opcoes.chave) h.authorization = `Bearer ${opcoes.chave}`;
  if (opcoes.idempotencia) h["idempotency-key"] = opcoes.idempotencia;
  const temCorpo = opcoes.corpo !== undefined || opcoes.bruto !== undefined;
  return new NextRequest("http://localhost/api/v1/x", { method: temCorpo ? "POST" : "GET", headers: h, body: temCorpo ? (opcoes.bruto ?? JSON.stringify(opcoes.corpo)) : undefined });
}

// Rota de teste, com a operação `registrarLead` do contrato, para exercitar os erros de escrita.
const escrever = rotaV1({ operacao: "registrarLead", idempotente: true, corpo: z.strictObject({ nome: z.string().min(1) }) }, async () => ({ corpo: { clienteId: "c1", projetoId: "p1", url: "https://pontual.invalid/projetos/p1" } }));

describe("as respostas reais seguem o OpenAPI", () => {
  it("GET /ping: 200 e 401", async () => {
    const ok = await ping(pedido({ chave }));
    expect(ok.status).toBe(200);
    expect(conferirContrato("verificarConexao", 200, await ok.json())).toEqual([]);
    const semChave = await ping(pedido());
    expect(semChave.status).toBe(401);
    expect(conferirContrato("verificarConexao", 401, await semChave.json())).toEqual([]);
  });

  it("erros de escrita: 400, 413, 422 (duas formas) e sucesso 200 com repetição", async () => {
    const k = () => `conf-${randomUUID()}`;
    const semChaveIdem = await escrever(pedido({ chave, corpo: { nome: "x" } }));
    expect([semChaveIdem.status, conferirContrato("registrarLead", 400, await semChaveIdem.json())]).toEqual([400, []]);

    const grande = await escrever(pedido({ chave, bruto: JSON.stringify({ nome: "a".repeat(70 * 1024) }), idempotencia: k() }));
    expect([grande.status, conferirContrato("registrarLead", 413, await grande.json())]).toEqual([413, []]);

    const intruso = await escrever(pedido({ chave, corpo: { nome: "x", intruso: true }, idempotencia: k() }));
    expect([intruso.status, conferirContrato("registrarLead", 422, await intruso.json())]).toEqual([422, []]);

    const chaveRepetida = k();
    const a = await escrever(pedido({ chave, corpo: { nome: "x" }, idempotencia: chaveRepetida }));
    expect([a.status, conferirContrato("registrarLead", 200, await a.json())]).toEqual([200, []]);
    const b = await escrever(pedido({ chave, corpo: { nome: "outro" }, idempotencia: chaveRepetida }));
    expect([b.status, conferirContrato("registrarLead", 422, await b.json())]).toEqual([422, []]);
  });

  it("429: limite por minuto da chave, com Retry-After no contrato", async () => {
    const falta = 60_000 - (Date.now() % 60_000);
    if (falta < 8000) await new Promise((r) => setTimeout(r, falta + 200));
    const { chave: limitada, id } = await prisma.$transaction((tx) => emitirChaveApi(tx, dono, { nome: `${PREFIXO}limitada` }, null));
    await prisma.chaveApi.update({ where: { id }, data: { limitePorMinuto: 1 } });
    await ping(pedido({ chave: limitada }));
    const r = await ping(pedido({ chave: limitada }));
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toMatch(/^\d+$/);
    expect(conferirContrato("verificarConexao", 429, await r.json())).toEqual([]);
  });

  it("500 e 503 seguem o contrato e não vazam a causa", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const quebra = rotaV1({ operacao: "verificarConexao" }, async () => {
      throw new Error("senha do banco: abc123");
    });
    const r = await quebra(pedido({ chave }));
    expect(r.status).toBe(500);
    const corpo = await r.json();
    expect(conferirContrato("verificarConexao", 500, corpo)).toEqual([]);
    expect(JSON.stringify(corpo)).not.toContain("abc123");
    vi.restoreAllMocks();

    const { ErroApi } = await import("@/lib/api-v1/erros");
    const ocupado = rotaV1({ operacao: "verificarConexao" }, async () => {
      throw new ErroApi("INDISPONIVEL", "Sistema ocupado. Tente de novo em instantes.", { "Retry-After": "1" });
    });
    const o = await ocupado(pedido({ chave }));
    expect(o.status).toBe(503);
    expect(conferirContrato("verificarConexao", 503, await o.json())).toEqual([]);
  });
});

/** Nomes de campo e textos que nunca podem aparecer numa resposta da API do agente. */
const CAMPO_PROIBIDO = /valor|preco|preço|custo|margem|centavos|total|cpf|cnpj|documento|endereco|endereço|logradouro|cep|bairro|e-?mail|senha|hash|token/i;
const CPF_OU_CNPJ_FORMATADO = /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b|\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/;

function achadosDeDadoSensivel(corpo: unknown, trilha = "$"): string[] {
  if (corpo === null || corpo === undefined) return [];
  if (typeof corpo === "string") return CPF_OU_CNPJ_FORMATADO.test(corpo) ? [`${trilha}: texto com cara de CPF/CNPJ`] : [];
  if (Array.isArray(corpo)) return corpo.flatMap((v, i) => achadosDeDadoSensivel(v, `${trilha}[${i}]`));
  if (typeof corpo === "object") {
    return Object.entries(corpo).flatMap(([k, v]) => [...(CAMPO_PROIBIDO.test(k) ? [`${trilha}.${k}: campo proibido`] : []), ...achadosDeDadoSensivel(v, `${trilha}.${k}`)]);
  }
  return [];
}

describe("varredura de dado mínimo (esqueleto; cresce a cada subfase)", () => {
  it("o detector pega o que deve pegar (e só isso)", () => {
    expect(achadosDeDadoSensivel({ valorTotal: 1 })).toEqual(["$.valorTotal: campo proibido"]);
    expect(achadosDeDadoSensivel({ a: { cpf: "x" } })).toEqual(["$.a.cpf: campo proibido"]);
    expect(achadosDeDadoSensivel({ obs: "CPF 123.456.789-09" })).toHaveLength(1);
    expect(achadosDeDadoSensivel({ obs: "CNPJ 12.345.678/0001-95" })).toHaveLength(1);
    expect(achadosDeDadoSensivel({ id: "x", nome: "Maria", telefone: "5522999990000", titulo: "Guarda-corpo", status: "LEAD" })).toEqual([]);
  });

  it("GET /ping e os erros não trazem dado proibido", async () => {
    const respostas = [await ping(pedido({ chave })), await ping(pedido()), await escrever(pedido({ chave }))];
    for (const r of respostas) expect(achadosDeDadoSensivel(await r.json())).toEqual([]);
  });

  it("toda operação com rota real consta da varredura (rota nova sem cobertura falha aqui)", () => {
    const comRota = operacoesDoContrato()
      .filter((o) => existsSync(join(process.cwd(), "src/app/api/v1", o.caminho.replace(/\{([^}]+)\}/g, "[$1]"), "route.ts")))
      .map((o) => o.operationId);
    expect(new Set(comRota)).toEqual(COBERTAS);
  });
});
