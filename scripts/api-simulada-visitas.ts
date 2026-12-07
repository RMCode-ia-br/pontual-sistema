/**
 * Visitas do SIMULADOR da API v1 (Fase 8-A4). Estado só em memória, sem banco: o agente roda o fluxo inteiro
 * (reserva pendente, confirmação e recusa pelo Marcelo, prazo vencido, consulta por `atualizadasDesde`) sem tocar no Pontual.
 *
 * Diferenças assumidas em relação à API real (o simulador é um brinquedo de teste, não uma cópia das regras de agenda):
 * não aplica feriados, bloqueios, almoço dentro de `POST /visitas`, antecedência de dia seguinte nem folga de 2 h no
 * `POST /visitas` (a disponibilidade oferece só dias depois de hoje, segunda a sexta); a reserva vale 24 h corridas.
 * Telefones são FALSOS: nenhum número real entra aqui.
 */
import { randomInt } from "node:crypto";

/** Telefone fictício do "responsável" (o celular de quem confirma). */
export const REMETENTE_AUTORIZADO = "5522900000001";
/** Telefone fictício do número do próprio agente/empresa: o servidor o recusa como remetente. */
export const NUMERO_DO_AGENTE = "5522900000002";

const TELEFONE_DO_CLIENTE = "5522999990000";
const CLIENTE_ID = "cm3x9k2a70001abcd1234efgh";
const PROJETO_ID = "cm3x9k2a70004abcd1234efgh";
const FUSO_MS = 3 * 3_600_000;
const UM_DIA_MS = 86_400_000;
const DURACAO_MS = 60 * 60_000;
const RESERVA_MS = 24 * 3_600_000;
/** Mesmo alfabeto do contrato: sem 0, O, 1, I, L. */
const ALFABETO = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const HORARIOS = [
  [8, 0],
  [9, 0],
  [10, 0],
  [13, 30],
  [14, 30],
  [15, 30],
  [16, 30],
] as const;
const ESTADOS_DO_CONTRATO = ["PENDENTE_CONFIRMACAO", "CONFIRMADA", "RECUSADA", "EXPIRADA", "CANCELADA", "REALIZADA"];

type Estado = "PENDENTE" | "CONFIRMADA" | "RECUSADA" | "EXPIRADA" | "CANCELADA" | "REALIZADA";
type Visita = {
  id: string;
  projetoId: string;
  origem: "AGENTE_WHATSAPP" | "MANUAL";
  inicio: number;
  fim: number;
  estado: Estado;
  atualizadaEm: number;
  codigo?: string;
  expiraEm?: number;
  lembreteApos?: number;
  lembreteEnviadoEm?: number;
  motivo?: string;
  presencaEm?: number;
};

type ErroVisita = { erro: { status: number; codigo: string; mensagem: string } };
export type SaidaVisita = { ok: Record<string, unknown> } | ErroVisita;

const erro = (status: number, codigo: string, mensagem: string): ErroVisita => ({ erro: { status, codigo, mensagem } });
const iso = (ms: number): string => `${new Date(ms - FUSO_MS).toISOString().slice(0, 19)}-03:00`;
const diaLocal = (ms: number): string => new Date(ms - FUSO_MS).toISOString().slice(0, 10);
const diaDaSemana = (ms: number): number => new Date(ms - FUSO_MS).getUTCDay();
const soDigitos = (t: string): string => t.replace(/\D/g, "");

function telefoneCanonico(t: string): string {
  const d = soDigitos(t);
  return d.length === 10 || d.length === 11 ? `55${d}` : d;
}

export function criarVisitasSimuladas(agora: () => number = Date.now) {
  const visitas = new Map<string, Visita>();
  let contador = 100;

  const vigente = (v: Visita, now: number): boolean => v.estado === "PENDENTE" && (v.expiraEm ?? 0) > now;
  const ocupa = (v: Visita, now: number): boolean => vigente(v, now) || v.estado === "CONFIRMADA";
  const contrato = (v: Visita, now: number): string => (v.estado === "PENDENTE" ? (vigente(v, now) ? "PENDENTE_CONFIRMACAO" : "EXPIRADA") : v.estado);
  const atualizadaEm = (v: Visita, now: number): number => (v.estado === "PENDENTE" && !vigente(v, now) ? (v.expiraEm ?? v.atualizadaEm) : v.atualizadaEm);

  function codigoNovo(now: number): string {
    for (;;) {
      const c = Array.from({ length: 5 }, () => ALFABETO[randomInt(ALFABETO.length)]).join("");
      if (c.startsWith("SEM")) continue;
      if ([...visitas.values()].some((v) => v.codigo === c && vigente(v, now))) continue;
      return c;
    }
  }

  function reservar(v: Visita, now: number) {
    v.estado = "PENDENTE";
    v.codigo = codigoNovo(now);
    v.expiraEm = now + RESERVA_MS;
    v.lembreteApos = now + RESERVA_MS / 2;
    v.lembreteEnviadoEm = undefined;
    v.motivo = undefined;
    v.atualizadaEm = now;
  }

  function semear(now: number) {
    const base = (id: string, inicio: string, origem: Visita["origem"], estado: Estado, codigo?: string): Visita => {
      const t = new Date(inicio).getTime();
      const v: Visita = { id, projetoId: PROJETO_ID, origem, inicio: t, fim: t + DURACAO_MS, estado, atualizadaEm: now };
      if (estado === "PENDENTE") Object.assign(v, { codigo, expiraEm: now + RESERVA_MS, lembreteApos: now + RESERVA_MS / 2 });
      visitas.set(id, v);
      return v;
    };
    base("cm3x9k2a70005abcd1234efgh", "2026-12-07T09:00:00-03:00", "AGENTE_WHATSAPP", "PENDENTE", "K7M2P"); // confirmarVisita
    base("cm3x9k2a70009abcd1234efgh", "2026-12-07T10:00:00-03:00", "AGENTE_WHATSAPP", "PENDENTE", "R4T9W"); // recusarVisita
    base("cm3x9k2a70010abcd1234efgh", "2026-12-08T08:00:00-03:00", "AGENTE_WHATSAPP", "CONFIRMADA"); // alterarVisita
    base("cm3x9k2a70012abcd1234efgh", "2026-12-08T09:00:00-03:00", "AGENTE_WHATSAPP", "PENDENTE", "H6B3Q"); // lembrete
    base("cm3x9k2a70013abcd1234efgh", "2026-12-08T10:00:00-03:00", "MANUAL", "CONFIRMADA"); // visita da equipe: 403 para o agente
  }
  semear(agora());

  function paraContrato(v: Visita, now: number): Record<string, unknown> {
    const status = contrato(v, now);
    const r: Record<string, unknown> = {
      id: v.id,
      projetoId: v.projetoId,
      ...(v.origem === "AGENTE_WHATSAPP" ? { clienteId: CLIENTE_ID, telefone: TELEFONE_DO_CLIENTE } : {}),
      inicio: iso(v.inicio),
      fim: iso(v.fim),
      status,
      origem: v.origem,
      statusAtualizadoEm: iso(atualizadaEm(v, now)),
    };
    if (status === "PENDENTE_CONFIRMACAO") {
      r.codigoConfirmacao = v.codigo;
      r.expiraEm = iso(v.expiraEm!);
      if (v.lembreteApos) r.lembreteConfirmacaoApos = iso(v.lembreteApos);
      if (v.lembreteEnviadoEm) r.lembreteConfirmacaoEnviadoEm = iso(v.lembreteEnviadoEm);
    }
    if (status === "RECUSADA" && v.motivo) r.motivoRecusa = v.motivo;
    if (v.presencaEm) r.presencaConfirmadaEm = iso(v.presencaEm);
    return r;
  }

  function disponibilidade(consulta: URLSearchParams): SaidaVisita {
    const now = agora();
    const de = consulta.get("de") ?? "";
    const ate = consulta.get("ate") ?? "";
    const dia = /^\d{4}-\d{2}-\d{2}$/;
    if (!dia.test(de) || !dia.test(ate)) return erro(422, "DADOS_INVALIDOS", "Dados inválidos. de e ate: informe datas no formato AAAA-MM-DD.");
    const t0 = new Date(`${de}T00:00:00-03:00`).getTime();
    const t1 = new Date(`${ate}T00:00:00-03:00`).getTime();
    if (Number.isNaN(t0) || Number.isNaN(t1) || t1 < t0 || (t1 - t0) / UM_DIA_MS + 1 > 31) return erro(422, "DADOS_INVALIDOS", "Dados inválidos. O período vai de `de` a `ate`, com no máximo 31 dias.");
    const cidade = consulta.get("cidade");
    const semAcento = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
    if (cidade !== null && semAcento(cidade) !== "macae") return { ok: { janelas: [] } };
    const hoje = diaLocal(now);
    const janelas: { inicio: string; fim: string }[] = [];
    for (let t = t0; t <= t1; t += UM_DIA_MS) {
      const d = diaLocal(t + 12 * 3_600_000);
      const semana = diaDaSemana(t + 12 * 3_600_000);
      if (semana === 0 || semana === 6 || d <= hoje) continue;
      for (const [h, m] of HORARIOS) {
        const inicio = new Date(`${d}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00-03:00`).getTime();
        const fim = inicio + DURACAO_MS;
        if ([...visitas.values()].some((v) => ocupa(v, now) && v.inicio < fim && inicio < v.fim)) continue;
        janelas.push({ inicio: iso(inicio), fim: iso(fim) });
      }
    }
    return { ok: { janelas } };
  }

  function listar(consulta: URLSearchParams): SaidaVisita {
    const now = agora();
    const data = consulta.get("data");
    const status = consulta.get("status");
    const desde = consulta.get("atualizadasDesde");
    const origem = consulta.get("origem");
    if (data === null && status === null && desde === null) return erro(422, "DADOS_INVALIDOS", "Dados inválidos. Informe ao menos um entre data, status e atualizadasDesde.");
    if (data !== null && !/^\d{4}-\d{2}-\d{2}$/.test(data)) return erro(422, "DADOS_INVALIDOS", "Dados inválidos. data: use AAAA-MM-DD.");
    if (status !== null && !ESTADOS_DO_CONTRATO.includes(status)) return erro(422, "DADOS_INVALIDOS", "Dados inválidos. status: valor desconhecido.");
    const desdeMs = desde === null ? null : new Date(desde).getTime();
    if (desdeMs !== null && Number.isNaN(desdeMs)) return erro(422, "DADOS_INVALIDOS", "Dados inválidos. atualizadasDesde: use data e hora ISO 8601.");
    const lista = [...visitas.values()]
      .filter((v) => (data === null ? true : diaLocal(v.inicio) === data))
      .filter((v) => (origem === null ? true : v.origem === origem))
      .filter((v) => (status === null ? true : contrato(v, now) === status))
      .filter((v) => (desdeMs === null ? true : atualizadaEm(v, now) >= desdeMs))
      .sort((a, b) => (desdeMs === null ? a.inicio - b.inicio : atualizadaEm(a, now) - atualizadaEm(b, now)))
      .slice(0, 200);
    return { ok: { visitas: lista.map((v) => paraContrato(v, now)) } };
  }

  /** A visita existe e é do agente (404/403); o resto das conferências é de cada operação. */
  function doAgente(id: string): Visita | ErroVisita {
    const v = visitas.get(id);
    if (!v) return erro(404, "NAO_ENCONTRADO", "Visita não encontrada.");
    if (v.origem !== "AGENTE_WHATSAPP") return erro(403, "VISITA_DE_OUTRA_ORIGEM", "Esta visita não foi criada pelo agente.");
    return v;
  }

  /** Conferência comum de confirmar e recusar: remetente, código e estado. Devolve `repetida` quando já estava feita. */
  function conferirResposta(v: Visita, corpo: { codigo: string; remetenteTelefone: string }, estadoFinal: Estado, now: number, motivo?: string): ErroVisita | "repetida" | null {
    if (telefoneCanonico(corpo.remetenteTelefone) !== REMETENTE_AUTORIZADO) return erro(403, "REMETENTE_NAO_AUTORIZADO", "Este telefone não é o de um responsável.");
    if ((v.codigo ?? "").toUpperCase() !== corpo.codigo.trim().toUpperCase()) return erro(422, "CODIGO_INVALIDO", "O código não é o desta visita.");
    if (v.estado === estadoFinal) {
      // Recusar de novo só devolve a mesma visita com o MESMO motivo da recusa original (omitido vale HORARIO_INDISPONIVEL).
      if (estadoFinal === "RECUSADA" && (motivo ?? "HORARIO_INDISPONIVEL") !== v.motivo) return erro(409, "VISITA_NAO_PENDENTE", "Esta visita já foi recusada por outro motivo.");
      return "repetida";
    }
    if (v.estado === "EXPIRADA" || (v.estado === "PENDENTE" && !vigente(v, now))) return erro(409, "VISITA_EXPIRADA", "O prazo de confirmação desta visita venceu.");
    if (v.estado !== "PENDENTE") return erro(409, "VISITA_NAO_PENDENTE", "Esta visita não está mais pendente.");
    return null;
  }

  function livre(inicio: number, fim: number, ignorar: string | null, now: number): boolean {
    return ![...visitas.values()].some((v) => v.id !== ignorar && ocupa(v, now) && v.inicio < fim && inicio < v.fim);
  }

  function conferirHorario(inicioTxt: string, fimTxt: string, ignorar: string | null, now: number): { inicio: number; fim: number } | ErroVisita {
    const inicio = new Date(inicioTxt).getTime();
    const fim = new Date(fimTxt).getTime();
    if (Number.isNaN(inicio) || Number.isNaN(fim) || inicio % 60_000 !== 0 || fim % 60_000 !== 0) return erro(422, "DADOS_INVALIDOS", "Dados inválidos. inicio e fim: sem segundos nem milissegundos (hora marcada, como na disponibilidade).");
    if (fim - inicio !== DURACAO_MS) return erro(422, "DADOS_INVALIDOS", "Dados inválidos. fim: precisa ser inicio mais 60 minutos.");
    const semana = diaDaSemana(inicio);
    if (semana === 0 || semana === 6) return erro(422, "DIA_SEM_VISITA", "Não há visita aos sábados e domingos.");
    if (!livre(inicio, fim, ignorar, now)) return erro(409, "HORARIO_INDISPONIVEL", "Este horário não está mais livre. Consulte a disponibilidade de novo.");
    return { inicio, fim };
  }

  function executar(operacao: string, params: Record<string, string>, corpo: Record<string, unknown>): SaidaVisita | null {
    const now = agora();
    if (operacao === "agendarVisita") {
      // Uma só visita aberta por pedido (a reserva vencida não conta): a segunda é 409, como na API. As visitas SEMEADAS de exemplo (todas no
      // mesmo projeto do exemplo) não contam; só as reservadas pelo próprio simulador (ids "sim...").
      if ([...visitas.values()].some((v) => v.id.startsWith("sim") && v.projetoId === String(corpo.projetoId) && ocupa(v, now))) return erro(409, "VISITA_JA_ABERTA", "Este pedido já tem uma visita aberta. Remarque ou cancele a visita atual em vez de marcar outra.");
      const h = conferirHorario(String(corpo.inicio), String(corpo.fim), null, now);
      if ("erro" in h) return h;
      contador += 1;
      const v: Visita = { id: `sim${String(contador).padStart(22, "0")}`, projetoId: String(corpo.projetoId), origem: "AGENTE_WHATSAPP", inicio: h.inicio, fim: h.fim, estado: "PENDENTE", atualizadaEm: now };
      reservar(v, now);
      visitas.set(v.id, v);
      return { ok: paraContrato(v, now) };
    }
    if (!["alterarVisita", "confirmarVisita", "recusarVisita", "marcarLembreteDeConfirmacaoEnviado"].includes(operacao)) return null;

    const achada = doAgente(params.visitaId!);
    if ("erro" in achada) return achada;
    const v = achada;

    if (operacao === "confirmarVisita" || operacao === "recusarVisita") {
      const confirmar = operacao === "confirmarVisita";
      const c = corpo as { codigo: string; remetenteTelefone: string; motivo?: string };
      const problema = conferirResposta(v, c, confirmar ? "CONFIRMADA" : "RECUSADA", now, c.motivo);
      if (problema && problema !== "repetida") return problema;
      if (problema !== "repetida") {
        v.estado = confirmar ? "CONFIRMADA" : "RECUSADA";
        v.atualizadaEm = now;
        if (!confirmar) v.motivo = c.motivo ?? "HORARIO_INDISPONIVEL";
      }
      return { ok: paraContrato(v, now) };
    }

    if (operacao === "marcarLembreteDeConfirmacaoEnviado") {
      if (v.estado === "EXPIRADA" || (v.estado === "PENDENTE" && !vigente(v, now))) return erro(409, "VISITA_EXPIRADA", "O prazo de confirmação desta visita venceu.");
      if (v.estado !== "PENDENTE") return erro(409, "VISITA_NAO_PENDENTE", "Esta visita não está mais pendente.");
      v.lembreteEnviadoEm ??= now;
      return { ok: paraContrato(v, now) };
    }

    // alterarVisita
    const aberta = v.estado === "CONFIRMADA" || vigente(v, now);
    if (!aberta) return erro(409, "VISITA_ENCERRADA", "Esta visita já foi encerrada.");
    const acao = corpo.acao;
    if (acao === "CANCELAR") {
      v.estado = "CANCELADA";
      v.atualizadaEm = now;
    } else if (acao === "CONFIRMAR_PRESENCA") {
      v.presencaEm = now;
    } else if (acao === "REMARCAR") {
      if (typeof corpo.novoInicio !== "string" || typeof corpo.novoFim !== "string") return erro(422, "DADOS_INVALIDOS", "Dados inválidos. REMARCAR exige novoInicio e novoFim.");
      const h = conferirHorario(corpo.novoInicio, corpo.novoFim, v.id, now);
      if ("erro" in h) return h;
      v.inicio = h.inicio;
      v.fim = h.fim;
      reservar(v, now);
    } else {
      return erro(422, "DADOS_INVALIDOS", "Dados inválidos. acao: valor desconhecido.");
    }
    return { ok: paraContrato(v, now) };
  }

  return {
    disponibilidade,
    listar,
    executar,
    /** Rota só do simulador: vence o prazo da reserva agora (o estado passa a EXPIRADA na leitura). */
    expirar(id: string): SaidaVisita {
      const v = visitas.get(id);
      if (!v) return erro(404, "NAO_ENCONTRADO", "Visita não encontrada.");
      if (v.estado === "PENDENTE") v.expiraEm = agora() - 1000;
      return { ok: paraContrato(v, agora()) };
    },
    /** Rota só do simulador: o Marcelo confirmou pela tela do Pontual (o agente descobre por `atualizadasDesde`). */
    confirmarPelaTela(id: string): SaidaVisita {
      const v = visitas.get(id);
      if (!v) return erro(404, "NAO_ENCONTRADO", "Visita não encontrada.");
      if (!vigente(v, agora())) return erro(409, "VISITA_NAO_PENDENTE", "Esta visita não está pendente.");
      v.estado = "CONFIRMADA";
      v.atualizadaEm = agora();
      return { ok: paraContrato(v, agora()) };
    },
  };
}
