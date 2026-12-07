import { describe, expect, it } from "vitest";

import { contadorADevolver, deveGuardarContador } from "../e2e/contador";

/** Revisão sênior 3.6c: restauro do contador de propostas da rodada de E2E (decisão 226, corrigida). */
describe("contadorADevolver", () => {
  it("rodada normal: devolve o valor guardado (as propostas do teste já foram apagadas)", () => {
    expect(contadorADevolver(2016, 2015)).toBe(2016);
    expect(contadorADevolver(2016, null)).toBe(2016);
  });

  it("NUNCA devolve abaixo do que uma proposta real emitida durante a rodada já ocupou (a numeração não volta atrás)", () => {
    expect(contadorADevolver(2016, 2018)).toBe(2019); // o Marcelo criou a 2018 durante a rodada
    expect(contadorADevolver(2016, 2016)).toBe(2017);
  });

  it("sem valor guardado, não mexe em nada", () => {
    expect(contadorADevolver(null, 2018)).toBeNull();
    expect(contadorADevolver(null, null)).toBeNull();
  });
});

describe("deveGuardarContador", () => {
  it("guarda só se NÃO existe arquivo: o de uma rodada interrompida (valor original) é preservado, e duas rodadas na mesma pasta não se sobrescrevem", () => {
    expect(deveGuardarContador(false)).toBe(true);
    expect(deveGuardarContador(true)).toBe(false);
  });
});
