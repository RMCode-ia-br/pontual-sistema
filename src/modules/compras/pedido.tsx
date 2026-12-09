import "server-only";

import { renderToBuffer } from "@react-pdf/renderer";

import { prisma } from "@/lib/db";
import { linkWhatsApp } from "@/lib/dominio/modelos-texto";
import { dataDoPedido, detalheDaLinhaDoPedido, montarTextoDoPedido, quantidadeDaLinhaDoPedido, subtotalDaLinhaDoPedidoCentavos, unidadeDoPedido } from "@/lib/dominio/texto-pedido-compra";
import { formatarDataCalendario, formatarMoeda } from "@/lib/formatadores";
import { carregarLogo } from "@/modules/propostas/pdf/gerar";

import { PedidoPdf, type DadosDoPedidoPdf } from "./pdf/pedido-pdf";
import type { CompraDetalhe } from "./queries";

/** Dados do pedido para o PDF, com o nome e os dados da empresa lidos de Configurações (nada fixo no código). */
export async function dadosDoPedidoPdf(c: CompraDetalhe): Promise<{ dados: DadosDoPedidoPdf; logoCaminho: string | null }> {
  const cfg = await prisma.configuracaoEmpresa.findUnique({ where: { id: "singleton" } });
  const itens = c.itens.map((i) => ({
    ordem: i.ordem,
    descricao: i.produto ?? i.descricao ?? "Item",
    detalhe: detalheDaLinhaDoPedido(i),
    quantidade: quantidadeDaLinhaDoPedido(i),
    unidade: unidadeDoPedido(i.unidadeCompra, i.pecas != null),
    precoCentavos: i.precoUnitarioCentavos,
    subtotalCentavos: subtotalDaLinhaDoPedidoCentavos(i),
  }));
  return {
    logoCaminho: cfg?.logoCaminho ?? null,
    dados: {
      numero: c.numero,
      data: dataDoPedido(c.dataPedido),
      fornecedor: c.fornecedor,
      empresa: { nomeFantasia: cfg?.nomeFantasia ?? null, razaoSocial: cfg?.razaoSocial ?? null, corPrimaria: cfg?.corPrimaria ?? null, cnpj: cfg?.cnpj ?? null, endereco: cfg?.endereco ?? null, cidade: cfg?.cidade ?? null, uf: cfg?.uf ?? null, cep: cfg?.cep ?? null, telefone: cfg?.telefone ?? null, email: cfg?.emailContato ?? null },
      previsaoEntrega: c.previsaoEntrega,
      condicoes: c.condicoes,
      observacao: c.observacao,
      itens,
      totalCentavos: c.totalCentavos,
      itensSemPreco: c.itensSemPreco,
    },
  };
}

export async function gerarPdfDoPedido(c: CompraDetalhe): Promise<Buffer> {
  const { dados, logoCaminho } = await dadosDoPedidoPdf(c);
  const logo = await carregarLogo(logoCaminho);
  return renderToBuffer(<PedidoPdf d={dados} logo={logo} />);
}

/** Texto e link do WhatsApp do pedido (o link só existe se o fornecedor tem telefone válido). */
export async function mensagemDoPedido(c: CompraDetalhe): Promise<{ texto: string; link: string | null }> {
  const cfg = await prisma.configuracaoEmpresa.findUnique({ where: { id: "singleton" }, select: { nomeFantasia: true } });
  const texto = montarTextoDoPedido({
    empresa: cfg?.nomeFantasia ?? null,
    fornecedor: c.fornecedor,
    numero: c.numero,
    itens: c.itens.map((i) => ({
      descricao: i.produto ?? i.descricao ?? "Item",
      quantidade: quantidadeDaLinhaDoPedido(i),
      unidade: unidadeDoPedido(i.unidadeCompra, i.pecas != null),
      detalhe: detalheDaLinhaDoPedido(i),
      preco: i.precoUnitarioCentavos === null ? null : formatarMoeda(i.precoUnitarioCentavos),
      // Vidro por peça: o fornecedor vê o total da linha (quantidade × preço + película) e não precisa refazer a conta.
      subtotal: i.pecas != null && i.precoUnitarioCentavos !== null ? formatarMoeda(subtotalDaLinhaDoPedidoCentavos(i) ?? 0) : null,
    })),
    previsaoEntrega: c.previsaoEntrega ? formatarDataCalendario(c.previsaoEntrega) : null,
    condicoes: c.condicoes,
    observacao: c.observacao,
  });
  return { texto, link: c.fornecedorTelefone ? linkWhatsApp(c.fornecedorTelefone, texto) : null };
}
