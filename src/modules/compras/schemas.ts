import { z } from "zod";

import { lerQuantidade } from "@/lib/dominio/estoque";
import { textoParaInteiro } from "@/lib/dominio/numeros";
import { MOTIVOS_DE_CANCELAMENTO_DE_PECA, MOTIVOS_DE_REPOSICAO, PROBLEMAS_DE_RECEBIMENTO, quantidadeDaLinhaMilesimos } from "@/lib/dominio/vidro-compra";
import { parseMoedaParaCentavos } from "@/lib/formatadores";

import type { EntradaDeCancelamentoDePecas, EntradaDeCompra, EntradaDeReposicao, EntradaDeRecebimento, ItemDeCompraEntrada, ItemRecebido, UnidadeDeCompra } from "./servico";

/** Texto ausente vira vazio. */
const bruto = (max: number) => z.preprocess((v) => (typeof v === "string" ? v : ""), z.string().trim().max(max, `Use no máximo ${max} caracteres.`));
const id = z.string().trim().min(1).max(64);

function dataValida(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export const UNIDADES_DE_COMPRA = ["UN", "M", "M2", "KG", "BARRA", "L", "PAR", "CJ"] as const;

const itemBruto = z
  .object({
    id: z.string().max(64).nullish(),
    produtoId: z.string().max(64).nullish(),
    descricao: z.string().max(200).nullish(),
    unidadeCompra: z.string().max(10),
    quantidade: z.string().max(20),
    /** Preço por unidade de compra; na linha de vidro por peça, o PREÇO DO m². */
    preco: z.string().max(24),
    larguraMm: z.string().max(8).nullish(),
    alturaMm: z.string().max(8).nullish(),
    espessuraMm: z.string().max(8).nullish(),
    tipoVidroId: z.string().max(64).nullish(),
    beneficiamentos: z.string().max(200).nullish(),
    itemPropostaId: z.string().max(64).nullish(),
    itemPropostaMedidaId: z.string().max(64).nullish(),
    // Vidro por peça (vazio = linha comum): peças, m² cobrado POR PEÇA (digitado) e película da linha em reais (digitada).
    pecas: z.string().max(6).nullish(),
    m2Cobrado: z.string().max(14).nullish(),
    pelicula: z.string().max(24).nullish(),
  })
  .strict();

export const compraSchema = z
  .object({
    fornecedorId: bruto(64).refine((v) => v.length > 0, "Escolha o fornecedor."),
    tipo: z.enum(["MATERIAL", "VIDRO"], { message: "Escolha o tipo." }),
    destino: z.enum(["ESTOQUE", "OBRA"], { message: "Escolha o destino." }),
    projetoId: bruto(64),
    previsaoEntrega: bruto(10).refine((v) => v === "" || dataValida(v), "Previsão: informe uma data válida."),
    condicoes: bruto(300),
    observacao: bruto(1000),
    itens: z.array(itemBruto).min(1, "Inclua ao menos um item.").max(100, "No máximo 100 itens por compra."),
    fazerPedido: z.boolean().optional(),
  })
  .strict();

/** Medida em mm: vazio = não informada (null). Texto que não se lê ("1.5", "abc") NÃO vira "sem medida" em silêncio: vira erro. */
function medidaEmMm(t: string | null | undefined): { valor: number | null; erro: boolean } {
  const texto = (t ?? "").trim();
  if (texto === "") return { valor: null, erro: false };
  const n = textoParaInteiro(texto);
  return n === null || n <= 0 ? { valor: null, erro: true } : { valor: n, erro: false };
}

/** Converte o formulário em entrada do serviço, devolvendo erros por item (`item:<n>`) quando algo não se lê. */
export function lerCompra(d: z.output<typeof compraSchema>): { ok: true; entrada: EntradaDeCompra } | { ok: false; erro: string; campos: Record<string, string> } {
  const campos: Record<string, string> = {};
  const itens: ItemDeCompraEntrada[] = [];
  d.itens.forEach((i, n) => {
    // Linha de vidro por peça: tem o campo "peças" preenchido (as demais seguem a regra de sempre).
    const porPeca = (i.pecas ?? "").trim() !== "";
    let q: number | null;
    let pecas: number | null = null;
    let m2Cobrado: number | null = null;
    let pelicula: number | null = null;
    if (porPeca) {
      pecas = textoParaInteiro((i.pecas ?? "").trim());
      if (pecas === null || pecas <= 0) campos[`item:${n}:pecas`] = "Peças: número inteiro maior que zero.";
      m2Cobrado = lerQuantidade(i.m2Cobrado ?? "");
      if (m2Cobrado === null || m2Cobrado <= 0) campos[`item:${n}:m2Cobrado`] = "m² cobrados por peça: maior que zero, com até 3 casas (ex.: 1,520).";
      if ((i.pelicula ?? "").trim() !== "") {
        pelicula = parseMoedaParaCentavos(i.pelicula ?? "");
        if (pelicula === null || pelicula < 0) campos[`item:${n}:pelicula`] = "Película em reais, ex.: 50,00 (zero ou mais).";
      }
      // A quantidade da linha (m²) nunca é digitada: é peças × m² cobrado por peça.
      q = pecas !== null && pecas > 0 && m2Cobrado !== null && m2Cobrado > 0 ? quantidadeDaLinhaMilesimos(pecas, m2Cobrado) : null;
      if (i.unidadeCompra !== "M2") campos[`item:${n}:unidade`] = "Vidro por peça é comprado em m².";
    } else {
      q = lerQuantidade(i.quantidade);
      if (q === null || q <= 0) campos[`item:${n}:quantidade`] = "Quantidade maior que zero, com até 3 casas.";
    }
    let preco: number | null = null;
    if (i.preco.trim() !== "") {
      preco = parseMoedaParaCentavos(i.preco);
      if (preco === null || preco <= 0) campos[`item:${n}:preco`] = porPeca ? "Preço do m² em reais, ex.: 180,00." : "Preço em reais, ex.: 12,50.";
    }
    if (!(UNIDADES_DE_COMPRA as readonly string[]).includes(i.unidadeCompra)) campos[`item:${n}:unidade`] = "Unidade inválida.";
    const largura = medidaEmMm(i.larguraMm);
    const altura = medidaEmMm(i.alturaMm);
    const espessura = medidaEmMm(i.espessuraMm);
    if (largura.erro) campos[`item:${n}:larguraMm`] = "Largura em mm, só números inteiros (ex.: 1200).";
    if (altura.erro) campos[`item:${n}:alturaMm`] = "Altura em mm, só números inteiros (ex.: 2100).";
    if (espessura.erro) campos[`item:${n}:espessuraMm`] = "Espessura em mm, só números inteiros (ex.: 8).";
    itens.push({
      id: i.id || undefined,
      produtoId: i.produtoId || null,
      descricao: i.descricao?.trim() || null,
      unidadeCompra: i.unidadeCompra as UnidadeDeCompra,
      quantidadeMilesimos: q ?? 0,
      precoUnitarioCentavos: preco,
      larguraMm: largura.valor,
      alturaMm: altura.valor,
      espessuraMm: espessura.valor,
      tipoVidroId: i.tipoVidroId || null,
      beneficiamentos: i.beneficiamentos?.trim() || null,
      itemPropostaId: i.itemPropostaId || null,
      itemPropostaMedidaId: i.itemPropostaMedidaId || null,
      pecas: porPeca ? pecas : null,
      m2CobradoPecaMilesimos: porPeca ? m2Cobrado : null,
      peliculaCentavos: porPeca ? pelicula : null,
    });
  });
  if (Object.keys(campos).length > 0) return { ok: false, erro: "Confira os itens da compra.", campos };
  return {
    ok: true,
    entrada: {
      fornecedorId: d.fornecedorId,
      tipo: d.tipo,
      destino: d.destino,
      projetoId: d.destino === "OBRA" ? d.projetoId || null : null,
      previsaoEntrega: d.previsaoEntrega || null,
      condicoes: d.condicoes || null,
      observacao: d.observacao || null,
      itens,
    },
  };
}

export const compraIdSchema = z.object({ compraId: id });
export const cancelarCompraSchema = z.object({ compraId: id, motivo: bruto(300).refine((v) => v.length >= 3, "Informe o motivo do cancelamento.") });
export const estornoDeRecebimentoSchema = z.object({ recebimentoId: id, motivo: bruto(300).refine((v) => v.length >= 3, "Informe o motivo do estorno.") });

const itemRecebidoBruto = z
  .object({
    itemCompraId: id,
    quantidade: z.string().max(20),
    quantidadeEstoque: z.string().max(20).nullish(),
    valorTotal: z.string().max(24).nullish(),
    atualizarPrecoKg: z.boolean().optional(),
    // Linha de vidro por peça (conferência do que chegou). Quando vêm, a linha é lida por peças e `quantidade` é ignorada.
    pecasCertas: z.string().max(6).nullish(),
    pecasComProblema: z.string().max(6).nullish(),
    /** true = o fornecedor cobra as peças com problema (contam como recebidas); false = não cobra (saem do pedido). */
    problemaCobrar: z.boolean().nullish(),
    problema: z.union([z.enum(PROBLEMAS_DE_RECEBIMENTO), z.literal("")]).nullish(),
    problemaObs: z.string().max(200).nullish(),
    pecasFaltaram: z.string().max(6).nullish(),
    abrirReposicao: z.boolean().nullish(),
    reposicaoFornecedorId: z.string().max(64).nullish(),
    /** O que a tela viu ao abrir a conferência (peças do pedido e já recebidas): se o pedido mudou, o servidor recusa (duplo clique, outra aba). */
    esperadoPecas: z.string().max(6).nullish(),
    esperadoRecebidas: z.string().max(6).nullish(),
  })
  .strict();

export const recebimentoSchema = z
  .object({
    compraId: id,
    data: bruto(10).refine(dataValida, "Data: informe uma data válida."),
    observacao: bruto(300),
    itens: z.array(itemRecebidoBruto).min(1, "Informe o que chegou.").max(100),
    gerarConta: z.boolean().optional(),
    contaVencimento: bruto(10),
    contaParcelas: bruto(3),
    contaCategoriaId: bruto(64),
    contaForma: bruto(20),
  })
  .strict();

/** Peças digitadas ("" = zero); texto que não é número inteiro vira erro (nunca zero em silêncio). */
function pecasDoTexto(t: string | null | undefined): number | null {
  const texto = (t ?? "").trim();
  return texto === "" ? 0 : textoParaInteiro(texto);
}

const FORMAS = ["PIX", "TRANSFERENCIA", "ESPECIE", "CARTAO_CREDITO", "BOLETO"] as const;

export function lerRecebimento(d: z.output<typeof recebimentoSchema>): { ok: true; entrada: EntradaDeRecebimento } | { ok: false; erro: string; campos: Record<string, string> } {
  const campos: Record<string, string> = {};
  const itens: ItemRecebido[] = [];
  d.itens.forEach((i, n) => {
    // Linha de vidro por peça: lida pela conferência (certas, com problema, faltaram).
    if (i.pecasCertas != null || i.pecasComProblema != null || i.pecasFaltaram != null) {
      const certas = pecasDoTexto(i.pecasCertas);
      const comProblema = pecasDoTexto(i.pecasComProblema);
      const faltaram = pecasDoTexto(i.pecasFaltaram);
      if (certas === null || certas < 0) campos[`item:${n}:certas`] = "Peças certas: número inteiro, zero ou mais.";
      if (comProblema === null || comProblema < 0) campos[`item:${n}:comProblema`] = "Peças com problema: número inteiro, zero ou mais.";
      if (faltaram === null || faltaram < 0) campos[`item:${n}:faltaram`] = "Peças que faltaram: número inteiro, zero ou mais.";
      if (certas === null || comProblema === null || faltaram === null) return;
      if (certas === 0 && comProblema === 0 && faltaram === 0) return; // essa linha não teve nada agora
      const esperadoPecas = pecasDoTexto(i.esperadoPecas);
      const esperadoRecebidas = pecasDoTexto(i.esperadoRecebidas);
      if ((i.esperadoPecas ?? "").trim() === "" || esperadoPecas === null || esperadoRecebidas === null || esperadoPecas <= 0) {
        campos[`item:${n}:esperado`] = "Recarregue a página e abra a conferência de novo.";
        return;
      }
      itens.push({
        itemCompraId: i.itemCompraId,
        quantidadeCompraMilesimos: 0,
        pecas: {
          certas,
          comProblema,
          cobrarProblema: i.problemaCobrar === true,
          problema: i.problema ? i.problema : null,
          problemaObs: i.problemaObs?.trim() || null,
          faltaram,
          abrirReposicao: i.abrirReposicao === true ? { fornecedorId: i.reposicaoFornecedorId || null } : null,
          esperado: { pecasDoPedido: esperadoPecas, jaRecebidas: esperadoRecebidas },
        },
      });
      return;
    }
    // Linha sem quantidade = esse item não chegou agora.
    if (i.quantidade.trim() === "") return;
    const q = lerQuantidade(i.quantidade);
    if (q === null || q <= 0) campos[`item:${n}:quantidade`] = "Quantidade maior que zero, com até 3 casas.";
    let qe: number | null = null;
    if (i.quantidadeEstoque && i.quantidadeEstoque.trim() !== "") {
      qe = lerQuantidade(i.quantidadeEstoque);
      if (qe === null || qe <= 0) campos[`item:${n}:estoque`] = "Quantidade maior que zero, com até 3 casas.";
    }
    let valor: number | null = null;
    if (i.valorTotal && i.valorTotal.trim() !== "") {
      valor = parseMoedaParaCentavos(i.valorTotal);
      if (valor === null || valor <= 0) campos[`item:${n}:valor`] = "Valor em reais, ex.: 195,00.";
    }
    itens.push({ itemCompraId: i.itemCompraId, quantidadeCompraMilesimos: q ?? 0, quantidadeEstoqueMilesimos: qe, valorTotalCentavos: valor, atualizarPrecoKg: i.atualizarPrecoKg === true });
  });
  if (itens.length === 0 && Object.keys(campos).length === 0) return { ok: false, erro: "Informe a quantidade de ao menos um item que chegou.", campos: {} };

  let contaPagar: EntradaDeRecebimento["contaPagar"] = null;
  if (d.gerarConta) {
    if (!dataValida(d.contaVencimento)) campos.contaVencimento = "Informe o vencimento.";
    if (!d.contaCategoriaId) campos.contaCategoriaId = "Escolha a categoria da despesa.";
    const parcelas = Number(d.contaParcelas || "1");
    if (!Number.isInteger(parcelas) || parcelas < 1 || parcelas > 60) campos.contaParcelas = "De 1 a 60 parcelas.";
    const forma = (FORMAS as readonly string[]).includes(d.contaForma) ? (d.contaForma as (typeof FORMAS)[number]) : null;
    if (Object.keys(campos).length === 0) contaPagar = { categoriaId: d.contaCategoriaId, vencimento: d.contaVencimento, parcelas, forma };
  }
  if (Object.keys(campos).length > 0) return { ok: false, erro: "Confira o que foi digitado.", campos };
  return { ok: true, entrada: { compraId: d.compraId, data: d.data, observacao: d.observacao || null, itens, contaPagar } };
}

export const reposicaoSchema = z
  .object({
    itemCompraId: id,
    fornecedorId: bruto(64).refine((v) => v.length > 0, "Escolha o fornecedor."),
    motivo: z.enum(MOTIVOS_DE_REPOSICAO, { message: "Escolha o motivo da reposição." }),
    observacao: bruto(300),
    pecas: bruto(6),
    /** Só no motivo "medida corrigida". */
    larguraMm: bruto(8),
    alturaMm: bruto(8),
  })
  .strict();

/** Converte o formulário da reposição em entrada do serviço (texto que não se lê vira erro por campo, nunca "vazio" em silêncio). */
export function lerReposicao(d: z.output<typeof reposicaoSchema>): { ok: true; entrada: EntradaDeReposicao } | { ok: false; erro: string; campos: Record<string, string> } {
  const campos: Record<string, string> = {};
  const pecas = textoParaInteiro(d.pecas);
  if (pecas === null || pecas <= 0) campos.pecas = "Peças: número inteiro maior que zero.";
  const largura = medidaEmMm(d.larguraMm);
  const altura = medidaEmMm(d.alturaMm);
  if (largura.erro) campos.larguraMm = "Largura em mm, só números inteiros (ex.: 1200).";
  if (altura.erro) campos.alturaMm = "Altura em mm, só números inteiros (ex.: 2100).";
  if (Object.keys(campos).length > 0) return { ok: false, erro: "Confira o que foi digitado.", campos };
  return { ok: true, entrada: { itemCompraId: d.itemCompraId, fornecedorId: d.fornecedorId, motivo: d.motivo, observacao: d.observacao || null, pecas, larguraNovaMm: largura.valor, alturaNovaMm: altura.valor } };
}

export const cancelamentoDePecasSchema = z
  .object({
    itemCompraId: id,
    motivo: z.enum(MOTIVOS_DE_CANCELAMENTO_DE_PECA, { message: "Escolha o motivo do cancelamento." }),
    observacao: bruto(300),
    /** Vazio = todas as peças pendentes da linha. */
    pecas: bruto(6),
    /** O que a tela viu ao abrir o diálogo (peças do pedido e já recebidas): se o pedido mudou, o servidor recusa (duplo clique, outra aba). */
    esperadoPecas: bruto(6),
    esperadoRecebidas: bruto(6),
  })
  .strict();

/** Converte o diálogo "cancelar peças pendentes" em entrada do serviço (texto que não é número inteiro vira erro por campo). */
export function lerCancelamentoDePecas(d: z.output<typeof cancelamentoDePecasSchema>): { ok: true; entrada: EntradaDeCancelamentoDePecas } | { ok: false; erro: string; campos: Record<string, string> } {
  const campos: Record<string, string> = {};
  const pecas = d.pecas === "" ? null : textoParaInteiro(d.pecas);
  if (d.pecas !== "" && (pecas === null || pecas <= 0)) campos.pecas = "Peças a cancelar: número inteiro maior que zero (ou vazio para todas as pendentes).";
  const esperadoPecas = d.esperadoPecas === "" ? null : textoParaInteiro(d.esperadoPecas);
  const esperadoRecebidas = d.esperadoRecebidas === "" ? null : textoParaInteiro(d.esperadoRecebidas);
  if (esperadoPecas === null || esperadoPecas <= 0 || esperadoRecebidas === null || esperadoRecebidas < 0) campos.esperado = "Recarregue a página e abra o cancelamento de novo.";
  if (Object.keys(campos).length > 0) return { ok: false, erro: "Confira o que foi digitado.", campos };
  return { ok: true, entrada: { itemCompraId: d.itemCompraId, motivo: d.motivo, observacao: d.observacao || null, pecas, esperado: { pecasDoPedido: esperadoPecas as number, jaRecebidas: esperadoRecebidas as number } } };
}
