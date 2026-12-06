import { describe, expect, it } from "vitest";

import { partesLocais, type Intervalo } from "@/lib/dominio/agenda";
import {
  diasBloqueados,
  ehDiaUtilDoAgente,
  janelasDeVisita,
  mesmaCidade,
  minutosDeExpedienteEntre,
  motivoDoInicioRecusado,
  periodosDeExpediente,
  proximoDiaUtilDoAgente,
  type ConfigVisita,
} from "@/lib/dominio/janelas-visita";

/** Horário combinado com o Marcelo (27/11/2026): segunda a sexta, 8h às 18h, almoço 11h30 às 13h30, visita de 60 minutos. */
const CFG: ConfigVisita = {
  horarioSemanaInicio: "08:00",
  horarioSemanaFim: "18:00",
  almocoInicio: "11:30",
  almocoFim: "13:30",
  duracaoMin: 60,
  passoMin: 60,
  antecedenciaMin: null,
  folgaMinimaMin: 120,
};
const ANOS = [2026, 2027, 2028];
/** "2026-12-07T21:00" (horário de Brasília) → instante. */
const em = (texto: string) => new Date(`${texto}:00-03:00`);
const rotulo = (j: Intervalo) => {
  const p = partesLocais(j.inicio);
  return `${p.data} ${String(Math.floor(p.minutos / 60)).padStart(2, "0")}:${String(p.minutos % 60).padStart(2, "0")}`;
};
const horas = (js: Intervalo[]) => js.map((j) => rotulo(j).slice(11));
const diasDe = (js: Intervalo[]) => [...new Set(js.map((j) => rotulo(j).slice(0, 10)))];
const base = { cfg: CFG, anosComCalendario: ANOS, bloqueios: [], ocupados: [] };
const DIA_TODO = ["08:00", "09:00", "10:00", "13:30", "14:30", "15:30", "16:30"];

describe("janelas de visita do agente", () => {
  it("segunda a sexta, de hora em hora a partir do início de cada período, sem o almoço", () => {
    // Terça 01/12 às 9h: quinta 03/12 tem o dia todo (de 8h a 10h, e de 13h30 a 16h30; 11h e 17h30 não cabem).
    const j = janelasDeVisita({ ...base, agora: em("2026-12-01T09:00"), de: "2026-12-03", ate: "2026-12-03" });
    expect(horas(j)).toEqual(DIA_TODO);
    expect(j.every((x) => x.fim.getTime() - x.inicio.getTime() === 60 * 60_000)).toBe(true);
  });

  it("sábado e domingo nunca têm visita", () => {
    const j = janelasDeVisita({ ...base, agora: em("2026-12-01T09:00"), de: "2026-12-03", ate: "2026-12-07" });
    expect(diasDe(j)).toEqual(["2026-12-03", "2026-12-04", "2026-12-07"]);
  });

  it("só a partir do dia útil seguinte e com folga de expediente: segunda às 21h, o primeiro horário de terça é 10h", () => {
    const j = janelasDeVisita({ ...base, agora: em("2026-12-07T21:00"), de: "2026-12-07", ate: "2026-12-08" });
    expect(diasDe(j)).toEqual(["2026-12-08"]); // o próprio dia do pedido nunca
    expect(horas(j)).toEqual(["10:00", "13:30", "14:30", "15:30", "16:30"]);
  });

  it("23h59 do último dia do mês (fuso de São Paulo): terça 01/12 começa às 10h", () => {
    const j = janelasDeVisita({ ...base, agora: em("2026-11-30T23:59"), de: "2026-11-30", ate: "2026-12-01" });
    expect(diasDe(j)).toEqual(["2026-12-01"]);
    expect(horas(j)[0]).toBe("10:00");
  });

  it("22h do último dia do ano: sexta 01/01 é feriado (bloqueio), então a primeira oferta é segunda 04/01 às 10h", () => {
    const j = janelasDeVisita({ ...base, agora: em("2026-12-31T22:00"), bloqueios: [{ data: "2027-01-01" }], de: "2026-12-31", ate: "2027-01-05" });
    expect(diasDe(j)).toEqual(["2027-01-04", "2027-01-05"]);
    expect(horas(j.filter((x) => rotulo(x).startsWith("2027-01-04")))).toEqual(["10:00", "13:30", "14:30", "15:30", "16:30"]);
    expect(horas(j.filter((x) => rotulo(x).startsWith("2027-01-05")))).toEqual(DIA_TODO);
  });

  it("sexta à tarde pede segunda (sábado, domingo e o próprio dia ficam de fora)", () => {
    const j = janelasDeVisita({ ...base, agora: em("2026-12-04T15:00"), de: "2026-12-04", ate: "2026-12-08" });
    expect(diasDe(j)).toEqual(["2026-12-07", "2026-12-08"]);
    expect(horas(j.filter((x) => rotulo(x).startsWith("2026-12-07")))).toEqual(DIA_TODO); // 3 h de expediente na sexta bastam
  });

  it("Carnaval (sábado a quarta de cinzas) conta como dia não útil: sexta à tarde pede quinta 11/02", () => {
    const j = janelasDeVisita({ ...base, agora: em("2027-02-05T15:00"), bloqueios: [{ data: "2027-02-06", dataFim: "2027-02-10" }], de: "2027-02-05", ate: "2027-02-12" });
    expect(diasDe(j)).toEqual(["2027-02-11", "2027-02-12"]);
  });

  it("ano sem calendário de feriados = sem horário (decisão 205)", () => {
    const j = janelasDeVisita({ ...base, agora: em("2026-12-31T22:00"), anosComCalendario: [2026], de: "2027-01-04", ate: "2027-01-08" });
    expect(j).toEqual([]);
  });

  it("horário ocupado, reservado ou ocupado fora do Pontual sai; encostar não é sobrepor", () => {
    const iv = (d: string, a: string, b: string): Intervalo => ({ inicio: em(`${d}T${a}`), fim: em(`${d}T${b}`) });
    const j = janelasDeVisita({
      ...base,
      agora: em("2026-12-01T09:00"),
      de: "2026-12-03",
      ate: "2026-12-03",
      ocupados: [iv("2026-12-03", "09:00", "10:00"), iv("2026-12-03", "14:00", "14:20"), iv("2026-12-03", "10:00", "10:30")],
      ocupadosExternos: [iv("2026-12-03", "08:00", "08:30")],
    });
    // 08:00 (Google), 09:00 (visita), 10:00 (começa dentro de 10:00-10:30), 13:30 (cobre 14:00-14:20) saem; 14:30 e o resto ficam.
    expect(horas(j)).toEqual(["14:30", "15:30", "16:30"]);
    const encostando = janelasDeVisita({ ...base, agora: em("2026-12-01T09:00"), de: "2026-12-03", ate: "2026-12-03", ocupados: [iv("2026-12-03", "10:00", "11:00")] });
    expect(horas(encostando)).toEqual(["08:00", "09:00", "13:30", "14:30", "15:30", "16:30"]); // 09:00-10:00 encosta em 10:00 e fica
  });

  it("antecedência em minutos, quando configurada, vale no lugar do dia seguinte", () => {
    const j = janelasDeVisita({ ...base, cfg: { ...CFG, antecedenciaMin: 24 * 60, folgaMinimaMin: 0 }, agora: em("2026-12-01T10:00"), de: "2026-12-01", ate: "2026-12-02" });
    expect(j.map(rotulo)[0]).toBe("2026-12-02 10:00"); // 08:00 e 09:00 de quarta são antes de agora + 24 h
    expect(diasDe(j)).toEqual(["2026-12-02"]);
  });

  it("período inválido, invertido ou com mais de 31 dias é erro (a rota responde 422)", () => {
    expect(() => janelasDeVisita({ ...base, agora: em("2026-12-01T09:00"), de: "2026-12-01", ate: "2027-01-05" })).toThrow(RangeError);
    expect(() => janelasDeVisita({ ...base, agora: em("2026-12-01T09:00"), de: "2026-12-05", ate: "2026-12-01" })).toThrow(RangeError);
    expect(() => janelasDeVisita({ ...base, agora: em("2026-12-01T09:00"), de: "2026-02-30", ate: "2026-03-02" })).toThrow(RangeError);
    // 31 dias exatos passa.
    expect(() => janelasDeVisita({ ...base, agora: em("2026-12-01T09:00"), de: "2026-12-01", ate: "2026-12-31" })).not.toThrow();
  });
});

describe("a mesma régua para oferecer e para aceitar o início", () => {
  const agora = em("2026-12-01T09:00");
  const motivo = (inicio: string, extra: Partial<Parameters<typeof motivoDoInicioRecusado>[1]> = {}) =>
    motivoDoInicioRecusado(em(inicio), { cfg: CFG, agora, bloqueios: [], anosComCalendario: ANOS, ...extra });

  it("devolve o motivo certo e null quando o início é oferecível", () => {
    expect(motivo("2026-12-05T10:00")).toBe("DIA_SEM_VISITA"); // sábado
    expect(motivo("2026-12-06T10:00")).toBe("DIA_SEM_VISITA"); // domingo
    expect(motivo("2026-12-03T10:00", { bloqueios: [{ data: "2026-12-03" }] })).toBe("DIA_SEM_VISITA"); // feriado ou bloqueio
    expect(motivo("2027-01-05T10:00", { anosComCalendario: [2026] })).toBe("DIA_SEM_VISITA"); // ano sem calendário
    expect(motivo("2026-12-03T09:30")).toBe("FORA_DO_HORARIO"); // fora do passo
    expect(motivo("2026-12-03T11:00")).toBe("FORA_DO_HORARIO"); // entraria no almoço
    expect(motivo("2026-12-03T07:00")).toBe("FORA_DO_HORARIO"); // antes do expediente
    expect(motivo("2026-12-01T14:30")).toBe("ANTECEDENCIA"); // o próprio dia
    expect(motivo("2026-11-30T10:00")).toBe("ANTECEDENCIA"); // passado
    expect(motivo("2026-12-08T09:00", { agora: em("2026-12-07T21:00") })).toBe("FOLGA"); // 60 min de expediente
    expect(motivo("2026-12-08T10:00", { agora: em("2026-12-07T21:00") })).toBeNull();
    expect(motivo("2026-12-03T08:00")).toBeNull();
  });

  it("todo horário oferecido é aceito e nenhum recusado é oferecido", () => {
    for (const agoraT of ["2026-12-01T09:00", "2026-12-04T15:00", "2026-12-07T21:00", "2026-12-31T22:00"]) {
      const a = em(agoraT);
      const oferecidas = new Set(janelasDeVisita({ ...base, agora: a, de: "2026-12-31", ate: "2027-01-20", bloqueios: [{ data: "2027-01-01" }] }).map((j) => j.inicio.getTime()));
      for (let t = a.getTime(); t < a.getTime() + 20 * 86_400_000; t += 30 * 60_000) {
        const aceito = motivoDoInicioRecusado(new Date(t), { cfg: CFG, agora: a, bloqueios: [{ data: "2027-01-01" }], anosComCalendario: ANOS }) === null;
        const dentroDoPeriodo = partesLocais(new Date(t)).data >= "2026-12-31" && partesLocais(new Date(t)).data <= "2027-01-20";
        if (dentroDoPeriodo) expect(aceito, new Date(t).toISOString()).toBe(oferecidas.has(t));
      }
    }
  });
});

describe("dias úteis do agente e minutos de expediente", () => {
  it("dia útil do agente: segunda a sexta sem bloqueio; o próximo dia útil nunca é o próprio dia", () => {
    const b = diasBloqueados([{ data: "2026-12-08" }]);
    expect(ehDiaUtilDoAgente("2026-12-07", b)).toBe(true);
    expect(ehDiaUtilDoAgente("2026-12-08", b)).toBe(false);
    expect(ehDiaUtilDoAgente("2026-12-05", b)).toBe(false);
    expect(proximoDiaUtilDoAgente("2026-12-04", new Set())).toBe("2026-12-07"); // sexta → segunda
    expect(proximoDiaUtilDoAgente("2026-12-05", new Set())).toBe("2026-12-07"); // sábado → segunda
    expect(proximoDiaUtilDoAgente("2026-12-07", b)).toBe("2026-12-09"); // terça bloqueada
  });

  it("bloqueio com mais de um ano vale só pelo primeiro ano (nunca derruba a consulta com erro)", () => {
    const dias = diasBloqueados([{ data: "2026-01-01", dataFim: "2028-01-01" }]);
    expect(dias.size).toBe(367);
    expect(dias.has("2026-06-15")).toBe(true);
    expect(dias.has("2027-12-31")).toBe(false);
    expect(diasBloqueados([{ data: "2027-02-06", dataFim: "2027-02-10" }]).size).toBe(5);
  });

  it("minutos de expediente descontam o almoço, a noite, o fim de semana e os dias bloqueados", () => {
    const nenhum = new Set<string>();
    expect(minutosDeExpedienteEntre(em("2026-12-07T21:00"), em("2026-12-08T10:00"), CFG, nenhum)).toBe(120);
    expect(minutosDeExpedienteEntre(em("2026-12-08T08:00"), em("2026-12-08T18:00"), CFG, nenhum)).toBe(210 + 270);
    expect(minutosDeExpedienteEntre(em("2026-12-08T11:30"), em("2026-12-08T13:30"), CFG, nenhum)).toBe(0);
    expect(minutosDeExpedienteEntre(em("2026-12-04T15:00"), em("2026-12-07T09:00"), CFG, nenhum)).toBe(180 + 60);
    expect(minutosDeExpedienteEntre(em("2026-12-04T15:00"), em("2026-12-07T09:00"), CFG, new Set(["2026-12-07"]))).toBe(180);
    expect(minutosDeExpedienteEntre(em("2026-12-08T10:00"), em("2026-12-08T09:00"), CFG, nenhum)).toBe(0);
  });

  it("períodos de expediente: com almoço dentro do expediente são dois; sem almoço (ou almoço fora) é um; sem expediente, nenhum", () => {
    expect(periodosDeExpediente(CFG)).toEqual([
      { inicioMin: 480, fimMin: 690 },
      { inicioMin: 810, fimMin: 1080 },
    ]);
    expect(periodosDeExpediente({ ...CFG, almocoInicio: null, almocoFim: null })).toEqual([{ inicioMin: 480, fimMin: 1080 }]);
    expect(periodosDeExpediente({ ...CFG, almocoInicio: "07:00", almocoFim: "07:30" })).toEqual([{ inicioMin: 480, fimMin: 1080 }]);
    expect(periodosDeExpediente({ ...CFG, almocoInicio: "13:30", almocoFim: "11:30" })).toEqual([{ inicioMin: 480, fimMin: 1080 }]);
    expect(periodosDeExpediente({ ...CFG, horarioSemanaInicio: null })).toEqual([]);
    expect(janelasDeVisita({ ...base, cfg: { ...CFG, horarioSemanaFim: "08:00" }, agora: em("2026-12-01T09:00"), de: "2026-12-03", ate: "2026-12-03" })).toEqual([]);
  });
});

describe("cidade do pedido", () => {
  it("compara sem acento, sem maiúsculas e sem espaço nas pontas", () => {
    expect(mesmaCidade("Macaé", " MACAE ")).toBe(true);
    expect(mesmaCidade("macae", "Macaé")).toBe(true);
    expect(mesmaCidade("Rio das Ostras", "Macaé")).toBe(false);
    expect(mesmaCidade("", "")).toBe(false);
  });
});

describe("cadastro de bloqueio de agenda: período de no máximo um ano", () => {
  it("recusa período com mais de um ano e aceita o carnaval", async () => {
    const { feriadoSchema } = await import("@/modules/feriados/schemas");
    const base = { nome: "Int Bloqueio", tipo: "OUTRO", bloqueiaVisitaAgente: "1" };
    expect(feriadoSchema.safeParse({ ...base, data: "2027-02-06", dataFim: "2027-02-10" }).success).toBe(true);
    expect(feriadoSchema.safeParse({ ...base, data: "2027-01-01", dataFim: "2029-01-01" }).success).toBe(false);
  });
});
