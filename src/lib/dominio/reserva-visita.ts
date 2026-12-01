/**
 * Reserva pendente da visita do agente (Fase 8-A4, decisões 208 e 209): prazo, lembrete, código de confirmação e o estado que o
 * agente enxerga. Funções puras. A VERDADE da expiração é calculada na leitura (`expiraEm <= agora`): visita pendente com prazo
 * vencido nunca bloqueia horário nem aparece como pendente, mesmo que ninguém tenha rodado o job que arruma o estado gravado.
 */
import { SITUACOES_EM_ABERTO, partesLocais, type SituacaoDoEvento } from "./agenda";
import { somarDias } from "./calendario";
import { diasBloqueados, ehDiaUtilDoAgente, periodosDeExpediente, proximoDiaUtilDoAgente, type ConfigVisita, type PeriodoDeBloqueio } from "./janelas-visita";
import { instanteDeDataHoraLocal } from "../formatadores";

// ---------------------------------------------------------------------------------------------------------------------
// Código de confirmação
// ---------------------------------------------------------------------------------------------------------------------

/** Maiúsculas e dígitos SEM 0, O, 1, I e L (o Marcelo digita no celular, ao lado de "OK"). */
export const ALFABETO_DO_CODIGO = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const TAMANHO_DO_CODIGO = 5;
/** Formato aceito no banco (4 a 8 caracteres): é o mesmo `CHECK` da migração M4b. */
export const PADRAO_DO_CODIGO = /^[A-HJ-KM-NP-Z2-9]{4,8}$/;
/** O agente aceita "ok47" e "nao47" sem espaço: um código que COMEÇA com estas palavras seria ambíguo. */
const PREFIXOS_PROIBIDOS = ["OK", "NAO", "SEM"] as const;

/** Compara-se sem diferenciar maiúscula e sem espaço nas pontas. */
export function normalizarCodigo(texto: string): string {
  return texto.trim().toUpperCase();
}

export function codigoValido(codigo: string): boolean {
  return PADRAO_DO_CODIGO.test(codigo) && !PREFIXOS_PROIBIDOS.some((p) => codigo.startsWith(p));
}

/**
 * Sorteia um código que ainda não está em uso entre as visitas pendentes. `sortear(n)` devolve um inteiro de 0 a n-1 (injetado:
 * em produção, `crypto.randomInt`). Lança se não achar um livre em 200 tentativas (impossível na prática: 28 milhões de códigos).
 */
export function gerarCodigoDeConfirmacao(sortear: (limite: number) => number, emUso: ReadonlySet<string>, tamanho: number = TAMANHO_DO_CODIGO): string {
  for (let tentativa = 0; tentativa < 200; tentativa++) {
    let codigo = "";
    for (let i = 0; i < tamanho; i++) codigo += ALFABETO_DO_CODIGO[sortear(ALFABETO_DO_CODIGO.length)];
    if (codigoValido(codigo) && !emUso.has(codigo)) return codigo;
  }
  throw new Error("Não foi possível sortear um código de confirmação livre.");
}

// ---------------------------------------------------------------------------------------------------------------------
// Prazo e lembrete
// ---------------------------------------------------------------------------------------------------------------------

type EntradaDaReserva = { agora: Date; inicio: Date; cfg: ConfigVisita; bloqueios: readonly PeriodoDeBloqueio[] };

/**
 * Fim da reserva: o FIM DO EXPEDIENTE do dia útil seguinte ao do pedido, e nunca depois do início da visita (sexta à tarde
 * para segunda de manhã: vale até segunda no início da visita; sexta à tarde para terça à tarde: vale até segunda no fim do
 * expediente). Dia útil conta bloqueio de agenda (Carnaval) como dia não útil.
 */
export function prazoDaReserva(e: EntradaDaReserva): Date {
  const bloqueados = diasBloqueados(e.bloqueios);
  const diaSeguinte = proximoDiaUtilDoAgente(partesLocais(e.agora).data, bloqueados);
  const fimDoExpediente = e.cfg.horarioSemanaFim ? instanteDeDataHoraLocal(diaSeguinte, e.cfg.horarioSemanaFim) : null;
  const prazo = fimDoExpediente && fimDoExpediente.getTime() < e.inicio.getTime() ? fimDoExpediente : e.inicio;
  // Defesa: nunca devolve um prazo que já passou (visita no passado ou configuração estranha): vale até o início.
  return prazo.getTime() > e.agora.getTime() ? prazo : e.inicio;
}

const FIM_DO_DIA_MAXIMO = 15;

/** O fim do último expediente (dia útil do agente) que terminou até `t`, ou null. */
function fimDoExpedienteAte(t: Date, cfg: ConfigVisita, bloqueados: ReadonlySet<string>): Date | null {
  const periodos = periodosDeExpediente(cfg);
  if (periodos.length === 0 || !cfg.horarioSemanaFim) return null;
  const hoje = partesLocais(t).data;
  for (let k = 0; k < FIM_DO_DIA_MAXIMO; k++) {
    const d = somarDias(hoje, -k);
    if (!ehDiaUtilDoAgente(d, bloqueados)) continue;
    const fim = instanteDeDataHoraLocal(d, cfg.horarioSemanaFim);
    if (fim && fim.getTime() <= t.getTime()) return fim;
  }
  return null;
}

/** O início do primeiro expediente (dia útil do agente) a partir de `t`, ou null. */
function inicioDoExpedienteDesde(t: Date, cfg: ConfigVisita, bloqueados: ReadonlySet<string>): Date | null {
  const periodos = periodosDeExpediente(cfg);
  if (periodos.length === 0 || !cfg.horarioSemanaInicio) return null;
  const hoje = partesLocais(t).data;
  for (let k = 0; k < FIM_DO_DIA_MAXIMO; k++) {
    const d = somarDias(hoje, k);
    if (!ehDiaUtilDoAgente(d, bloqueados)) continue;
    const inicio = instanteDeDataHoraLocal(d, cfg.horarioSemanaInicio);
    if (inicio && inicio.getTime() >= t.getTime()) return inicio;
  }
  return null;
}

/**
 * Quando o agente deve lembrar o Marcelo: o PONTO MÉDIO entre a criação e o prazo. Se cair fora do expediente (noite,
 * madrugada, fim de semana, feriado), vai para o FIM do último expediente se este for depois da criação; senão para o INÍCIO do
 * próximo expediente se for antes do prazo; senão não há como lembrar antes do prazo e o lembrete é nulo. O almoço conta como
 * horário de trabalho (não é noite).
 */
export function lembreteDaReserva(e: { criadaEm: Date; expiraEm: Date; cfg: ConfigVisita; bloqueios: readonly PeriodoDeBloqueio[] }): Date | null {
  const criada = e.criadaEm.getTime();
  const prazo = e.expiraEm.getTime();
  if (prazo <= criada) return null;
  const bloqueados = diasBloqueados(e.bloqueios);
  const meio = new Date(criada + Math.floor((prazo - criada) / 2));
  const local = partesLocais(meio);
  const periodos = periodosDeExpediente(e.cfg);
  const dentro = ehDiaUtilDoAgente(local.data, bloqueados) && periodos.length > 0 && local.minutos >= periodos[0]!.inicioMin && local.minutos < periodos[periodos.length - 1]!.fimMin;
  if (dentro) return meio;
  const anterior = fimDoExpedienteAte(meio, e.cfg, bloqueados);
  if (anterior && anterior.getTime() > criada) return anterior;
  const proximo = inicioDoExpedienteDesde(meio, e.cfg, bloqueados);
  if (proximo && proximo.getTime() < prazo) return proximo;
  return null;
}

/** Prazo e lembrete juntos, para o `POST /visitas` e para a remarcação (que reabre a reserva com novo código e novo prazo). */
export function calcularReserva(e: EntradaDaReserva): { expiraEm: Date; lembreteApos: Date | null } {
  const expiraEm = prazoDaReserva(e);
  return { expiraEm, lembreteApos: lembreteDaReserva({ criadaEm: e.agora, expiraEm, cfg: e.cfg, bloqueios: e.bloqueios }) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Estado da visita (a leitura é a verdade)
// ---------------------------------------------------------------------------------------------------------------------

export type SituacaoDaConfirmacao = "PENDENTE" | "CONFIRMADA" | "RECUSADA" | "EXPIRADA";

export type EstadoDoEvento = {
  status: SituacaoDoEvento;
  /** Nulo = visita da equipe (nasce firme, não passa por confirmação). */
  confirmacao: SituacaoDaConfirmacao | null;
  expiraEm: Date | null;
};

/**
 * O estado que vale para ler a visita: a EXCLUSÃO LÓGICA (`deletadoEm`) vale como CANCELADA para o agente (a visita some das agendas, mas ele
 * precisa ser avisado), qualquer que fosse o estado gravado. Sem exclusão, o estado gravado.
 */
export function estadoParaLeitura(e: EstadoDoEvento & { deletadoEm?: Date | null }): EstadoDoEvento {
  return e.deletadoEm ? { status: "CANCELADO", confirmacao: null, expiraEm: null } : { status: e.status, confirmacao: e.confirmacao, expiraEm: e.expiraEm };
}

/** Quando o estado visível mudou pela última vez, contando a exclusão (o instante em que a visita foi excluída, se for depois). */
export function statusAtualizadoParaLeitura(e: EstadoDoEvento & { deletadoEm?: Date | null; statusAtualizadoEm: Date | null; atualizadoEm: Date }, agora: Date): Date {
  const base = statusAtualizadoVisivel({ ...estadoParaLeitura(e), statusAtualizadoEm: e.statusAtualizadoEm, atualizadoEm: e.atualizadoEm }, agora);
  return e.deletadoEm && e.deletadoEm.getTime() > base.getTime() ? e.deletadoEm : base;
}

export type StatusDaVisita = "PENDENTE_CONFIRMACAO" | "CONFIRMADA" | "RECUSADA" | "EXPIRADA" | "CANCELADA" | "REALIZADA";

/** Reserva pendente cujo prazo já venceu (o job pode ainda não ter rodado): nunca bloqueia horário. */
export function pendenteVencida(e: EstadoDoEvento, agora: Date): boolean {
  return e.confirmacao === "PENDENTE" && SITUACOES_EM_ABERTO.includes(e.status) && !!e.expiraEm && e.expiraEm.getTime() <= agora.getTime();
}

/** O evento ocupa a agenda NESTE instante? Cancelado e "não compareceu" não; pendente vencida também não. */
export function ocupaNoMomento(e: EstadoDoEvento, agora: Date): boolean {
  if (e.status === "CANCELADO" || e.status === "NAO_COMPARECEU") return false;
  return !pendenteVencida(e, agora);
}

/** A visita ainda vai acontecer (aceita remarcar, cancelar...)? A pendente vencida já não é "em aberto". */
export function visitaEmAberto(e: EstadoDoEvento, agora: Date): boolean {
  return SITUACOES_EM_ABERTO.includes(e.status) && !pendenteVencida(e, agora);
}

/** O estado que o agente enxerga. Recusada e expirada são gravadas como CANCELADO e distinguidas pela coluna `confirmacao`. */
export function statusVisitaParaAgente(e: EstadoDoEvento, agora: Date): StatusDaVisita {
  if (e.status === "REALIZADO") return "REALIZADA";
  if (e.status === "CANCELADO" || e.status === "NAO_COMPARECEU") {
    if (e.confirmacao === "RECUSADA") return "RECUSADA";
    if (e.confirmacao === "EXPIRADA") return "EXPIRADA";
    return "CANCELADA";
  }
  if (e.confirmacao === "PENDENTE") return pendenteVencida(e, agora) ? "EXPIRADA" : "PENDENTE_CONFIRMACAO";
  return "CONFIRMADA"; // CONFIRMADA pelo Marcelo, ou visita da equipe
}

/**
 * Quando o estado visível mudou pela última vez: a expiração calculada conta a partir do `expiraEm` (o job pode ainda não ter
 * gravado nada); nos demais casos, a coluna `statusAtualizadoEm` e, se nunca mudou desde a criação, `atualizadoEm`.
 */
export function statusAtualizadoVisivel(e: EstadoDoEvento & { statusAtualizadoEm: Date | null; atualizadoEm: Date }, agora: Date): Date {
  if (pendenteVencida(e, agora)) return e.expiraEm!;
  return e.statusAtualizadoEm ?? e.atualizadoEm;
}

// ---------------------------------------------------------------------------------------------------------------------
// A tela da Agenda enxerga a confirmação pela MESMA regra de leitura da API
// ---------------------------------------------------------------------------------------------------------------------

export type SituacaoNaTela = { situacao: "A_CONFIRMAR" | "VENCIDA" | "CONFIRMADA" | "RECUSADA"; rotulo: string };

/**
 * Como a tela mostra a confirmação de uma visita do agente. É a mesma regra do contrato (`statusVisitaParaAgente`): reserva com prazo
 * vencido aparece como "Vencida" NA HORA, sem esperar o job que arruma o estado gravado. Visita da equipe (sem confirmação), cancelada
 * ou realizada: `null` (a tela mostra só a situação comum do compromisso).
 */
export function situacaoDaConfirmacaoNaTela(e: EstadoDoEvento, agora: Date): SituacaoNaTela | null {
  if (e.confirmacao === null) return null;
  switch (statusVisitaParaAgente(e, agora)) {
    case "PENDENTE_CONFIRMACAO":
      return { situacao: "A_CONFIRMAR", rotulo: "A confirmar" };
    case "EXPIRADA":
      return { situacao: "VENCIDA", rotulo: "Vencida" };
    case "RECUSADA":
      return { situacao: "RECUSADA", rotulo: "Recusada" };
    case "CONFIRMADA":
      return { situacao: "CONFIRMADA", rotulo: "Confirmada" };
    default:
      return null;
  }
}
