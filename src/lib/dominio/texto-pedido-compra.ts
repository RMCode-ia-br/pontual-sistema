// Texto do pedido de compra para o fornecedor (WhatsApp e PDF). Puro: recebe dados prontos e devolve texto. Nada fixo da empresa:
// o nome vem de Configurações. Preço só aparece quando foi informado (nunca "R$ 0,00" para o que não tem preço).

import { dataLocalDoInstante, formatarMoeda } from "../formatadores";

import { formatarQuantidade } from "./estoque";
import { formatarM2 } from "./vidro-compra";

/** Data do pedido: a informada ou, na falta dela, o dia de HOJE em São Paulo (nunca a data em UTC, que vira "amanhã" depois das 21h). */
export function dataDoPedido(dataPedido: string | null, agora: Date = new Date()): string {
  return dataPedido ?? dataLocalDoInstante(agora);
}

/**
 * Unidade como o fornecedor lê. Na linha de vidro POR PEÇA o m² é escrito "m²" (nunca "m2", que parece metro vezes dois); toda outra linha,
 * inclusive material comum em M2, continua como sempre (minúsculas), para o pedido de material não mudar um caractere.
 */
export const unidadeDoPedido = (unidadeCompra: string, linhaPorPeca = false): string => (linhaPorPeca && unidadeCompra === "M2" ? "m²" : unidadeCompra.toLowerCase());

/** O que o pedido precisa saber de uma linha (as mesmas colunas de `ItemDaCompraDetalhe`). */
export type LinhaDoPedido = {
  produtoId: string | null;
  descricao: string | null;
  unidadeCompra: string;
  quantidadeMilesimos: number;
  precoUnitarioCentavos: number | null;
  larguraMm: number | null;
  alturaMm: number | null;
  espessuraMm: number | null;
  tipoVidro: string | null;
  beneficiamentos: string | null;
  pecas: number | null;
  m2CobradoPecaMilesimos: number | null;
  peliculaCentavos: number | null;
};

/** Quantidade da linha: vidro por peça em m² com as 3 casas (a mesma notação do m² cobrado por peça); as demais como sempre. */
export const quantidadeDaLinhaDoPedido = (i: Pick<LinhaDoPedido, "pecas" | "quantidadeMilesimos">): string => (i.pecas != null ? formatarM2(i.quantidadeMilesimos) : formatarQuantidade(i.quantidadeMilesimos));

/** Subtotal da linha = quantidade × preço + película (a película só existe na linha de vidro por peça); sem preço, null (nunca zero). */
export function subtotalDaLinhaDoPedidoCentavos(i: Pick<LinhaDoPedido, "quantidadeMilesimos" | "precoUnitarioCentavos" | "peliculaCentavos">): number | null {
  return i.precoUnitarioCentavos === null ? null : Math.round((i.quantidadeMilesimos * i.precoUnitarioCentavos) / 1000) + (i.peliculaCentavos ?? 0);
}

/**
 * Detalhe da linha para o fornecedor ("2 peças · 1515 × 1003 mm · 8 mm · Temperado · 1,520 m² cobrados por peça · película (valor da linha)
 * R$ 50,00"). A película é um valor FIXO da linha, somado à parte (por isso o rótulo) e só aparece quando a linha tem preço; sem
 * preço do m² a linha é "sem preço" e não mostra valor nenhum. Linha de material comum não ganha nada.
 */
export function detalheDaLinhaDoPedido(i: LinhaDoPedido): string | null {
  const partes = [
    i.pecas != null ? `${i.pecas} ${i.pecas === 1 ? "peça" : "peças"}` : null,
    i.larguraMm && i.alturaMm ? `${i.larguraMm} × ${i.alturaMm} mm` : null,
    i.espessuraMm ? `${i.espessuraMm} mm` : null,
    i.tipoVidro,
    i.beneficiamentos,
    i.m2CobradoPecaMilesimos != null ? `${formatarM2(i.m2CobradoPecaMilesimos)} m² cobrados por peça` : null,
    i.peliculaCentavos && i.precoUnitarioCentavos !== null ? `película (valor da linha) ${formatarMoeda(i.peliculaCentavos)}` : null,
    i.produtoId && i.descricao ? i.descricao : null,
  ].filter(Boolean);
  return partes.length > 0 ? partes.join(" · ") : null;
}

export type ItemDoPedido = {
  descricao: string;
  quantidade: string;
  unidade: string;
  /** "1180 × 980 mm · 8 mm · Temperado" para vidro; vazio nos demais. */
  detalhe: string | null;
  /** Preço por unidade já formatado ("R$ 12,50"); null = sem preço informado. */
  preco: string | null;
  /** Total da linha já formatado (só na linha de vidro por peça com preço): quantidade × preço + película. */
  subtotal?: string | null;
};

export type DadosDoPedido = {
  empresa: string | null;
  fornecedor: string;
  numero: string;
  itens: ItemDoPedido[];
  previsaoEntrega: string | null;
  condicoes: string | null;
  observacao: string | null;
};

/** Mensagem curta de pedido, pronta para colar no WhatsApp. */
export function montarTextoDoPedido(d: DadosDoPedido): string {
  const linhas: string[] = [];
  linhas.push(`Olá! Segue o pedido ${d.numero}${d.empresa ? ` da ${d.empresa}` : ""}:`);
  linhas.push("");
  d.itens.forEach((i, n) => {
    const base = `${n + 1}. ${i.descricao} — ${i.quantidade} ${i.unidade}`;
    const extras = [i.detalhe, i.preco ? `${i.preco} por ${i.unidade}` : null, i.subtotal ? `total da linha ${i.subtotal}` : null].filter(Boolean).join(" · ");
    linhas.push(extras ? `${base} (${extras})` : base);
  });
  if (d.previsaoEntrega) {
    linhas.push("");
    linhas.push(`Previsão de entrega: ${d.previsaoEntrega}`);
  }
  if (d.condicoes) linhas.push(`Condições: ${d.condicoes}`);
  if (d.observacao) linhas.push(`Obs.: ${d.observacao}`);
  linhas.push("");
  linhas.push("Pode confirmar o recebimento e o prazo? Obrigado!");
  return linhas.join("\n");
}
