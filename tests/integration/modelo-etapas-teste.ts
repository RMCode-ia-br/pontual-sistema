import type { PrismaClient } from "@/generated/prisma/client";

import { MODELO_PADRAO_DE_ETAPAS } from "../../prisma/seed-obras";

/**
 * Modelo de etapas PRÓPRIO do teste (nome com prefixo), no formato da seed (9 etapas).
 *
 * Por que existe: o modelo padrão de etapas é editável em Configurações (o dono trocou o de 9 etapas por um de 5 em 02/12/2026)
 * e só pode haver UM modelo padrão (índice único parcial). Teste que gera etapas pelo modelo "ativo" passa a depender do que o dono
 * configurou (regra 121). Aqui o teste cria o seu modelo SEM ser o padrão (a configuração real não é tocada: nenhuma linha dela muda)
 * e `comModeloDeTeste` faz a geração de etapas ler esse modelo em vez do padrão do banco, só dentro da transação do teste.
 */
export async function criarModeloDeTeste(prisma: PrismaClient, prefixo: string): Promise<string> {
  const modelo = await prisma.modeloEtapas.create({
    data: { nome: `${prefixo} Modelo de 9 etapas`, padrao: false, itens: { create: MODELO_PADRAO_DE_ETAPAS.map((i) => ({ ...i })) } },
    select: { id: true },
  });
  return modelo.id;
}

/** Remove o modelo de teste (itens primeiro). `c` é uma conexão `pg` já aberta (a mesma da `limpar` do teste). */
export async function apagarModelosDeTeste(c: { query: (sql: string, valores: unknown[]) => Promise<unknown> }, prefixo: string): Promise<void> {
  await c.query(`DELETE FROM "ModeloEtapaItem" WHERE "modeloId" IN (SELECT id FROM "ModeloEtapas" WHERE nome LIKE $1)`, [`${prefixo}%`]);
  await c.query(`DELETE FROM "ModeloEtapas" WHERE nome LIKE $1`, [`${prefixo}%`]);
}

type Delegado = { findFirst: (args: { where?: unknown } & Record<string, unknown>) => unknown };

/**
 * Devolve a transação com `modeloEtapas.findFirst` redirecionado para o modelo do teste (qualquer outra chamada passa direto).
 * Uso: `prisma.$transaction((tx) => gerarEtapasDaObra(comModeloDeTeste(tx, modeloId), {...}))`.
 */
export function comModeloDeTeste<T extends object>(tx: T, modeloId: string): T {
  return new Proxy(tx, {
    get(alvo, prop) {
      const valor = Reflect.get(alvo, prop) as unknown;
      if (prop !== "modeloEtapas") return typeof valor === "function" ? (valor as (...a: unknown[]) => unknown).bind(alvo) : valor;
      const delegado = valor as Delegado;
      return new Proxy(delegado, {
        get(d, metodo) {
          const v = Reflect.get(d, metodo) as unknown;
          if (metodo === "findFirst") return (args: Record<string, unknown>) => delegado.findFirst({ ...args, where: { id: modeloId } });
          return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(d) : v;
        },
      });
    },
  });
}
