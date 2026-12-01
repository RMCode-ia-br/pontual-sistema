import "server-only";

import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { registrarAuditoria } from "@/lib/auditoria";
import { pendenteVencida } from "@/lib/dominio/reserva-visita";
import { formatarDataHora } from "@/lib/formatadores";
import { registrarInteracao } from "@/modules/interacoes/registrar";
import { responsaveisDoAgente } from "@/modules/leads/servico";
import { criarNotificacoes } from "@/modules/notificacoes/criar";

import { agoraDoBanco, estadoDaVisita, SELECIONAR_VISITA, travarVisita } from "./visita-agente";

type Db = PrismaClient;
type Tx = Prisma.TransactionClient;

/** Quantas reservas vencidas uma rodada arruma (o resto fica para a rodada seguinte; o volume do agente é de dezenas por dia). */
const LIMITE_POR_RODADA = 200;

/**
 * Arruma o estado GRAVADO das reservas pendentes cujo prazo venceu (Fase 8-A4, decisões 208 e 212). A verdade da expiração é calculada na
 * leitura (`expiraEm <= agora`: a pendente vencida nunca bloqueia horário nem aparece como pendente, com ou sem este job); isto só grava
 * `CANCELADO` + `EXPIRADA`, registra na linha do tempo e avisa quem recebe os pedidos do agente. IDEMPOTENTE (rodar de novo não muda nada),
 * ISOLADO por visita (uma falha não trava as demais) e SERIALIZADO com a confirmação pelo bloqueio da visita: se o Marcelo confirma no
 * mesmo instante, UM dos dois vence e nunca sobra estado inválido. `statusAtualizadoEm` recebe o `expiraEm` (o instante em que venceu, não
 * o da rodada), para a lista `atualizadasDesde` ser a mesma com ou sem o job.
 */
export async function expirarVisitasVencidas(db: Db): Promise<{ expiradas: number; falhas: number }> {
  const candidatas = await db.eventoAgenda.findMany({
    where: { origem: "AGENTE_WHATSAPP", confirmacao: "PENDENTE", status: { in: ["AGENDADO", "CONFIRMADO", "REMARCADO"] }, deletadoEm: null, expiraEm: { lte: new Date() } },
    select: { id: true },
    orderBy: { expiraEm: "asc" },
    take: LIMITE_POR_RODADA,
  });
  let expiradas = 0;
  let falhas = 0;
  for (const { id } of candidatas) {
    try {
      if (await db.$transaction((tx) => expirarUma(tx, id), { timeout: 30_000 })) expiradas++;
    } catch (erro) {
      falhas++;
      console.error(JSON.stringify({ evento: "visitas.expirar", tipo: erro instanceof Error ? erro.name : "Erro" })); // só o TIPO: nunca dado do cliente
    }
  }
  return { expiradas, falhas };
}

/** `true` se esta chamada expirou a visita; `false` se ela já tinha sido confirmada, recusada, cancelada ou expirada (ou ainda está em dia). */
async function expirarUma(tx: Tx, id: string): Promise<boolean> {
  await travarVisita(tx, id);
  const agora = await agoraDoBanco(tx);
  const v = await tx.eventoAgenda.findFirst({ where: { id, deletadoEm: null }, select: SELECIONAR_VISITA });
  if (!v || !pendenteVencida(estadoDaVisita(v), agora)) return false; // outro caminho decidiu primeiro, ou o prazo ainda não venceu
  await tx.eventoAgenda.update({ where: { id }, data: { status: "CANCELADO", confirmacao: "EXPIRADA", statusAtualizadoEm: v.expiraEm } });
  await registrarAuditoria(tx, {
    usuario: null,
    entidade: "EventoAgenda",
    entidadeId: id,
    acao: "EXPIRAR_VISITA",
    antes: { confirmacao: "PENDENTE" },
    depois: { confirmacao: "EXPIRADA", expiraEm: v.expiraEm },
    ip: null,
  });
  if (v.projeto) {
    const quando = formatarDataHora(v.inicio);
    await registrarInteracao(tx, { tipo: "SISTEMA", texto: `Visita de ${quando} expirou sem confirmação: o horário foi liberado.`, clienteId: v.projeto.clienteId, projetoId: v.projeto.id });
    const responsaveis = await responsaveisDoAgente(tx);
    await criarNotificacoes(tx, {
      usuarioIds: responsaveis.destinatarios,
      tipo: "VISITA_EXPIRADA",
      titulo: `Reserva vencida: ${v.projeto.titulo}`,
      texto: `A visita de ${quando} não foi confirmada até ${formatarDataHora(v.expiraEm!)}. O horário foi liberado.`,
      link: `/agenda/${id}`,
      chavePrefixo: `agente:visita:${id}:expirada:${v.codigoConfirmacao ?? "sem-codigo"}`,
    });
  }
  return true;
}
