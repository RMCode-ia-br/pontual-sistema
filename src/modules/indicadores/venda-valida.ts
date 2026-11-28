import { Prisma } from "@/generated/prisma/client";

/**
 * UMA definição de "venda que conta" (decisão do Marcelo, 2026-11-28, decisão 185): proposta APROVADA, viva, de projeto vivo e
 * que NÃO esteja cancelado. A venda de uma obra cancelada SAI dos números do mês em que foi aprovada, retroativamente
 * (aprovada em novembro com R$ 20 mil e cancelada em dezembro: novembro passa a não contar os R$ 20 mil). Desfazer o
 * cancelamento, se um dia existir, devolve o projeto a uma fase de obra e a venda volta a contar, porque nada aqui é gravado:
 * é sempre derivado do status do projeto.
 *
 * Toda leitura de venda, aprovação ou receita prevista (painel, relatórios, funil, conversão, meta, rankings, CSV, e o que a
 * API do agente ler) usa estas duas formas, nunca um filtro próprio. O dinheiro JÁ RECEBIDO não passa por aqui: continua no
 * caixa. A lista "Obras canceladas no período" (`cancelamentos.ts`) é o único lugar que lê o contrário, de propósito.
 */

/** Forma Prisma: propostas que contam como venda. Combine com a janela de datas (`aceitaEm`) de quem chama. */
export function propostaVendida(): { status: "APROVADA"; deletadoEm: null; projeto: { deletadoEm: null; status: { not: "CANCELADO" } } } {
  return { status: "APROVADA", deletadoEm: null, projeto: { deletadoEm: null, status: { not: "CANCELADO" } } };
}

/** Forma SQL: usa os aliases `pr` (Proposta) e `j` (Projeto). Mesma regra de `propostaVendida`. */
export const VENDA_VALIDA_SQL = Prisma.sql`pr.status = 'APROVADA' AND pr."deletadoEm" IS NULL AND j."deletadoEm" IS NULL AND j.status <> 'CANCELADO'`;
