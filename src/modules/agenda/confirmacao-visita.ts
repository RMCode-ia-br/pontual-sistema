import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { ErroNegocio } from "@/lib/acoes";
import { ErroApi } from "@/lib/api-v1/erros";
import { atorDeUsuario, chaveApiIdDoAtor, type Ator } from "@/lib/ator";
import { registrarAuditoria } from "@/lib/auditoria";
import { faseAposAgendarVisita, type StatusProjeto } from "@/lib/dominio/funil";
import { responsavelDoRemetente } from "@/lib/dominio/remetente-visita";
import { normalizarCodigo, statusVisitaParaAgente, visitaEmAberto } from "@/lib/dominio/reserva-visita";
import { telefoneBrasileiroParaAgente } from "@/lib/dominio/telefone-agente";
import { formatarDataHora } from "@/lib/formatadores";
import { registrarInteracao } from "@/modules/interacoes/registrar";
import { responsaveisDoAgente } from "@/modules/leads/servico";
import { criarNotificacoes } from "@/modules/notificacoes/criar";
import { mudarFaseDoProjeto } from "@/modules/projetos/servico";

import { agoraDoBanco, estadoDaVisita, SELECIONAR_VISITA, travarVisita, visitaParaAgente, type VisitaDoContrato, type VisitaLida } from "./visita-agente";

type Tx = Prisma.TransactionClient;

/**
 * Confirmar e recusar a visita que o agente reservou (Fase 8-A4, decisões 208, 213 e 214). UM serviço para os dois caminhos:
 * o agente (o Marcelo respondeu "OK <código>" no WhatsApp) e a tela da Agenda do Pontual. Roda DENTRO da transação de quem chama.
 * Erros de regra LANÇAM `ErroApi` (a transação desfaz); a tela os mostra como mensagem.
 */

/** Motivo de perda criado pela M4b. Linha do catálogo (o dono pode editar a lista); o serviço a garante na hora. */
export const MOTIVO_DE_PERDA_NAO_ATENDEMOS = "Não atendemos";
export type MotivoDaRecusa = "HORARIO_INDISPONIVEL" | "NAO_ATENDEMOS";

export type Decisor =
  | { via: "AGENTE_WHATSAPP"; ator: Ator; remetenteTelefone: string; codigo: string }
  | { via: "TELA"; usuario: { id: string; nome: string } };

type Contexto = {
  ip: string | null;
  /** Só para testes: em produção vale a hora do banco, lida dentro do bloqueio da visita. */
  agora?: Date;
  /**
   * Quem decide pode alterar o PROJETO (Comercial, `can(..., "editar", "projeto")`)? Padrão: sim (o agente e o responsável identificado pelo celular). Pela tela,
   * quem só tem a Agenda confirma e recusa a visita, mas NÃO move o funil nem encerra o pedido (revisão sênior da 8-A4, achados A4/B6).
   */
  podeAlterarProjeto?: boolean;
};

/** `mudarFaseDoProjeto` lança `ErroNegocio` se o projeto mudou de fase ao mesmo tempo; pela API isso seria 500. Vira 503: o agente repete e a nova tentativa relê o estado. */
async function moverFaseSegura<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (erro) {
    if (erro instanceof ErroNegocio) throw new ErroApi("INDISPONIVEL", "O projeto mudou de fase ao mesmo tempo. Tente de novo.");
    throw erro;
  }
}

export type ResultadoDaDecisao = { visita: VisitaDoContrato; /** `NAO_ATENDEMOS` que de fato encerrou o pedido (projeto perdido). */ pedidoEncerrado: boolean };
type Quem = { usuario: { id: string; nome: string }; telefone: string | null };

/**
 * Quem respondeu pelo WhatsApp tem de ser o celular de um responsável configurado. O número do próprio agente ou da empresa e
 * qualquer número que não seja de responsável são RECUSADOS (o número real do Marcelo só vive na tela de Integrações).
 */
async function autorizarRemetente(tx: Tx, remetenteTelefone: string): Promise<Quem> {
  const recusa = () => new ErroApi("REMETENTE_NAO_AUTORIZADO", "Este telefone não é o de um responsável pelos pedidos do agente.");
  const remetente = telefoneBrasileiroParaAgente(remetenteTelefone);
  if (!remetente) throw recusa();
  const config = await tx.configuracaoEmpresa.findUnique({ where: { id: "singleton" }, select: { agenteResponsaveisIds: true, telefone: true, whatsapp: true } });
  const responsaveis = await tx.usuario.findMany({
    where: { id: { in: config?.agenteResponsaveisIds ?? [] }, ativo: true, deletadoEm: null, telefone: { not: null } },
    select: { id: true, nome: true, telefone: true },
  });
  const donoId = responsavelDoRemetente(remetenteTelefone, responsaveis, [config?.telefone, config?.whatsapp]);
  const dono = responsaveis.find((u) => u.id === donoId);
  if (!dono) throw recusa();
  return { usuario: { id: dono.id, nome: dono.nome }, telefone: remetente.e164.replace(/\D/g, "") };
}

/** Cria o motivo "Não atendemos" se não existir e o reativa se alguém o inativou ou excluiu (o sistema precisa dele para encerrar o pedido). */
export async function garantirMotivoNaoAtendemos(tx: Tx): Promise<string> {
  const maior = await tx.motivoPerda.aggregate({ _max: { ordem: true } });
  const motivo = await tx.motivoPerda.upsert({
    where: { nome: MOTIVO_DE_PERDA_NAO_ATENDEMOS },
    update: { ativo: true, deletadoEm: null },
    create: { nome: MOTIVO_DE_PERDA_NAO_ATENDEMOS, ativo: true, ordem: (maior._max.ordem ?? 0) + 1 },
    select: { id: true },
  });
  return motivo.id;
}

/**
 * `NAO_ATENDEMOS` só encerra o pedido sozinho se o projeto está no início do funil (novo lead ou visita agendada), SEM proposta e
 * SEM outra visita aberta (de qualquer origem). Com proposta, obra ou outra visita, só a visita é recusada e o fato fica na linha
 * do tempo.
 */
async function podeEncerrarOPedido(tx: Tx, v: VisitaLida, agora: Date): Promise<boolean> {
  const projeto = v.projeto;
  if (!projeto || (projeto.status !== "NOVO_LEAD" && projeto.status !== "VISITA_AGENDADA")) return false;
  const propostas = await tx.proposta.count({ where: { projetoId: projeto.id, deletadoEm: null } });
  if (propostas > 0) return false;
  const outras = await tx.eventoAgenda.findMany({
    where: { projetoId: projeto.id, id: { not: v.id }, deletadoEm: null, tipo: "VISITA_TECNICA", status: { in: ["AGENDADO", "CONFIRMADO", "REMARCADO"] } },
    select: { status: true, confirmacao: true, expiraEm: true },
  });
  return !outras.some((o) => visitaEmAberto(o, agora));
}

type Acao = { tipo: "CONFIRMAR" } | { tipo: "RECUSAR"; motivo: MotivoDaRecusa };

async function decidir(tx: Tx, visitaId: string, decisor: Decisor, acao: Acao, ctx: Contexto): Promise<ResultadoDaDecisao> {
  await travarVisita(tx, visitaId);
  const agora = ctx.agora ?? (await agoraDoBanco(tx));
  const v = await tx.eventoAgenda.findFirst({ where: { id: visitaId, deletadoEm: null, tipo: "VISITA_TECNICA" }, select: SELECIONAR_VISITA });
  if (!v) throw new ErroApi("NAO_ENCONTRADO", "Visita não encontrada.");
  if (v.origem !== "AGENTE_WHATSAPP") throw new ErroApi("VISITA_DE_OUTRA_ORIGEM", "Esta visita não foi criada pelo agente: não passa por confirmação.");

  // Ordem do contrato: visita do agente → remetente → código → estado → prazo.
  let quem: Quem;
  if (decisor.via === "AGENTE_WHATSAPP") {
    quem = await autorizarRemetente(tx, decisor.remetenteTelefone);
    if (!v.codigoConfirmacao || normalizarCodigo(decisor.codigo) !== v.codigoConfirmacao) throw new ErroApi("CODIGO_INVALIDO", "O código não é o desta visita.");
  } else {
    quem = { usuario: decisor.usuario, telefone: null };
  }
  const ator = decisor.via === "AGENTE_WHATSAPP" ? decisor.ator : atorDeUsuario(decisor.usuario);

  const status = statusVisitaParaAgente(estadoDaVisita(v), agora);
  if (acao.tipo === "CONFIRMAR" && status === "CONFIRMADA") return { visita: visitaParaAgente(v, agora), pedidoEncerrado: false }; // já confirmada, por qualquer via: a mesma visita
  if (acao.tipo === "RECUSAR" && status === "RECUSADA") {
    if (v.motivoRecusa === acao.motivo) return { visita: visitaParaAgente(v, agora), pedidoEncerrado: false }; // a mesma recusa
    throw new ErroApi("VISITA_NAO_PENDENTE", "Esta visita já foi recusada por outro motivo.");
  }
  if (status === "EXPIRADA") throw new ErroApi("VISITA_EXPIRADA", "O prazo de confirmação desta visita venceu: o horário já foi liberado.");
  if (status !== "PENDENTE_CONFIRMACAO") throw new ErroApi("VISITA_NAO_PENDENTE", "Esta visita não está mais pendente de confirmação.");

  const quando = formatarDataHora(v.inicio);
  const como = decisor.via === "TELA" ? "pela tela" : "pelo WhatsApp";
  const chaveApiId = chaveApiIdDoAtor(ator);
  const usuarioDaTela = decisor.via === "TELA" ? decisor.usuario.id : null;
  const base = { confirmadaVia: decisor.via, decididaPorId: quem.usuario.id, decididaTelefone: quem.telefone, statusAtualizadoEm: agora, atualizadoPorId: quem.usuario.id } as const;

  if (acao.tipo === "CONFIRMAR") {
    const depois = await tx.eventoAgenda.update({ where: { id: v.id }, data: { ...base, confirmacao: "CONFIRMADA", confirmadaEm: agora }, select: SELECIONAR_VISITA });
    await registrarAuditoria(tx, { usuario: null, ator, entidade: "EventoAgenda", entidadeId: v.id, acao: "CONFIRMAR_VISITA", antes: { confirmacao: "PENDENTE" }, depois: { confirmacao: "CONFIRMADA", via: decisor.via, decididaPorId: quem.usuario.id }, ip: ctx.ip });
    if (v.projeto) {
      await registrarInteracao(tx, { tipo: "SISTEMA", texto: `Visita de ${quando} confirmada por ${quem.usuario.nome} (${como}).`, clienteId: v.projeto.clienteId, projetoId: v.projeto.id, usuarioId: usuarioDaTela, chaveApiId });
      // A visita só vira "Visita agendada" no funil quando o Marcelo confirma (a pendente é só uma reserva).
      const proxima = faseAposAgendarVisita(v.projeto.status as StatusProjeto);
      const projeto = v.projeto;
      if (proxima && (ctx.podeAlterarProjeto ?? true)) {
        await moverFaseSegura(() => mudarFaseDoProjeto(tx, { usuario: quem.usuario, projeto: { id: projeto.id, codigo: projeto.codigo, titulo: projeto.titulo, clienteId: projeto.clienteId, status: projeto.status as StatusProjeto }, para: proxima, ip: ctx.ip, agora }));
      }
    }
    return { visita: visitaParaAgente(depois, agora), pedidoEncerrado: false };
  }

  const depois = await tx.eventoAgenda.update({ where: { id: v.id }, data: { ...base, status: "CANCELADO", confirmacao: "RECUSADA", motivoRecusa: acao.motivo }, select: SELECIONAR_VISITA });
  let encerrou = false;
  let tarefasCanceladas = 0;
  const podeAlterarProjeto = ctx.podeAlterarProjeto ?? true;
  if (acao.motivo === "NAO_ATENDEMOS" && v.projeto && podeAlterarProjeto && (await podeEncerrarOPedido(tx, v, agora))) {
    const projeto = v.projeto;
    const motivoPerdaId = await garantirMotivoNaoAtendemos(tx);
    await moverFaseSegura(() =>
      mudarFaseDoProjeto(tx, {
        usuario: quem.usuario,
        projeto: { id: projeto.id, codigo: projeto.codigo, titulo: projeto.titulo, clienteId: projeto.clienteId, status: projeto.status as StatusProjeto },
        para: "PERDIDO",
        perda: { motivoPerdaId, detalhe: "Visita recusada pelo responsável: não vamos atender." },
        ip: ctx.ip,
        agora,
      }),
    );
    // As tarefas que a chave do agente abriu para este pedido (contatar com valor estimado, montar proposta, pedido especial) perdem o sentido.
    const canceladas = await tx.tarefa.updateMany({
      where: { projetoId: projeto.id, status: "ABERTA", deletadoEm: null, chaveUnica: { startsWith: `agente:${projeto.id}:` } },
      data: { status: "CANCELADA", atualizadoPorId: quem.usuario.id },
    });
    tarefasCanceladas = canceladas.count;
    encerrou = true;
  }
  await registrarAuditoria(tx, {
    usuario: null,
    ator,
    entidade: "EventoAgenda",
    entidadeId: v.id,
    acao: "RECUSAR_VISITA",
    antes: { confirmacao: "PENDENTE" },
    depois: { confirmacao: "RECUSADA", motivo: acao.motivo, via: decisor.via, decididaPorId: quem.usuario.id, pedidoEncerrado: encerrou, tarefasCanceladas },
    ip: ctx.ip,
  });
  if (v.projeto) {
    const texto =
      acao.motivo === "HORARIO_INDISPONIVEL"
        ? `Visita de ${quando} recusada: horário indisponível (${quem.usuario.nome}, ${como}).`
        : encerrou
          ? "Visita recusada: não vamos atender; pedido encerrado."
          : podeAlterarProjeto
            ? "Visita recusada: não vamos atender. O pedido não foi encerrado porque já tem proposta, obra ou outra visita aberta."
            : "Visita recusada: não vamos atender. O pedido não foi encerrado porque quem recusou não tem permissão sobre o projeto (Comercial).";
    await registrarInteracao(tx, { tipo: "SISTEMA", texto, clienteId: v.projeto.clienteId, projetoId: v.projeto.id, usuarioId: usuarioDaTela, chaveApiId });
  }
  if (acao.motivo === "NAO_ATENDEMOS" && v.projeto) {
    const responsaveis = await responsaveisDoAgente(tx);
    await criarNotificacoes(tx, {
      usuarioIds: responsaveis.destinatarios,
      tipo: "VISITA_RECUSADA",
      titulo: `Não vamos atender: ${v.projeto.titulo}`,
      texto: encerrou ? "A visita foi recusada e o pedido foi encerrado (perdido: Não atendemos)." : "A visita foi recusada; o pedido segue aberto (tem proposta, obra ou outra visita, ou quem recusou não pode encerrá-lo).",
      link: `/projetos/${v.projeto.id}`,
      chavePrefixo: `agente:visita:${v.id}:recusada`,
    });
  }
  return { visita: visitaParaAgente(depois, agora), pedidoEncerrado: encerrou };
}

/** O Marcelo confirmou: pelo agente (com código e telefone) ou pela tela. Já confirmada: devolve a mesma visita. */
export async function confirmarVisita(tx: Tx, visitaId: string, decisor: Decisor, ctx: Contexto): Promise<VisitaDoContrato> {
  return (await decidir(tx, visitaId, decisor, { tipo: "CONFIRMAR" }, ctx)).visita;
}

/** O Marcelo recusou. `NAO_ATENDEMOS` encerra o pedido quando está no início do funil, sem proposta e sem outra visita aberta. */
export async function recusarVisita(tx: Tx, visitaId: string, decisor: Decisor, motivo: MotivoDaRecusa, ctx: Contexto): Promise<VisitaDoContrato> {
  return (await decidir(tx, visitaId, decisor, { tipo: "RECUSAR", motivo }, ctx)).visita;
}

/** Como `recusarVisita`, mas diz se o pedido foi de fato encerrado (a tela usa para a mensagem). */
export function recusarVisitaComResultado(tx: Tx, visitaId: string, decisor: Decisor, motivo: MotivoDaRecusa, ctx: Contexto): Promise<ResultadoDaDecisao> {
  return decidir(tx, visitaId, decisor, { tipo: "RECUSAR", motivo }, ctx);
}
