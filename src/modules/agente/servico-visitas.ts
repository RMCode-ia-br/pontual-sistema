import "server-only";

import { randomInt } from "node:crypto";

import type { Prisma } from "@/generated/prisma/client";
import { ErroApi } from "@/lib/api-v1/erros";
import { chaveApiIdDoAtor, type Ator } from "@/lib/ator";
import { registrarAuditoria } from "@/lib/auditoria";
import { limitesDoDia, type Intervalo } from "@/lib/dominio/agenda";
import { diferencaEmDias } from "@/lib/dominio/calendario";
import { janelasDeVisita, LIMITE_DE_DIAS_DA_CONSULTA, mesmaCidade, motivoDoInicioRecusado, type MotivoDoInicioRecusado } from "@/lib/dominio/janelas-visita";
import { calcularReserva, gerarCodigoDeConfirmacao, statusVisitaParaAgente, visitaEmAberto, type StatusDaVisita } from "@/lib/dominio/reserva-visita";
import { formatarDataHora } from "@/lib/formatadores";
import { registrarInteracao } from "@/modules/interacoes/registrar";
import { criarNotificacoes } from "@/modules/notificacoes/criar";
import {
  agoraDoBanco,
  carregarContextoDeVisitas,
  estadoDaVisita,
  isoDeSaoPaulo,
  ocupacoesDaAgenda,
  SELECIONAR_VISITA,
  statusAtualizadoDaVisita,
  travarAgendaDeVisitas,
  travarVisita,
  visitaParaAgente,
  type ContextoDeVisitas,
  type VisitaDoContrato,
  type VisitaLida,
} from "@/modules/agenda/visita-agente";

import type { AlteracaoVisita, ConsultaDisponibilidade, ConsultaVisitas, NovaVisita } from "./schemas-visitas";

type Tx = Prisma.TransactionClient;
type Contexto = { ip: string | null; /** Só para testes: em produção valem a hora do banco (escritas) e a do servidor (consultas). */ agora?: Date };

const ABERTOS = ["AGENDADO", "CONFIRMADO", "REMARCADO"] as const;
const LIMITE_DA_LISTA = 200;
/** Candidatas lidas do banco antes do filtro e da ordenação pelo estado visível (o volume do agente é de dezenas por dia). */
const LIMITE_DE_CANDIDATAS = 1000;

const MENSAGEM_DO_MOTIVO: Record<Exclude<MotivoDoInicioRecusado, "DIA_SEM_VISITA">, string> = {
  FORA_DO_HORARIO: "Este não é um horário de visita (segunda a sexta, no expediente, fora do almoço, de hora em hora).",
  ANTECEDENCIA: "A visita só pode ser marcada a partir do dia útil seguinte.",
  FOLGA: "Falta tempo de expediente entre o pedido e a visita: o responsável precisa de tempo para confirmar.",
};

/** Confere fim = início + duração e as regras do agente (dia, horário, antecedência, folga). O conflito com outra visita é à parte (409). */
function validarHorario(inicioTexto: string, fimTexto: string, c: ContextoDeVisitas, agora: Date): Intervalo {
  const inicio = new Date(inicioTexto);
  const fim = new Date(fimTexto);
  if (inicio.getTime() % 60_000 !== 0 || fim.getTime() % 60_000 !== 0) {
    throw new ErroApi("DADOS_INVALIDOS", "Dados inválidos. inicio e fim: sem segundos nem milissegundos (hora marcada, como na disponibilidade).");
  }
  if (fim.getTime() - inicio.getTime() !== c.cfg.duracaoMin * 60_000) {
    throw new ErroApi("DADOS_INVALIDOS", `Dados inválidos. fim: precisa ser inicio mais ${c.cfg.duracaoMin} minutos.`);
  }
  const motivo = motivoDoInicioRecusado(inicio, { cfg: c.cfg, agora, bloqueios: c.bloqueios, anosComCalendario: c.anosComCalendario });
  if (motivo === "DIA_SEM_VISITA") throw new ErroApi("DIA_SEM_VISITA", "Não há visita neste dia (sábado, domingo, feriado ou bloqueio de agenda).");
  if (motivo) throw new ErroApi("DADOS_INVALIDOS", `Dados inválidos. inicio: ${MENSAGEM_DO_MOTIVO[motivo]}`);
  return { inicio, fim };
}

async function codigosEmUso(tx: Tx): Promise<Set<string>> {
  const linhas = await tx.eventoAgenda.findMany({ where: { confirmacao: "PENDENTE", deletadoEm: null, codigoConfirmacao: { not: null } }, select: { codigoConfirmacao: true } });
  return new Set(linhas.map((l) => l.codigoConfirmacao!));
}

async function avisarQueHaVisitaParaConfirmar(tx: Tx, c: ContextoDeVisitas, v: { id: string; inicio: Date; codigo: string; expiraEm: Date; titulo: string }, remarcada: boolean): Promise<void> {
  await criarNotificacoes(tx, {
    usuarioIds: c.destinatarios,
    tipo: "VISITA_PENDENTE",
    titulo: `${remarcada ? "Visita remarcada, confirmar" : "Visita para confirmar"}: ${v.titulo}`,
    texto: `${formatarDataHora(v.inicio)}. Código ${v.codigo}. A reserva vale até ${formatarDataHora(v.expiraEm)}.`,
    link: `/agenda/${v.id}`,
    chavePrefixo: `agente:visita:${v.id}:pendente:${v.codigo}`,
  });
}

/** A visita existe e foi criada pelo agente (404 e 403 do contrato). */
async function visitaDoAgente(tx: Tx, visitaId: string): Promise<VisitaLida> {
  const v = await tx.eventoAgenda.findFirst({ where: { id: visitaId, deletadoEm: null, tipo: "VISITA_TECNICA" }, select: SELECIONAR_VISITA });
  if (!v) throw new ErroApi("NAO_ENCONTRADO", "Visita não encontrada.");
  if (v.origem !== "AGENTE_WHATSAPP") throw new ErroApi("VISITA_DE_OUTRA_ORIGEM", "Esta visita não foi criada pelo agente.");
  return v;
}

// ---------------------------------------------------------------------------------------------------------------------
// GET /agenda/disponibilidade
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Janelas livres de visita. Cidade diferente da cidade da empresa devolve lista vazia (o agente trata como consulta); ano sem
 * calendário de feriados também (decisão 205). Ocupa o horário: visita de qualquer origem e conversa, inclusive a PENDENTE com prazo
 * em dia (a vencida nunca bloqueia).
 */
export async function consultarDisponibilidade(tx: Tx, consulta: ConsultaDisponibilidade, ctx: { agora?: Date } = {}): Promise<{ janelas: { inicio: string; fim: string }[] }> {
  const dias = diferencaEmDias(consulta.de, consulta.ate) + 1;
  if (dias < 1) throw new ErroApi("DADOS_INVALIDOS", "Dados inválidos. ate: não pode ser antes de de.");
  if (dias > LIMITE_DE_DIAS_DA_CONSULTA) throw new ErroApi("DADOS_INVALIDOS", `Dados inválidos. O período vai de no máximo ${LIMITE_DE_DIAS_DA_CONSULTA} dias.`);

  const agora = ctx.agora ?? new Date();
  const c = await carregarContextoDeVisitas(tx);
  if (consulta.cidade !== undefined && !(c.cidadeDaEmpresa && mesmaCidade(consulta.cidade, c.cidadeDaEmpresa))) return { janelas: [] };

  const ocupados = await ocupacoesDaAgenda(tx, { inicio: limitesDoDia(consulta.de).inicio, fim: limitesDoDia(consulta.ate).fim }, agora, c.responsavelId);
  const janelas = janelasDeVisita({ cfg: c.cfg, agora, bloqueios: c.bloqueios, anosComCalendario: c.anosComCalendario, de: consulta.de, ate: consulta.ate, ocupados });
  return { janelas: janelas.map((j) => ({ inicio: isoDeSaoPaulo(j.inicio), fim: isoDeSaoPaulo(j.fim) })) };
}

// ---------------------------------------------------------------------------------------------------------------------
// POST /visitas
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Reserva a visita como PENDENTE_CONFIRMACAO. Sob o bloqueio da agenda de visitas, revalida tudo e grava: duas chamadas para o mesmo
 * horário geram UMA visita e um 409. O projeto só avança de fase quando o Marcelo confirmar.
 */
export async function agendarVisita(tx: Tx, ator: Ator, corpo: NovaVisita, ctx: Contexto): Promise<VisitaDoContrato> {
  await travarAgendaDeVisitas(tx);
  const agora = ctx.agora ?? (await agoraDoBanco(tx));
  const projeto = await tx.projeto.findFirst({ where: { id: corpo.projetoId, deletadoEm: null }, select: { id: true, titulo: true, clienteId: true, status: true } });
  if (!projeto) throw new ErroApi("NAO_ENCONTRADO", "Projeto não encontrado.");
  if (projeto.status !== "NOVO_LEAD" && projeto.status !== "VISITA_AGENDADA") {
    throw new ErroApi("DADOS_INVALIDOS", "Dados inválidos. projetoId: este pedido não aceita visita pelo agente (já tem proposta ou obra, ou foi encerrado).");
  }

  // Uma só visita aberta por pedido, de qualquer origem (a reserva vencida não conta). Para mudar o horário, o agente remarca (PATCH) ou cancela e marca de novo.
  const jaAberta = await tx.eventoAgenda.findFirst({
    where: { projetoId: projeto.id, tipo: "VISITA_TECNICA", deletadoEm: null, status: { in: [...ABERTOS] }, NOT: { confirmacao: "PENDENTE", expiraEm: { lte: agora } } },
    select: { id: true },
  });
  if (jaAberta) throw new ErroApi("VISITA_JA_ABERTA", "Este pedido já tem uma visita aberta. Remarque ou cancele a visita atual em vez de marcar outra.");

  const c = await carregarContextoDeVisitas(tx);
  const horario = validarHorario(corpo.inicio, corpo.fim, c, agora);
  if ((await ocupacoesDaAgenda(tx, horario, agora, c.responsavelId)).length > 0) {
    throw new ErroApi("HORARIO_INDISPONIVEL", "Este horário não está mais livre. Consulte a disponibilidade de novo.");
  }

  const reserva = calcularReserva({ agora, inicio: horario.inicio, cfg: c.cfg, bloqueios: c.bloqueios });
  const codigo = gerarCodigoDeConfirmacao((n) => randomInt(n), await codigosEmUso(tx));
  const criada = await tx.eventoAgenda.create({
    data: {
      tipo: "VISITA_TECNICA",
      inicio: horario.inicio,
      fim: horario.fim,
      responsavelId: c.responsavelId,
      clienteId: projeto.clienteId,
      projetoId: projeto.id,
      local: corpo.endereco ?? null,
      observacoes: corpo.observacoes ?? null,
      origem: "AGENTE_WHATSAPP",
      chaveApiId: chaveApiIdDoAtor(ator),
      confirmacao: "PENDENTE",
      codigoConfirmacao: codigo,
      expiraEm: reserva.expiraEm,
      lembreteConfirmacaoApos: reserva.lembreteApos,
      statusAtualizadoEm: agora,
    },
    select: SELECIONAR_VISITA,
  });
  await registrarAuditoria(tx, { usuario: null, ator, entidade: "EventoAgenda", entidadeId: criada.id, acao: "CRIAR", depois: { projetoId: projeto.id, inicio: criada.inicio, confirmacao: "PENDENTE", expiraEm: reserva.expiraEm }, ip: ctx.ip });
  await registrarInteracao(tx, {
    tipo: "SISTEMA",
    texto: `Visita pré-agendada para ${formatarDataHora(horario.inicio)} pelo agente de atendimento, aguardando confirmação (a reserva vale até ${formatarDataHora(reserva.expiraEm)}).`,
    clienteId: projeto.clienteId,
    projetoId: projeto.id,
    chaveApiId: chaveApiIdDoAtor(ator),
  });
  await avisarQueHaVisitaParaConfirmar(tx, c, { id: criada.id, inicio: horario.inicio, codigo, expiraEm: reserva.expiraEm, titulo: projeto.titulo }, false);
  return visitaParaAgente(criada, agora);
}

// ---------------------------------------------------------------------------------------------------------------------
// GET /visitas
// ---------------------------------------------------------------------------------------------------------------------

/** Cláusula do banco para cada estado do contrato (a conferência final, com o relógio, é feita de novo em memória). */
function ondeDoStatus(status: StatusDaVisita, agora: Date): Prisma.EventoAgendaWhereInput {
  const aberto = { status: { in: [...ABERTOS] } };
  switch (status) {
    case "PENDENTE_CONFIRMACAO":
      return { ...aberto, confirmacao: "PENDENTE", expiraEm: { gt: agora } };
    case "EXPIRADA":
      return { OR: [{ confirmacao: "EXPIRADA" }, { ...aberto, confirmacao: "PENDENTE", expiraEm: { lte: agora } }] };
    case "RECUSADA":
      return { confirmacao: "RECUSADA" };
    case "CONFIRMADA":
      return { ...aberto, OR: [{ confirmacao: null }, { confirmacao: "CONFIRMADA" }] };
    case "CANCELADA":
      return { status: { in: ["CANCELADO", "NAO_COMPARECEU"] }, OR: [{ confirmacao: null }, { confirmacao: { in: ["PENDENTE", "CONFIRMADA"] } }] };
    case "REALIZADA":
      return { status: "REALIZADO" };
  }
}

/**
 * Visitas de um dia, de um estado, ou as que mudaram desde um instante (`atualizadasDesde`: ordem de `statusAtualizadoEm`, no máximo
 * 200; o agente avança a marca d'água até o último recebido). Sem webhook, é por aqui que o agente descobre que o Marcelo confirmou
 * pela tela, recusou ou deixou o prazo vencer. A pendente que venceu depois da marca aparece como EXPIRADA, mesmo sem o job.
 */
export async function listarVisitas(tx: Tx, consulta: ConsultaVisitas, ctx: { agora?: Date; limiteDeCandidatas?: number } = {}): Promise<{ visitas: VisitaDoContrato[] }> {
  const agora = ctx.agora ?? new Date();
  const teto = ctx.limiteDeCandidatas ?? LIMITE_DE_CANDIDATAS;
  const desde = consulta.atualizadasDesde ? new Date(consulta.atualizadasDesde) : null;
  // A visita do agente EXCLUÍDA continua na lista, como CANCELADA (ele precisa ser avisado); a excluída de outra origem some, como sempre.
  const e: Prisma.EventoAgendaWhereInput[] = [{ tipo: "VISITA_TECNICA", OR: [{ deletadoEm: null }, { origem: "AGENTE_WHATSAPP" }] }];
  if (consulta.origem) e.push({ origem: consulta.origem });
  if (consulta.data) {
    const dia = limitesDoDia(consulta.data);
    e.push({ inicio: { gte: dia.inicio, lt: dia.fim } });
  }
  if (consulta.status) e.push(consulta.status === "CANCELADA" ? { OR: [ondeDoStatus("CANCELADA", agora), { deletadoEm: { not: null } }] } : { AND: [{ deletadoEm: null }, ondeDoStatus(consulta.status, agora)] });
  if (desde) {
    e.push({
      OR: [
        { statusAtualizadoEm: { gte: desde } },
        { statusAtualizadoEm: null, atualizadoEm: { gte: desde } },
        { deletadoEm: { gte: desde } },
        { confirmacao: "PENDENTE", status: { in: [...ABERTOS] }, expiraEm: { gte: desde, lte: agora } },
      ],
    });
  }
  const candidatas = await tx.eventoAgenda.findMany({ where: { AND: e }, select: SELECIONAR_VISITA, orderBy: [{ inicio: "asc" }, { id: "asc" }], take: teto + 1 });
  // Mais candidatas que o teto: a ordem por estado visível não se garante, então recusa em vez de devolver lista incompleta sem avisar.
  if (candidatas.length > teto) throw new ErroApi("DADOS_INVALIDOS", "Dados inválidos. Há visitas demais neste filtro: restrinja por data ou por status, ou use um atualizadasDesde mais recente.");

  const lidas = candidatas
    .map((v) => ({ v, status: statusVisitaParaAgente(estadoDaVisita(v), agora), quando: statusAtualizadoDaVisita(v, agora) }))
    .filter((x) => (consulta.status ? x.status === consulta.status : true))
    .filter((x) => (desde ? x.quando.getTime() >= desde.getTime() : true));
  if (desde) lidas.sort((a, b) => a.quando.getTime() - b.quando.getTime() || a.v.id.localeCompare(b.v.id));
  return { visitas: lidas.slice(0, LIMITE_DA_LISTA).map((x) => visitaParaAgente(x.v, agora)) };
}

// ---------------------------------------------------------------------------------------------------------------------
// PATCH /visitas/{id}
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Remarca (volta a pendente, com novo código e novo prazo: a confirmação anterior deixa de valer), cancela (libera o horário) ou
 * registra a confirmação de presença do cliente (não muda o estado). Só visita do agente e ainda em aberto.
 */
export async function alterarVisita(tx: Tx, ator: Ator, visitaId: string, corpo: AlteracaoVisita, ctx: Contexto): Promise<VisitaDoContrato> {
  await travarAgendaDeVisitas(tx);
  await travarVisita(tx, visitaId);
  const agora = ctx.agora ?? (await agoraDoBanco(tx));
  const v = await visitaDoAgente(tx, visitaId);
  if (!visitaEmAberto(estadoDaVisita(v), agora)) throw new ErroApi("VISITA_ENCERRADA", "Esta visita já foi realizada, cancelada, recusada ou expirou.");
  const chaveApiId = chaveApiIdDoAtor(ator);
  const quando = formatarDataHora(v.inicio);
  const projeto = v.projeto;
  const interacao = (texto: string) => (projeto ? registrarInteracao(tx, { tipo: "SISTEMA", texto, clienteId: projeto.clienteId, projetoId: projeto.id, chaveApiId }) : Promise.resolve(""));

  if (corpo.acao === "CONFIRMAR_PRESENCA") {
    const depois = await tx.eventoAgenda.update({ where: { id: v.id }, data: { presencaConfirmadaEm: v.presencaConfirmadaEm ?? agora }, select: SELECIONAR_VISITA });
    if (!v.presencaConfirmadaEm) {
      await registrarAuditoria(tx, { usuario: null, ator, entidade: "EventoAgenda", entidadeId: v.id, acao: "CONFIRMAR_PRESENCA", depois: { presencaConfirmadaEm: agora }, ip: ctx.ip });
      await interacao(`O cliente confirmou presença na visita de ${quando} (pelo agente de atendimento).`);
    }
    return visitaParaAgente(depois, agora);
  }

  const c = await carregarContextoDeVisitas(tx);

  if (corpo.acao === "CANCELAR") {
    // `confirmacao` volta a vazio: o horário e o código são liberados (o índice único do código é só das pendentes).
    const depois = await tx.eventoAgenda.update({ where: { id: v.id }, data: { status: "CANCELADO", confirmacao: null, statusAtualizadoEm: agora }, select: SELECIONAR_VISITA });
    await registrarAuditoria(tx, { usuario: null, ator, entidade: "EventoAgenda", entidadeId: v.id, acao: "CANCELAR_VISITA", antes: { status: v.status, confirmacao: v.confirmacao }, depois: { status: "CANCELADO" }, ip: ctx.ip });
    await interacao(`Visita de ${quando} cancelada pelo agente de atendimento (a pedido do cliente).`);
    if (projeto) {
      await criarNotificacoes(tx, {
        usuarioIds: c.destinatarios,
        tipo: "VISITA_CANCELADA",
        titulo: `Visita cancelada: ${projeto.titulo}`,
        texto: `${quando}: cancelada pelo agente de atendimento (a pedido do cliente). O horário foi liberado.`,
        link: `/agenda/${v.id}`,
        chavePrefixo: `agente:visita:${v.id}:cancelada:${agora.getTime()}`,
      });
    }
    return visitaParaAgente(depois, agora);
  }

  // REMARCAR (o schema garante novoInicio e novoFim). Remarcar reabre a reserva como pendente: só vale para pedido no início do funil, como o POST
  // (projeto já perdido, com proposta ou com obra não volta a ter reserva do agente).
  if (projeto && projeto.status !== "NOVO_LEAD" && projeto.status !== "VISITA_AGENDADA") {
    throw new ErroApi("DADOS_INVALIDOS", "Dados inválidos. visitaId: este pedido não aceita visita pelo agente (já tem proposta ou obra, ou foi encerrado).");
  }
  const horario = validarHorario(corpo.novoInicio!, corpo.novoFim!, c, agora);
  if ((await ocupacoesDaAgenda(tx, horario, agora, c.responsavelId, v.id)).length > 0) {
    throw new ErroApi("HORARIO_INDISPONIVEL", "Este horário não está mais livre. Consulte a disponibilidade de novo.");
  }
  const reserva = calcularReserva({ agora, inicio: horario.inicio, cfg: c.cfg, bloqueios: c.bloqueios });
  const codigo = gerarCodigoDeConfirmacao((n) => randomInt(n), await codigosEmUso(tx));
  const depois = await tx.eventoAgenda.update({
    where: { id: v.id },
    data: {
      inicio: horario.inicio,
      fim: horario.fim,
      status: "REMARCADO",
      confirmacao: "PENDENTE",
      codigoConfirmacao: codigo,
      expiraEm: reserva.expiraEm,
      lembreteConfirmacaoApos: reserva.lembreteApos,
      lembreteConfirmacaoEnviadoEm: null,
      confirmadaEm: null,
      confirmadaVia: null,
      decididaPorId: null,
      decididaTelefone: null,
      motivoRecusa: null,
      statusAtualizadoEm: agora,
    },
    select: SELECIONAR_VISITA,
  });
  await registrarAuditoria(tx, { usuario: null, ator, entidade: "EventoAgenda", entidadeId: v.id, acao: "REMARCAR_VISITA", antes: { inicio: v.inicio, confirmacao: v.confirmacao }, depois: { inicio: horario.inicio, confirmacao: "PENDENTE", expiraEm: reserva.expiraEm }, ip: ctx.ip });
  await interacao(`Visita remarcada de ${quando} para ${formatarDataHora(horario.inicio)} pelo agente de atendimento, aguardando confirmação.`);
  if (projeto) await avisarQueHaVisitaParaConfirmar(tx, c, { id: v.id, inicio: horario.inicio, codigo, expiraEm: reserva.expiraEm, titulo: projeto.titulo }, true);
  return visitaParaAgente(depois, agora);
}

// ---------------------------------------------------------------------------------------------------------------------
// POST /visitas/{id}/lembrete-confirmacao-enviado
// ---------------------------------------------------------------------------------------------------------------------

/** O agente já mandou o lembrete ao Marcelo. Idempotente: marcar de novo devolve a mesma visita sem mudar a hora gravada. */
export async function marcarLembreteDeConfirmacaoEnviado(tx: Tx, ator: Ator, visitaId: string, ctx: Contexto): Promise<VisitaDoContrato> {
  await travarVisita(tx, visitaId);
  const agora = ctx.agora ?? (await agoraDoBanco(tx));
  const v = await visitaDoAgente(tx, visitaId);
  const status = statusVisitaParaAgente(estadoDaVisita(v), agora);
  if (status === "EXPIRADA") throw new ErroApi("VISITA_EXPIRADA", "O prazo de confirmação desta visita venceu.");
  if (status !== "PENDENTE_CONFIRMACAO") throw new ErroApi("VISITA_NAO_PENDENTE", "Esta visita não está mais pendente de confirmação.");
  if (v.lembreteConfirmacaoEnviadoEm) return visitaParaAgente(v, agora);
  const depois = await tx.eventoAgenda.update({ where: { id: v.id }, data: { lembreteConfirmacaoEnviadoEm: agora }, select: SELECIONAR_VISITA });
  await registrarAuditoria(tx, { usuario: null, ator, entidade: "EventoAgenda", entidadeId: v.id, acao: "LEMBRETE_CONFIRMACAO_ENVIADO", depois: { lembreteConfirmacaoEnviadoEm: agora }, ip: ctx.ip });
  return visitaParaAgente(depois, agora);
}
