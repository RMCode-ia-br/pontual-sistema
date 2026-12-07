import { parcelasDoCartao } from "@/lib/dominio/alternativas-pagamento";
import type { FormaComparavel } from "@/lib/dominio/ciclo-proposta";

import type { ConteudoProposta } from "./conteudo";

/**
 * Formas de pagamento de um conteúdo (snapshot ou rascunho) no formato da comparação de revisões. Nas linhas do quadro "À prazo" a
 * parcela comparada é a que o CLIENTE paga, com a nota fiscal (a mesma do PDF e da tela de aceite: total ÷ vezes), e não a parcela
 * digitada, que é de antes da nota; assim a parcela e o total mostrados lado a lado batem. Snapshot antigo (sem a marca): só o total.
 */
export function formasParaComparar(c: ConteudoProposta): FormaComparavel[] {
  return (c.formasPagamento ?? []).map((f) => ({
    nome: f.nome,
    parcelamento: !!f.parcelamento,
    totais: f.porOpcao.map((t) => ({
      opcaoNome: c.opcoes.find((o) => o.id === t.opcaoId)?.nome ?? "",
      totalCentavos: t.totalCentavos,
      parcelaCentavos: f.parcelamento && t.parcelaCentavos !== undefined && t.totalCentavos > 0 ? parcelasDoCartao(t.totalCentavos, f.parcelamento.vezes)[0] : null,
    })),
  }));
}
