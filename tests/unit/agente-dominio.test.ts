import { describe, expect, it } from "vitest";

import { nomesEquivalentes, primeiroNomeNormalizado, primeiroNomeParaExibir } from "@/lib/dominio/nome-cliente";
import { resolverResponsaveisDoAgente } from "@/lib/dominio/responsaveis-agente";
import { statusParaAgente, type EntradaDoStatus } from "@/lib/dominio/status-agente";
import { telefoneBrasileiroParaAgente } from "@/lib/dominio/telefone-agente";
import { MOTIVO_NAO_INFORMADO, montarTextoDoPedido } from "@/lib/dominio/texto-lead";

describe("telefoneBrasileiroParaAgente", () => {
  const CELULAR = "+5522999583288";
  it("o mesmo celular em todos os formatos vira o mesmo E.164 (com e sem 55, com e sem o 9, máscara)", () => {
    for (const entrada of ["22999583288", "5522999583288", "2299583288", "552299583288", "(22) 99958-3288", "+55 (22) 9 9958-3288", "55 22 99958 3288", "22 99958-3288", "(22)2999583288"]) {
      expect(telefoneBrasileiroParaAgente(entrada)?.e164, entrada).toBe(entrada === "(22)2999583288" ? undefined : CELULAR);
    }
  });
  it("celular tem as duas variantes (com e sem o 9) para a busca; fixo tem só a sua", () => {
    expect(telefoneBrasileiroParaAgente("22999583288")?.variantes.sort()).toEqual(["+552299583288", "+5522999583288"].sort());
    expect(telefoneBrasileiroParaAgente("2299583288")?.variantes.sort()).toEqual(["+552299583288", "+5522999583288"].sort());
    expect(telefoneBrasileiroParaAgente("(22) 2762-1234")).toEqual({ e164: "+552227621234", variantes: ["+552227621234"] });
    expect(telefoneBrasileiroParaAgente("552227621234")?.e164).toBe("+552227621234");
  });
  it("não-brasileiro, curto, longo e DDD inexistente: nulo", () => {
    for (const ruim of ["", "123", "14155550123", "1415555012345", "441234567890", "5500999583288", "0299583288", "22899583288", "99999999999999", "abc"]) {
      expect(telefoneBrasileiroParaAgente(ruim), ruim).toBeNull();
    }
  });
  it("zero de tronco e prefixo internacional 00 não fazem parte do número", () => {
    for (const entrada of ["022999583288", "0 (22) 99958-3288", "0022999583288", "00 55 22 99958 3288", "0 22 9958-3288"]) {
      expect(telefoneBrasileiroParaAgente(entrada)?.e164, entrada).toBe("+5522999583288");
    }
    expect(telefoneBrasileiroParaAgente("000")).toBeNull();
  });
  it("11 dígitos com DDD 55 (RS) é nacional, não código de país", () => {
    expect(telefoneBrasileiroParaAgente("55999583288")?.e164).toBe("+5555999583288");
  });
});

describe("nome equivalente (primeiro nome, sem acento nem maiúsculas)", () => {
  it("normaliza", () => {
    expect(primeiroNomeNormalizado("  João da Silva ")).toBe("joao");
    expect(primeiroNomeNormalizado("MARIA José")).toBe("maria");
    expect(primeiroNomeNormalizado("Zé")).toBe("ze");
    expect(primeiroNomeNormalizado("- . ")).toBe("");
    expect(primeiroNomeNormalizado("")).toBe("");
  });
  it("equivalentes e diferentes", () => {
    expect(nomesEquivalentes("Maria José", "maria")).toBe(true);
    expect(nomesEquivalentes("João", "JOAO Pereira")).toBe(true);
    expect(nomesEquivalentes("Zé", "José")).toBe(false);
    expect(nomesEquivalentes("Ana", "Anna")).toBe(false);
    expect(nomesEquivalentes("", "")).toBe(false);
  });
  it("qualquer alfabeto; nome sem letra compara o texto inteiro; 'Sobrenome, Nome' usa o nome", () => {
    expect(nomesEquivalentes("Иван Петров", "иван")).toBe(true);
    expect(nomesEquivalentes("???", "???")).toBe(true);
    expect(nomesEquivalentes("🙂", "🙂")).toBe(true);
    expect(nomesEquivalentes("???", "!!!")).toBe(false);
    expect(nomesEquivalentes("???", "Maria")).toBe(false);
    expect(primeiroNomeNormalizado("Pereira, Carlos")).toBe("carlos");
    expect(nomesEquivalentes("Pereira, Carlos", "Carlos Pereira")).toBe(true);
    expect(primeiroNomeParaExibir("Pereira, Carlos")).toBe("Carlos");
    expect(primeiroNomeParaExibir("- Maria")).toBe("Maria");
    expect(primeiroNomeParaExibir("🙂")).toBe("Cliente");
    expect(primeiroNomeParaExibir("Silva,")).toBe("Silva");
  });
  it("só o primeiro nome vai à API", () => {
    expect(primeiroNomeParaExibir("  Maria José Souza ")).toBe("Maria");
    expect(primeiroNomeParaExibir("A".repeat(80))).toHaveLength(40);
  });
});

describe("statusParaAgente (tabela de correspondência)", () => {
  const base: Omit<EntradaDoStatus, "status"> = { marcoConcluido: false, marcoConcluidoEm: null, hoje: "2026-11-30", garantiaDias: 90 };
  const de = (status: string, extra: Partial<Omit<EntradaDoStatus, "status">> = {}) => statusParaAgente({ ...base, ...extra, status });
  it("funil", () => {
    expect(de("NOVO_LEAD")).toBe("LEAD");
    expect(de("VISITA_AGENDADA")).toBe("VISITA_AGENDADA");
    for (const s of ["ELABORANDO_PROPOSTA", "PROPOSTA_ENVIADA", "NEGOCIACAO"]) expect(de(s), s).toBe("PROPOSTA_ENVIADA");
  });
  it("obra: em andamento até o marco da garantia; depois instalado", () => {
    for (const s of ["APROVADO", "EM_EXECUCAO"]) {
      expect(de(s), s).toBe("EM_ANDAMENTO");
      expect(de(s, { marcoConcluido: true, marcoConcluidoEm: "2026-11-01" }), s).toBe("INSTALADO");
    }
  });
  it("concluído: garantia enquanto vale (inclusive o último dia), depois concluído; sem data do marco, na dúvida GARANTIA", () => {
    expect(de("CONCLUIDO", { marcoConcluido: true, marcoConcluidoEm: "2026-09-01" })).toBe("GARANTIA"); // 90 dias = 30/11
    expect(de("CONCLUIDO", { marcoConcluido: true, marcoConcluidoEm: "2026-08-31" })).toBe("CONCLUIDO");
    expect(de("CONCLUIDO", { marcoConcluido: true, marcoConcluidoEm: null })).toBe("GARANTIA");
    expect(de("CONCLUIDO")).toBe("GARANTIA");
  });
  it("lead perdido é CANCELADO (pedido novo); obra aprovada cancelada é OBRA_CANCELADA (transfere), nunca CANCELADO", () => {
    expect(de("PERDIDO")).toBe("CANCELADO");
    expect(de("CANCELADO")).toBe("OBRA_CANCELADA");
  });
  it("status que o sistema ganhar no futuro transfere a uma pessoa (nunca vira pedido novo)", () => {
    expect(de("STATUS_NOVO_DO_FUTURO")).toBe("EM_ANDAMENTO");
  });
});

describe("resolverResponsaveisDoAgente", () => {
  const ativos = new Set(["marcelo", "luan", "regis"]);
  it("configurado: só os da lista que estão ativos, o primeiro é o responsável", () => {
    expect(resolverResponsaveisDoAgente(["marcelo", "luan"], ativos, ["regis"])).toEqual({ configurado: true, destinatarios: ["marcelo", "luan"], responsavelId: "marcelo" });
    expect(resolverResponsaveisDoAgente(["inativo", "luan", "luan"], ativos, ["regis"])).toEqual({ configurado: true, destinatarios: ["luan"], responsavelId: "luan" });
  });
  it("lista vazia ou sem nenhum ativo é INCOMPLETA: rede de segurança = administradores ativos, responsável em branco", () => {
    for (const lista of [[], ["inativo"]]) {
      expect(resolverResponsaveisDoAgente(lista, ativos, ["regis", "marcelo"])).toEqual({ configurado: false, destinatarios: ["regis", "marcelo"], responsavelId: null });
    }
  });
});

describe("montarTextoDoPedido (texto puro)", () => {
  it("monta as linhas do pedido e anota sábado e domingo sem agendar", () => {
    const t = montarTextoDoPedido({
      produto: "Guarda-corpo",
      cidade: "Macaé",
      endereco: "Rua A, 10",
      medidas: "3,2 m",
      atendimento: "VISITA",
      preferenciaVisita: { dias: ["sabado", "terca"], turno: "MANHA" },
      faseObra: "PRONTA",
      arquitetoEnvolvido: false,
      condominio: { aprovouFachada: "NAO_SABE", horariosPermitidos: "8h às 17h" },
      sinais: ["CASA_INTEIRA"],
    });
    for (const trecho of ["Produto: Guarda-corpo", "Cidade: Macaé", "Endereço informado: Rua A, 10", "Medidas: 3,2 m", "sábado, terça-feira, de manhã", "a Pontual não faz visita no fim de semana", "Fase da obra: pronta", "Arquiteto envolvido: não", "não sabe se a fachada foi aprovada", "horários permitidos: 8h às 17h", "Sinais: CASA_INTEIRA"]) {
      expect(t, trecho).toContain(trecho);
    }
  });
  it("pedido especial sem motivo fica 'não informado'", () => {
    expect(montarTextoDoPedido({ produto: "x", cidade: "y", atendimento: "VISITA", pedidoEspecial: true })).toContain(`Motivo: ${MOTIVO_NAO_INFORMADO}`);
    expect(montarTextoDoPedido({ produto: "x", cidade: "y", atendimento: "VISITA", pedidoEspecial: true, motivoPedidoEspecial: "  fachada estrutural " })).toContain("Motivo: fachada estrutural");
  });
  it("não interpreta HTML: o texto do cliente passa como veio", () => {
    expect(montarTextoDoPedido({ produto: "<script>alert(1)</script>", cidade: "y", atendimento: "VISITA" })).toContain("Produto: <script>alert(1)</script>");
  });
  it("sem fase informada ou preferência, nada é inventado", () => {
    const t = montarTextoDoPedido({ produto: "x", cidade: "y", atendimento: "ORCAMENTO_SEM_VISITA", faseObra: "NAO_INFORMADA" });
    expect(t).not.toContain("Fase da obra");
    expect(t).not.toContain("Preferência de visita");
    expect(t).toContain("orçamento sem visita");
  });
});
