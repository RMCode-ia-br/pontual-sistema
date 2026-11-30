import "server-only";

import type { Prisma, PrismaClient } from "@/generated/prisma/client";

type Db = PrismaClient | Prisma.TransactionClient;

export type NovaNotificacao = {
  /** Cada destinatário recebe a SUA notificação (nominal): "lida" é por pessoa, nunca compartilhada. */
  usuarioIds: readonly string[];
  tipo: string;
  titulo: string;
  texto?: string | null;
  /** Caminho interno (ex.: "/projetos/<id>"). */
  link?: string | null;
  /** Prefixo da chave de idempotência: a chave final é `<prefixo>:<usuarioId>` (repetir não duplica). */
  chavePrefixo: string;
};

/**
 * Cria uma notificação para cada usuário (primeiro criador de notificações do sistema). Idempotente: a `chaveUnica`
 * (`<chavePrefixo>:<usuarioId>`) impede duplicar mesmo que o mesmo evento seja processado de novo.
 */
export async function criarNotificacoes(db: Db, n: NovaNotificacao): Promise<number> {
  const usuarios = [...new Set(n.usuarioIds)];
  if (usuarios.length === 0) return 0;
  const criadas = await db.notificacao.createMany({
    data: usuarios.map((usuarioId) => ({
      usuarioId,
      tipo: n.tipo,
      titulo: n.titulo.slice(0, 200),
      texto: n.texto ? n.texto.slice(0, 500) : null,
      link: n.link ?? null,
      chaveUnica: `${n.chavePrefixo}:${usuarioId}`,
    })),
    skipDuplicates: true,
  });
  return criadas.count;
}
