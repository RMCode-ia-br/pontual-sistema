/**
 * Janelas de visita que o AGENTE de atendimento pode oferecer e marcar (Fase 8-A4, decisões 208 a 211). Funções puras: nada de
 * banco, relógio ou fuso do servidor. O "dia" e a "hora" são os de São Paulo; o `agora` entra por parâmetro.
 *
 * Regras (só da chave do agente; o Marcelo e a equipe marcam à mão a qualquer hora, direto na Agenda):
 * - segunda a sexta, no expediente da semana, SEM o almoço; sábado e domingo nunca; férias coletivas não bloqueiam (decisão 193);
 * - fora de feriado e de bloqueio de agenda (Carnaval...), que chegam como `bloqueios` (as linhas de `Feriado` com a marca
 *   "bloqueia visita marcada pelo agente" ligada);
 * - ano sem calendário de feriados cadastrado = sem horário (decisão 205);
 * - só a partir do DIA ÚTIL SEGUINTE ao pedido (sexta à tarde pede segunda; feriado e bloqueio contam como dia não útil), ou, se a
 *   configuração trouxer minutos de antecedência, a partir de `agora + antecedência`;
 * - com FOLGA mínima de minutos de EXPEDIENTE (descontado o almoço) entre o pedido e o início: pedido às 21h de segunda para as 8h
 *   de terça deixa o Marcelo sem tempo de ver, então o primeiro horário de terça passa a ser 10h (decisão 209);
 * - sem horário já ocupado, reservado por visita pendente de qualquer conversa, nem ocupado no Google (`ocupadosExternos`,
 *   hoje sempre vazio: a 8-A5 só pluga).
 */
import { diaDaSemana, minutosDoHorario, partesLocais, sobrepoe, type Intervalo } from "./agenda";
import { diferencaEmDias, somarDias } from "./calendario";
import { instanteDeDataHoraLocal } from "../formatadores";

/** Um dia (ou período, inclusive) de calendário "aaaa-mm-dd" em que o agente não oferece visita. */
export type PeriodoDeBloqueio = { data: string; dataFim?: string | null };

export type ConfigVisita = {
  horarioSemanaInicio: string | null;
  horarioSemanaFim: string | null;
  /** Sem visita do agente neste intervalo ("HH:MM"); os dois vazios (ou fora do expediente) = sem pausa de almoço. */
  almocoInicio: string | null;
  almocoFim: string | null;
  duracaoMin: number;
  /** Intervalo entre os horários oferecidos, contado do início de cada período (expediente da manhã e da tarde). */
  passoMin: number;
  /** Vazio = a partir do dia útil seguinte (regra do Marcelo). Com valor: a partir de `agora + antecedência`. */
  antecedenciaMin: number | null;
  folgaMinimaMin: number;
};

export const LIMITE_DE_DIAS_DA_CONSULTA = 31;
const MAXIMO_DE_DIAS_ADIANTE = 400;

/** Os períodos de trabalho do dia em minutos desde a meia-noite: o expediente da semana menos o almoço. */
export function periodosDeExpediente(cfg: Pick<ConfigVisita, "horarioSemanaInicio" | "horarioSemanaFim" | "almocoInicio" | "almocoFim">): { inicioMin: number; fimMin: number }[] {
  const inicio = minutosDoHorario(cfg.horarioSemanaInicio);
  const fim = minutosDoHorario(cfg.horarioSemanaFim);
  if (inicio === null || fim === null || fim <= inicio) return [];
  const aIni = minutosDoHorario(cfg.almocoInicio);
  const aFim = minutosDoHorario(cfg.almocoFim);
  if (aIni !== null && aFim !== null && inicio < aIni && aIni < aFim && aFim < fim) {
    return [
      { inicioMin: inicio, fimMin: aIni },
      { inicioMin: aFim, fimMin: fim },
    ];
  }
  return [{ inicioMin: inicio, fimMin: fim }];
}

/** Todas as datas dos bloqueios, num conjunto. Um bloqueio com mais de um ano é erro de cadastro: recusado em voz alta. */
export function diasBloqueados(bloqueios: readonly PeriodoDeBloqueio[]): Set<string> {
  const datas = new Set<string>();
  for (const b of bloqueios) {
    const fim = b.dataFim && b.dataFim > b.data ? b.dataFim : b.data;
    // Bloqueio cadastrado com mais de um ano (o cadastro já recusa): vale só o primeiro ano, nunca derruba a disponibilidade com erro.
    const ate = diferencaEmDias(b.data, fim) > 366 ? somarDias(b.data, 366) : fim;
    for (let d = b.data; d <= ate; d = somarDias(d, 1)) datas.add(d);
  }
  return datas;
}

/** Segunda a sexta que não seja bloqueio de agenda nem feriado marcado como bloqueio. */
export function ehDiaUtilDoAgente(data: string, bloqueados: ReadonlySet<string>): boolean {
  const dia = diaDaSemana(data);
  return dia !== 0 && dia !== 6 && !bloqueados.has(data);
}

/** O primeiro dia útil do agente DEPOIS de `data` (a própria data nunca conta). */
export function proximoDiaUtilDoAgente(data: string, bloqueados: ReadonlySet<string>): string {
  let d = data;
  for (let i = 0; i < MAXIMO_DE_DIAS_ADIANTE; i++) {
    d = somarDias(d, 1);
    if (ehDiaUtilDoAgente(d, bloqueados)) return d;
  }
  throw new RangeError("Nenhum dia útil à frente: confira os bloqueios de agenda.");
}

const minutosEntre = (aIni: number, aFim: number, bIni: number, bFim: number) => Math.max(0, Math.min(aFim, bFim) - Math.max(aIni, bIni));

/** Minutos de EXPEDIENTE (dia útil do agente, sem o almoço) dentro de [de, ate). Antes de `de` ou depois de `ate` nada conta. */
export function minutosDeExpedienteEntre(de: Date, ate: Date, cfg: ConfigVisita, bloqueados: ReadonlySet<string>): number {
  if (ate.getTime() <= de.getTime()) return 0;
  const periodos = periodosDeExpediente(cfg);
  if (periodos.length === 0) return 0;
  const a = partesLocais(de);
  const b = partesLocais(ate);
  let total = 0;
  for (let d = a.data, guarda = 0; d <= b.data && guarda < MAXIMO_DE_DIAS_ADIANTE; d = somarDias(d, 1), guarda++) {
    if (!ehDiaUtilDoAgente(d, bloqueados)) continue;
    const ini = d === a.data ? a.minutos : 0;
    const fim = d === b.data ? b.minutos : 24 * 60;
    for (const p of periodos) total += minutosEntre(ini, fim, p.inicioMin, p.fimMin);
  }
  return total;
}

/** Por que um início NÃO pode ser marcado pelo agente (o conflito com outra visita é outro assunto: 409). */
export type MotivoDoInicioRecusado =
  | "DIA_SEM_VISITA" // sábado, domingo, feriado, bloqueio de agenda ou ano sem calendário
  | "FORA_DO_HORARIO" // não é um horário de visita (fora do expediente, no almoço, ou fora do passo)
  | "ANTECEDENCIA" // antes do dia útil seguinte (ou da antecedência configurada)
  | "FOLGA"; // sem a folga mínima de expediente até o início

type EntradaDaRegra = {
  cfg: ConfigVisita;
  agora: Date;
  bloqueios: readonly PeriodoDeBloqueio[];
  /** Anos (2026...) com ao menos um feriado do tipo FERIADO ativo. Ano fora da lista = agenda sem calendário (decisão 205). */
  anosComCalendario: readonly number[];
};

/** Horários de início possíveis num dia (HH:MM em minutos), antes das regras do pedido: passo contado do início de cada período. */
function iniciosPossiveisDoDia(cfg: ConfigVisita): number[] {
  const inicios: number[] = [];
  if (!Number.isInteger(cfg.duracaoMin) || cfg.duracaoMin <= 0 || !Number.isInteger(cfg.passoMin) || cfg.passoMin <= 0) return inicios;
  for (const p of periodosDeExpediente(cfg)) {
    for (let m = p.inicioMin; m + cfg.duracaoMin <= p.fimMin; m += cfg.passoMin) inicios.push(m);
  }
  return inicios;
}

function horarioDosMinutos(m: number): string {
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** Primeiro DIA em que o agente pode marcar (regra do dia seguinte). Nulo quando a configuração usa minutos de antecedência. */
export function dataMinimaDoAgente(agora: Date, cfg: ConfigVisita, bloqueados: ReadonlySet<string>): string | null {
  if (cfg.antecedenciaMin !== null) return null;
  return proximoDiaUtilDoAgente(partesLocais(agora).data, bloqueados);
}

/**
 * O início cumpre as regras do agente? Devolve o motivo da recusa ou null. Não olha ocupação (conflito é 409).
 * Usada pela disponibilidade (`janelasDeVisita`) e pelo `POST /visitas`/remarcar: uma só régua para oferecer e para aceitar.
 */
export function motivoDoInicioRecusado(inicio: Date, e: EntradaDaRegra): MotivoDoInicioRecusado | null {
  return avaliarInicio(inicio, e, diasBloqueados(e.bloqueios));
}

function avaliarInicio(inicio: Date, e: EntradaDaRegra, bloqueados: ReadonlySet<string>): MotivoDoInicioRecusado | null {
  const local = partesLocais(inicio);
  if (!ehDiaUtilDoAgente(local.data, bloqueados) || !e.anosComCalendario.includes(Number(local.data.slice(0, 4)))) return "DIA_SEM_VISITA";
  if (!iniciosPossiveisDoDia(e.cfg).includes(local.minutos)) return "FORA_DO_HORARIO";
  if (inicio.getTime() <= e.agora.getTime()) return "ANTECEDENCIA";
  const minimo = dataMinimaDoAgente(e.agora, e.cfg, bloqueados);
  if (minimo !== null) {
    if (local.data < minimo) return "ANTECEDENCIA";
  } else if (inicio.getTime() < e.agora.getTime() + (e.cfg.antecedenciaMin ?? 0) * 60_000) {
    return "ANTECEDENCIA";
  }
  if (minutosDeExpedienteEntre(e.agora, inicio, e.cfg, bloqueados) < e.cfg.folgaMinimaMin) return "FOLGA";
  return null;
}

/**
 * As janelas livres de visita entre `de` e `ate` (datas "aaaa-mm-dd", inclusive, no máximo 31 dias). `ocupados` traz o que já
 * ocupa a agenda NO MOMENTO (a pendente vencida não entra: nunca bloqueia) e `ocupadosExternos` o que está ocupado fora do
 * Pontual (Google, 8-A5; hoje vazio). Lança `RangeError` para período inválido ou longo demais (a rota responde 422).
 */
export function janelasDeVisita(e: EntradaDaRegra & { de: string; ate: string; ocupados: readonly Intervalo[]; ocupadosExternos?: readonly Intervalo[] }): Intervalo[] {
  const dias = diferencaEmDias(e.de, e.ate) + 1; // lança RangeError se a data for inválida
  if (dias < 1) throw new RangeError("`ate` não pode ser antes de `de`.");
  if (dias > LIMITE_DE_DIAS_DA_CONSULTA) throw new RangeError(`O período vai de no máximo ${LIMITE_DE_DIAS_DA_CONSULTA} dias.`);
  const ocupacoes = [...e.ocupados, ...(e.ocupadosExternos ?? [])];
  const inicios = iniciosPossiveisDoDia(e.cfg);
  const bloqueados = diasBloqueados(e.bloqueios);
  const janelas: Intervalo[] = [];
  for (let i = 0; i < dias; i++) {
    const data = somarDias(e.de, i);
    for (const m of inicios) {
      const inicio = instanteDeDataHoraLocal(data, horarioDosMinutos(m));
      if (!inicio) continue;
      if (avaliarInicio(inicio, e, bloqueados) !== null) continue;
      const janela = { inicio, fim: new Date(inicio.getTime() + e.cfg.duracaoMin * 60_000) };
      if (ocupacoes.some((o) => sobrepoe(janela, o))) continue;
      janelas.push(janela);
    }
  }
  return janelas;
}

/** Compara a cidade do pedido com a da empresa, sem acento, sem maiúsculas e sem espaço nas pontas. */
export function mesmaCidade(a: string, b: string): boolean {
  const limpa = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
  return limpa(a) !== "" && limpa(a) === limpa(b);
}
