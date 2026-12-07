import { describe, expect, it } from "vitest";

import { baseLivreDeFeriado, baseRecente, somarDias } from "../integration/datas-teste";

describe("datas de teste sem dia de calendário fixo", () => {
  it("somarDias: corridos, com virada de mês e de ano, também para trás", () => {
    expect(somarDias("2026-11-13", 7)).toBe("2026-11-20");
    expect(somarDias("2026-12-30", 3)).toBe("2027-01-02");
    expect(somarDias("2026-03-01", -1)).toBe("2026-02-28");
    expect(somarDias("2024-02-28", 2)).toBe("2024-03-01"); // ano bissexto
  });

  it("baseRecente: cai no dia da semana pedido, no passado e com a folga pedida", () => {
    const hoje = new Date("2026-12-07T15:00:00Z"); // segunda-feira
    for (const dia of [0, 1, 2, 3, 4, 5, 6]) {
      const base = baseRecente(dia, 30, hoje);
      expect(new Date(`${base}T12:00:00Z`).getUTCDay()).toBe(dia);
      const folga = (hoje.getTime() - new Date(`${base}T12:00:00Z`).getTime()) / 86_400_000;
      expect(folga).toBeGreaterThanOrEqual(30 - 1);
      expect(folga).toBeLessThan(30 + 7);
    }
    expect(baseRecente(5, 30, hoje)).toBe("2026-11-06"); // a sexta-feira mais recente com 30 dias de folga
  });

  it("baseLivreDeFeriado: recua semana a semana até nenhuma data da janela cair em feriado", () => {
    const hoje = new Date("2026-12-07T15:00:00Z");
    const livre = baseLivreDeFeriado(new Set(), 5, [0, 7, 22], 30, hoje);
    expect(livre).toBe("2026-11-06");
    // Um feriado em base + 7 (13/11) tira essa sexta-feira da conta: usa a anterior.
    expect(baseLivreDeFeriado(new Set(["2026-11-13"]), 5, [0, 7, 22], 30, hoje)).toBe("2026-10-30");
    // Um feriado numa data que a janela não usa não muda a base.
    expect(baseLivreDeFeriado(new Set(["2026-11-07"]), 5, [0, 7, 22], 30, hoje)).toBe("2026-11-06");
  });

  it("baseLivreDeFeriado: falha com mensagem clara se não achar base", () => {
    const todos = new Set(Array.from({ length: 1500 }, (_, i) => somarDias("2024-01-01", i)));
    expect(() => baseLivreDeFeriado(todos, 5, [0], 30, new Date("2026-12-07T15:00:00Z"))).toThrow(/sem feriado/);
  });
});
