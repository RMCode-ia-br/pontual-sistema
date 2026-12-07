import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { criarClientePrisma } from "@/lib/db/criar-cliente";
import { reservarNumeroDeProposta } from "@/modules/propostas/servico";

import { comConexao } from "./banco-teste";

// Decisão 222: o contador pode voltar para um número menor, desde que livre. Os casos 1 e 2 rodam numa transação
// DESFEITA (nada é gravado). O caso 3 grava o contador de verdade, partindo do valor real, e o afterAll devolve
// exatamente o valor lido (a regra pula números ocupados, então restaurar é seguro).
const prisma = criarClientePrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL);

let contadorOriginal: { proximo: number | null; ano: number | null };
let reinicia: boolean;

class Desfazer extends Error {}

/** Roda `corpo` numa transação e a desfaz no fim (ROLLBACK), devolvendo o que o corpo retornou. */
async function semGravar<T>(corpo: (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) => Promise<T>): Promise<T> {
  let resultado: T | undefined;
  await prisma
    .$transaction(async (tx) => {
      resultado = await corpo(tx);
      throw new Desfazer();
    })
    .catch((e) => {
      if (!(e instanceof Desfazer)) throw e;
    });
  return resultado as T;
}

beforeAll(async () => {
  const cfg = await prisma.configuracaoEmpresa.findUniqueOrThrow({
    where: { id: "singleton" },
    select: { proximoNumeroProposta: true, anoNumeracaoProposta: true, reiniciaNumeracaoPorAno: true },
  });
  contadorOriginal = { proximo: cfg.proximoNumeroProposta, ano: cfg.anoNumeracaoProposta };
  reinicia = cfg.reiniciaNumeracaoPorAno;
});

afterAll(async () => {
  await comConexao((c) => c.query(`UPDATE "ConfiguracaoEmpresa" SET "proximoNumeroProposta" = $1, "anoNumeracaoProposta" = $2 WHERE id = 'singleton'`, [contadorOriginal.proximo, contadorOriginal.ano]));
  await prisma.$disconnect();
});

async function usadosNoEscopo(tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], ano: number): Promise<Set<number>> {
  const linhas = reinicia
    ? await tx.$queryRaw<{ n: number }[]>`SELECT DISTINCT "numeroSequencial" AS n FROM "Proposta" WHERE "ano" = ${ano}`
    : await tx.$queryRaw<{ n: number }[]>`SELECT DISTINCT "numeroSequencial" AS n FROM "Proposta"`;
  return new Set(linhas.map((l) => l.n));
}

describe("numeração das propostas: próximo número livre (banco real)", () => {
  it("contador abaixo dos emitidos e livre devolve exatamente o número pedido", async () => {
    const r = await semGravar(async (tx) => {
      const ano = new Date().getFullYear();
      const usados = await usadosNoEscopo(tx, ano);
      let pedido = 1;
      while (usados.has(pedido)) pedido += 1;
      await tx.$executeRaw`UPDATE "ConfiguracaoEmpresa" SET "proximoNumeroProposta" = ${pedido}, "anoNumeracaoProposta" = ${ano} WHERE "id" = 'singleton'`;
      const reserva = await reservarNumeroDeProposta(tx);
      const [cfg] = await tx.$queryRaw<{ p: number }[]>`SELECT "proximoNumeroProposta" AS p FROM "ConfiguracaoEmpresa" WHERE "id" = 'singleton'`;
      return { pedido, reserva, proximoGravado: cfg.p };
    });
    expect(r.reserva.sequencial).toBe(r.pedido);
    expect(r.proximoGravado).toBe(r.pedido + 1);
  });

  it("contador num número ocupado pula para o próximo livre", async () => {
    const r = await semGravar(async (tx) => {
      const ano = new Date().getFullYear();
      const usados = await usadosNoEscopo(tx, ano);
      const ocupado = [...usados].sort((a, b) => a - b)[0];
      if (ocupado === undefined) return null; // banco sem propostas: nada a provar aqui
      await tx.$executeRaw`UPDATE "ConfiguracaoEmpresa" SET "proximoNumeroProposta" = ${ocupado}, "anoNumeracaoProposta" = ${ano} WHERE "id" = 'singleton'`;
      let esperado = ocupado;
      while (usados.has(esperado)) esperado += 1;
      const reserva = await reservarNumeroDeProposta(tx);
      const [cfg] = await tx.$queryRaw<{ p: number }[]>`SELECT "proximoNumeroProposta" AS p FROM "ConfiguracaoEmpresa" WHERE "id" = 'singleton'`;
      return { ocupado, esperado, reserva, proximoGravado: cfg.p };
    });
    if (r === null) return;
    expect(r.reserva.sequencial).not.toBe(r.ocupado);
    expect(r.reserva.sequencial).toBe(r.esperado);
    expect(r.proximoGravado).toBe(r.esperado + 1);
  });

  it("reservas simultâneas (gravadas, a partir do contador real) nunca repetem número nem pegam um emitido", async () => {
    const N = 6;
    const reservas = await Promise.all(Array.from({ length: N }, () => prisma.$transaction((tx) => reservarNumeroDeProposta(tx))));
    const sequenciais = reservas.map((r) => r.sequencial);
    expect(new Set(sequenciais).size).toBe(N);
    const emitidos = await prisma.proposta.count({ where: { numeroSequencial: { in: sequenciais }, ano: reservas[0].ano } });
    expect(emitidos).toBe(0);
  }, 60_000);
});
