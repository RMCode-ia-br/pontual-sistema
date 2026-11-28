import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { lerTamanhoDoDesenho } from "@/lib/dominio/desenho-item";
import type { ConteudoProposta } from "./conteudo";
import { criarUrlsDeDownload } from "@/lib/storage";
import { idsDePropostas } from "@/modules/busca/ids-por-busca";
import { situacaoDasRevisoes } from "@/lib/dominio/desfazer-aprovacao";
import { calcularPaginacao, lerParametrosLista, type ParametrosBrutos } from "@/lib/listas/parametros";
import { STATUS_PROPOSTA } from "./schemas";

export const CONFIG_LISTA_PROPOSTAS = { ordenaveis: ["numero", "data", "enviadaEm"], ordemPadrao: "numero", direcaoPadrao: "desc" } as const;

function um(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

export function lerListaPropostas(brutos: ParametrosBrutos) {
  const status = um(brutos.status);
  return {
    parametros: lerParametrosLista(brutos, CONFIG_LISTA_PROPOSTAS),
    filtros: {
      status: (STATUS_PROPOSTA as readonly string[]).includes(status ?? "") ? (status as (typeof STATUS_PROPOSTA)[number]) : undefined,
      projeto: um(brutos.projeto)?.slice(0, 64),
      // Por padrão só a revisão mais recente de cada número (as antigas aparecem com "todas as revisões").
      revisoes: um(brutos.revisoes) === "todas" ? ("todas" as const) : ("vigentes" as const),
    },
  };
}

type FiltrosPropostas = ReturnType<typeof lerListaPropostas>["filtros"];

/** `idsDaBusca`: ids que combinam com o texto digitado (sem acento nem maiúscula), ou `null` quando não há busca. */
function onde(idsDaBusca: string[] | null, filtros: FiltrosPropostas): Prisma.PropostaWhereInput {
  const e: Prisma.PropostaWhereInput[] = [{ deletadoEm: null }, { projeto: { deletadoEm: null } }];
  if (filtros.status) e.push({ status: filtros.status });
  if (filtros.projeto) e.push({ projetoId: filtros.projeto });
  if (filtros.revisoes === "vigentes") e.push({ status: { not: "SUBSTITUIDA" } });
  if (idsDaBusca) e.push({ id: { in: idsDaBusca } });
  return { AND: e };
}

const selecaoLista = {
  id: true,
  numero: true,
  revisao: true,
  parte: true,
  status: true,
  data: true,
  enviadaEm: true,
  clienteNome: true,
  comNotaFiscal: true,
  valorAprovadoCentavos: true,
  projeto: { select: { id: true, codigo: true, titulo: true } },
  opcoes: { where: { deletadoEm: null }, orderBy: { ordem: "asc" as const }, select: { id: true, nome: true, descontoCentavos: true } },
  itens: { where: { deletadoEm: null }, select: { opcaoId: true, precoTotalCentavos: true } },
  acrescimoNotaPb: true,
} satisfies Prisma.PropostaSelect;

export async function listarPropostas(brutos: ParametrosBrutos) {
  const { parametros, filtros } = lerListaPropostas(brutos);
  const where = onde(parametros.busca ? await idsDePropostas(parametros.busca) : null, filtros);
  const total = await prisma.proposta.count({ where });
  const paginacao = calcularPaginacao(total, parametros.pagina, parametros.tamanho);
  const orderBy: Prisma.PropostaOrderByWithRelationInput[] =
    parametros.ordem === "data"
      ? [{ data: parametros.direcao }, { numeroSequencial: "desc" }]
      : parametros.ordem === "enviadaEm"
        ? [{ enviadaEm: { sort: parametros.direcao, nulls: "last" } }, { numeroSequencial: "desc" }]
        : [{ numeroSequencial: parametros.direcao }, { revisao: "desc" }];
  const linhas = await prisma.proposta.findMany({ where, orderBy, skip: (paginacao.pagina - 1) * parametros.tamanho, take: parametros.tamanho, select: selecaoLista });
  return { linhas, paginacao, parametros, filtros };
}

export type PropostaDaLista = Awaited<ReturnType<typeof listarPropostas>>["linhas"][number];

export async function listarPropostasDoProjeto(projetoId: string) {
  return prisma.proposta.findMany({
    where: { projetoId, deletadoEm: null },
    orderBy: [{ numeroSequencial: "desc" }, { revisao: "desc" }],
    select: selecaoLista,
  });
}

export async function obterPropostaParaEditor(id: string) {
  return prisma.proposta.findFirst({
    where: { id, deletadoEm: null, projeto: { deletadoEm: null } },
    include: {
      projeto: { select: { id: true, codigo: true, titulo: true, status: true, clienteId: true, cliente: { select: { id: true, nome: true } } } },
      opcoes: { where: { deletadoEm: null }, orderBy: { ordem: "asc" } },
      grupos: { where: { deletadoEm: null }, orderBy: { ordem: "asc" } },
      parcelas: { where: { deletadoEm: null, alternativaId: null }, orderBy: { ordem: "asc" } },
      alternativasPagamento: { where: { deletadoEm: null }, orderBy: { ordem: "asc" }, include: { parcelas: { where: { deletadoEm: null }, orderBy: { ordem: "asc" } }, totais: { where: { deletadoEm: null } } } },
      itens: {
        where: { deletadoEm: null },
        orderBy: [{ ordem: "asc" }, { id: "asc" }],
        include: {
          medidas: { where: { deletadoEm: null }, orderBy: { ordem: "asc" } },
          tipologia: { select: { id: true, nome: true, tipoDesenho: true, desenhoConfig: true, desenhoAnexo: { select: { id: true, caminho: true, larguraPx: true, alturaPx: true } } } },
          desenhoAnexo: { select: { id: true, caminho: true, larguraPx: true, alturaPx: true } },
          linha: { select: { nome: true } },
          acabamento: { select: { nome: true } },
          tipoVidro: { select: { nome: true } },
        },
      },
    },
  });
}

export type PropostaDoEditor = NonNullable<Awaited<ReturnType<typeof obterPropostaParaEditor>>>;

/**
 * Links temporários (30 min) dos desenhos personalizados dos itens, por caminho do Storage. Se o Storage não responder,
 * devolve vazio: a tela mostra "prévia indisponível" em vez de quebrar a proposta inteira.
 */
export async function urlsDosDesenhosDoEditor(p: PropostaDoEditor): Promise<Record<string, string>> {
  // Só as imagens que a tela pode mostrar. Rascunho: a do item e a da tipologia DOS ITENS desta proposta (a da tipologia também
  // vale quando o item tem imagem própria: "Voltar ao desenho da tipologia" a mostra na hora, sem pedir outro link).
  // Proposta enviada: a do item e as que foram CONGELADAS no snapshot (nunca a da tipologia de hoje).
  const doSnapshot = p.status !== "RASCUNHO" && p.snapshot ? (p.snapshot as unknown as ConteudoProposta) : null;
  const caminhos = [
    ...new Set(
      p.itens.flatMap((i) => [
        ...(i.desenhoAnexo ? [i.desenhoAnexo.caminho] : []),
        ...(!doSnapshot && i.tipologia?.desenhoAnexo ? [i.tipologia.desenhoAnexo.caminho] : []),
      ]).concat(doSnapshot ? doSnapshot.opcoes.flatMap((o) => o.secoes.flatMap((sec) => sec.itens.flatMap((i) => (i.desenhoImagem ? [i.desenhoImagem.caminho] : [])))) : []),
    ),
  ];
  if (caminhos.length === 0) return {};
  try {
    return Object.fromEntries(await criarUrlsDeDownload(caminhos, 1800));
  } catch {
    return {};
  }
}

/** Catálogos e padrões que o editor precisa (tipologias ativas com template, condições, markups de Configurações). */
export async function listarOpcoesDoEditor(verCusto: boolean) {
  const [tipologias, linhas, acabamentos, tiposVidro, espessuras, condicoes, config] = await Promise.all([
    prisma.tipologia.findMany({
      where: { deletadoEm: null, ativo: true },
      orderBy: [{ ordem: "asc" }, { nome: "asc" }],
      select: { id: true, nome: true, tipoDesenho: true, opcoesFolhas: true, templateDescricao: true, cobrancaPadrao: true, categoriaMarkup: true, exigeEsquadria: true, desenhoConfig: true, desenhoAnexo: { select: { id: true, larguraPx: true, alturaPx: true } } },
    }),
    prisma.linhaAluminio.findMany({ where: { deletadoEm: null, ativo: true }, orderBy: [{ ordem: "asc" }, { nome: "asc" }], select: { id: true, nome: true } }),
    prisma.acabamentoAluminio.findMany({ where: { deletadoEm: null, ativo: true }, orderBy: [{ ordem: "asc" }, { nome: "asc" }], select: { id: true, nome: true } }),
    prisma.tipoVidro.findMany({ where: { deletadoEm: null, ativo: true }, orderBy: [{ ordem: "asc" }, { nome: "asc" }], select: { id: true, nome: true } }),
    prisma.espessuraVidro.findMany({ where: { deletadoEm: null, ativo: true }, orderBy: { mm: "asc" }, select: { mm: true } }),
    prisma.condicaoPagamento.findMany({
      where: { deletadoEm: null, ativo: true },
      orderBy: [{ ordem: "asc" }, { nome: "asc" }],
      select: { id: true, nome: true, textoLivre: true, parcelas: { where: { deletadoEm: null }, orderBy: { ordem: "asc" }, select: { descricao: true, percentualPb: true, gatilho: true, forma: true, diasApos: true, parcelasCartao: true } } },
    }),
    prisma.configuracaoEmpresa.findUnique({ where: { id: "singleton" }, select: { markupPadraoPb: true, markupVidroTemperadoPb: true, acrescimoNotaPb: true, margemMinimaAlertaPercentual: true } }),
  ]);
  return {
    // Sem link da imagem: os links só vêm das tipologias usadas pelos itens; ao trocar a tipologia no diálogo o link da nova é pedido sob demanda.
    tipologias: tipologias.map(({ desenhoConfig, desenhoAnexo, ...resto }) => ({
      ...resto,
      desenho: desenhoAnexo ? { anexoId: desenhoAnexo.id, larguraPx: desenhoAnexo.larguraPx, alturaPx: desenhoAnexo.alturaPx, tamanho: lerTamanhoDoDesenho(desenhoConfig) } : null,
    })),
    linhas,
    acabamentos,
    tiposVidro,
    espessuras: espessuras.map((e) => e.mm),
    condicoes,
    config: {
      markupPadraoPb: verCusto ? (config?.markupPadraoPb ?? 8000) : 0,
      markupVidroTemperadoPb: verCusto ? (config?.markupVidroTemperadoPb ?? 10000) : 0,
      acrescimoNotaPb: config?.acrescimoNotaPb ?? 500,
      margemMinimaAlerta: !verCusto || config?.margemMinimaAlertaPercentual === null || config?.margemMinimaAlertaPercentual === undefined ? null : Number(config.margemMinimaAlertaPercentual),
      verCusto,
    },
  };
}

export async function listarProjetosParaProposta() {
  return prisma.projeto.findMany({
    where: { deletadoEm: null, status: { in: ["NOVO_LEAD", "VISITA_AGENDADA", "ELABORANDO_PROPOSTA", "PROPOSTA_ENVIADA", "NEGOCIACAO"] }, cliente: { deletadoEm: null } },
    orderBy: { criadoEm: "desc" },
    take: 300,
    select: { id: true, codigo: true, titulo: true, cliente: { select: { nome: true } } },
  });
}

/**
 * Para as listas: dos números que aparecem na tela, quais têm mais de uma revisão e qual é a vigente de cada um
 * (consulta todas as revisões, mesmo as que o filtro da lista esconde).
 */
export async function marcasDeRevisao(numeros: string[]): Promise<{ vigentes: string[]; comRevisoes: string[] }> {
  const unicos = [...new Set(numeros)];
  if (unicos.length === 0) return { vigentes: [], comRevisoes: [] };
  const todas = await prisma.proposta.findMany({ where: { numero: { in: unicos }, deletadoEm: null }, select: { id: true, numero: true, revisao: true, status: true } });
  const porNumero = new Map<string, typeof todas>();
  for (const p of todas) porNumero.set(p.numero, [...(porNumero.get(p.numero) ?? []), p]);
  const vigentes: string[] = [];
  const comRevisoes: string[] = [];
  for (const [numero, grupo] of porNumero) {
    if (grupo.length < 2) continue;
    comRevisoes.push(numero);
    const { vigenteId } = situacaoDasRevisoes(grupo.map((g) => ({ id: g.id, revisao: g.revisao, status: g.status, temSnapshot: false })));
    if (vigenteId) vigentes.push(vigenteId);
  }
  return { vigentes, comRevisoes };
}

/** Todas as revisões do mesmo número (da mais nova para a mais antiga). */
export async function listarRevisoes(numero: string) {
  return prisma.proposta.findMany({
    where: { numero, deletadoEm: null },
    orderBy: { revisao: "desc" },
    select: { id: true, revisao: true, status: true, enviadaEm: true },
  });
}

/**
 * R13: itens por composição cujo custo de algum insumo mudou DEPOIS de o preço ser calculado
 * ("custo desatualizado desde a emissão"). Só vale para proposta ainda em aberto.
 */
export async function itensComCustoDesatualizado(propostaId: string): Promise<number> {
  const itens = await prisma.itemProposta.findMany({
    where: { propostaId, deletadoEm: null, modoPreco: "COMPOSICAO", calculadoEm: { not: null }, tipologiaId: { not: null } },
    select: { calculadoEm: true, tipologia: { select: { insumos: { where: { deletadoEm: null, produtoId: { not: null } }, select: { produto: { select: { custoAtualizadoEm: true } } } } } } },
  });
  return itens.filter((i) => i.tipologia?.insumos.some((x) => x.produto?.custoAtualizadoEm && i.calculadoEm && x.produto.custoAtualizadoEm > i.calculadoEm)).length;
}

export async function listarMotivosDeRecusa() {
  return prisma.motivoPerda.findMany({ where: { ativo: true, deletadoEm: null }, orderBy: [{ ordem: "asc" }, { nome: "asc" }], select: { id: true, nome: true } });
}

export async function obterMensagemDeEnvio() {
  return prisma.modeloTexto.findFirst({ where: { chave: "whatsapp.envio_proposta", deletadoEm: null }, select: { conteudo: true } });
}
