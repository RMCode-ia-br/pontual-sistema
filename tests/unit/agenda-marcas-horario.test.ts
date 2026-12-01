import { describe, expect, it } from "vitest";

import { marcasDaEdicaoDeHorario, type SituacaoDoEvento } from "@/lib/dominio/agenda";
import { estadoParaLeitura, situacaoDaConfirmacaoNaTela, statusAtualizadoParaLeitura, statusVisitaParaAgente } from "@/lib/dominio/reserva-visita";

const em = (texto: string) => new Date(`${texto}:00-03:00`);
const agora = em("2026-12-02T12:00");
const ANTES = (status: SituacaoDoEvento) => ({ inicio: em("2026-12-10T09:00"), fim: em("2026-12-10T10:00"), status });

describe("edição de horário pelo formulário comum: o que fica marcado para o agente (marcasDaEdicaoDeHorario)", () => {
  it("mudar o INÍCIO de um compromisso em aberto é remarcar: REMARCADO e statusAtualizadoEm", () => {
    for (const status of ["AGENDADO", "CONFIRMADO", "REMARCADO"] as const) {
      expect(marcasDaEdicaoDeHorario(ANTES(status), { inicio: em("2026-12-10T10:00"), fim: em("2026-12-10T11:00") }, agora), status).toEqual({ status: "REMARCADO", statusAtualizadoEm: agora });
    }
  });

  it("mudar só a DURAÇÃO (o fim) também marca statusAtualizadoEm, sem mudar a situação", () => {
    expect(marcasDaEdicaoDeHorario(ANTES("AGENDADO"), { inicio: em("2026-12-10T09:00"), fim: em("2026-12-10T10:30") }, agora)).toEqual({ statusAtualizadoEm: agora });
  });

  it("sem mudança de horário (editou só o texto): nada é marcado", () => {
    expect(marcasDaEdicaoDeHorario(ANTES("AGENDADO"), { inicio: em("2026-12-10T09:00"), fim: em("2026-12-10T10:00") }, agora)).toEqual({});
  });

  it("compromisso encerrado (realizado, cancelado, não compareceu) não é remarcado nem marcado", () => {
    for (const status of ["REALIZADO", "CANCELADO", "NAO_COMPARECEU"] as const) {
      expect(marcasDaEdicaoDeHorario(ANTES(status), { inicio: em("2026-12-11T09:00"), fim: em("2026-12-11T10:00") }, agora), status).toEqual({});
    }
  });
});

describe("visita EXCLUÍDA: para o agente vale como CANCELADA (estadoParaLeitura)", () => {
  const excluida = em("2026-12-02T11:30");
  const futuro = em("2026-12-02T13:00");

  it("qualquer estado gravado, com deletadoEm, é lido como cancelado, sem confirmação nem prazo", () => {
    for (const [status, confirmacao, expiraEm] of [
      ["AGENDADO", "PENDENTE", futuro],
      ["AGENDADO", "CONFIRMADA", null],
      ["REMARCADO", null, null],
      ["REALIZADO", "CONFIRMADA", null],
    ] as const) {
      const lido = estadoParaLeitura({ status, confirmacao, expiraEm, deletadoEm: excluida });
      expect(lido, `${status}/${confirmacao}`).toEqual({ status: "CANCELADO", confirmacao: null, expiraEm: null });
      expect(statusVisitaParaAgente(lido, agora)).toBe("CANCELADA");
      expect(situacaoDaConfirmacaoNaTela(lido, agora)).toBeNull(); // a tela não mostra selo de confirmação
    }
  });

  it("sem exclusão, o estado gravado vale (inclusive a pendente vencida)", () => {
    expect(estadoParaLeitura({ status: "AGENDADO", confirmacao: "PENDENTE", expiraEm: futuro, deletadoEm: null })).toEqual({ status: "AGENDADO", confirmacao: "PENDENTE", expiraEm: futuro });
    expect(statusVisitaParaAgente(estadoParaLeitura({ status: "AGENDADO", confirmacao: "PENDENTE", expiraEm: em("2026-12-02T11:00") }), agora)).toBe("EXPIRADA");
  });

  it("o statusAtualizadoEm da excluída é o instante da exclusão, se for depois do que estava gravado", () => {
    const gravado = em("2026-12-02T09:00");
    const base = { status: "AGENDADO" as const, confirmacao: "CONFIRMADA" as const, expiraEm: null, atualizadoEm: em("2026-12-01T08:00") };
    expect(statusAtualizadoParaLeitura({ ...base, statusAtualizadoEm: gravado, deletadoEm: excluida }, agora)).toEqual(excluida);
    expect(statusAtualizadoParaLeitura({ ...base, statusAtualizadoEm: null, deletadoEm: excluida }, agora)).toEqual(excluida);
    // Se a exclusão já gravou statusAtualizadoEm igual ou depois, vale o maior.
    expect(statusAtualizadoParaLeitura({ ...base, statusAtualizadoEm: em("2026-12-02T11:45"), deletadoEm: excluida }, agora)).toEqual(em("2026-12-02T11:45"));
    // Sem exclusão: como antes (a coluna, ou a criação).
    expect(statusAtualizadoParaLeitura({ ...base, statusAtualizadoEm: gravado, deletadoEm: null }, agora)).toEqual(gravado);
    expect(statusAtualizadoParaLeitura({ ...base, statusAtualizadoEm: null }, agora)).toEqual(base.atualizadoEm);
  });
});
