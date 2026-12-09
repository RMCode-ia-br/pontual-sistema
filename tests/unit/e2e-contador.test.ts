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

import { restaurarConferirEApagar } from "../e2e/contador";

describe("restaurarConferirEApagar: o arquivo do contador só é apagado DEPOIS de a restauração ter dado certo e conferido", () => {
  const ferramentas = (o: { restaurar?: () => Promise<void>; conferir?: () => Promise<boolean> } = {}) => {
    const chamadas: string[] = [];
    return {
      chamadas,
      d: {
        restaurar: async () => { chamadas.push("restaurar"); await o.restaurar?.(); },
        conferir: async () => { chamadas.push("conferir"); return (await o.conferir?.()) ?? true; },
        apagarArquivo: () => { chamadas.push("apagar"); },
      },
    };
  };

  it("ordem exata: restaurar, conferir e só então apagar", async () => {
    const { chamadas, d } = ferramentas();
    await restaurarConferirEApagar(d);
    expect(chamadas).toEqual(["restaurar", "conferir", "apagar"]);
  });

  it("se a restauração FALHA, o arquivo NÃO é apagado (e nem se confere) e o erro sobe", async () => {
    const { chamadas, d } = ferramentas({ restaurar: async () => { throw new Error("sem conexão"); } });
    await expect(restaurarConferirEApagar(d)).rejects.toThrow("sem conexão");
    expect(chamadas).toEqual(["restaurar"]);
  });

  it("se a restauração 'deu certo' mas o valor NÃO confere (ex.: o UPDATE não afetou linha nenhuma), o arquivo é MANTIDO e o erro sobe", async () => {
    const { chamadas, d } = ferramentas({ conferir: async () => false });
    await expect(restaurarConferirEApagar(d)).rejects.toThrow(/não conferiu/);
    expect(chamadas).toEqual(["restaurar", "conferir"]);
    expect(chamadas).not.toContain("apagar");
  });

  it("se a conferência falha com erro, o arquivo também é mantido", async () => {
    const chamadas: string[] = [];
    await expect(restaurarConferirEApagar({
      restaurar: async () => { chamadas.push("restaurar"); },
      conferir: async () => { throw new Error("rede caiu"); },
      apagarArquivo: () => { chamadas.push("apagar"); },
    })).rejects.toThrow("rede caiu");
    expect(chamadas).toEqual(["restaurar"]);
  });
});

import { contadorDeComprasADevolver } from "../e2e/contador";

/** Bloco 5 das compras de vidro: o E2E não pode consumir números reais de compra (o contador guarda o ÚLTIMO número usado). */
describe("contadorDeComprasADevolver", () => {
  it("rodada normal: devolve o valor guardado (as compras do teste já foram apagadas e a última real é menor)", () => {
    expect(contadorDeComprasADevolver(146, 50)).toBe(146);
    expect(contadorDeComprasADevolver(50, 50)).toBe(50);
    expect(contadorDeComprasADevolver(50, null)).toBe(50);
  });

  it("NUNCA devolve abaixo de um número de compra que existe (uma compra real feita durante a rodada)", () => {
    expect(contadorDeComprasADevolver(50, 51)).toBe(51);
    expect(contadorDeComprasADevolver(146, 150)).toBe(150);
  });

  it("a linha do contador não existia no início: sem compras volta a não existir (nulo); com compras, vale o maior número", () => {
    expect(contadorDeComprasADevolver(null, null)).toBeNull();
    expect(contadorDeComprasADevolver(null, 50)).toBe(50);
  });

  it("a mensagem de erro da conferência diz de qual contador se trata (compras ou propostas)", async () => {
    const falha = (qual?: string) => restaurarConferirEApagar({ restaurar: async () => {}, conferir: async () => false, apagarArquivo: () => {} }, qual);
    await expect(falha("compras")).rejects.toThrow(/contador de compras não conferiu/);
    await expect(falha()).rejects.toThrow(/contador de propostas não conferiu/);
  });
});
