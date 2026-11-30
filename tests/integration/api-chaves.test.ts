import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ErroNegocio } from "@/lib/acoes";
import { chaveApiComFormatoValido, hashDoChaveApi } from "@/lib/api-v1/chave";
import { atorDeUsuario } from "@/lib/ator";
import { criarClientePrisma } from "@/lib/db/criar-cliente";
import { MAXIMO_DE_CHAVES_ATIVAS } from "@/lib/dominio/chave-api";
import { limparDadosVencidosDaApi } from "@/modules/integracoes/manutencao";
import { emitirChaveApi, revogarChaveApi } from "@/modules/integracoes/servico";

import { comConexao, configurarResponsaveisDoAgente } from "./banco-teste";

/**
 * Fase 8-A1: chaves de API (emitir e revogar) e a limpeza diária da API. Só toca registros com o prefixo "Int Api ".
 * Conta por diferença: não supõe nenhuma chave real (a do agente em produção pode existir).
 */
const PREFIXO = "Int Api ";
const ALVO_LIMITE = "chave:int-api-";
const prisma = criarClientePrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL);
const ator = atorDeUsuario({ id: `int-api-${randomUUID()}`, nome: "Int Api Dono" });

async function limpar() {
  await comConexao(async (c) => {
    const minhas = `SELECT id FROM "ChaveApi" WHERE nome LIKE $1`;
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'ChaveApi' AND "entidadeId" IN (${minhas})`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "RequisicaoIdempotente" WHERE "chaveApiId" IN (${minhas})`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "LimiteRequisicao" WHERE alvo LIKE $1`, [`${ALVO_LIMITE}%`]);
    await c.query(`DELETE FROM "ChaveApi" WHERE nome LIKE $1`, [`${PREFIXO}%`]);
  });
}

const emitir = (nome: string, extra: { validadeDias?: number; limitePorMinuto?: number } = {}) =>
  prisma.$transaction((tx) => emitirChaveApi(tx, ator, { nome: `${PREFIXO}${nome}`, ...extra }, "198.51.100.9"));

const ativasAgora = () => prisma.chaveApi.count({ where: { deletadoEm: null, revogadaEm: null, OR: [{ expiraEm: null }, { expiraEm: { gt: new Date() } }] } });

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

describe("emitir chave de API", () => {
  it("devolve a chave uma vez e guarda só o hash (nenhuma coluna tem a chave em claro)", async () => {
    const criada = await emitir("claro");
    expect(chaveApiComFormatoValido(criada.chave)).toBe(true);

    const linha = await prisma.chaveApi.findUniqueOrThrow({ where: { id: criada.id } });
    expect(linha.hash).toBe(hashDoChaveApi(criada.chave));
    expect(linha.prefixo).toBe(criada.prefixo);
    expect(criada.chave.startsWith(`${linha.prefixo}_`)).toBe(true);
    expect(linha.escopo).toBe("AGENTE_ATENDIMENTO");
    expect(linha.limitePorMinuto).toBe(60);
    expect(linha.criadoPorId).toBe(ator.tipo === "USUARIO" ? ator.id : null);
    // Nada na linha inteira contém a chave.
    expect(JSON.stringify(linha)).not.toContain(criada.chave);
    expect(JSON.stringify(linha)).not.toContain(criada.chave.slice(linha.prefixo.length + 1));
  });

  it("audita EMITIR com a pessoa que criou, sem a chave nem o hash", async () => {
    const criada = await emitir("auditoria", { limitePorMinuto: 120, validadeDias: 30 });
    const log = await prisma.logAuditoria.findFirstOrThrow({ where: { entidade: "ChaveApi", entidadeId: criada.id, acao: "EMITIR" } });
    expect(log.usuarioId).toBe(ator.tipo === "USUARIO" ? ator.id : null);
    expect(log.chaveApiId).toBeNull();
    const texto = JSON.stringify(log);
    expect(texto).not.toContain(criada.chave);
    expect(texto).not.toContain(hashDoChaveApi(criada.chave));
    const linha = await prisma.chaveApi.findUniqueOrThrow({ where: { id: criada.id } });
    expect(linha.limitePorMinuto).toBe(120);
    expect(linha.expiraEm).not.toBeNull();
  });

  it(`recusa a ${MAXIMO_DE_CHAVES_ATIVAS + 1}ª chave ativa (conta por diferença; dois cliques ao mesmo tempo também)`, async () => {
    const antes = await ativasAgora();
    const quantasCabem = Math.max(0, MAXIMO_DE_CHAVES_ATIVAS - antes);
    // Dispara uma a mais do que cabe, todas ao mesmo tempo: o lock garante que só `quantasCabem` passam.
    const resultados = await Promise.allSettled(Array.from({ length: quantasCabem + 1 }, (_, i) => emitir(`limite ${i}`)));
    const aceitas = resultados.filter((r) => r.status === "fulfilled");
    const recusadas = resultados.filter((r) => r.status === "rejected");
    expect(aceitas.length).toBe(quantasCabem);
    expect(recusadas.length).toBe(1);
    expect((recusadas[0] as PromiseRejectedResult).reason).toBeInstanceOf(ErroNegocio);
    expect(await ativasAgora()).toBe(MAXIMO_DE_CHAVES_ATIVAS);
  });
});

describe("revogar chave de API", () => {
  it("desliga na hora, audita, nunca apaga a linha e recusa revogar duas vezes", async () => {
    // Abre espaço: o teste anterior pode ter enchido o limite.
    await comConexao((c) => c.query(`UPDATE "ChaveApi" SET "revogadaEm" = now() WHERE nome LIKE $1 AND "revogadaEm" IS NULL`, [`${PREFIXO}limite %`]));
    const criada = await emitir("revogar");

    await prisma.$transaction((tx) => revogarChaveApi(tx, ator, criada.id, null));
    const linha = await prisma.chaveApi.findUniqueOrThrow({ where: { id: criada.id } });
    expect(linha.revogadaEm).not.toBeNull();
    expect(linha.revogadaPorId).toBe(ator.tipo === "USUARIO" ? ator.id : null);
    expect(linha.deletadoEm).toBeNull();
    expect(await prisma.logAuditoria.count({ where: { entidade: "ChaveApi", entidadeId: criada.id, acao: "REVOGAR" } })).toBe(1);

    await expect(prisma.$transaction((tx) => revogarChaveApi(tx, ator, criada.id, null))).rejects.toBeInstanceOf(ErroNegocio);
    expect(await prisma.logAuditoria.count({ where: { entidade: "ChaveApi", entidadeId: criada.id, acao: "REVOGAR" } })).toBe(1);
  });

  it("chave inexistente é recusada", async () => {
    await expect(prisma.$transaction((tx) => revogarChaveApi(tx, ator, "nao-existe", null))).rejects.toBeInstanceOf(ErroNegocio);
  });

  it("duas revogações ao mesmo tempo: uma vale, a outra é recusada", async () => {
    await comConexao((c) => c.query(`UPDATE "ChaveApi" SET "revogadaEm" = now() WHERE nome LIKE $1 AND "revogadaEm" IS NULL`, [`${PREFIXO}%`]));
    const criada = await emitir("revogar junto");
    const r = await Promise.allSettled([
      prisma.$transaction((tx) => revogarChaveApi(tx, ator, criada.id, null)),
      prisma.$transaction((tx) => revogarChaveApi(tx, ator, criada.id, null)),
    ]);
    expect(r.filter((x) => x.status === "fulfilled").length).toBe(1);
    expect(await prisma.logAuditoria.count({ where: { entidade: "ChaveApi", entidadeId: criada.id, acao: "REVOGAR" } })).toBe(1);
  });
});

describe("limpeza diária da API (cron)", () => {
  it("apaga idempotência vencida e limite com janela de mais de um dia; é idempotente; preserva o que vale e a chave", async () => {
    await comConexao((c) => c.query(`UPDATE "ChaveApi" SET "revogadaEm" = now() WHERE nome LIKE $1 AND "revogadaEm" IS NULL`, [`${PREFIXO}%`]));
    const chave = await emitir("limpeza");
    const agora = new Date();
    const hora = 60 * 60 * 1000;
    const nova = (id: string, expiraEm: Date) =>
      prisma.requisicaoIdempotente.create({ data: { id, chaveApiId: chave.id, operacao: "registrarLead", chave: id.padEnd(8, "x"), hashCorpo: "h", status: 200, corpo: {}, expiraEm } });
    await nova("int-api-vencida", new Date(agora.getTime() - hora));
    await nova("int-api-vale", new Date(agora.getTime() + hora));
    const janela = (alvo: string, desde: Date) => prisma.limiteRequisicao.create({ data: { alvo: `${ALVO_LIMITE}${alvo}`, janela: desde, total: 1 } });
    await janela("velha", new Date(agora.getTime() - 2 * 24 * hora));
    await janela("quase", new Date(agora.getTime() - 23 * hora));
    await janela("nova", agora);

    const primeira = await limparDadosVencidosDaApi(prisma, new Date());
    expect(primeira.requisicoesIdempotentesRemovidas).toBeGreaterThanOrEqual(1);
    expect(primeira.limitesRemovidos).toBeGreaterThanOrEqual(1);

    const idsDepois = async () => (await prisma.requisicaoIdempotente.findMany({ where: { chaveApiId: chave.id }, select: { id: true } })).map((x) => x.id).sort();
    const alvosDepois = async () => (await prisma.limiteRequisicao.findMany({ where: { alvo: { startsWith: ALVO_LIMITE } }, select: { alvo: true } })).map((x) => x.alvo.slice(ALVO_LIMITE.length)).sort();
    expect(await idsDepois()).toEqual(["int-api-vale"]);
    expect(await alvosDepois()).toEqual(["nova", "quase"]);

    // Segunda rodada: nada do que é meu muda (idempotente).
    await limparDadosVencidosDaApi(prisma, new Date());
    expect(await idsDepois()).toEqual(["int-api-vale"]);
    expect(await alvosDepois()).toEqual(["nova", "quase"]);

    // A chave continua lá.
    expect(await prisma.chaveApi.count({ where: { id: chave.id } })).toBe(1);
  });
});
