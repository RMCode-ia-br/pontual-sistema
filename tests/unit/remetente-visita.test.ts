import { describe, expect, it } from "vitest";

import { responsavelDoRemetente } from "@/lib/dominio/remetente-visita";

/** Telefones FALSOS (os reais do Marcelo e da Pontual nunca entram no repositório). */
const MARCELO = { id: "u-marcelo", telefone: "5522900000001" };
const LUAN = { id: "u-luan", telefone: "5522900000003" };
const SEM_TELEFONE = { id: "u-sem", telefone: null };
const AGENTE = "5522900000002"; // o número do WhatsApp da empresa/agente

describe("quem pode confirmar ou recusar uma visita pelo WhatsApp", () => {
  const responsaveis = [MARCELO, LUAN, SEM_TELEFONE];

  it("o celular de um responsável é autorizado (com 55, sem 55 e com máscara)", () => {
    expect(responsavelDoRemetente("5522900000001", responsaveis, [AGENTE])).toBe("u-marcelo");
    expect(responsavelDoRemetente("22900000001", responsaveis, [AGENTE])).toBe("u-marcelo");
    expect(responsavelDoRemetente("(22) 90000-0001", responsaveis, [AGENTE])).toBe("u-marcelo");
    expect(responsavelDoRemetente("5522900000003", responsaveis, [AGENTE])).toBe("u-luan");
  });

  it("celular com e sem o 9 é o mesmo aparelho", () => {
    expect(responsavelDoRemetente("552287654321", [{ id: "u-x", telefone: "5522987654321" }], [])).toBe("u-x"); // remetente sem o 9
    expect(responsavelDoRemetente("5522987654321", [{ id: "u-x", telefone: "552287654321" }], [])).toBe("u-x"); // cadastro sem o 9
  });

  it("o número do próprio agente ou da empresa é RECUSADO", () => {
    expect(responsavelDoRemetente(AGENTE, responsaveis, [AGENTE])).toBeNull();
    expect(responsavelDoRemetente("22900000002", responsaveis, [null, AGENTE])).toBeNull();
  });

  it("mesmo que alguém digite o número da empresa como telefone de um responsável, ele continua recusado", () => {
    expect(responsavelDoRemetente(AGENTE, [{ id: "u-errado", telefone: AGENTE }], [AGENTE])).toBeNull();
  });

  it("número que não é de responsável, número inválido e telefone vazio são recusados", () => {
    expect(responsavelDoRemetente("5522988887777", responsaveis, [AGENTE])).toBeNull();
    expect(responsavelDoRemetente("123", responsaveis, [AGENTE])).toBeNull();
    expect(responsavelDoRemetente("", responsaveis, [AGENTE])).toBeNull();
    expect(responsavelDoRemetente("5522900000001", [SEM_TELEFONE], [AGENTE])).toBeNull();
    expect(responsavelDoRemetente("5522900000001", [], [AGENTE])).toBeNull();
  });

  it("sem número da empresa cadastrado, só vale o telefone do responsável", () => {
    expect(responsavelDoRemetente("5522900000001", responsaveis, [null, undefined])).toBe("u-marcelo");
    expect(responsavelDoRemetente(AGENTE, responsaveis, [null, undefined])).toBeNull();
  });
});
