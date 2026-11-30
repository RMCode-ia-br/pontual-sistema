import type { Prisma } from "@/generated/prisma/client";
import { usuarioIdDoAtor, type Ator } from "@/lib/ator";
import { gerarChaveApi } from "@/lib/api-v1/chave";
import { registrarAuditoria } from "@/lib/auditoria";
import { ErroNegocio } from "@/lib/acoes";
import { LIMITE_PADRAO_POR_MINUTO, MAXIMO_DE_CHAVES_ATIVAS, expiraEmDeValidade } from "@/lib/dominio/chave-api";

import type { NovaChaveApi } from "./schemas";

type Tx = Prisma.TransactionClient;

/**
 * Cria uma chave de API. A chave em claro volta UMA vez no retorno e nunca é guardada nem auditada: no banco fica só o hash.
 * Sob lock da tabela de chaves (advisory) para o limite de chaves ativas valer mesmo com dois cliques ao mesmo tempo.
 */
export async function emitirChaveApi(tx: Tx, ator: Ator, dados: NovaChaveApi, ip: string | null, agora = new Date()): Promise<{ id: string; chave: string; prefixo: string }> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('chave-api:emitir'))`;
  const ativas = await tx.chaveApi.count({
    where: { deletadoEm: null, revogadaEm: null, OR: [{ expiraEm: null }, { expiraEm: { gt: agora } }] },
  });
  if (ativas >= MAXIMO_DE_CHAVES_ATIVAS) {
    throw new ErroNegocio(`Já existem ${MAXIMO_DE_CHAVES_ATIVAS} chaves ativas. Desligue uma que não usa mais para criar outra.`);
  }

  const gerada = gerarChaveApi();
  const criada = await tx.chaveApi.create({
    data: {
      nome: dados.nome,
      prefixo: gerada.prefixo,
      hash: gerada.hash,
      escopo: "AGENTE_ATENDIMENTO",
      limitePorMinuto: dados.limitePorMinuto ?? LIMITE_PADRAO_POR_MINUTO,
      expiraEm: expiraEmDeValidade(dados.validadeDias, agora),
      criadoPorId: usuarioIdDoAtor(ator),
      atualizadoPorId: usuarioIdDoAtor(ator),
    },
    select: { id: true, nome: true, prefixo: true, escopo: true, limitePorMinuto: true, expiraEm: true },
  });
  // Nunca o hash nem a chave: só o que identifica a chave.
  await registrarAuditoria(tx, {
    usuario: null,
    ator,
    entidade: "ChaveApi",
    entidadeId: criada.id,
    acao: "EMITIR",
    depois: { nome: criada.nome, prefixo: criada.prefixo, escopo: criada.escopo, limitePorMinuto: criada.limitePorMinuto, expiraEm: criada.expiraEm },
    ip,
  });
  return { id: criada.id, chave: gerada.chave, prefixo: criada.prefixo };
}

/** Desliga uma chave na hora. Nunca apaga a linha (o histórico e as requisições guardadas continuam ligados a ela). */
export async function revogarChaveApi(tx: Tx, ator: Ator, id: string, ip: string | null, agora = new Date()): Promise<void> {
  const chave = await tx.chaveApi.findFirst({ where: { id, deletadoEm: null }, select: { id: true, nome: true, prefixo: true } });
  if (!chave) throw new ErroNegocio("Chave não encontrada.");
  // Atômico e idempotente: só revoga quem ainda não está revogada.
  const { count } = await tx.chaveApi.updateMany({
    where: { id, revogadaEm: null },
    data: { revogadaEm: agora, revogadaPorId: usuarioIdDoAtor(ator), atualizadoPorId: usuarioIdDoAtor(ator) },
  });
  if (count === 0) throw new ErroNegocio("Esta chave já estava desligada.");
  await registrarAuditoria(tx, {
    usuario: null,
    ator,
    entidade: "ChaveApi",
    entidadeId: chave.id,
    acao: "REVOGAR",
    antes: { nome: chave.nome, prefixo: chave.prefixo },
    ip,
  });
}
