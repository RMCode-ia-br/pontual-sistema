import type { Prisma } from "@/generated/prisma/client";
import { usuarioIdDoAtor, type Ator } from "@/lib/ator";
import { gerarChaveApi } from "@/lib/api-v1/chave";
import { registrarAuditoria } from "@/lib/auditoria";
import { ErroNegocio } from "@/lib/acoes";
import { minutosDoHorario } from "@/lib/dominio/agenda";
import { LIMITE_PADRAO_POR_MINUTO, MAXIMO_DE_CHAVES_ATIVAS, expiraEmDeValidade } from "@/lib/dominio/chave-api";
import { telefoneBrasileiroParaAgente } from "@/lib/dominio/telefone-agente";

import type { AgendaDoAgente, NovaChaveApi } from "./schemas";

type Tx = Prisma.TransactionClient;

/** Ids dos usuários ATIVOS que a lista de responsáveis do agente cita (a lista guardada pode ter usuário já desativado). */
export async function responsaveisAtivosDoAgente(tx: Tx): Promise<string[]> {
  const config = await tx.configuracaoEmpresa.findUnique({ where: { id: "singleton" }, select: { agenteResponsaveisIds: true } });
  const ids = config?.agenteResponsaveisIds ?? [];
  if (ids.length === 0) return [];
  const ativos = await tx.usuario.findMany({ where: { id: { in: ids }, ativo: true, deletadoEm: null }, select: { id: true } });
  const ativosSet = new Set(ativos.map((u) => u.id));
  return ids.filter((id) => ativosSet.has(id));
}

/** Escolhe quem recebe os pedidos do agente (o primeiro é o responsável do projeto). Só usuários ativos; ao menos um. */
export async function definirResponsaveisDoAgente(tx: Tx, ator: Ator, usuarioIds: string[], ip: string | null): Promise<void> {
  const ids = [...new Set(usuarioIds)];
  if (ids.length === 0) throw new ErroNegocio("Escolha ao menos um responsável.");
  const ativos = await tx.usuario.findMany({ where: { id: { in: ids }, ativo: true, deletadoEm: null }, select: { id: true } });
  if (ativos.length !== ids.length) throw new ErroNegocio("Escolha só usuários ativos.");
  const antes = await tx.configuracaoEmpresa.findUnique({ where: { id: "singleton" }, select: { agenteResponsaveisIds: true } });
  await tx.configuracaoEmpresa.update({ where: { id: "singleton" }, data: { agenteResponsaveisIds: ids, atualizadoPorId: usuarioIdDoAtor(ator) } });
  await registrarAuditoria(tx, {
    usuario: null,
    ator,
    entidade: "ConfiguracaoEmpresa",
    entidadeId: "singleton",
    acao: "ATUALIZAR",
    antes: { agenteResponsaveisIds: antes?.agenteResponsaveisIds ?? [] },
    depois: { agenteResponsaveisIds: ids },
    ip,
  });
}

/**
 * Cria uma chave de API. A chave em claro volta UMA vez no retorno e nunca é guardada nem auditada: no banco fica só o hash.
 * Exige que a lista de responsáveis do agente esteja configurada (ao menos um usuário ativo): sem ela, os pedidos do agente não
 * teriam para quem ir. A conferência é do servidor (a tela só desabilita o botão).
 * Sob lock da tabela de chaves (advisory) para o limite de chaves ativas valer mesmo com dois cliques ao mesmo tempo.
 */
export async function emitirChaveApi(tx: Tx, ator: Ator, dados: NovaChaveApi, ip: string | null, agora = new Date()): Promise<{ id: string; chave: string; prefixo: string }> {
  if ((await responsaveisAtivosDoAgente(tx)).length === 0) {
    throw new ErroNegocio("Escolha quem recebe os pedidos do agente antes de criar uma chave.");
  }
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

/**
 * Guarda o celular de um usuário ativo (quem responde "OK <código>" no WhatsApp). Vazio apaga. Só dígitos, com 55 (o servidor normaliza). O
 * número da empresa/agente é RECUSADO aqui: a confirmação tem de vir do celular de uma PESSOA, nunca do número do próprio agente. A auditoria
 * guarda só se havia telefone (nunca o número).
 */
export async function definirTelefoneDoResponsavel(tx: Tx, ator: Ator, usuarioId: string, telefoneDigitado: string, ip: string | null): Promise<void> {
  const usuario = await tx.usuario.findFirst({ where: { id: usuarioId, ativo: true, deletadoEm: null }, select: { id: true, telefone: true } });
  if (!usuario) throw new ErroNegocio("Escolha um usuário ativo.");
  let telefone: string | null = null;
  if (telefoneDigitado.trim() !== "") {
    const t = telefoneBrasileiroParaAgente(telefoneDigitado);
    if (!t) throw new ErroNegocio("Informe um celular brasileiro com DDD (exemplo: 22 99999-0000).", { telefone: "Celular inválido." });
    const empresa = await tx.configuracaoEmpresa.findUnique({ where: { id: "singleton" }, select: { telefone: true, whatsapp: true } });
    const daEmpresa = [empresa?.telefone, empresa?.whatsapp].flatMap((n) => (n ? (telefoneBrasileiroParaAgente(n)?.variantes ?? []) : []));
    if (t.variantes.some((v) => daEmpresa.includes(v))) {
      throw new ErroNegocio("Este é o número da empresa (o do agente). Informe o celular da PESSOA que confirma as visitas.", { telefone: "Número da empresa não vale." });
    }
    telefone = t.e164.replace(/\D/g, "");
  }
  await tx.usuario.update({ where: { id: usuarioId }, data: { telefone, atualizadoPorId: usuarioIdDoAtor(ator) } });
  await registrarAuditoria(tx, {
    usuario: null,
    ator,
    entidade: "Usuario",
    entidadeId: usuarioId,
    acao: "ATUALIZAR",
    antes: { telefoneDeConfirmacao: usuario.telefone !== null },
    depois: { telefoneDeConfirmacao: telefone !== null },
    ip,
  });
}

/** Almoço, passo, antecedência, folga e limite de fotos do agente. O almoço precisa caber dentro do expediente. */
export async function salvarAgendaDoAgente(tx: Tx, ator: Ator, dados: AgendaDoAgente, ip: string | null): Promise<void> {
  const antes = await tx.configuracaoEmpresa.findUnique({
    where: { id: "singleton" },
    select: { horarioSemanaInicio: true, horarioSemanaFim: true, almocoInicio: true, almocoFim: true, visitaPassoMin: true, visitaAntecedenciaMin: true, visitaFolgaMinimaMin: true, limiteFotosPedido: true },
  });
  if (dados.almocoInicio !== null && dados.almocoFim !== null) {
    const ini = minutosDoHorario(antes?.horarioSemanaInicio);
    const fim = minutosDoHorario(antes?.horarioSemanaFim);
    const a = minutosDoHorario(dados.almocoInicio)!;
    const b = minutosDoHorario(dados.almocoFim)!;
    if (ini === null || fim === null || a <= ini || b >= fim) {
      throw new ErroNegocio(`O almoço precisa ficar dentro do expediente (${antes?.horarioSemanaInicio ?? "?"} às ${antes?.horarioSemanaFim ?? "?"}).`, { almocoInicio: "Fora do expediente." });
    }
  }
  const depois = {
    almocoInicio: dados.almocoInicio,
    almocoFim: dados.almocoFim,
    visitaPassoMin: dados.passoMin,
    visitaAntecedenciaMin: dados.antecedenciaMin,
    visitaFolgaMinimaMin: dados.folgaMinimaMin,
    limiteFotosPedido: dados.limiteFotosPedido,
  };
  await tx.configuracaoEmpresa.update({ where: { id: "singleton" }, data: { ...depois, atualizadoPorId: usuarioIdDoAtor(ator) } });
  await registrarAuditoria(tx, {
    usuario: null,
    ator,
    entidade: "ConfiguracaoEmpresa",
    entidadeId: "singleton",
    acao: "ATUALIZAR",
    antes: {
      almocoInicio: antes?.almocoInicio ?? null,
      almocoFim: antes?.almocoFim ?? null,
      visitaPassoMin: antes?.visitaPassoMin,
      visitaAntecedenciaMin: antes?.visitaAntecedenciaMin ?? null,
      visitaFolgaMinimaMin: antes?.visitaFolgaMinimaMin,
      limiteFotosPedido: antes?.limiteFotosPedido,
    },
    depois,
    ip,
  });
}
