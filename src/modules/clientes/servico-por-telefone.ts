import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import type { OrigemContato } from "@/generated/prisma/enums";
import { registrarAuditoria } from "@/lib/auditoria";
import type { Ator } from "@/lib/ator";
import { nomesEquivalentes } from "@/lib/dominio/nome-cliente";
import type { TelefoneDoAgente } from "@/lib/dominio/telefone-agente";

type Tx = Prisma.TransactionClient;

export type AuditoriaDaCriacao = {
  usuario: { id: string; nome: string } | null;
  ator?: Ator;
  ip: string | null;
  /** Campos extras no `depois` da auditoria (ex.: a origem da operação). Vazio = o registro como sempre foi. */
  extra?: Record<string, unknown>;
};

/**
 * CAMINHO ÚNICO de "achar ou criar" cliente por telefone (API do agente e proposta rápida). Mesmo telefone (em qualquer variante,
 * com ou sem o 9) E primeiro nome equivalente = o mesmo cliente; mesmo telefone com nome diferente = cliente SEPARADO (o
 * `clientesComOMesmoTelefone` avisa na ficha). Nunca mescla por nome. Trava o telefone (lock da transação) para serializar pedidos
 * simultâneos do mesmo número: quem chama precisa estar dentro de uma transação.
 */
export async function acharOuCriarClientePorTelefone(
  tx: Tx,
  entrada: {
    telefone: TelefoneDoAgente;
    nome: string;
    criacao: { origem: OrigemContato | null; origemDetalhe: string | null; chaveApiId: string | null; criadoPorId: string | null };
    auditoria: AuditoriaDaCriacao;
    /** Só considera clientes ATIVOS como "o mesmo cliente" (proposta rápida). Padrão false: o lead do agente reaproveita também o inativo, como sempre. */
    somenteAtivos?: boolean;
  },
): Promise<{ clienteId: string; criado: boolean; telefoneDeOutroNome: boolean }> {
  const { telefone, nome, criacao, auditoria, somenteAtivos } = entrada;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`cliente-tel:${telefone.e164}`}))`;

  const candidatos = await tx.cliente.findMany({
    where: {
      deletadoEm: null,
      OR: [{ telefone: { in: telefone.variantes } }, { whatsapp: { in: telefone.variantes } }],
    },
    // Cliente ATIVO primeiro, depois o mais antigo; o id desempata (a escolha é sempre a mesma para o mesmo estado).
    orderBy: [{ ativo: "desc" }, { criadoEm: "asc" }, { id: "asc" }],
    select: { id: true, nome: true, ativo: true },
  });
  // Com `somenteAtivos` o cadastro arquivado não vira "o mesmo cliente", mas continua contando para o aviso de telefone compartilhado.
  const existente = candidatos.find((c) => (!somenteAtivos || c.ativo) && nomesEquivalentes(c.nome, nome));
  if (existente) return { clienteId: existente.id, criado: false, telefoneDeOutroNome: false };

  const novo = await tx.cliente.create({
    data: {
      tipoPessoa: "PF",
      nome,
      telefone: telefone.e164,
      whatsapp: telefone.e164,
      origem: criacao.origem,
      origemDetalhe: criacao.origemDetalhe,
      chaveApiId: criacao.chaveApiId,
      ...(criacao.criadoPorId ? { criadoPorId: criacao.criadoPorId, atualizadoPorId: criacao.criadoPorId } : {}),
    },
    select: { id: true, nome: true, telefone: true, whatsapp: true, origem: true },
  });
  await registrarAuditoria(tx, {
    usuario: auditoria.usuario,
    ...(auditoria.ator ? { ator: auditoria.ator } : {}),
    entidade: "Cliente",
    entidadeId: novo.id,
    acao: "CRIAR",
    depois: auditoria.extra ? { ...novo, ...auditoria.extra } : novo,
    ip: auditoria.ip,
  });
  return { clienteId: novo.id, criado: true, telefoneDeOutroNome: candidatos.some((c) => !nomesEquivalentes(c.nome, nome)) };
}

/**
 * Endereço de OBRA do cliente: reaproveita o mesmo (mesma cidade e mesmo logradouro, sem diferenciar maiúsculas, só do tipo OBRA)
 * ou cria um novo. Cidade ou logradouro vazios são comparados como vazios (nunca se inventa UF nem cidade).
 */
export async function acharOuCriarEnderecoDeObra(
  tx: Tx,
  entrada: {
    clienteId: string;
    cidade: string | null;
    logradouro: string | null;
    condominio?: { aprovouFachada: boolean; horariosPermitidos: string | null } | null;
    criadoPorId: string | null;
    auditoria: AuditoriaDaCriacao;
  },
): Promise<string> {
  const { clienteId, cidade, logradouro, condominio, criadoPorId, auditoria } = entrada;
  const existente = await tx.enderecoCliente.findFirst({
    where: {
      clienteId,
      deletadoEm: null,
      // Só endereço de OBRA (um endereço de cobrança só com a cidade não vira o local do pedido).
      tipo: "OBRA",
      cidade: cidade ? { equals: cidade, mode: "insensitive" } : null,
      logradouro: logradouro ? { equals: logradouro, mode: "insensitive" } : null,
    },
    orderBy: [{ criadoEm: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  if (existente) return existente.id;

  const novo = await tx.enderecoCliente.create({
    data: {
      clienteId,
      tipo: "OBRA",
      logradouro: logradouro || null,
      cidade: cidade || null,
      condominio: Boolean(condominio),
      fachadaAprovada: condominio?.aprovouFachada === true,
      horariosPermitidos: condominio?.horariosPermitidos || null,
      criadoPorId,
      atualizadoPorId: criadoPorId,
    },
    select: { id: true, tipo: true, logradouro: true, cidade: true, condominio: true },
  });
  await registrarAuditoria(tx, {
    usuario: auditoria.usuario,
    ...(auditoria.ator ? { ator: auditoria.ator } : {}),
    entidade: "EnderecoCliente",
    entidadeId: novo.id,
    acao: "CRIAR",
    depois: auditoria.extra ? { ...novo, ...auditoria.extra } : novo,
    ip: auditoria.ip,
  });
  return novo.id;
}
