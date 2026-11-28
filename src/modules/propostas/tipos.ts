/** Formas simples (só dados, sem Date) que o servidor entrega aos componentes do editor. */
import { lerTamanhoDoDesenho, type TamanhoDoDesenho } from "@/lib/dominio/desenho-item";

import { montarSecoes } from "@/lib/dominio/estrutura-proposta";

import type { ConteudoProposta } from "./conteudo";
import type { PropostaDoEditor } from "./queries";

export type MedidaSer = { larguraMm: number; alturaMm: number; quantidade: number; local: string | null };

export type ItemSer = {
  id: string;
  opcaoId: string;
  grupoId: string | null;
  ordem: number;
  tipologiaId: string | null;
  tipologiaNome: string | null;
  tipoDesenho: string;
  linhaId: string | null;
  acabamentoId: string | null;
  tipoVidroId: string | null;
  espessuraVidroMm: number | null;
  folhas: number | null;
  faces: number | null;
  torresCm: number | null;
  descricao: string;
  descricaoEditada: boolean;
  local: string | null;
  observacoes: string | null;
  modoPreco: "MANUAL" | "TABELA" | "COMPOSICAO";
  valorManualCentavos: number | null;
  markupPb: number | null;
  precoTotalCentavos: number;
  custoEstimadoCentavos: number | null;
  /** Custo de material informado à mão (do programa de corte). SÓ interno. */
  custoMaterialInformadoCentavos: number | null;
  avisoPreco: string | null;
  calculadoEm: string | null;
  medidas: MedidaSer[];
  /** Desenho personalizado (imagem do usuário); null = desenho automático. `url` é um link temporário do Storage. */
  desenho: { anexoId: string; larguraPx: number | null; alturaPx: number | null; url: string | null } | null;
  /** Tamanho do desenho personalizado no PDF (vem de `desenhoConfig`; Normal quando não há nada). */
  tamanhoDesenho: TamanhoDoDesenho;
  /** Desenho guardado na tipologia do item (herdado quando o item não tem imagem própria); o tamanho é o da tipologia. */
  desenhoDaTipologia: { anexoId: string; larguraPx: number | null; alturaPx: number | null; url: string | null; tamanho: TamanhoDoDesenho } | null;
};

export type ParcelaSer = { descricao: string; percentualPb: number; gatilho: string; forma: string | null; diasApos: number | null; dataFixa: string | null; parcelasCartao: number | null };

export type AlternativaSer = {
  id: string;
  nome: string;
  condicaoId: string | null;
  textoLivre: string | null;
  modoAjuste: "PERCENTUAL" | "TOTAL_DIGITADO";
  ajustePb: number;
  repasseCartao: boolean;
  parcelas: ParcelaSer[];
  /** Modo TOTAL_DIGITADO: total desejado (antes da nota) por opção de produto. */
  totais: { opcaoId: string; baseCentavos: number }[];
};

export type PropostaSer = {
  id: string;
  numero: string;
  revisao: number;
  parte: string | null;
  status: string;
  data: string;
  consultorNome: string | null;
  consultorCargo: string | null;
  clienteNome: string;
  clienteDocumento: string | null;
  clienteContato: string | null;
  clienteTelefone: string | null;
  clienteEmail: string | null;
  enderecoObra: string | null;
  tituloEscopo: string;
  comNotaFiscal: boolean;
  acrescimoNotaPb: number;
  comissaoArquitetoPb: number;
  comissaoIndicacaoPb: number;
  markupPb: number | null;
  modoPrazo: "NENHUM" | "TOTAL" | "POR_ETAPA";
  prazoTotalMinDias: number | null;
  prazoTotalMaxDias: number | null;
  prazoMaterialDias: number | null;
  prazoExecucaoDias: number | null;
  prazoVidrosDias: number | null;
  validadeTexto: string | null;
  validadeAte: string | null;
  validadeEncerradaPorReajuste: boolean;
  condicaoId: string | null;
  condicaoTextoLivre: string | null;
  dadosPagamento: string | null;
  notas: string[];
  exibirValorPorItem: boolean;
  descricoesMaiusculas: boolean;
  observacoesInternas: string | null;
  enviadaEm: string | null;
  opcoes: { id: string; nome: string; descontoCentavos: number; custoMaterialInformadoCentavos: number | null }[];
  grupos: { id: string; nome: string; ordem: number }[];
  itens: ItemSer[];
  parcelas: ParcelaSer[];
  nomePagamentoPrincipal: string | null;
  alternativas: AlternativaSer[];
  projeto: { id: string; codigo: string; titulo: string; clienteNome: string };
};

const dia = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/**
 * Desenho herdado que a tela mostra para cada item SEM imagem própria de uma proposta JÁ ENVIADA: o que foi congelado no snapshot
 * (por opção e número do item, a mesma numeração do PDF), nunca a imagem que a tipologia tem hoje.
 */
function herdadoDoSnapshot(p: PropostaDoEditor, urls: Record<string, string>): Map<string, NonNullable<ItemSer["desenhoDaTipologia"]>> {
  const mapa = new Map<string, NonNullable<ItemSer["desenhoDaTipologia"]>>();
  if (p.status === "RASCUNHO" || !p.snapshot) return mapa;
  const snapshot = p.snapshot as unknown as ConteudoProposta;
  for (const opcao of p.opcoes) {
    const doSnapshot = snapshot.opcoes.find((o) => o.id === opcao.id)?.secoes.flatMap((s) => s.itens) ?? [];
    for (const { numero, item } of montarSecoes(opcao.id, p.grupos, p.itens).flatMap((s) => s.itens)) {
      const congelado = item.desenhoAnexo ? undefined : doSnapshot.find((x) => x.numero === numero)?.desenhoImagem;
      if (congelado) mapa.set(item.id, { anexoId: congelado.anexoId, larguraPx: congelado.larguraPx, alturaPx: congelado.alturaPx, url: urls[congelado.caminho] ?? null, tamanho: doSnapshot.find((x) => x.numero === numero)?.tamanhoDesenho === "GRANDE" ? "GRANDE" : "NORMAL" });
    }
  }
  return mapa;
}

export function serializarProposta(p: PropostaDoEditor, urlsDosDesenhos: Record<string, string> = {}): PropostaSer {
  const enviada = p.status !== "RASCUNHO";
  const congeladas = herdadoDoSnapshot(p, urlsDosDesenhos);
  return {
    id: p.id,
    numero: p.numero,
    revisao: p.revisao,
    parte: p.parte,
    status: p.status,
    data: dia(p.data) as string,
    consultorNome: p.consultorNome,
    consultorCargo: p.consultorCargo,
    clienteNome: p.clienteNome,
    clienteDocumento: p.clienteDocumento,
    clienteContato: p.clienteContato,
    clienteTelefone: p.clienteTelefone,
    clienteEmail: p.clienteEmail,
    enderecoObra: p.enderecoObra,
    tituloEscopo: p.tituloEscopo,
    comNotaFiscal: p.comNotaFiscal,
    acrescimoNotaPb: p.acrescimoNotaPb,
    comissaoArquitetoPb: p.comissaoArquitetoPb,
    comissaoIndicacaoPb: p.comissaoIndicacaoPb,
    markupPb: p.markupPb,
    modoPrazo: p.modoPrazo,
    prazoTotalMinDias: p.prazoTotalMinDias,
    prazoTotalMaxDias: p.prazoTotalMaxDias,
    prazoMaterialDias: p.prazoMaterialDias,
    prazoExecucaoDias: p.prazoExecucaoDias,
    prazoVidrosDias: p.prazoVidrosDias,
    validadeTexto: p.validadeTexto,
    validadeAte: dia(p.validadeAte),
    validadeEncerradaPorReajuste: p.validadeEncerradaPorReajuste,
    condicaoId: p.condicaoId,
    condicaoTextoLivre: p.condicaoTextoLivre,
    dadosPagamento: p.dadosPagamento,
    notas: p.notas,
    exibirValorPorItem: p.exibirValorPorItem,
    descricoesMaiusculas: p.descricoesMaiusculas,
    observacoesInternas: p.observacoesInternas,
    enviadaEm: p.enviadaEm ? p.enviadaEm.toISOString() : null,
    opcoes: p.opcoes.map((o) => ({ id: o.id, nome: o.nome, descontoCentavos: o.descontoCentavos, custoMaterialInformadoCentavos: o.custoMaterialInformadoCentavos })),
    grupos: p.grupos.map((g) => ({ id: g.id, nome: g.nome, ordem: g.ordem })),
    itens: p.itens.map((i) => ({
      id: i.id,
      opcaoId: i.opcaoId,
      grupoId: i.grupoId,
      ordem: i.ordem,
      tipologiaId: i.tipologiaId,
      tipologiaNome: i.tipologia?.nome ?? null,
      tipoDesenho: i.tipologia?.tipoDesenho ?? "GENERICO",
      linhaId: i.linhaId,
      acabamentoId: i.acabamentoId,
      tipoVidroId: i.tipoVidroId,
      espessuraVidroMm: i.espessuraVidroMm,
      folhas: i.folhas,
      faces: i.faces,
      torresCm: i.torresCm,
      descricao: i.descricao,
      descricaoEditada: i.descricaoEditada,
      local: i.local,
      observacoes: i.observacoes,
      modoPreco: i.modoPreco,
      valorManualCentavos: i.valorManualCentavos,
      markupPb: i.markupPb,
      precoTotalCentavos: i.precoTotalCentavos,
      custoEstimadoCentavos: i.custoEstimadoCentavos,
      custoMaterialInformadoCentavos: i.custoMaterialInformadoCentavos,
      avisoPreco: i.avisoPreco,
      calculadoEm: i.calculadoEm ? i.calculadoEm.toISOString() : null,
      tamanhoDesenho: lerTamanhoDoDesenho(i.desenhoConfig),
      desenho: i.desenhoAnexo ? { anexoId: i.desenhoAnexo.id, larguraPx: i.desenhoAnexo.larguraPx, alturaPx: i.desenhoAnexo.alturaPx, url: urlsDosDesenhos[i.desenhoAnexo.caminho] ?? null } : null,
      // Rascunho: a imagem da tipologia ao vivo. Enviada: a que foi congelada (ou nenhuma).
      desenhoDaTipologia: enviada
        ? (congeladas.get(i.id) ?? null)
        : i.tipologia?.desenhoAnexo
        ? { anexoId: i.tipologia.desenhoAnexo.id, larguraPx: i.tipologia.desenhoAnexo.larguraPx, alturaPx: i.tipologia.desenhoAnexo.alturaPx, url: urlsDosDesenhos[i.tipologia.desenhoAnexo.caminho] ?? null, tamanho: lerTamanhoDoDesenho(i.tipologia.desenhoConfig) }
        : null,
      medidas: i.medidas.map((m) => ({ larguraMm: m.larguraMm, alturaMm: m.alturaMm, quantidade: m.quantidade, local: m.local })),
    })),
    parcelas: p.parcelas.map((x) => ({ descricao: x.descricao, percentualPb: x.percentualPb, gatilho: x.gatilho, forma: x.forma, diasApos: x.diasApos, dataFixa: dia(x.dataFixa), parcelasCartao: x.parcelasCartao })),
    nomePagamentoPrincipal: p.nomePagamentoPrincipal,
    alternativas: p.alternativasPagamento.map((a) => ({
      id: a.id,
      nome: a.nome,
      condicaoId: a.condicaoId,
      textoLivre: a.textoLivre,
      modoAjuste: a.modoAjuste,
      ajustePb: a.ajustePb,
      repasseCartao: a.repasseCartao,
      parcelas: a.parcelas.map((x) => ({ descricao: x.descricao, percentualPb: x.percentualPb, gatilho: x.gatilho, forma: x.forma, diasApos: x.diasApos, dataFixa: dia(x.dataFixa), parcelasCartao: x.parcelasCartao })),
      totais: a.totais.map((t) => ({ opcaoId: t.opcaoId, baseCentavos: t.baseCentavos })),
    })),
    projeto: { id: p.projeto.id, codigo: p.projeto.codigo, titulo: p.projeto.titulo, clienteNome: p.projeto.cliente.nome },
  };
}

export type OpcoesEditor = {
  tipologias: { id: string; nome: string; tipoDesenho: string; opcoesFolhas: number[]; templateDescricao: string; cobrancaPadrao: string; categoriaMarkup: string; exigeEsquadria: boolean; desenho: { anexoId: string; larguraPx: number | null; alturaPx: number | null; tamanho: TamanhoDoDesenho } | null }[];
  linhas: { id: string; nome: string }[];
  acabamentos: { id: string; nome: string }[];
  tiposVidro: { id: string; nome: string }[];
  espessuras: number[];
  condicoes: { id: string; nome: string; textoLivre: string | null; parcelas: { descricao: string; percentualPb: number; gatilho: string; forma: string | null; diasApos: number | null; parcelasCartao: number | null }[] }[];
  config: { markupPadraoPb: number; markupVidroTemperadoPb: number; acrescimoNotaPb: number; margemMinimaAlerta: number | null; /** Quem não tem "ver custo e margem" não recebe custo, markup nem margem (Fase 7C). */ verCusto: boolean };
};

/**
 * Sem "ver custo e margem" (Fase 7C), a proposta que vai ao editor não leva custo estimado, custo de material informado nem
 * markup (da proposta e dos itens): o dado sai do servidor, não é só escondido na tela.
 */
export function semCustoNaProposta(p: PropostaSer): PropostaSer {
  return {
    ...p,
    markupPb: null,
    opcoes: p.opcoes.map((o) => ({ ...o, custoMaterialInformadoCentavos: null })),
    itens: p.itens.map((i) => ({ ...i, markupPb: null, custoEstimadoCentavos: null, custoMaterialInformadoCentavos: null })),
  };
}
