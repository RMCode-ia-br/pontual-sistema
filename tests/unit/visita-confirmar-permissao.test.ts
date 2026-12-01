import { describe, expect, it } from "vitest";

import { DECISOES_SEM_CAMPO, can } from "@/lib/permissoes";

const AGENDA_TOTAL = { modulos: { AGENDA: { nivel: "ALTERAR", destrutivo: true } } };

describe("confirmar e recusar a visita do agente pela tela (decisão 212)", () => {
  it("Dono/Gestão e Escritório podem; Campo não", () => {
    for (const verbo of ["confirmar", "recusar"]) {
      expect(can({ id: "1", papel: "ADMIN" }, verbo, "visita"), `ADMIN ${verbo}`).toBe(true);
      expect(can({ id: "1", papel: "ESCRITORIO" }, verbo, "visita"), `ESCRITORIO ${verbo}`).toBe(true);
      expect(can({ id: "1", papel: "CAMPO" }, verbo, "visita"), `CAMPO ${verbo}`).toBe(false);
    }
  });

  it("nenhum ajuste por módulo concede ao Campo (mesmo com a Agenda em 'Pode excluir e desfazer'), e o resto da Agenda do Campo continua igual", () => {
    const campo = { id: "1", papel: "CAMPO", ajustesPermissao: AGENDA_TOTAL };
    for (const verbo of ["confirmar", "recusar"]) expect(can(campo, verbo, "visita"), verbo).toBe(false);
    expect(can(campo, "editar", "evento")).toBe(true); // o Campo continua alterando a agenda
    expect(can({ id: "1", papel: "CAMPO" }, "editar", "visita")).toBe(true);
  });

  it("sem acesso à Agenda ninguém confirma, e o recurso e o verbo desconhecidos continuam negados", () => {
    const semAgenda = { id: "1", papel: "ESCRITORIO", ajustesPermissao: { modulos: { AGENDA: { nivel: "SEM_ACESSO" } } } };
    for (const verbo of ["confirmar", "recusar"]) expect(can(semAgenda, verbo, "visita"), verbo).toBe(false);
    expect(can({ id: "1", papel: "ADMIN" }, "confirmar", "evento")).toBe(true); // nível ALTERAR do módulo (o recurso 'evento' não tem regra de Campo)
    expect(can({ id: "1", papel: "ADMIN" }, "confirmar", "inexistente")).toBe(false);
    expect(can({ id: "1", papel: "OUTRO" }, "confirmar", "visita")).toBe(false);
  });

  it("a lista de decisões do Campo é exatamente confirmar e recusar a visita", () => {
    expect([...DECISOES_SEM_CAMPO].sort()).toEqual(["confirmar:visita", "recusar:visita"]);
  });
});
