import { describe, expect, it } from "vitest";

import { espessuraSchema } from "@/modules/catalogos/definicoes";

/** A Pontual compra vidro de vários tipos e espessuras (3 mm inclusive): o catálogo tem de aceitar o que o dono cadastrar. */
describe("espessuraSchema (catálogo de espessuras de vidro)", () => {
  it("aceita 3 mm e as espessuras usuais, lidas como número inteiro", () => {
    for (const texto of ["3", "4", "6", "8", "10", "12", " 3 "]) {
      expect(espessuraSchema.safeParse(texto).success, texto).toBe(true);
    }
    expect(espessuraSchema.parse("3")).toBe(3);
    expect(espessuraSchema.parse(" 8 ")).toBe(8);
  });

  it("recusa o que não é milímetro inteiro entre 1 e 100 (nunca lê errado em silêncio)", () => {
    for (const texto of ["", "abc", "2,5", "2.5", "-3", "0", "101", "1000"]) {
      expect(espessuraSchema.safeParse(texto).success, texto).toBe(false);
    }
  });
});
