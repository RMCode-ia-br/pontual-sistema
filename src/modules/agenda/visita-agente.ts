import "server-only";

import { formatInTimeZone } from "date-fns-tz";

import type { Prisma } from "@/generated/prisma/client";
import type { Intervalo } from "@/lib/dominio/agenda";
import type { ConfigVisita, PeriodoDeBloqueio } from "@/lib/dominio/janelas-visita";
import { estadoParaLeitura, ocupaNoMomento, statusAtualizadoParaLeitura, statusVisitaParaAgente, type StatusDaVisita } from "@/lib/dominio/reserva-visita";
import { telefoneBrasileiroParaAgente } from "@/lib/dominio/telefone-agente";
import { FUSO_PADRAO } from "@/lib/formatadores";
import { responsaveisDoAgente } from "@/modules/leads/servico";

type Tx = Prisma.TransactionClient;

/** "2026-12-02T09:00:00-03:00": o contrato fala sempre em horário de Brasília. */
export function isoDeSaoPaulo(instante: Date): string {
  return formatInTimeZone(instante, FUSO_PADRAO, "yyyy-MM-dd'T'HH:mm:ssXXX");
}

/**
 * Filtro "a reserva pendente VENCIDA não conta": mesma regra de `ocupaNoMomento`, em SQL. Escrito com OR explícito porque `NOT` do Prisma sobre
 * coluna anulável descarta as linhas com `confirmacao` nula (a visita da equipe sumiria). Use dentro de `AND` junto do filtro de status em aberto.
 */
export const reservaNaoVencida = (agora: Date): Prisma.EventoAgendaWhereInput => ({ OR: [{ confirmacao: null }, { confirmacao: { not: "PENDENTE" } }, { expiraEm: null }, { expiraEm: { gt: agora } }] });

/** Hora do BANCO dentro da transação: quem decide prazo (confirmar, recusar, expirar) usa o mesmo relógio, sem diferença entre servidores. */
export async function agoraDoBanco(tx: Tx): Promise<Date> {
  const linhas = await tx.$queryRaw<{ agora: Date }[]>`SELECT clock_timestamp() AS agora`;
  return linhas[0]!.agora;
}

/** Trava a visita: confirmar, recusar, remarcar, cancelar e a expiração (job) se enfileiram, e o perdedor relê o estado. */
export async function travarVisita(tx: Tx, visitaId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`visita:${visitaId}`}))`;
}

/** Trava a agenda de visitas do agente: duas visitas no mesmo horário nunca (o perdedor recebe 409). */
export async function travarAgendaDeVisitas(tx: Tx): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('agenda-visitas'))`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Contexto: configuração, bloqueios e calendário
// ---------------------------------------------------------------------------------------------------------------------

export type ContextoDeVisitas = {
  cfg: ConfigVisita;
  cidadeDaEmpresa: string | null;
  bloqueios: PeriodoDeBloqueio[];
  anosComCalendario: number[];
  /** O primeiro responsável configurado para os pedidos do agente: dono da agenda das visitas. */
  responsavelId: string | null;
  /** Quem recebe as notificações dos pedidos do agente. */
  destinatarios: string[];
};

const dia = (d: Date) => d.toISOString().slice(0, 10);

export async function carregarContextoDeVisitas(tx: Tx): Promise<ContextoDeVisitas> {
  const [config, bloqueios, feriados, responsaveis] = await Promise.all([
    tx.configuracaoEmpresa.findUnique({
      where: { id: "singleton" },
      select: {
        horarioSemanaInicio: true,
        horarioSemanaFim: true,
        almocoInicio: true,
        almocoFim: true,
        visitaDuracaoMin: true,
        visitaPassoMin: true,
        visitaAntecedenciaMin: true,
        visitaFolgaMinimaMin: true,
        cidade: true,
      },
    }),
    tx.feriado.findMany({ where: { ativo: true, deletadoEm: null, bloqueiaVisitaAgente: true }, select: { data: true, dataFim: true } }),
    tx.feriado.findMany({ where: { ativo: true, deletadoEm: null, tipo: "FERIADO" }, select: { data: true } }),
    responsaveisDoAgente(tx),
  ]);
  return {
    cfg: {
      horarioSemanaInicio: config?.horarioSemanaInicio ?? null,
      horarioSemanaFim: config?.horarioSemanaFim ?? null,
      almocoInicio: config?.almocoInicio ?? null,
      almocoFim: config?.almocoFim ?? null,
      duracaoMin: config?.visitaDuracaoMin ?? 60,
      passoMin: config?.visitaPassoMin ?? 60,
      antecedenciaMin: config?.visitaAntecedenciaMin ?? null,
      folgaMinimaMin: config?.visitaFolgaMinimaMin ?? 120,
    },
    cidadeDaEmpresa: config?.cidade ?? null,
    bloqueios: bloqueios.map((b) => ({ data: dia(b.data), dataFim: b.dataFim ? dia(b.dataFim) : null })),
    anosComCalendario: [...new Set(feriados.map((f) => Number(dia(f.data).slice(0, 4))))].sort(),
    responsavelId: responsaveis.responsavelId,
    destinatarios: responsaveis.destinatarios,
  };
}

/**
 * O que ocupa a agenda nesta janela: toda visita técnica viva (de QUALQUER origem e de qualquer conversa) e tudo que está na agenda
 * do responsável principal. Cancelado e "não compareceu" não ocupam; a pendente com prazo vencido TAMBÉM não (a leitura é a verdade).
 */
export async function ocupacoesDaAgenda(tx: Tx, janela: Intervalo, agora: Date, responsavelId: string | null, ignorarId?: string): Promise<Intervalo[]> {
  const linhas = await tx.eventoAgenda.findMany({
    where: {
      deletadoEm: null,
      ...(ignorarId ? { id: { not: ignorarId } } : {}),
      status: { notIn: ["CANCELADO", "NAO_COMPARECEU"] },
      inicio: { lt: janela.fim },
      fim: { gt: janela.inicio },
      OR: [{ tipo: "VISITA_TECNICA" }, ...(responsavelId ? [{ responsavelId }] : [])],
    },
    select: { inicio: true, fim: true, status: true, confirmacao: true, expiraEm: true },
  });
  return linhas.filter((l) => ocupaNoMomento(l, agora)).map((l) => ({ inicio: l.inicio, fim: l.fim }));
}

// ---------------------------------------------------------------------------------------------------------------------
// A visita como o contrato a mostra (dado mínimo)
// ---------------------------------------------------------------------------------------------------------------------

export const SELECIONAR_VISITA = {
  id: true,
  projetoId: true,
  clienteId: true,
  tipo: true,
  inicio: true,
  fim: true,
  status: true,
  origem: true,
  chaveApiId: true,
  confirmacao: true,
  codigoConfirmacao: true,
  expiraEm: true,
  lembreteConfirmacaoApos: true,
  lembreteConfirmacaoEnviadoEm: true,
  motivoRecusa: true,
  statusAtualizadoEm: true,
  presencaConfirmadaEm: true,
  atualizadoEm: true,
  deletadoEm: true,
  projeto: { select: { id: true, codigo: true, titulo: true, status: true, clienteId: true } },
  cliente: { select: { telefone: true, whatsapp: true } },
} satisfies Prisma.EventoAgendaSelect;

export type VisitaLida = Prisma.EventoAgendaGetPayload<{ select: typeof SELECIONAR_VISITA }>;

export type VisitaDoContrato = {
  id: string;
  projetoId: string;
  clienteId?: string;
  telefone?: string;
  inicio: string;
  fim: string;
  status: StatusDaVisita;
  origem: "AGENTE_WHATSAPP" | "MANUAL";
  statusAtualizadoEm: string;
  codigoConfirmacao?: string;
  expiraEm?: string;
  lembreteConfirmacaoApos?: string;
  lembreteConfirmacaoEnviadoEm?: string;
  motivoRecusa?: "HORARIO_INDISPONIVEL" | "NAO_ATENDEMOS";
  presencaConfirmadaEm?: string;
};

/** Só dígitos, com 55, do telefone do cliente (o agente usa nos lembretes). Número que não é brasileiro: sem telefone. */
function telefoneDoCliente(cliente: { telefone: string | null; whatsapp: string | null } | null): string | undefined {
  for (const texto of [cliente?.whatsapp, cliente?.telefone]) {
    const t = texto ? telefoneBrasileiroParaAgente(texto) : null;
    if (t) return t.e164.replace(/\D/g, "");
  }
  return undefined;
}

/** O estado para leitura (a exclusão lógica vale como cancelamento: ver `estadoParaLeitura`). */
export const estadoDaVisita = (v: Pick<VisitaLida, "status" | "confirmacao" | "expiraEm"> & { deletadoEm?: Date | null }) => estadoParaLeitura(v);

/** Quando o estado visível da visita mudou pela última vez (a exclusão conta). */
export const statusAtualizadoDaVisita = (v: VisitaLida, agora: Date): Date => statusAtualizadoParaLeitura(v, agora);

/**
 * O contrato nunca devolve valor, custo, documento nem endereço: só ids, horários, estado e, nas visitas do agente, o telefone
 * (para os lembretes). O código e o prazo só enquanto pendente; o motivo só na recusada.
 */
export function visitaParaAgente(v: VisitaLida, agora: Date): VisitaDoContrato {
  const estado = estadoDaVisita(v);
  const status = statusVisitaParaAgente(estado, agora);
  const doAgente = v.origem === "AGENTE_WHATSAPP";
  const telefone = doAgente ? telefoneDoCliente(v.cliente) : undefined;
  return {
    id: v.id,
    projetoId: v.projetoId ?? "",
    ...(doAgente && v.clienteId ? { clienteId: v.clienteId } : {}),
    ...(telefone ? { telefone } : {}),
    inicio: isoDeSaoPaulo(v.inicio),
    fim: isoDeSaoPaulo(v.fim),
    status,
    origem: v.origem,
    statusAtualizadoEm: isoDeSaoPaulo(statusAtualizadoDaVisita(v, agora)),
    ...(status === "PENDENTE_CONFIRMACAO" && v.codigoConfirmacao ? { codigoConfirmacao: v.codigoConfirmacao } : {}),
    ...(status === "PENDENTE_CONFIRMACAO" && v.expiraEm ? { expiraEm: isoDeSaoPaulo(v.expiraEm) } : {}),
    ...(status === "PENDENTE_CONFIRMACAO" && v.lembreteConfirmacaoApos ? { lembreteConfirmacaoApos: isoDeSaoPaulo(v.lembreteConfirmacaoApos) } : {}),
    ...(status === "PENDENTE_CONFIRMACAO" && v.lembreteConfirmacaoEnviadoEm ? { lembreteConfirmacaoEnviadoEm: isoDeSaoPaulo(v.lembreteConfirmacaoEnviadoEm) } : {}),
    ...(status === "RECUSADA" && v.motivoRecusa ? { motivoRecusa: v.motivoRecusa } : {}),
    ...(v.presencaConfirmadaEm ? { presencaConfirmadaEm: isoDeSaoPaulo(v.presencaConfirmadaEm) } : {}),
  };
}
