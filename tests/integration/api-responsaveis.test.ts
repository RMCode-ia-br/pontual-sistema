import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ErroNegocio } from "@/lib/acoes";
import { atorDeUsuario } from "@/lib/ator";
import { criarClientePrisma } from "@/lib/db/criar-cliente";
import { definirResponsaveisDoAgente, emitirChaveApi, responsaveisAtivosDoAgente } from "@/modules/integracoes/servico";
import { obterConfiguracaoDoAgente } from "@/modules/integracoes/queries";

import { comConexao, configurarResponsaveisDoAgente, criarUsuarioDeTeste } from "./banco-teste";

/**
 * Fase 8-A2: quem recebe os pedidos do agente. A lista vazia é configuração INCOMPLETA: não deixa criar chave. Só toca a chave
 * "Int Api Resp ..." e os usuários "int-resp-*"; a lista REAL é guardada e devolvida ao fim.
 */
const PREFIXO = "Int Api Resp ";
const prisma = criarClientePrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL);
const dono = atorDeUsuario({ id: `int-resp-${randomUUID()}`, nome: "Int Resp Dono" });
let restaurar: () => Promise<void>;
let ativoA = "";
let ativoB = "";
let inativo = "";

const emitir = () => prisma.$transaction((tx) => emitirChaveApi(tx, dono, { nome: `${PREFIXO}${randomUUID().slice(0, 6)}` }, null));
const definir = (ids: string[]) => prisma.$transaction((tx) => definirResponsaveisDoAgente(tx, dono, ids, null));
const guardada = async () => (await prisma.configuracaoEmpresa.findUniqueOrThrow({ where: { id: "singleton" }, select: { agenteResponsaveisIds: true } })).agenteResponsaveisIds;

async function limpar() {
  await comConexao(async (c) => {
    const minhas = `SELECT id FROM "ChaveApi" WHERE nome LIKE $1`;
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'ChaveApi' AND "entidadeId" IN (${minhas})`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'ConfiguracaoEmpresa' AND "usuarioId" = $1`, [dono.tipo === "USUARIO" ? dono.id : ""]);
    await c.query(`DELETE FROM "ChaveApi" WHERE nome LIKE $1`, [`${PREFIXO}%`]);
    await c.query(`DELETE FROM "Usuario" WHERE login LIKE 'int-resp-%'`);
  });
}

beforeAll(async () => {
  await limpar();
  for (const login of ["int-resp-a", "int-resp-b", "int-resp-inativo"]) await criarUsuarioDeTeste(login, "Senha-Int-Resp-1");
  const ids = await comConexao(async (c) => (await c.query<{ id: string; login: string }>(`SELECT id, login FROM "Usuario" WHERE login LIKE 'int-resp-%'`)).rows);
  ativoA = ids.find((u) => u.login === "int-resp-a")!.id;
  ativoB = ids.find((u) => u.login === "int-resp-b")!.id;
  inativo = ids.find((u) => u.login === "int-resp-inativo")!.id;
  await comConexao((c) => c.query(`UPDATE "Usuario" SET ativo = false WHERE id = $1`, [inativo]));
  restaurar = (await configurarResponsaveisDoAgente([])).restaurar; // começa INCOMPLETA
});

afterAll(async () => {
  await limpar();
  await restaurar();
  await prisma.$disconnect();
});

describe("lista de responsáveis do agente", () => {
  it("vazia é INCOMPLETA: criar chave é recusado (o servidor confere, não só a tela) e nada é criado", async () => {
    expect(await guardada()).toEqual([]);
    expect(await responsaveisAtivosDoAgente(prisma as never)).toEqual([]);
    const antes = await prisma.chaveApi.count();
    await expect(emitir()).rejects.toThrow(/Escolha quem recebe os pedidos do agente/);
    await expect(emitir()).rejects.toBeInstanceOf(ErroNegocio);
    expect(await prisma.chaveApi.count()).toBe(antes);
    expect((await obterConfiguracaoDoAgente()).completa).toBe(false);
  });

  it("lista só com usuário inativo também é incompleta", async () => {
    await comConexao((c) => c.query(`UPDATE "ConfiguracaoEmpresa" SET "agenteResponsaveisIds" = $1::text[] WHERE id = 'singleton'`, [[inativo]]));
    await expect(emitir()).rejects.toBeInstanceOf(ErroNegocio);
    const config = await obterConfiguracaoDoAgente();
    expect([config.completa, config.selecionados]).toEqual([false, []]);
  });

  it("escolher ao menos um usuário ativo completa a configuração, guarda a ordem (o primeiro é o responsável) e audita", async () => {
    await definir([ativoB, ativoA]);
    expect(await guardada()).toEqual([ativoB, ativoA]);
    const config = await obterConfiguracaoDoAgente();
    expect([config.completa, config.selecionados]).toEqual([true, [ativoB, ativoA]]);
    expect(config.usuarios.map((u) => u.id)).not.toContain(inativo); // só ativos aparecem para escolha
    const log = await prisma.logAuditoria.findFirstOrThrow({ where: { entidade: "ConfiguracaoEmpresa", entidadeId: "singleton", usuarioId: dono.tipo === "USUARIO" ? dono.id : undefined }, orderBy: { criadoEm: "desc" } });
    expect([log.acao, log.depois]).toEqual(["ATUALIZAR", { agenteResponsaveisIds: [ativoB, ativoA] }]);
    expect(log.antes).toEqual({ agenteResponsaveisIds: [inativo] });
  });

  it("com a configuração completa, criar chave funciona", async () => {
    const criada = await emitir();
    expect(criada.chave).toMatch(/^pnt_/);
  });

  it("recusa lista vazia, usuário inativo e usuário que não existe; duplicado conta uma vez", async () => {
    for (const ids of [[], [inativo], [ativoA, inativo], ["nao-existe"]]) {
      await expect(definir(ids), JSON.stringify(ids)).rejects.toBeInstanceOf(ErroNegocio);
    }
    // A lista boa continua como estava.
    expect(await guardada()).toEqual([ativoB, ativoA]);
    await definir([ativoA, ativoA]);
    expect(await guardada()).toEqual([ativoA]);
  });

  it("se o único responsável for desativado depois, a configuração volta a ser incompleta e a criação é recusada", async () => {
    await definir([ativoA]);
    await comConexao((c) => c.query(`UPDATE "Usuario" SET ativo = false WHERE id = $1`, [ativoA]));
    expect((await obterConfiguracaoDoAgente()).completa).toBe(false);
    await expect(emitir()).rejects.toBeInstanceOf(ErroNegocio);
    await comConexao((c) => c.query(`UPDATE "Usuario" SET ativo = true WHERE id = $1`, [ativoA]));
    expect((await obterConfiguracaoDoAgente()).completa).toBe(true);
  });
});
