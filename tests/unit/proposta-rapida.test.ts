import { describe, expect, it } from "vitest";

import { podeUsarPropostaRapida, type PermissoesDoMenu } from "@/components/layout/menu";
import { camposDeEndereco, faltaNoCliente, faltaNoProjeto, LIMITE_TITULO_PROJETO, projetoEncerrado, textoDoQueFalta, tituloDoProjetoRapido } from "@/lib/dominio/proposta-rapida";
import { nomesEquivalentes } from "@/lib/dominio/nome-cliente";
import { telefoneBrasileiroParaAgente } from "@/lib/dominio/telefone-agente";
import { propostaRapidaSchema } from "@/modules/propostas/schemas-rapida";

const base = { envioId: "envio-1234567890" };

describe("título do projeto da proposta rápida", () => {
  it("usa o produto quando informado, sem espaços sobrando", () => {
    expect(tituloDoProjetoRapido("  Box   de banheiro ", "Maria Souza")).toBe("Box de banheiro");
  });
  it("sem produto: Orçamento – primeiro nome (como foi escrito)", () => {
    expect(tituloDoProjetoRapido(undefined, "maria José Souza")).toBe("Orçamento – maria");
    expect(tituloDoProjetoRapido("   ", "Sobrenome, Ana")).toBe("Orçamento – Ana");
  });
  it("nunca passa do limite do campo", () => {
    expect(Array.from(tituloDoProjetoRapido("x".repeat(500), "A")).length).toBe(LIMITE_TITULO_PROJETO);
  });
});

describe("cadastro incompleto (derivado dos dados)", () => {
  it("cliente: falta telefone só quando não há telefone nem WhatsApp", () => {
    expect(faltaNoCliente({ telefone: null, whatsapp: null })).toEqual(["telefone"]);
    expect(faltaNoCliente({ telefone: "", whatsapp: " " })).toEqual(["telefone"]);
    expect(faltaNoCliente({ telefone: null, whatsapp: "+5522999583288" })).toEqual([]);
    expect(faltaNoCliente({ telefone: "+552227621234", whatsapp: null })).toEqual([]);
  });
  it("projeto: sem endereço, ou sem rua, ou sem cidade", () => {
    expect(faltaNoProjeto(null)).toEqual(["endereço da obra"]);
    expect(faltaNoProjeto({ logradouro: null, cidade: "Macaé" })).toEqual(["rua da obra"]);
    expect(faltaNoProjeto({ logradouro: "Rua A", cidade: " " })).toEqual(["cidade da obra"]);
    expect(faltaNoProjeto({ logradouro: "", cidade: "" })).toEqual(["rua da obra", "cidade da obra"]);
    expect(faltaNoProjeto({ logradouro: "Rua A, 10", cidade: "Macaé" })).toEqual([]);
  });
  it("texto curto do que falta", () => {
    expect(textoDoQueFalta([])).toBe("");
    expect(textoDoQueFalta(["telefone"])).toBe("falta telefone");
    expect(textoDoQueFalta(["rua da obra", "cidade da obra"])).toBe("faltam rua da obra e cidade da obra");
    expect(textoDoQueFalta(["a", "b", "c"])).toBe("faltam a, b e c");
  });
});

describe("entrada da proposta rápida (Zod)", () => {
  it("só o nome basta", () => {
    const r = propostaRapidaSchema.safeParse({ ...base, nome: "  Maria  " });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.nome).toBe("Maria");
      for (const k of ["telefone", "endereco", "cidade", "produto", "clienteId"] as const) expect(r.data[k]).toBeUndefined();
    }
  });
  it("campos opcionais em branco viram ausentes", () => {
    const r = propostaRapidaSchema.safeParse({ ...base, nome: "Maria", telefone: " ", endereco: "", cidade: "  ", produto: "", clienteId: "" });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.telefone).toBeUndefined();
  });
  it("recusa nome vazio, sem letra, longo demais e sem envio", () => {
    expect(propostaRapidaSchema.safeParse({ ...base, nome: "" }).success).toBe(false);
    expect(propostaRapidaSchema.safeParse({ ...base, nome: "  ---  " }).success).toBe(false);
    expect(propostaRapidaSchema.safeParse({ ...base, nome: "a".repeat(121) }).success).toBe(false);
    expect(propostaRapidaSchema.safeParse({ nome: "Maria" }).success).toBe(false);
    expect(propostaRapidaSchema.safeParse({ envioId: "curto", nome: "Maria" }).success).toBe(false);
  });
  it("recusa telefone que não é brasileiro e aceita as formas comuns", () => {
    expect(propostaRapidaSchema.safeParse({ ...base, nome: "Maria", telefone: "123" }).success).toBe(false);
    for (const t of ["(22) 99958-3288", "22999583288", "+55 22 99958-3288", "2299583288"]) {
      expect(propostaRapidaSchema.safeParse({ ...base, nome: "Maria", telefone: t }).success, t).toBe(true);
    }
  });
  it("recusa campo desconhecido (strict) e texto acima do limite", () => {
    expect(propostaRapidaSchema.safeParse({ ...base, nome: "Maria", origem: "SITE" }).success).toBe(false);
    expect(propostaRapidaSchema.safeParse({ ...base, nome: "Maria", endereco: "x".repeat(201) }).success).toBe(false);
    expect(propostaRapidaSchema.safeParse({ ...base, nome: "Maria", cidade: "x".repeat(81) }).success).toBe(false);
    expect(propostaRapidaSchema.safeParse({ ...base, nome: "Maria", produto: "x".repeat(121) }).success).toBe(false);
  });
  it("texto com tags passa como texto puro (nada é interpretado)", () => {
    const r = propostaRapidaSchema.safeParse({ ...base, nome: "<b>Maria</b>" });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.nome).toBe("<b>Maria</b>");
  });
});

describe("regras reaproveitadas do cliente (as mesmas do agente)", () => {
  it("nome equivalente: primeiro nome sem acento nem maiúscula", () => {
    expect(nomesEquivalentes("José Almeida", "jose")).toBe(true);
    expect(nomesEquivalentes("Zé", "José")).toBe(false);
  });
  it("mesmo telefone em formatos diferentes tem a mesma forma canônica e variantes", () => {
    const a = telefoneBrasileiroParaAgente("(22) 99958-3288");
    const b = telefoneBrasileiroParaAgente("+55 22 9958-3288");
    expect(a?.e164).toBe("+5522999583288");
    expect(b?.e164).toBe(a?.e164);
    expect(a?.variantes).toContain("+552299583288");
  });
});

describe("atalho da proposta rápida no menu +Novo", () => {
  const modulos = (nivel: "SEM_ACESSO" | "VER" | "ALTERAR") => ({ COMERCIAL: { nivel, destrutivo: false } }) as unknown as PermissoesDoMenu["modulos"];
  it("aparece só com alteração no Comercial e acesso a valores", () => {
    expect(podeUsarPropostaRapida({ modulos: modulos("ALTERAR"), verValores: true, verCustoMargem: false })).toBe(true);
    expect(podeUsarPropostaRapida({ modulos: modulos("VER"), verValores: true, verCustoMargem: false })).toBe(false);
    expect(podeUsarPropostaRapida({ modulos: modulos("SEM_ACESSO"), verValores: true, verCustoMargem: true })).toBe(false);
    expect(podeUsarPropostaRapida({ modulos: modulos("ALTERAR"), verValores: false, verCustoMargem: false })).toBe(false);
  });
});

describe("correções da revisão sênior (testes de defeito)", () => {
  it("projeto encerrado não mostra o selo de cadastro incompleto", () => {
    for (const s of ["CONCLUIDO", "PERDIDO", "CANCELADO"]) expect(projetoEncerrado(s), s).toBe(true);
    for (const s of ["NOVO_LEAD", "ELABORANDO_PROPOSTA", "PROPOSTA_ENVIADA", "APROVADO", "EM_EXECUCAO"]) expect(projetoEncerrado(s), s).toBe(false);
  });

  it("endereço travado na tela (perfil sem permissão de endereço) não vai no envio, mesmo com texto digitado antes", () => {
    expect(camposDeEndereco(true, "Rua X", "Macaé")).toEqual({ endereco: "", cidade: "" });
    expect(camposDeEndereco(false, "Rua X", "Macaé")).toEqual({ endereco: "Rua X", cidade: "Macaé" });
  });

  it("com cliente escolhido o nome digitado não é exigido nem validado (nome do cadastro sem letra ou muito longo continua escolhível)", () => {
    expect(propostaRapidaSchema.safeParse({ ...base, nome: "", clienteId: "abc123" }).success).toBe(true);
    expect(propostaRapidaSchema.safeParse({ ...base, nome: "???", clienteId: "abc123" }).success).toBe(true);
    // Sem cliente escolhido, o nome continua obrigatório, com letra, e o erro aparece no campo "nome".
    const r = propostaRapidaSchema.safeParse({ ...base, nome: "???" });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0]?.path).toEqual(["nome"]);
    expect(propostaRapidaSchema.safeParse({ ...base, nome: "a".repeat(121), clienteId: "abc123" }).success).toBe(false);
  });
});
