import { describe, expect, it } from "vitest";

import { arquivoVencido, contadorADevolver, deveGuardarContador } from "../e2e/contador";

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

  it("o contador original era NULO (configuração sem número): devolve NULO, não deixa o valor avançado pelo teste", () => {
    expect(contadorADevolver(null, 2018)).toBeNull();
    expect(contadorADevolver(null, null)).toBeNull();
  });
});

describe("deveGuardarContador e arquivoVencido", () => {
  it("guarda só se NÃO existe arquivo ou ele está vencido: o de uma rodada interrompida RECENTE (valor original) é preservado, e duas rodadas na mesma pasta não se sobrescrevem", () => {
    expect(deveGuardarContador(false, false)).toBe(true);
    expect(deveGuardarContador(true, false)).toBe(false);
    expect(deveGuardarContador(true, true)).toBe(true); // arquivo velho: o dono pode ter mudado o contador depois
  });

  it("o arquivo vence depois de 24 horas (ou se a data é ilegível)", () => {
    const agora = new Date("2026-12-07T12:00:00Z");
    expect(arquivoVencido("2026-12-07T08:00:00Z", agora)).toBe(false);
    expect(arquivoVencido("2026-12-06T11:59:59Z", agora)).toBe(true);
    expect(arquivoVencido(undefined, agora)).toBe(true);
    expect(arquivoVencido("lixo", agora)).toBe(true);
  });
});
