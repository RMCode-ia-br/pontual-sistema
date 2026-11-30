import { describe, expect, it } from "vitest";

import { ACOES_DESTRUTIVAS, RECURSOS_SO_DO_DONO, can } from "@/lib/permissoes";

const TUDO_EM_CONFIGURACOES = { modulos: { CONFIGURACOES: { nivel: "ALTERAR", destrutivo: true } }, verValores: true, verCustoMargem: true };

describe("chaves de API: só o Dono/Gestão", () => {
  it("o Dono (ADMIN) vê, emite e revoga", () => {
    for (const verbo of ["ver", "emitir", "revogar"]) expect(can({ id: "1", papel: "ADMIN" }, verbo, "chave_api"), verbo).toBe(true);
  });

  it("Escritório e Campo, sem ajuste, não têm nada", () => {
    for (const papel of ["ESCRITORIO", "CAMPO"]) for (const verbo of ["ver", "emitir", "revogar"]) expect(can({ id: "1", papel }, verbo, "chave_api"), `${papel} ${verbo}`).toBe(false);
  });

  it("nenhum ajuste por módulo concede a chave a Escritório ou Campo (mesmo com Configurações em 'Pode excluir e desfazer')", () => {
    for (const papel of ["ESCRITORIO", "CAMPO"]) {
      const ator = { id: "1", papel, ajustesPermissao: TUDO_EM_CONFIGURACOES };
      // Com o ajuste, ele de fato altera Configurações (para provar que a negação vem da regra do Dono, não de módulo fechado)...
      expect(can(ator, "editar", "configuracao"), `${papel} edita configuração`).toBe(true);
      // ...e mesmo assim não mexe em chave de API.
      for (const verbo of ["ver", "emitir", "revogar"]) expect(can(ator, verbo, "chave_api"), `${papel} ${verbo}`).toBe(false);
    }
  });

  it("papel desconhecido e verbo desconhecido são negados (falha fechada)", () => {
    expect(can({ id: "1", papel: "OUTRO" }, "emitir", "chave_api")).toBe(false);
    expect(can({ id: "1", papel: "ADMIN" }, "apagar", "chave_api")).toBe(false);
  });

  it("emitir e revogar constam das ações destrutivas e o recurso consta da lista do Dono", () => {
    expect(RECURSOS_SO_DO_DONO).toContain("chave_api");
    for (const acao of ["emitir", "revogar"]) expect(ACOES_DESTRUTIVAS.some((a) => a.acao === acao && a.recurso === "chave_api"), acao).toBe(true);
  });
});
