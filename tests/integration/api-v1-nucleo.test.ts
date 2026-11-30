import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { GET as ping } from "@/app/api/v1/ping/route";
import { LIMITE_DO_CORPO_BYTES } from "@/lib/api-v1/corpo";
import { rotaV1 } from "@/lib/api-v1/rota";
import { registrarAuditoria } from "@/lib/auditoria";
import { atorDeUsuario } from "@/lib/ator";
import { criarClientePrisma } from "@/lib/db/criar-cliente";
import { emitirChaveApi, revogarChaveApi } from "@/modules/integracoes/servico";

import { comConexao, configurarResponsaveisDoAgente } from "./banco-teste";

/**
 * Fase 8-A1: núcleo `rotaV1` (autenticação, escopo, limite, corpo, Zod estrito, idempotência, erros e log). Só toca
 * registros "Int Api " (chaves) e "IntApiNucleo" (auditoria de teste). Os IPs são do bloco de documentação (198.51.100.x).
 */
const PREFIXO = "Int Api ";
const ENTIDADE_TESTE = "IntApiNucleo";
const IP_BASE = "198.51.100.";
const prisma = criarClientePrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL);
const dono = atorDeUsuario({ id: `int-api-${randomUUID()}`, nome: "Int Api Dono" });

async function limpar() {
  await comConexao(async (c) => {
    const minhas = `SELECT id FROM "ChaveApi" WHERE nome LIKE $1`;
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'ChaveApi' AND "entidadeId" IN (${minhas})`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = $1`, [ENTIDADE_TESTE]);
    await c.query(`DELETE FROM "RequisicaoIdempotente" WHERE "chaveApiId" IN (${minhas})`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "LimiteRequisicao" WHERE alvo LIKE 'chave:%' AND substring(alvo from 7) IN (${minhas})`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "LimiteRequisicao" WHERE alvo LIKE $1`, [`ip:${IP_BASE}%`]);
    await c.query(`DELETE FROM "ChaveApi" WHERE nome LIKE $1`, [`${PREFIXO}%`]);
  });
}

async function novaChave(nome: string, extra: { limitePorMinuto?: number } = {}) {
  // Abre espaço: o limite de chaves ativas vale também aqui.
  await comConexao((c) => c.query(`UPDATE "ChaveApi" SET "revogadaEm" = now() WHERE nome LIKE $1 AND "revogadaEm" IS NULL`, [`${PREFIXO}%`]));
  const criada = await prisma.$transaction((tx) => emitirChaveApi(tx, dono, { nome: `${PREFIXO}${nome}`, ...extra }, null));
  return criada;
}

/** Espera o começo do próximo minuto se faltar pouco, para os testes de limite não cruzarem a virada da janela. */
async function evitarViradaDeMinuto(margemSegundos = 10) {
  const falta = 60_000 - (Date.now() % 60_000);
  if (falta < margemSegundos * 1000) await new Promise((r) => setTimeout(r, falta + 200));
}

let contadorIp = 10;
const novoIp = () => `${IP_BASE}${contadorIp++}`;

function pedido(opcoes: { chave?: string | null; metodo?: string; corpo?: unknown; bruto?: string; ip?: string; idempotencia?: string; extras?: Record<string, string> } = {}): NextRequest {
  const cabecalhos: Record<string, string> = { "x-forwarded-for": opcoes.ip ?? novoIp(), ...(opcoes.extras ?? {}) };
  if (opcoes.chave !== null && opcoes.chave !== undefined) cabecalhos.authorization = `Bearer ${opcoes.chave}`;
  if (opcoes.idempotencia) cabecalhos["idempotency-key"] = opcoes.idempotencia;
  const temCorpo = opcoes.corpo !== undefined || opcoes.bruto !== undefined;
  if (temCorpo) cabecalhos["content-type"] = "application/json";
  return new NextRequest("http://localhost/api/v1/teste", {
    method: opcoes.metodo ?? (temCorpo ? "POST" : "GET"),
    headers: cabecalhos,
    body: temCorpo ? (opcoes.bruto ?? JSON.stringify(opcoes.corpo)) : undefined,
  });
}

// Rota de teste: grava uma auditoria DENTRO da transação (prova que trabalho e resposta guardada andam juntos) e conta execuções.
let execucoes = 0;
const CorpoDeTeste = z.strictObject({ nome: z.string().min(1).max(100), quantidade: z.number().int().optional(), explodir: z.boolean().optional() });
const escrever = rotaV1({ operacao: "registrarLead", idempotente: true, corpo: CorpoDeTeste }, async ({ db, ator, corpo, requisicaoId }) => {
  execucoes += 1;
  const id = randomUUID();
  await registrarAuditoria(db, { usuario: null, ator, entidade: ENTIDADE_TESTE, entidadeId: id, acao: "CRIAR", depois: { nome: "dado de teste" } });
  if (corpo.explodir) throw new Error("falha inesperada com dado do cliente 5522999999999");
  return { corpo: { id, requisicaoId } };
});
const linhasDeTeste = () => prisma.logAuditoria.count({ where: { entidade: ENTIDADE_TESTE } });

let restaurarResponsaveis: () => Promise<void>;
beforeAll(async () => {
  await limpar();
  restaurarResponsaveis = (await configurarResponsaveisDoAgente()).restaurar;
});
afterAll(async () => {
  await limpar();
  await restaurarResponsaveis();
  await prisma.$disconnect();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("autenticação", () => {
  it("sem chave, chave mal formada e chave desconhecida recebem a MESMA resposta 401, com o identificador da requisição", async () => {
    const respostas = [];
    for (const chave of [null, "lixo", "pnt_abcdefgh_" + "A".repeat(43)]) {
      const r = await ping(pedido({ chave }));
      expect(r.status, String(chave)).toBe(401);
      const corpo = await r.json();
      expect(corpo).toEqual({ codigo: "NAO_AUTENTICADO", mensagem: expect.any(String), requisicaoId: r.headers.get("x-request-id") });
      respostas.push(corpo.mensagem);
    }
    expect(new Set(respostas).size).toBe(1);
  });

  it("chave válida: 200, anota o último uso e o último IP, e devolve só o que identifica a própria chave", async () => {
    const { id, chave, prefixo } = await novaChave("valida");
    const ip = novoIp();
    const r = await ping(pedido({ chave, ip }));
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const corpo = await r.json();
    expect(corpo).toMatchObject({ ok: true, chave: { nome: `${PREFIXO}valida`, prefixo }, escopo: "agente-atendimento" });
    expect(Object.keys(corpo).sort()).toEqual(["chave", "escopo", "horaDoServidor", "ok"]);
    const linha = await prisma.chaveApi.findUniqueOrThrow({ where: { id } });
    expect(linha.ultimoUsoEm).not.toBeNull();
    expect(linha.ultimoIp).toBe(ip);
  });

  it("chave revogada recebe 401 NA HORA (a requisição seguinte à revogação)", async () => {
    const { id, chave } = await novaChave("revogada");
    expect((await ping(pedido({ chave }))).status).toBe(200);
    await prisma.$transaction((tx) => revogarChaveApi(tx, dono, id, null));
    const r = await ping(pedido({ chave }));
    expect(r.status).toBe(401);
    expect((await r.json()).codigo).toBe("NAO_AUTENTICADO");
  });

  it("chave expirada recebe 401", async () => {
    const { id, chave } = await novaChave("expirada");
    await prisma.chaveApi.update({ where: { id }, data: { expiraEm: new Date(Date.now() - 1000) } });
    expect((await ping(pedido({ chave }))).status).toBe(401);
  });
});

describe("limite de requisições", () => {
  it("passou do limite por minuto da chave: 429 com Retry-After; outra chave não é afetada", async () => {
    await evitarViradaDeMinuto();
    const a = await novaChave("limite A");
    await prisma.chaveApi.update({ where: { id: a.id }, data: { limitePorMinuto: 3 } });
    const statuses: number[] = [];
    let ultima: Response | null = null;
    for (let i = 0; i < 6; i++) {
      ultima = await ping(pedido({ chave: a.chave }));
      statuses.push(ultima.status);
    }
    expect(statuses.slice(0, 3)).toEqual([200, 200, 200]);
    expect(statuses.slice(3)).toEqual([429, 429, 429]);
    expect(Number(ultima!.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect((await ultima!.json()).codigo).toBe("LIMITE_EXCEDIDO");

    // A "A" continua ativa; só precisamos de outra, com o limite padrão.
    const b = await prisma.$transaction((tx) => emitirChaveApi(tx, dono, { nome: `${PREFIXO}limite B` }, null));
    expect((await ping(pedido({ chave: b.chave }))).status).toBe(200);
  });

  it("IP que erra a chave 20 vezes no minuto passa a receber 429 nas tentativas inválidas, mas a chave VÁLIDA nunca é barrada pelo IP", async () => {
    await evitarViradaDeMinuto(15);
    const { chave } = await novaChave("ip");
    const ip = novoIp();
    for (let i = 0; i < 20; i++) expect((await ping(pedido({ chave: "pnt_abcdefgh_" + "B".repeat(43), ip }))).status, `tentativa ${i + 1}`).toBe(401);
    const bloqueada = await ping(pedido({ chave: "pnt_abcdefgh_" + "B".repeat(43), ip }));
    expect(bloqueada.status).toBe(429);
    expect(bloqueada.headers.get("retry-after")).not.toBeNull();
    // Quem forjou o IP do agente não derruba o agente: chave certa, mesmo IP, continua 200 (o IP nunca barra chave válida).
    expect((await ping(pedido({ chave, ip }))).status).toBe(200);
    // E a rajada depois do limite deixa de gravar (a tabela não cresce por requisição inválida).
    const antes = await prisma.limiteRequisicao.findFirst({ where: { alvo: `ip:${ip}` } });
    for (let i = 0; i < 5; i++) await ping(pedido({ chave: "pnt_abcdefgh_" + "C".repeat(43), ip }));
    const depois = await prisma.limiteRequisicao.findFirst({ where: { alvo: `ip:${ip}` } });
    expect(depois?.total).toBe(antes?.total);
  });

  it("sem IP confiável nenhum cabeçalho: nada é contado (não existe balde comum 'desconhecido') e nunca vira 429", async () => {
    const { chave } = await novaChave("sem ip");
    const semIp = (chaveDoPedido?: string) => {
      const h: Record<string, string> = {};
      if (chaveDoPedido) h.authorization = `Bearer ${chaveDoPedido}`;
      return new NextRequest("http://localhost/api/v1/teste", { method: "GET", headers: h });
    };
    for (let i = 0; i < 25; i++) expect((await ping(semIp("pnt_abcdefgh_" + "D".repeat(43)))).status, `tentativa ${i + 1}`).toBe(401);
    expect(await prisma.limiteRequisicao.count({ where: { alvo: { in: ["ip:desconhecido", "ip:null"] } } })).toBe(0);
    expect((await ping(semIp(chave))).status).toBe(200);
  });

  it("x-vercel-forwarded-for vale mais que x-forwarded-for (o que a plataforma garante vence o que o cliente manda)", async () => {
    const { chave } = await novaChave("vercel");
    const ipDaPlataforma = novoIp();
    const r = await ping(pedido({ chave, ip: "203.0.113.99", extras: { "x-vercel-forwarded-for": ipDaPlataforma } }));
    expect(r.status).toBe(200);
    const linha = await prisma.chaveApi.findFirstOrThrow({ where: { nome: `${PREFIXO}vercel` } });
    expect(linha.ultimoIp).toBe(ipDaPlataforma);
  });
});

describe("corpo e validação", () => {
  it("campo desconhecido, tipo errado e faltando: 422 DADOS_INVALIDOS, sem repetir o valor recebido", async () => {
    const { chave } = await novaChave("validacao");
    const segredo = "SEGREDO-5522999990000";
    for (const corpo of [{ nome: "x", campoNovo: 1 }, { nome: "x", quantidade: segredo }, { quantidade: 1 }, { nome: segredo, extra: segredo }]) {
      const r = await escrever(pedido({ chave, corpo, idempotencia: `k-${randomUUID()}` }));
      expect(r.status, JSON.stringify(Object.keys(corpo))).toBe(422);
      const texto = JSON.stringify(await r.json());
      expect(texto).toContain("DADOS_INVALIDOS");
      expect(texto).not.toContain(segredo);
    }
    expect(execucoes).toBe(0);
  });

  it("corpo acima de 64 KB: 413; JSON quebrado: 400; sem corpo: 400", async () => {
    const { chave } = await novaChave("corpo");
    const grande = await escrever(pedido({ chave, bruto: JSON.stringify({ nome: "a".repeat(LIMITE_DO_CORPO_BYTES) }), idempotencia: `k-${randomUUID()}` }));
    expect(grande.status).toBe(413);
    expect((await grande.json()).codigo).toBe("CORPO_GRANDE");
    const quebrado = await escrever(pedido({ chave, bruto: "{nome:", idempotencia: `k-${randomUUID()}` }));
    expect(quebrado.status).toBe(400);
    const vazio = await escrever(pedido({ chave, metodo: "POST", idempotencia: `k-${randomUUID()}` }));
    expect(vazio.status).toBe(400);
  });
});

describe("idempotência", () => {
  it("sem Idempotency-Key (ou curta demais): 400 e nada é executado", async () => {
    const { chave } = await novaChave("idem sem chave");
    const antes = execucoes;
    for (const idempotencia of [undefined, "curta"]) {
      const r = await escrever(pedido({ chave, corpo: { nome: "x" }, idempotencia }));
      expect(r.status).toBe(400);
      expect((await r.json()).codigo).toBe("CHAVE_IDEMPOTENCIA_INVALIDA");
    }
    expect(execucoes).toBe(antes);
  });

  it("a mesma chave e o mesmo corpo devolvem o MESMO resultado sem repetir o trabalho (a ordem dos campos não importa)", async () => {
    const { chave } = await novaChave("idem repete");
    const k = `k-${randomUUID()}`;
    const antes = execucoes;
    const linhasAntes = await linhasDeTeste();
    const primeira = await escrever(pedido({ chave, corpo: { nome: "João", quantidade: 2 }, idempotencia: k }));
    const segunda = await escrever(pedido({ chave, bruto: '{"quantidade":2,"nome":"João"}', idempotencia: k }));
    expect(primeira.status).toBe(200);
    expect(segunda.status).toBe(200);
    expect(primeira.headers.get("idempotent-replayed")).toBeNull();
    expect(segunda.headers.get("idempotent-replayed")).toBe("true");
    const a = await primeira.json();
    const b = await segunda.json();
    expect(b).toEqual(a);
    expect(execucoes - antes).toBe(1);
    expect((await linhasDeTeste()) - linhasAntes).toBe(1);
  });

  it("a mesma chave com corpo diferente: 422 CHAVE_IDEMPOTENCIA_REUTILIZADA, sem executar", async () => {
    const { chave } = await novaChave("idem corpo diferente");
    const k = `k-${randomUUID()}`;
    await escrever(pedido({ chave, corpo: { nome: "um" }, idempotencia: k }));
    const antes = execucoes;
    const r = await escrever(pedido({ chave, corpo: { nome: "dois" }, idempotencia: k }));
    expect(r.status).toBe(422);
    expect((await r.json()).codigo).toBe("CHAVE_IDEMPOTENCIA_REUTILIZADA");
    expect(execucoes).toBe(antes);
  });

  it("chaves diferentes são pedidos diferentes (cada uma executa)", async () => {
    const { chave } = await novaChave("idem varias");
    const antes = execucoes;
    for (let i = 0; i < 3; i++) expect((await escrever(pedido({ chave, corpo: { nome: "igual" }, idempotencia: `k-${randomUUID()}` }))).status).toBe(200);
    expect(execucoes - antes).toBe(3);
  });

  it("repetição SIMULTÂNEA da mesma chave: executa uma vez e todas recebem o mesmo resultado", async () => {
    const { chave } = await novaChave("idem simultanea");
    const k = `k-${randomUUID()}`;
    const antes = execucoes;
    const linhasAntes = await linhasDeTeste();
    const respostas = await Promise.all(Array.from({ length: 8 }, () => escrever(pedido({ chave, corpo: { nome: "paralelo" }, idempotencia: k }))));
    expect(respostas.map((r) => r.status)).toEqual(Array(8).fill(200));
    const corpos = await Promise.all(respostas.map((r) => r.json()));
    expect(new Set(corpos.map((c) => c.id)).size).toBe(1);
    expect(execucoes - antes).toBe(1);
    expect((await linhasDeTeste()) - linhasAntes).toBe(1);
    expect(respostas.filter((r) => r.headers.get("idempotent-replayed") === "true")).toHaveLength(7);
  });

  it("falha no meio: 500 genérico, nada fica gravado (nem a resposta) e a nova tentativa executa de novo", async () => {
    const { chave } = await novaChave("idem falha");
    const k = `k-${randomUUID()}`;
    const linhasAntes = await linhasDeTeste();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const falha = await escrever(pedido({ chave, corpo: { nome: "x", explodir: true }, idempotencia: k }));
    expect(falha.status).toBe(500);
    const corpo = await falha.json();
    expect(corpo.codigo).toBe("ERRO_INTERNO");
    expect(JSON.stringify(corpo)).not.toContain("5522999999999");
    expect(await linhasDeTeste()).toBe(linhasAntes);
    expect(await prisma.requisicaoIdempotente.count({ where: { chave: k } })).toBe(0);
  });

  it("manipulador que devolve status de erro SEM lançar, ou corpo que não é objeto: 500 e a escrita é DESFEITA (nada fica gravado sem a chave)", async () => {
    const { chave } = await novaChave("idem resposta ruim");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const escreverEDevolver = (devolve: () => unknown) =>
      rotaV1({ operacao: "agendarVisita", idempotente: true, corpo: z.strictObject({ nome: z.string() }) }, async ({ db, ator }) => {
        await registrarAuditoria(db, { usuario: null, ator, entidade: ENTIDADE_TESTE, entidadeId: randomUUID(), acao: "CRIAR" });
        return devolve() as never;
      });
    const linhasAntes = await linhasDeTeste();
    for (const [rotulo, devolve] of [
      ["status 409 devolvido", () => ({ status: 409, corpo: { codigo: "HORARIO_INDISPONIVEL" } })],
      ["corpo null", () => ({ corpo: null })],
      ["corpo undefined", () => ({})],
      ["corpo lista", () => ({ corpo: [1] })],
    ] as const) {
      const k = `k-${randomUUID()}`;
      const r = await escreverEDevolver(devolve)(pedido({ chave, corpo: { nome: "x" }, idempotencia: k }));
      expect(r.status, rotulo).toBe(500);
      expect(await prisma.requisicaoIdempotente.count({ where: { chave: k } }), `${rotulo}: não guardou`).toBe(0);
    }
    expect(await linhasDeTeste(), "a escrita foi desfeita").toBe(linhasAntes);
  });

  it("a resposta guardada é exatamente a que o agente recebeu (Date vira texto ISO, sem diferença na repetição)", async () => {
    const { chave } = await novaChave("idem date");
    const quando = new Date("2026-12-02T12:00:00.000Z");
    const comData = rotaV1({ operacao: "agendarVisita", idempotente: true, corpo: z.strictObject({ nome: z.string() }) }, async () => ({ corpo: { inicio: quando, nada: undefined } }));
    const k = `k-${randomUUID()}`;
    const a = await comData(pedido({ chave, corpo: { nome: "x" }, idempotencia: k }));
    const b = await comData(pedido({ chave, corpo: { nome: "x" }, idempotencia: k }));
    expect(await a.json()).toEqual({ inicio: "2026-12-02T12:00:00.000Z" });
    expect(await b.json()).toEqual({ inicio: "2026-12-02T12:00:00.000Z" });
  });

  it("resposta guardada vencida vale como pedido novo", async () => {
    const { chave } = await novaChave("idem vencida");
    const k = `k-${randomUUID()}`;
    await escrever(pedido({ chave, corpo: { nome: "x" }, idempotencia: k }));
    await prisma.requisicaoIdempotente.updateMany({ where: { chave: k }, data: { expiraEm: new Date(Date.now() - 1000) } });
    const antes = execucoes;
    const r = await escrever(pedido({ chave, corpo: { nome: "diferente agora" }, idempotencia: k }));
    expect(r.status).toBe(200);
    expect(r.headers.get("idempotent-replayed")).toBeNull();
    expect(execucoes - antes).toBe(1);
  });

  it("a auditoria feita pelo manipulador leva a chave de API e nenhum usuário", async () => {
    const { id, chave } = await novaChave("auditoria da chave");
    const r = await escrever(pedido({ chave, corpo: { nome: "x" }, idempotencia: `k-${randomUUID()}` }));
    const { id: entidadeId } = await r.json();
    const log = await prisma.logAuditoria.findFirstOrThrow({ where: { entidade: ENTIDADE_TESTE, entidadeId } });
    expect(log.chaveApiId).toBe(id);
    expect(log.usuarioId).toBeNull();
    expect(log.usuarioNome).toBe(`Chave de API: ${PREFIXO}auditoria da chave`);
  });
});

describe("log sem dado do cliente", () => {
  it("nenhuma linha de log traz telefone, nome ou texto do corpo; traz o identificador da requisição", async () => {
    const { chave } = await novaChave("log");
    const telefone = "5522999991234";
    const nome = "Nome Sigiloso da Silva";
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const erro = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const ok = await escrever(pedido({ chave, corpo: { nome: `${nome} ${telefone}` }, idempotencia: `k-${randomUUID()}` }));
    const falhou = await escrever(pedido({ chave, corpo: { nome: `${nome} ${telefone}`, explodir: true }, idempotencia: `k-${randomUUID()}` }));
    const invalido = await escrever(pedido({ chave, corpo: { nome: `${nome} ${telefone}`, intruso: telefone }, idempotencia: `k-${randomUUID()}` }));
    const tudo = JSON.stringify([...log.mock.calls, ...erro.mock.calls]);
    expect(tudo).not.toContain(telefone);
    expect(tudo).not.toContain("Sigiloso");
    for (const r of [ok, falhou, invalido]) expect(tudo).toContain(r.headers.get("x-request-id")!);
  });
});
