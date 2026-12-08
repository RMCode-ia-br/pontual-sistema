"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";

import { ErroNegocio, executar, falha, falhaDeValidacao, sucesso, type ResultadoAcao } from "@/lib/acoes";
import { registrarAuditoria } from "@/lib/auditoria";
import { extrairIp } from "@/lib/auth/autenticar";
import { exigirSessao } from "@/lib/auth/sessao";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissoes";
import { campoIdObrigatorio } from "@/lib/validadores/campos";
import { registrarInteracao } from "@/modules/interacoes/registrar";

import { calcularAlternativa } from "@/lib/dominio/alternativas-pagamento";
import { calcularTotais } from "@/lib/dominio/preco";

import { lerAlternativas, lerCronograma, propostaSchema, type EntradaProposta } from "../schemas";
import { calcularPrecoDoItem, exigirRascunho } from "../servico";
import { copiarProposta } from "../servico-ciclo";
import { criarRascunhoDeProposta } from "../servico-rascunho";

function revalidar(id?: string, projetoId?: string) {
  revalidatePath("/propostas");
  if (id) revalidatePath(`/propostas/${id}`);
  if (projetoId) revalidatePath(`/projetos/${projetoId}`);
}

const paraData = (v: string | null) => (v ? new Date(`${v}T00:00:00.000Z`) : null);

const camposAuditados = {
  id: true,
  numero: true,
  revisao: true,
  parte: true,
  status: true,
  data: true,
  clienteNome: true,
  enderecoObra: true,
  tituloEscopo: true,
  comNotaFiscal: true,
  acrescimoNotaPb: true,
  comissaoArquitetoPb: true,
  comissaoIndicacaoPb: true,
  markupPb: true,
  modoPrazo: true,
  prazoTotalMinDias: true,
  prazoTotalMaxDias: true,
  prazoMaterialDias: true,
  prazoExecucaoDias: true,
  prazoVidrosDias: true,
  validadeTexto: true,
  validadeAte: true,
  condicaoId: true,
  condicaoTextoLivre: true,
  dadosPagamento: true,
  exibirValorPorItem: true,
  descricoesMaiusculas: true,
} as const;

/** Cria a proposta (rascunho) a partir do projeto: cabeçalho do cliente, textos padrão e primeira opção. */
export async function criarProposta(projetoIdBruto: string): Promise<ResultadoAcao<{ id: string }>> {
  const sessao = await exigirSessao();
  if (!can(sessao, "criar", "proposta")) return falha("Sem permissão.");
  const projetoId = campoIdObrigatorio("Projeto inválido.").safeParse(projetoIdBruto);
  if (!projetoId.success) return falha("Projeto inválido.");

  return executar("propostas.criar", async () => {
    const ip = extrairIp(await headers());
    const criada = await prisma.$transaction((tx) => criarRascunhoDeProposta(tx, { usuario: sessao, projetoId: projetoId.data, ip }));
    revalidar(criada.id, criada.projetoId);
    revalidatePath("/funil");
    return sucesso({ id: criada.id }, `Proposta ${criada.numero} criada.`);
  });
}

type TxAlt = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/**
 * Troca inteira das formas de pagamento extras (exclusão lógica + recriação, como o cronograma principal).
 * Confere cada forma contra os itens JÁ gravados: o total digitado precisa ficar a no máximo 50% da opção (decisão 141).
 */
async function salvarAlternativas(tx: TxAlt, d: { propostaId: string; alternativas: import("../schemas").AlternativaLida[]; comNotaFiscal: boolean; acrescimoNotaPb: number; usuarioId: string }) {
  const agora = new Date();
  const antigas = await tx.alternativaPagamento.findMany({ where: { propostaId: d.propostaId, deletadoEm: null }, select: { id: true } });
  if (antigas.length > 0) {
    const ids = antigas.map((a) => a.id);
    const baixa = { deletadoEm: agora, atualizadoPorId: d.usuarioId };
    await tx.propostaParcela.updateMany({ where: { alternativaId: { in: ids }, deletadoEm: null }, data: baixa });
    await tx.alternativaPagamentoTotal.updateMany({ where: { alternativaId: { in: ids }, deletadoEm: null }, data: baixa });
    await tx.alternativaPagamento.updateMany({ where: { id: { in: ids } }, data: baixa });
  }
  if (d.alternativas.length === 0) return;

  const [opcoes, itens] = await Promise.all([
    tx.opcaoProposta.findMany({ where: { propostaId: d.propostaId, deletadoEm: null }, orderBy: { ordem: "asc" }, select: { id: true, nome: true, descontoCentavos: true } }),
    tx.itemProposta.findMany({ where: { propostaId: d.propostaId, deletadoEm: null }, select: { opcaoId: true, precoTotalCentavos: true } }),
  ]);
  const bases = calcularTotais(itens.map((i) => ({ ...i, medidas: [] })), opcoes, d.comNotaFiscal, d.acrescimoNotaPb);
  const nomeDaOpcao = (id: string) => opcoes.find((o) => o.id === id)?.nome ?? "";
  for (const a of d.alternativas) {
    for (const t of a.totais) if (!opcoes.some((o) => o.id === t.opcaoId)) throw new ErroNegocio(`Forma "${a.nome}": uma das opções não existe mais. Recarregue a página.`);
    for (const b of bases) {
      if (b.baseCentavos <= 0) continue; // opção ainda sem itens: o envio já exige itens e valor
      const total = a.totais.find((t) => t.opcaoId === b.opcaoId)?.baseCentavos;
      const r = calcularAlternativa({ referenciaCentavos: b.baseCentavos, modo: a.modoAjuste, ajustePb: a.ajustePb, totalDigitadoCentavos: total, comNotaFiscal: d.comNotaFiscal, acrescimoNotaPb: d.acrescimoNotaPb });
      if (!r.ok) throw new ErroNegocio(`Forma "${a.nome}"${opcoes.length > 1 ? `, opção "${nomeDaOpcao(b.opcaoId)}"` : ""}: ${r.erro}`);
    }
  }

  for (const [i, a] of d.alternativas.entries()) {
    const criada = await tx.alternativaPagamento.create({
      data: { propostaId: d.propostaId, ordem: i + 1, nome: a.nome, condicaoId: a.condicaoId, textoLivre: a.textoLivre, modoAjuste: a.modoAjuste, ajustePb: a.ajustePb, repasseCartao: a.repasseCartao, criadoPorId: d.usuarioId, atualizadoPorId: d.usuarioId },
      select: { id: true },
    });
    if (a.parcelas.length > 0) {
      await tx.propostaParcela.createMany({
        data: a.parcelas.map((p) => ({ propostaId: d.propostaId, alternativaId: criada.id, ordem: p.ordem, descricao: p.descricao, percentualPb: p.percentualPb, gatilho: p.gatilho, forma: p.forma, diasApos: p.diasApos ?? null, dataFixa: paraData(p.dataFixa ?? null), parcelasCartao: p.parcelasCartao ?? null, criadoPorId: d.usuarioId, atualizadoPorId: d.usuarioId })),
      });
    }
    if (a.modoAjuste === "TOTAL_DIGITADO" && a.totais.length > 0) {
      await tx.alternativaPagamentoTotal.createMany({ data: a.totais.map((t) => ({ alternativaId: criada.id, opcaoId: t.opcaoId, baseCentavos: t.baseCentavos, criadoPorId: d.usuarioId, atualizadoPorId: d.usuarioId })) });
    }
  }
}

/** Salva cabeçalho, condições comerciais e cronograma. Mudar o markup da proposta recalcula os itens por composição. */
export async function salvarProposta(entrada: EntradaProposta): Promise<ResultadoAcao> {
  const sessao = await exigirSessao();
  if (!can(sessao, "editar", "proposta")) return falha("Sem permissão.");
  const lido = propostaSchema.safeParse(entrada);
  if (!lido.success) return falhaDeValidacao(lido.error);
  const v = lido.data;
  const cronograma = lerCronograma(v.parcelas);
  if ("erro" in cronograma) return falha(cronograma.erro);
  if (cronograma.parcelas.length > 0 && v.condicaoTextoLivre) return falha("Uma condição com texto livre não tem parcelas.");
  const nomePrincipal = (v.nomePagamentoPrincipal ?? "").trim();
  const extras = lerAlternativas(v.alternativas, nomePrincipal || "Forma A");
  if ("erro" in extras) return falha(extras.erro);
  if (v.modoPrazo === "TOTAL" && v.prazoTotalMinDias && v.prazoTotalMaxDias && v.prazoTotalMinDias > v.prazoTotalMaxDias) {
    return falha("O prazo mínimo não pode ser maior que o máximo.", { prazoTotalMinDias: "Maior que o máximo." });
  }

  return executar("propostas.salvar", async () => {
    const ip = extrairIp(await headers());
    const resultado = await prisma.$transaction(async (tx) => {
      const atual = await exigirRascunho(tx, v.id);
      if (v.condicaoId) {
        const existe = await tx.condicaoPagamento.count({ where: { id: v.condicaoId, deletadoEm: null } });
        if (!existe) throw new ErroNegocio("A condição de pagamento escolhida não foi encontrada.");
      }
      for (const a of extras.alternativas) {
        if (a.condicaoId && !(await tx.condicaoPagamento.count({ where: { id: a.condicaoId, deletadoEm: null } }))) throw new ErroNegocio(`A condição de pagamento da forma "${a.nome}" não foi encontrada.`);
      }
      const antes = await tx.proposta.findUniqueOrThrow({ where: { id: v.id }, select: camposAuditados });
      // Sem "ver custo e margem" o campo de markup da proposta nem existe na tela: o guardado é PRESERVADO.
      const novoMarkup = can(sessao, "ver", "custo") ? v.markup : antes.markupPb;
      const depois = await tx.proposta.update({
        where: { id: v.id },
        data: {
          parte: v.parte || null,
          data: paraData(v.data) as Date,
          consultorNome: v.consultorNome || null,
          consultorCargo: v.consultorCargo || null,
          clienteNome: v.clienteNome,
          clienteDocumento: v.clienteDocumento || null,
          clienteContato: v.clienteContato || null,
          clienteTelefone: v.clienteTelefone || null,
          clienteEmail: v.clienteEmail || null,
          enderecoObra: v.enderecoObra || null,
          tituloEscopo: v.tituloEscopo,
          comNotaFiscal: v.comNotaFiscal,
          acrescimoNotaPb: v.acrescimoNota ?? antes.acrescimoNotaPb,
          comissaoArquitetoPb: v.comissaoArquiteto ?? 0,
          comissaoIndicacaoPb: v.comissaoIndicacao ?? 0,
          markupPb: novoMarkup,
          modoPrazo: v.modoPrazo,
          prazoTotalMinDias: v.modoPrazo === "TOTAL" ? v.prazoTotalMinDias : null,
          prazoTotalMaxDias: v.modoPrazo === "TOTAL" ? v.prazoTotalMaxDias : null,
          prazoMaterialDias: v.modoPrazo === "POR_ETAPA" ? v.prazoMaterialDias : null,
          prazoExecucaoDias: v.modoPrazo === "POR_ETAPA" ? v.prazoExecucaoDias : null,
          prazoVidrosDias: v.modoPrazo === "POR_ETAPA" ? v.prazoVidrosDias : null,
          validadeTexto: v.validadeTexto || null,
          validadeAte: paraData(v.validadeAte),
          condicaoId: v.condicaoId,
          condicaoTextoLivre: v.condicaoTextoLivre || null,
          dadosPagamento: v.dadosPagamento || null,
          nomePagamentoPrincipal: nomePrincipal || null,
          notas: v.notas,
          exibirValorPorItem: v.exibirValorPorItem,
          descricoesMaiusculas: v.descricoesMaiusculas,
          observacoesInternas: v.observacoesInternas || null,
          atualizadoPorId: sessao.id,
        },
        select: camposAuditados,
      });

      // Cronograma: troca inteira (as linhas antigas vão para a exclusão lógica).
      await tx.propostaParcela.updateMany({ where: { propostaId: v.id, deletadoEm: null, alternativaId: null }, data: { deletadoEm: new Date(), atualizadoPorId: sessao.id } });
      if (cronograma.parcelas.length > 0) {
        await tx.propostaParcela.createMany({
          data: cronograma.parcelas.map((p) => ({
            propostaId: v.id,
            ordem: p.ordem,
            descricao: p.descricao,
            percentualPb: p.percentualPb,
            gatilho: p.gatilho,
            forma: p.forma,
            diasApos: p.diasApos ?? null,
            dataFixa: paraData(p.dataFixa ?? null),
            parcelasCartao: p.parcelasCartao ?? null,
            criadoPorId: sessao.id,
            atualizadoPorId: sessao.id,
          })),
        });
      }

      await salvarAlternativas(tx, { propostaId: v.id, alternativas: extras.alternativas, comNotaFiscal: depois.comNotaFiscal, acrescimoNotaPb: depois.acrescimoNotaPb, usuarioId: sessao.id });

      // O markup da proposta muda o preço dos itens por composição que não têm markup próprio.
      let recalculados = 0;
      if (antes.markupPb !== depois.markupPb) {
        const itens = await tx.itemProposta.findMany({
          where: { propostaId: v.id, deletadoEm: null, modoPreco: "COMPOSICAO", markupPb: null },
          select: { id: true, tipologiaId: true, linhaId: true, acabamentoId: true, tipoVidroId: true, espessuraVidroMm: true, folhas: true, medidas: { where: { deletadoEm: null }, select: { larguraMm: true, alturaMm: true, quantidade: true } } },
        });
        for (const i of itens) {
          const calc = await calcularPrecoDoItem(tx, { ...i, modoPreco: "COMPOSICAO", valorManualCentavos: null, markupItemPb: null, markupPropostaPb: depois.markupPb });
          if (calc.ok) {
            await tx.itemProposta.update({ where: { id: i.id }, data: { precoTotalCentavos: calc.precoTotalCentavos, custoEstimadoCentavos: calc.custoEstimadoCentavos, calculadoEm: new Date(), avisoPreco: null, atualizadoPorId: sessao.id } });
            recalculados++;
          }
        }
      }
      await registrarAuditoria(tx, { usuario: sessao, entidade: "Proposta", entidadeId: v.id, acao: "ATUALIZAR", antes, depois: { ...depois, parcelas: cronograma.parcelas.length, formasExtras: extras.alternativas.map((a) => ({ nome: a.nome, modo: a.modoAjuste, ajustePb: a.ajustePb, repasseCartao: a.repasseCartao, parcelas: a.parcelas.length })) }, ip });
      return { projetoId: atual.projetoId, recalculados };
    });
    revalidar(v.id, resultado.projetoId);
    return sucesso(undefined, resultado.recalculados > 0 ? `Proposta salva. ${resultado.recalculados} item(ns) recalculado(s) com o novo markup.` : "Proposta salva.");
  });
}

/** Cópia como base de uma proposta nova (novo número, rascunho). Vale para qualquer status. */
export async function duplicarProposta(propostaIdBruto: string): Promise<ResultadoAcao<{ id: string }>> {
  const sessao = await exigirSessao();
  if (!can(sessao, "criar", "proposta")) return falha("Sem permissão.");
  const propostaId = campoIdObrigatorio("Proposta inválida.").safeParse(propostaIdBruto);
  if (!propostaId.success) return falha("Proposta inválida.");

  return executar("propostas.duplicar", async () => {
    const ip = extrairIp(await headers());
    const criada = await prisma.$transaction(async (tx) => {
      const c = await copiarProposta(tx, { usuarioId: sessao.id, origemId: propostaId.data, modo: "NOVA" });
      const projeto = await tx.projeto.findUniqueOrThrow({ where: { id: c.projetoId }, select: { clienteId: true } });
      await registrarInteracao(tx, { tipo: "SISTEMA", texto: `Proposta ${c.numero} criada como cópia da ${c.origemNumero}.`, clienteId: projeto.clienteId, projetoId: c.projetoId, usuarioId: sessao.id });
      await registrarAuditoria(tx, { usuario: sessao, entidade: "Proposta", entidadeId: c.id, acao: "DUPLICAR", depois: { numero: c.numero, origem: c.origemNumero }, ip });
      return c;
    });
    revalidar(criada.id, criada.projetoId);
    return sucesso({ id: criada.id }, `Proposta ${criada.numero} criada como cópia.`);
  });
}

/** Exclusão lógica; só rascunho (proposta enviada tem histórico e se cancela, não se apaga). */
export async function excluirProposta(propostaIdBruto: string): Promise<ResultadoAcao<{ projetoId: string }>> {
  const sessao = await exigirSessao();
  if (!can(sessao, "excluir", "proposta")) return falha("Sem permissão.");
  const propostaId = campoIdObrigatorio("Proposta inválida.").safeParse(propostaIdBruto);
  if (!propostaId.success) return falha("Proposta inválida.");

  return executar("propostas.excluir", async () => {
    const ip = extrairIp(await headers());
    const r = await prisma.$transaction(async (tx) => {
      const p = await exigirRascunho(tx, propostaId.data);
      await tx.proposta.update({ where: { id: p.id }, data: { deletadoEm: new Date(), atualizadoPorId: sessao.id } });
      await registrarAuditoria(tx, { usuario: sessao, entidade: "Proposta", entidadeId: p.id, acao: "EXCLUIR", antes: { numero: p.numero, revisao: p.revisao }, ip });
      await registrarInteracao(tx, { tipo: "SISTEMA", texto: `Proposta ${p.numero} (rascunho) excluída.`, clienteId: p.projeto.clienteId, projetoId: p.projetoId, usuarioId: sessao.id });
      return { projetoId: p.projetoId };
    });
    revalidar(undefined, r.projetoId);
    return sucesso({ projetoId: r.projetoId }, "Rascunho excluído.");
  });
}
