import { describe, expect, it } from "vitest";

import type { SituacaoDoEvento } from "@/lib/dominio/agenda";
import { janelasDeVisita, type ConfigVisita } from "@/lib/dominio/janelas-visita";
import {
  ALFABETO_DO_CODIGO,
  calcularReserva,
  codigoValido,
  gerarCodigoDeConfirmacao,
  lembreteDaReserva,
  normalizarCodigo,
  ocupaNoMomento,
  pendenteVencida,
  prazoDaReserva,
  situacaoDaConfirmacaoNaTela,
  statusAtualizadoVisivel,
  statusVisitaParaAgente,
  visitaEmAberto,
  type EstadoDoEvento,
  type SituacaoDaConfirmacao,
} from "@/lib/dominio/reserva-visita";

const CFG: ConfigVisita = { horarioSemanaInicio: "08:00", horarioSemanaFim: "18:00", almocoInicio: "11:30", almocoFim: "13:30", duracaoMin: 60, passoMin: 60, antecedenciaMin: null, folgaMinimaMin: 120 };
const em = (texto: string) => new Date(`${texto}:00-03:00`);
const reserva = (agora: string, inicio: string, extra: Partial<Parameters<typeof calcularReserva>[0]> = {}) =>
  calcularReserva({ agora: em(agora), inicio: em(inicio), cfg: CFG, bloqueios: [], ...extra });
const iso = (d: Date | null) => (d ? d.toLocaleString("sv-SE", { timeZone: "America/Sao_Paulo" }).replace(" ", "T").slice(0, 16) : null);

describe("prazo e lembrete da reserva", () => {
  it("pedido de noite (segunda 21h) para terça 10h: vale até o início da visita e o lembrete cai na abertura do expediente", () => {
    const r = reserva("2026-12-07T21:00", "2026-12-08T10:00");
    expect(iso(r.expiraEm)).toBe("2026-12-08T10:00"); // nunca passa do início da visita
    expect(iso(r.lembreteApos)).toBe("2026-12-08T08:00"); // o ponto médio (3h30 da madrugada) é empurrado para o início do expediente
  });

  it("pedido à tarde para as 8h do dia seguinte: o lembrete vai para o fim do expediente do pedido", () => {
    const r = reserva("2026-12-08T15:00", "2026-12-09T08:00");
    expect(iso(r.expiraEm)).toBe("2026-12-09T08:00");
    expect(iso(r.lembreteApos)).toBe("2026-12-08T18:00");
  });

  it("sem como lembrar antes do prazo: lembrete nulo (pedido às 21h, visita às 8h)", () => {
    const r = reserva("2026-12-07T21:00", "2026-12-08T08:00");
    expect(iso(r.expiraEm)).toBe("2026-12-08T08:00");
    expect(r.lembreteApos).toBeNull();
  });

  it("sexta à tarde para segunda de manhã: vale até segunda no início da visita", () => {
    const r = reserva("2026-12-04T15:00", "2026-12-07T09:00");
    expect(iso(r.expiraEm)).toBe("2026-12-07T09:00");
    expect(iso(r.lembreteApos)).toBe("2026-12-04T18:00");
  });

  it("sexta à tarde para terça à tarde: vale até segunda no fim do expediente", () => {
    const r = reserva("2026-12-04T15:00", "2026-12-08T14:30");
    expect(iso(r.expiraEm)).toBe("2026-12-07T18:00");
    expect(iso(r.lembreteApos)).toBe("2026-12-04T18:00");
  });

  it("segunda de manhã para quarta à tarde: vale até terça no fim do expediente", () => {
    const r = reserva("2026-12-07T10:00", "2026-12-09T15:30");
    expect(iso(r.expiraEm)).toBe("2026-12-08T18:00");
    expect(iso(r.lembreteApos)).toBe("2026-12-07T18:00");
  });

  it("lembrete no meio do prazo quando o ponto médio já cai no expediente", () => {
    const r = reserva("2026-12-08T09:00", "2026-12-08T14:30"); // antecedência curta configurada: mesmo dia
    expect(iso(r.expiraEm)).toBe("2026-12-08T14:30");
    expect(iso(r.lembreteApos)).toBe("2026-12-08T11:45"); // o almoço conta como horário de trabalho
  });

  it("Carnaval conta como dia não útil: sexta antes do Carnaval, visita na quinta 11/02", () => {
    const r = reserva("2027-02-05T15:00", "2027-02-11T09:00", { bloqueios: [{ data: "2027-02-06", dataFim: "2027-02-10" }] });
    expect(iso(r.expiraEm)).toBe("2027-02-11T09:00");
    expect(iso(r.lembreteApos)).toBe("2027-02-05T18:00"); // o ponto médio cai numa segunda de Carnaval
  });

  it("o prazo nunca passa do início, nunca é anterior ao pedido, e o lembrete fica entre os dois", () => {
    let conferidos = 0;
    for (let h = 0; h < 24 * 24; h += 7) {
      const agora = new Date(em("2026-12-01T00:00").getTime() + h * 3_600_000);
      for (const j of janelasDeVisita({ cfg: CFG, agora, bloqueios: [{ data: "2026-12-25" }, { data: "2027-01-01" }], anosComCalendario: [2026, 2027], de: "2026-12-01", ate: "2026-12-31", ocupados: [] })) {
        const r = calcularReserva({ agora, inicio: j.inicio, cfg: CFG, bloqueios: [{ data: "2026-12-25" }, { data: "2027-01-01" }] });
        expect(r.expiraEm.getTime(), `${agora.toISOString()} → ${j.inicio.toISOString()}`).toBeLessThanOrEqual(j.inicio.getTime());
        expect(r.expiraEm.getTime()).toBeGreaterThan(agora.getTime());
        if (r.lembreteApos) {
          expect(r.lembreteApos.getTime()).toBeGreaterThan(agora.getTime());
          expect(r.lembreteApos.getTime()).toBeLessThan(r.expiraEm.getTime());
        }
        conferidos++;
      }
    }
    expect(conferidos).toBeGreaterThan(500);
  });

  it("início no passado ou em configuração estranha: o prazo cai no início (nunca um prazo já vencido)", () => {
    expect(iso(prazoDaReserva({ agora: em("2026-12-08T12:00"), inicio: em("2026-12-08T09:00"), cfg: CFG, bloqueios: [] }))).toBe("2026-12-08T09:00");
    expect(iso(prazoDaReserva({ agora: em("2026-12-07T12:00"), inicio: em("2026-12-09T09:00"), cfg: { ...CFG, horarioSemanaFim: null }, bloqueios: [] }))).toBe("2026-12-09T09:00");
    expect(lembreteDaReserva({ criadaEm: em("2026-12-08T12:00"), expiraEm: em("2026-12-08T12:00"), cfg: CFG, bloqueios: [] })).toBeNull();
  });
});

describe("código de confirmação", () => {
  it("alfabeto sem 0, O, 1, I e L (31 símbolos)", () => {
    expect(ALFABETO_DO_CODIGO).toHaveLength(31);
    for (const ruim of "01OIL") expect(ALFABETO_DO_CODIGO).not.toContain(ruim);
  });

  it("todo código gerado tem 5 caracteres válidos, nunca começa com OK, NAO ou SEM, e não repete os em uso", () => {
    let semente = 12345;
    const sortear = (n: number) => {
      semente = (semente * 1103515245 + 12345) % 2147483648;
      return semente % n;
    };
    const emUso = new Set<string>();
    for (let i = 0; i < 3000; i++) {
      const c = gerarCodigoDeConfirmacao(sortear, emUso);
      expect(c).toMatch(/^[A-HJ-KM-NP-Z2-9]{5}$/);
      expect(codigoValido(c)).toBe(true);
      expect(/^(OK|NAO|SEM)/.test(c)).toBe(false);
      expect(emUso.has(c)).toBe(false);
      emUso.add(c);
    }
  });

  it("recusa o prefixo SEM e o código em uso, sorteando de novo", () => {
    const idx = (texto: string) => [...texto].map((ch) => ALFABETO_DO_CODIGO.indexOf(ch));
    const fila = [...idx("SEM23"), ...idx("K7M2P"), ...idx("K7M2P"), ...idx("ZZ234")];
    const sortear = () => fila.shift()!;
    expect(gerarCodigoDeConfirmacao(sortear, new Set(["K7M2P"]))).toBe("ZZ234"); // "SEM23" tem prefixo proibido e "K7M2P" já está em uso
  });

  it("sem código livre depois de muitas tentativas, falha em voz alta", () => {
    expect(() => gerarCodigoDeConfirmacao(() => 0, new Set(["AAAAA"]))).toThrow();
  });

  it("valida o formato do banco e normaliza o que o Marcelo digita", () => {
    expect(codigoValido("K7M2P")).toBe(true);
    expect(codigoValido("SEM23")).toBe(false);
    expect(codigoValido("OK123")).toBe(false);
    expect(codigoValido("K7M0P")).toBe(false);
    expect(codigoValido("k7m2p")).toBe(false); // minúscula só depois de normalizar
    expect(normalizarCodigo(" k7m2p ")).toBe("K7M2P");
  });
});

describe("o estado que o agente enxerga (a leitura é a verdade)", () => {
  const agora = em("2026-12-02T12:00");
  const futuro = em("2026-12-02T13:00");
  const passado = em("2026-12-02T11:00");
  type Linha = [SituacaoDoEvento, SituacaoDaConfirmacao | null, Date | null, string, boolean, boolean];
  const TABELA: Linha[] = [
    // status do banco, confirmação, expiraEm, → status do contrato, ocupa o horário, em aberto
    ["AGENDADO", null, null, "CONFIRMADA", true, true], // visita da equipe: nasce firme
    ["REMARCADO", null, null, "CONFIRMADA", true, true],
    ["CONFIRMADO", null, null, "CONFIRMADA", true, true],
    ["AGENDADO", "PENDENTE", futuro, "PENDENTE_CONFIRMACAO", true, true],
    ["AGENDADO", "PENDENTE", passado, "EXPIRADA", false, false], // o job ainda não rodou: nunca bloqueia
    ["AGENDADO", "CONFIRMADA", null, "CONFIRMADA", true, true],
    ["CANCELADO", "RECUSADA", null, "RECUSADA", false, false],
    ["CANCELADO", "EXPIRADA", null, "EXPIRADA", false, false],
    ["CANCELADO", null, null, "CANCELADA", false, false],
    ["CANCELADO", "PENDENTE", futuro, "CANCELADA", false, false], // cancelou a pendente pelo PATCH
    ["NAO_COMPARECEU", null, null, "CANCELADA", false, false],
    ["REALIZADO", null, null, "REALIZADA", true, false],
    ["REALIZADO", "CONFIRMADA", null, "REALIZADA", true, false],
  ];

  it.each(TABELA)("%s + %s (expira %s) → %s; ocupa=%s; em aberto=%s", (status, confirmacao, expiraEm, esperado, ocupa, aberta) => {
    const e: EstadoDoEvento = { status, confirmacao, expiraEm };
    expect(statusVisitaParaAgente(e, agora)).toBe(esperado);
    expect(ocupaNoMomento(e, agora)).toBe(ocupa);
    expect(visitaEmAberto(e, agora)).toBe(aberta);
  });

  it("no instante exato do prazo a reserva já venceu (complementar a 'confirmar exige expiraEm > agora')", () => {
    const e: EstadoDoEvento = { status: "AGENDADO", confirmacao: "PENDENTE", expiraEm: agora };
    expect(pendenteVencida(e, agora)).toBe(true);
    expect(pendenteVencida(e, new Date(agora.getTime() - 1))).toBe(false);
  });

  it("statusAtualizadoEm visível: a expiração calculada conta a partir do prazo; senão a coluna, senão a criação", () => {
    const atualizadoEm = em("2026-12-01T10:00");
    const statusAtualizadoEm = em("2026-12-01T11:00");
    const vencida = { status: "AGENDADO" as const, confirmacao: "PENDENTE" as const, expiraEm: passado, statusAtualizadoEm, atualizadoEm };
    expect(statusAtualizadoVisivel(vencida, agora)).toEqual(passado);
    expect(statusAtualizadoVisivel({ ...vencida, expiraEm: futuro }, agora)).toEqual(statusAtualizadoEm);
    expect(statusAtualizadoVisivel({ ...vencida, expiraEm: futuro, statusAtualizadoEm: null }, agora)).toEqual(atualizadoEm);
  });
});

describe("a tela da Agenda usa a mesma regra de leitura (situacaoDaConfirmacaoNaTela)", () => {
  const agora = em("2026-12-02T12:00");
  const futuro = em("2026-12-02T13:00");
  const passado = em("2026-12-02T11:00");
  const nada: [SituacaoDoEvento, SituacaoDaConfirmacao | null, Date | null, string | null][] = [
    ["AGENDADO", null, null, null], // visita da equipe
    ["AGENDADO", "PENDENTE", futuro, "A_CONFIRMAR"],
    ["AGENDADO", "PENDENTE", passado, "VENCIDA"], // vencida NA HORA, sem o job
    ["REMARCADO", "PENDENTE", passado, "VENCIDA"],
    ["CANCELADO", "EXPIRADA", null, "VENCIDA"], // o job já arrumou: ela continua marcada como vencida
    ["AGENDADO", "CONFIRMADA", null, "CONFIRMADA"],
    ["CANCELADO", "RECUSADA", null, "RECUSADA"],
    ["CANCELADO", null, null, null],
    ["CANCELADO", "PENDENTE", futuro, null], // cancelada pela equipe
    ["REALIZADO", "CONFIRMADA", null, null],
  ];
  it.each(nada)("%s + %s (expira %s) → %s", (status, confirmacao, expiraEm, esperado) => {
    expect(situacaoDaConfirmacaoNaTela({ status, confirmacao, expiraEm }, agora)?.situacao ?? null).toBe(esperado);
  });
  it("o rótulo é o texto que a tela mostra", () => {
    expect(situacaoDaConfirmacaoNaTela({ status: "AGENDADO", confirmacao: "PENDENTE", expiraEm: passado }, agora)?.rotulo).toBe("Vencida");
    expect(situacaoDaConfirmacaoNaTela({ status: "AGENDADO", confirmacao: "PENDENTE", expiraEm: futuro }, agora)?.rotulo).toBe("A confirmar");
  });
});
