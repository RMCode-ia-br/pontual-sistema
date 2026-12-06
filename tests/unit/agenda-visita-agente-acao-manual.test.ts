import { describe, expect, it } from "vitest";
import { motivoDeBloqueioDaAcaoManual } from "@/lib/dominio/agenda";

const inicio = new Date("2030-03-04T13:00:00Z");
const fim = new Date("2030-03-04T14:00:00Z");
const base = { tipo: "VISITA_TECNICA", projetoId: "p1", clienteId: "c1", inicio, fim };

const agentePendente = { ...base, origem: "AGENTE_WHATSAPP" as const, confirmacao: "PENDENTE" as const };
const agenteConfirmada = { ...base, origem: "AGENTE_WHATSAPP" as const, confirmacao: "CONFIRMADA" as const };
const equipe = { ...base, origem: "MANUAL" as const, confirmacao: null };

describe("proteção da visita do agente nas ações manuais da agenda", () => {
  it("visita da equipe: nada é bloqueado", () => {
    expect(motivoDeBloqueioDaAcaoManual(equipe, { tipo: "SITUACAO", para: "CONFIRMADO" })).toBeNull();
    expect(motivoDeBloqueioDaAcaoManual(equipe, { tipo: "EDITAR", novo: { ...base, tipo: "REUNIAO", projetoId: null, inicio: fim, fim: new Date("2030-03-04T15:00:00Z") } })).toBeNull();
  });

  it("reserva pendente do agente: só cancelar; confirmar, realizar e outras situações têm ação própria", () => {
    expect(motivoDeBloqueioDaAcaoManual(agentePendente, { tipo: "SITUACAO", para: "CANCELADO" })).toBeNull();
    for (const para of ["CONFIRMADO", "REALIZADO", "AGENDADO", "REMARCADO", "NAO_COMPARECEU"] as const) {
      expect(motivoDeBloqueioDaAcaoManual(agentePendente, { tipo: "SITUACAO", para })).toMatch(/aguarda confirmação/);
    }
  });

  it("visita do agente já confirmada muda de situação normalmente", () => {
    expect(motivoDeBloqueioDaAcaoManual(agenteConfirmada, { tipo: "SITUACAO", para: "REALIZADO" })).toBeNull();
  });

  it("horário da reserva pendente não muda; confirmada pode mudar de horário", () => {
    const outro = { ...base, inicio: fim, fim: new Date("2030-03-04T15:00:00Z") };
    expect(motivoDeBloqueioDaAcaoManual(agentePendente, { tipo: "EDITAR", novo: outro })).toMatch(/horário não muda/);
    expect(motivoDeBloqueioDaAcaoManual(agentePendente, { tipo: "EDITAR", novo: base })).toBeNull(); // só observação
    expect(motivoDeBloqueioDaAcaoManual(agenteConfirmada, { tipo: "EDITAR", novo: outro })).toBeNull();
  });

  it("visita do agente nunca muda de tipo, de projeto nem de cliente", () => {
    for (const antes of [agentePendente, agenteConfirmada]) {
      expect(motivoDeBloqueioDaAcaoManual(antes, { tipo: "EDITAR", novo: { ...base, tipo: "REUNIAO" } })).toMatch(/tipo/);
      expect(motivoDeBloqueioDaAcaoManual(antes, { tipo: "EDITAR", novo: { ...base, projetoId: "p2" } })).toMatch(/projeto/);
      expect(motivoDeBloqueioDaAcaoManual(antes, { tipo: "EDITAR", novo: { ...base, clienteId: "c2" } })).toMatch(/cliente/);
      expect(motivoDeBloqueioDaAcaoManual(antes, { tipo: "EDITAR", novo: { ...base, projetoId: null } })).toMatch(/projeto/);
    }
  });
});
