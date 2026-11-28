import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { bloqueiosDoCancelamento, frasesDasVendasQueSaem, planoDoCancelamento, rotuloDoMes, textoDoCancelamento, type FatosDoCancelamento } from "@/lib/dominio/cancelar-obra";

/**
 * Decisão 185 (regra do Marcelo): a venda de obra cancelada sai do mês da aprovação. A regra mora numa função única
 * (`src/modules/indicadores/venda-valida.ts`); este teste barra filtro de venda escrito à mão fora dela.
 */
const RAIZ = join(__dirname, "..", "..", "src", "modules", "indicadores");
const FILTRO_A_MAO = `pr.status = 'APROVADA' AND pr."deletadoEm" IS NULL AND j."deletadoEm" IS NULL`;

describe("venda: definição única", () => {
  it("nenhum relatório escreve o filtro de venda à mão (todos usam VENDA_VALIDA_SQL ou propostaVendida)", () => {
    const arquivos = readdirSync(RAIZ).filter((a) => a.endsWith(".ts") && a !== "venda-valida.ts");
    const infratores = arquivos.filter((a) => readFileSync(join(RAIZ, a), "utf8").includes(FILTRO_A_MAO));
    expect(infratores).toEqual([]);
  });

  it("a função única exclui projeto cancelado nas duas formas", () => {
    const fonte = readFileSync(join(RAIZ, "venda-valida.ts"), "utf8");
    expect(fonte).toContain("j.status <> 'CANCELADO'");
    expect(fonte).toContain(`status: { not: "CANCELADO" }`);
  });
});

describe("prévia do cancelamento: vendas que saem", () => {
  const fatos: FatosDoCancelamento = {
    projetoStatus: "EM_EXECUCAO",
    temPropostaAprovada: true,
    parcelas: [],
    tarefasAbertas: 0,
    agendamentos: [],
    compras: 0,
    saidasDeEstoque: 0,
    retalhos: 0,
    sucata: 0,
    contasAPagar: 0,
    despesasDaObra: 0,
    chamadosEmAberto: 0,
    vendas: [{ mes: "2026-11", valorCentavos: 2_000_000 }],
  };

  it("diz em palavras simples quanto sai e de que mês", () => {
    expect(rotuloDoMes("2026-11")).toBe("novembro de 2026");
    expect(rotuloDoMes("2026-03")).toBe("março de 2026");
    const frases = frasesDasVendasQueSaem(planoDoCancelamento(fatos).vendasQueSaem);
    expect(frases).toHaveLength(1);
    expect(frases[0]).toContain("20.000,00");
    expect(frases[0]).toContain("saem das vendas de novembro de 2026.");
  });

  it("uma frase por mês quando as partes foram aprovadas em meses diferentes; sem valor, sem frase", () => {
    const plano = planoDoCancelamento({ ...fatos, vendas: [{ mes: "2026-10", valorCentavos: 100_000 }, { mes: "2026-11", valorCentavos: 50_000 }, { mes: "2026-12", valorCentavos: 0 }] });
    expect(frasesDasVendasQueSaem(plano.vendasQueSaem)).toHaveLength(2);
  });

  it("a linha do tempo leva a frase junto do motivo", () => {
    const texto = textoDoCancelamento({ codigo: "P-1", motivo: "Desistiu", plano: planoDoCancelamento(fatos) });
    expect(texto).toContain("Motivo: Desistiu.");
    expect(texto).toContain("saem das vendas de novembro de 2026.");
  });

  it("segue bloqueando o que já bloqueava", () => {
    expect(bloqueiosDoCancelamento({ ...fatos, projetoStatus: "CANCELADO" })[0]?.codigo).toBe("JA_CANCELADA");
  });
});
