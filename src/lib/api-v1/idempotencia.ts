import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { tentarDeNovoEmDeadlock } from "@/lib/db/deadlock";

import { ErroApi } from "./erros";

export const HORAS_PADRAO_DA_IDEMPOTENCIA = 48;

/** `Idempotency-Key`: 8 a 128 caracteres ASCII visíveis (sem espaço nem controle). */
const FORMATO_DA_CHAVE = /^[\x21-\x7E]{8,128}$/;

export function lerChaveDeIdempotencia(cabecalho: string | null): string {
  if (cabecalho === null || cabecalho.trim() === "") {
    throw new ErroApi("CHAVE_IDEMPOTENCIA_INVALIDA", "Envie o cabeçalho Idempotency-Key (de 8 a 128 caracteres).");
  }
  if (!FORMATO_DA_CHAVE.test(cabecalho)) {
    throw new ErroApi("CHAVE_IDEMPOTENCIA_INVALIDA", "Idempotency-Key precisa ter de 8 a 128 caracteres visíveis, sem espaços.");
  }
  return cabecalho;
}

export type RespostaGuardada = { status: number; corpo: unknown };

export type EntradaIdempotente = {
  prisma: PrismaClient;
  chaveApiId: string;
  operacao: string;
  chave: string;
  /** SHA-256 do corpo canônico (mais os parâmetros do caminho). */
  resumo: string;
  agora: Date;
  /** Faz o trabalho DENTRO da transação da idempotência: trabalho e resposta guardada gravam juntos ou nenhum. */
  executar: (tx: Prisma.TransactionClient) => Promise<RespostaGuardada>;
};

/**
 * Escrita idempotente. A mesma chave com o mesmo corpo devolve a MESMA resposta (sem repetir nada); a mesma chave com corpo
 * diferente recebe 422. Repetição simultânea: a transação começa com um lock da chave, então a segunda espera a primeira
 * gravar e recebe a resposta guardada. Só respostas 2xx são guardadas: erro não fica preso (a nova tentativa refaz a regra).
 */
export async function executarIdempotente(e: EntradaIdempotente): Promise<RespostaGuardada & { repetida: boolean }> {
  return tentarDeNovoEmDeadlock(() =>
    e.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`idem:${e.chaveApiId}|${e.operacao}|${e.chave}`}))`;

        const existente = await tx.requisicaoIdempotente.findUnique({
          where: { chaveApiId_operacao_chave: { chaveApiId: e.chaveApiId, operacao: e.operacao, chave: e.chave } },
        });
        if (existente && existente.expiraEm.getTime() > e.agora.getTime()) {
          if (existente.hashCorpo !== e.resumo) {
            throw new ErroApi("CHAVE_IDEMPOTENCIA_REUTILIZADA", "Esta Idempotency-Key já foi usada com um corpo diferente. Use uma chave nova para um pedido novo.");
          }
          return { status: existente.status, corpo: existente.corpo, repetida: true };
        }
        // Vencida (o cron ainda não limpou): vale como nova.
        if (existente) await tx.requisicaoIdempotente.delete({ where: { id: existente.id } });

        const resposta = await e.executar(tx);
        if (resposta.status >= 200 && resposta.status < 300) {
          const config = await tx.configuracaoEmpresa.findUnique({ where: { id: "singleton" }, select: { apiIdempotenciaHoras: true } });
          const horas = config?.apiIdempotenciaHoras ?? HORAS_PADRAO_DA_IDEMPOTENCIA;
          await tx.requisicaoIdempotente.create({
            data: {
              chaveApiId: e.chaveApiId,
              operacao: e.operacao,
              chave: e.chave,
              hashCorpo: e.resumo,
              status: resposta.status,
              corpo: resposta.corpo as Prisma.InputJsonValue,
              expiraEm: new Date(e.agora.getTime() + horas * 60 * 60 * 1000),
            },
          });
        }
        return { ...resposta, repetida: false };
      },
      { timeout: 30_000, maxWait: 10_000 },
    ),
  );
}
