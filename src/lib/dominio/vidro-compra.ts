// Compra de vidro temperado sob medida, POR PEÇA (Fase "compras de vidro"). Funções puras, só inteiros: dinheiro em centavos,
// área em MILÉSIMOS de m². Esta é a ÚNICA regra do centavo da compra de vidro (a tela, o servidor, o recebimento e o PDF a usam).
//
// O que o sistema NÃO faz (decisão do dono): não calcula o arredondamento do fornecedor (que arredonda cada lado para cima,
// em múltiplos de 10 cm) e não calcula película. O m² cobrado e a película são DIGITADOS; a área real é só uma referência.
//
// Modelo da linha: `pecas` peças iguais, `m2CobradoPeca` m² cobrados por peça, preço por m² (digitado por compra) e película da
// linha inteira (R$ digitado). Quantidade da linha, em m² (unidade M2) = pecas × m2CobradoPeca. Lapidação, furos e recortes já
// estão no preço do m²: a película é a única cobrança extra.

// O alvo do TypeScript do projeto não aceita literais `1000n`: as constantes BigInt saem de BigInt().
const ZERO = BigInt(0);
const DOIS = BigInt(2);
const MIL = BigInt(1000);

/** Divisão de inteiros positivos arredondando meio para cima (a única forma de arredondar dinheiro aqui). */
export function dividirMeioParaCima(numerador: bigint, denominador: bigint): bigint {
  if (denominador <= ZERO) throw new Error("Denominador precisa ser positivo.");
  return (numerador * DOIS + denominador) / (denominador * DOIS);
}

const naoNegativoInteiro = (n: number): boolean => Number.isSafeInteger(n) && n >= 0;
const positivoInteiro = (n: number): boolean => Number.isSafeInteger(n) && n > 0;

/**
 * Área REAL da peça, em milésimos de m², a partir das medidas reais (mm): L × A ÷ 1.000, com meio para cima na terceira casa.
 * Não arredonda para múltiplo de 10 cm nem presume folga: é só a precisão do campo (3 casas). Exemplo: 1515 × 1003 mm =
 * 1,519545 m² → 1,520. Medida ausente ou inválida = null.
 */
export function areaRealMilesimosM2(larguraMm: number | null | undefined, alturaMm: number | null | undefined): number | null {
  if (larguraMm == null || alturaMm == null || !positivoInteiro(larguraMm) || !positivoInteiro(alturaMm)) return null;
  return Number(dividirMeioParaCima(BigInt(larguraMm) * BigInt(alturaMm), MIL));
}

/** O m² cobrado digitado é MENOR que a área real? Só serve para um aviso discreto (o fornecedor costuma arredondar para cima); nunca bloqueia. */
export function cobradoMenorQueAreaReal(m2CobradoMilesimos: number | null | undefined, larguraMm: number | null | undefined, alturaMm: number | null | undefined): boolean {
  const real = areaRealMilesimosM2(larguraMm, alturaMm);
  return real !== null && m2CobradoMilesimos != null && positivoInteiro(m2CobradoMilesimos) && m2CobradoMilesimos < real;
}

/** "1,520": área ou m² cobrado em milésimos, três casas, vírgula brasileira (sem depender do locale do ambiente). */
export function formatarM2(milesimos: number): string {
  const sinal = milesimos < 0 ? "-" : "";
  const abs = Math.abs(milesimos);
  const inteiro = Math.floor(abs / 1000);
  const frac = String(abs % 1000).padStart(3, "0");
  return `${sinal}${String(inteiro).replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${frac}`;
}

/** Quantidade da linha em milésimos de m²: peças × m² cobrado por peça (inteiros, exato). */
export function quantidadeDaLinhaMilesimos(pecas: number, m2CobradoPecaMilesimos: number): number {
  return pecas * m2CobradoPecaMilesimos;
}

export type LinhaDeVidro = {
  pecas: number;
  m2CobradoPecaMilesimos: number;
  /** Preço do m² em centavos; null = sem preço ("sem custo", nunca zero). */
  precoM2Centavos: number | null;
  /** Película da linha inteira, em centavos; null = sem película. */
  peliculaCentavos?: number | null;
};

/**
 * Total da linha = arredondar(peças × m² cobrado por peça × preço do m²) + película. O arredondamento acontece UMA vez por
 * linha (meio centavo para cima), nunca por peça. Sem preço do m², a linha é "sem preço": devolve null (a película sozinha
 * não vira custo, para a margem ficar "incompleta" em vez de enganar).
 */
export function totalDaLinhaDeVidroCentavos(l: LinhaDeVidro): number | null {
  if (l.precoM2Centavos === null) return null;
  if (!positivoInteiro(l.pecas) || !positivoInteiro(l.m2CobradoPecaMilesimos) || !positivoInteiro(l.precoM2Centavos)) throw new Error("Peças, m² cobrado e preço do m² precisam ser inteiros positivos.");
  const pelicula = l.peliculaCentavos ?? 0;
  if (!naoNegativoInteiro(pelicula)) throw new Error("A película precisa ser um valor inteiro em centavos, sem negativo.");
  const vidro = dividirMeioParaCima(BigInt(l.pecas) * BigInt(l.m2CobradoPecaMilesimos) * BigInt(l.precoM2Centavos), MIL);
  return Number(vidro) + pelicula;
}

export type EntregaDeVidro = {
  /** Peças que o pedido tem hoje na linha. */
  pecasDoPedido: number;
  /** Total da linha (vidro + película), em centavos. */
  totalDaLinhaCentavos: number;
  /** Peças já recebidas (recebimentos ativos) antes desta entrega. */
  pecasJaRecebidas: number;
  /** Soma do valor já congelado nos recebimentos ativos da linha. */
  valorJaRecebidoCentavos: number;
  /** Peças que chegam (e são cobradas) nesta entrega. */
  pecasAgora: number;
};

/**
 * Valor desta entrega. A que COMPLETA a linha leva o resto (total − o que já foi recebido): a soma das entregas fecha o total da
 * linha ao centavo, mesmo depois de um estorno. As demais valem total × peças da entrega ÷ peças do pedido, meio centavo para
 * cima. A película entra proporcional nas parciais e inteira (no resto) na última.
 */
export function valorDaEntregaDeVidroCentavos(e: EntregaDeVidro): number {
  if (!positivoInteiro(e.pecasDoPedido) || !positivoInteiro(e.pecasAgora)) throw new Error("Peças do pedido e da entrega precisam ser inteiros positivos.");
  if (!naoNegativoInteiro(e.pecasJaRecebidas) || !naoNegativoInteiro(e.valorJaRecebidoCentavos) || !naoNegativoInteiro(e.totalDaLinhaCentavos)) throw new Error("Valores da entrega inválidos.");
  if (e.pecasJaRecebidas + e.pecasAgora > e.pecasDoPedido) throw new Error("A entrega passa das peças do pedido.");
  if (e.pecasJaRecebidas + e.pecasAgora === e.pecasDoPedido) return e.totalDaLinhaCentavos - e.valorJaRecebidoCentavos;
  return Number(dividirMeioParaCima(BigInt(e.totalDaLinhaCentavos) * BigInt(e.pecasAgora), BigInt(e.pecasDoPedido)));
}

/**
 * Película que sobra quando peças saem do pedido sem cobrança: proporcional às peças que ficam, meio centavo para cima.
 * (Quem digitou a película pode ajustá-la enquanto a linha não recebeu nada.)
 */
export function peliculaAposRetirarPecasCentavos(peliculaCentavos: number, pecasAntes: number, pecasDepois: number): number {
  if (!naoNegativoInteiro(peliculaCentavos) || !positivoInteiro(pecasAntes) || !naoNegativoInteiro(pecasDepois) || pecasDepois > pecasAntes) throw new Error("Peças ou película inválidas.");
  return Number(dividirMeioParaCima(BigInt(peliculaCentavos) * BigInt(pecasDepois), BigInt(pecasAntes)));
}

export type ErrosDaLinhaDeVidro = Partial<Record<"pecas" | "m2Cobrado" | "larguraMm" | "alturaMm" | "espessuraMm" | "tipoVidroId" | "preco" | "pelicula", string>>;

/** Confere os campos obrigatórios da linha de vidro por peça (nova ou editada). Devolve os erros por campo; vazio = ok. */
export function conferirLinhaDeVidro(l: {
  pecas: number | null;
  m2CobradoPecaMilesimos: number | null;
  larguraMm: number | null;
  alturaMm: number | null;
  espessuraMm: number | null;
  tipoVidroId: string | null;
  precoM2Centavos: number | null;
  peliculaCentavos: number | null;
}): ErrosDaLinhaDeVidro {
  const erros: ErrosDaLinhaDeVidro = {};
  if (l.pecas === null || !positivoInteiro(l.pecas)) erros.pecas = "Informe quantas peças (número inteiro maior que zero).";
  if (l.m2CobradoPecaMilesimos === null || !positivoInteiro(l.m2CobradoPecaMilesimos)) erros.m2Cobrado = "Informe os m² cobrados por peça (maior que zero, até 3 casas).";
  if (l.larguraMm === null || !positivoInteiro(l.larguraMm)) erros.larguraMm = "Informe a largura real da peça, em mm.";
  if (l.alturaMm === null || !positivoInteiro(l.alturaMm)) erros.alturaMm = "Informe a altura real da peça, em mm.";
  if (l.espessuraMm === null || !positivoInteiro(l.espessuraMm)) erros.espessuraMm = "Escolha a espessura.";
  if (!l.tipoVidroId) erros.tipoVidroId = "Escolha o tipo de vidro.";
  if (l.precoM2Centavos !== null && !positivoInteiro(l.precoM2Centavos)) erros.preco = "Preço do m² em reais, maior que zero (ou vazio: sem preço).";
  if (l.peliculaCentavos !== null && !naoNegativoInteiro(l.peliculaCentavos)) erros.pelicula = "Película em reais, zero ou mais.";
  return erros;
}

// ---- Reposição de peça e trava de duplicidade ----

export const MOTIVOS_DE_REPOSICAO = ["PECA_QUEBRADA", "MEDIDA_ERRADA", "MEDIDA_CORRIGIDA", "DEFEITO_FORNECEDOR", "OUTRO"] as const;
export type MotivoDeReposicao = (typeof MOTIVOS_DE_REPOSICAO)[number];

export const ROTULO_MOTIVO_DE_REPOSICAO: Record<MotivoDeReposicao, string> = {
  PECA_QUEBRADA: "Peça quebrada",
  MEDIDA_ERRADA: "Medida errada",
  MEDIDA_CORRIGIDA: "Medida corrigida",
  DEFEITO_FORNECEDOR: "Defeito do fornecedor",
  OUTRO: "Outro motivo",
};

/**
 * A "mesma peça" para a trava de duplicidade: mesma medida da proposta (ou nenhuma, na peça avulsa), mesma largura e altura
 * reais, mesmo tipo e mesma espessura. A obra e o fornecedor entram na consulta (a trava é por obra + fornecedor + peça).
 */
export function chaveDaPeca(p: { itemPropostaMedidaId: string | null | undefined; larguraMm: number | null | undefined; alturaMm: number | null | undefined; tipoVidroId: string | null | undefined; espessuraMm: number | null | undefined }): string {
  return [p.itemPropostaMedidaId ?? "-", p.larguraMm ?? "-", p.alturaMm ?? "-", p.tipoVidroId ?? "-", p.espessuraMm ?? "-"].join("|");
}

export type ErrosDaReposicao = Partial<Record<"motivo" | "observacao" | "pecas" | "larguraMm" | "alturaMm", string>>;

/**
 * Confere o pedido de reposição. Motivo "outro" exige o texto; "medida corrigida" exige a largura e a altura NOVAS (e que alguma
 * seja diferente da original); nos demais a peça repete a medida da original. A reposição é de 1 até as peças da original.
 */
export function conferirPedidoDeReposicao(e: {
  motivo: string | null;
  observacao: string | null;
  pecas: number | null;
  pecasDaOriginal: number;
  larguraOriginalMm: number | null;
  alturaOriginalMm: number | null;
  larguraNovaMm: number | null;
  alturaNovaMm: number | null;
}): ErrosDaReposicao {
  const erros: ErrosDaReposicao = {};
  if (!e.motivo || !(MOTIVOS_DE_REPOSICAO as readonly string[]).includes(e.motivo)) erros.motivo = "Escolha o motivo da reposição.";
  if (e.motivo === "OUTRO" && (e.observacao ?? "").trim().length < 3) erros.observacao = "Descreva o motivo.";
  if (e.pecas === null || !positivoInteiro(e.pecas) || e.pecas > e.pecasDaOriginal) erros.pecas = `Peças da reposição: de 1 a ${e.pecasDaOriginal}.`;
  if (e.motivo === "MEDIDA_CORRIGIDA") {
    if (e.larguraNovaMm === null || !positivoInteiro(e.larguraNovaMm)) erros.larguraMm = "Informe a largura corrigida, em mm.";
    if (e.alturaNovaMm === null || !positivoInteiro(e.alturaNovaMm)) erros.alturaMm = "Informe a altura corrigida, em mm.";
    if (!erros.larguraMm && !erros.alturaMm && e.larguraNovaMm === e.larguraOriginalMm && e.alturaNovaMm === e.alturaOriginalMm) erros.larguraMm = "A medida corrigida é igual à da peça original.";
  }
  return erros;
}

// ---- Conferência do recebimento peça a peça ----

/** O que pode ter dado errado com uma peça que chegou (os mesmos motivos da reposição, sem "medida corrigida", que é decisão da obra). */
export const PROBLEMAS_DE_RECEBIMENTO = ["PECA_QUEBRADA", "MEDIDA_ERRADA", "DEFEITO_FORNECEDOR", "OUTRO"] as const;
export type ProblemaDeRecebimento = (typeof PROBLEMAS_DE_RECEBIMENTO)[number];

/**
 * Conferência de UMA linha de vidro no recebimento (o que o pedido pedia × o que chegou):
 * - `certas`: chegaram certas (entram no custo);
 * - `comProblema`: chegaram quebradas ou erradas. Se o fornecedor COBRA (`cobrarProblema`), contam como recebidas e entram no
 *   custo; se NÃO cobra, SAEM do pedido, sem custo;
 * - `faltaram`: não chegaram. Continuam pendentes no pedido, sem custo (só ficam registradas na divergência).
 */
export type ConferenciaDePecas = {
  certas: number;
  comProblema: number;
  cobrarProblema: boolean;
  problema: ProblemaDeRecebimento | null;
  problemaObs: string | null;
  faltaram: number;
};

/** Peças que contam como recebidas agora (e entram no custo): as certas e as com problema que o fornecedor cobra. */
export function pecasRecebidasAgora(c: Pick<ConferenciaDePecas, "certas" | "comProblema" | "cobrarProblema">): number {
  return c.certas + (c.cobrarProblema ? c.comProblema : 0);
}

/** Peças que SAEM do pedido (com problema e não cobradas pelo fornecedor). */
export function pecasRetiradasDoPedido(c: Pick<ConferenciaDePecas, "comProblema" | "cobrarProblema">): number {
  return c.cobrarProblema ? 0 : c.comProblema;
}

export type ErrosDaConferencia = Partial<Record<"certas" | "comProblema" | "problema" | "problemaObs" | "faltaram" | "total", string>>;

/** Confere os números de uma linha: inteiros sem negativo, "outro" com texto, e o total nunca passa das peças que ainda faltam chegar. */
export function conferirConferenciaDePecas(e: ConferenciaDePecas & { pecasDoPedido: number; jaRecebidas: number }): ErrosDaConferencia {
  const erros: ErrosDaConferencia = {};
  if (!naoNegativoInteiro(e.certas)) erros.certas = "Peças que chegaram certas: número inteiro, zero ou mais.";
  if (!naoNegativoInteiro(e.comProblema)) erros.comProblema = "Peças com problema: número inteiro, zero ou mais.";
  if (!naoNegativoInteiro(e.faltaram)) erros.faltaram = "Peças que faltaram: número inteiro, zero ou mais.";
  if (Object.keys(erros).length > 0) return erros;
  if (e.comProblema > 0) {
    if (!e.problema || !(PROBLEMAS_DE_RECEBIMENTO as readonly string[]).includes(e.problema)) erros.problema = "Escolha o problema das peças.";
    else if (e.problema === "OUTRO" && (e.problemaObs ?? "").trim().length < 3) erros.problemaObs = "Descreva o problema.";
  }
  const pendentes = e.pecasDoPedido - e.jaRecebidas;
  if (e.certas + e.comProblema + e.faltaram > pendentes) erros.total = `Passa do pedido: faltam chegar ${pendentes} ${pendentes === 1 ? "peça" : "peças"} desta linha.`;
  return erros;
}

const pecas = (n: number): string => `${n} ${n === 1 ? "peça" : "peças"}`;

/**
 * Texto da divergência para o registro do recebimento (ex.: "Item 2: 1 peça com problema (peça quebrada), não cobrada, saiu do
 * pedido; 1 peça não chegou (continua pendente, sem custo)."). Sem divergência (só peças certas), null.
 */
export function descreverDivergencia(ordemDoItem: number, c: ConferenciaDePecas, rotuloDoProblema: string): string | null {
  const partes: string[] = [];
  if (c.comProblema > 0) {
    const detalhe = c.problemaObs?.trim() ? `${rotuloDoProblema.toLowerCase()}: ${c.problemaObs.trim()}` : rotuloDoProblema.toLowerCase();
    partes.push(`${pecas(c.comProblema)} com problema (${detalhe}), ${c.cobrarProblema ? "cobrada pelo fornecedor" : "não cobrada, saiu do pedido"}`);
  }
  if (c.faltaram > 0) partes.push(`${pecas(c.faltaram)} ${c.faltaram === 1 ? "não chegou" : "não chegaram"} (continua pendente, sem custo)`);
  return partes.length > 0 ? `Item ${ordemDoItem}: ${partes.join("; ")}.` : null;
}

// ---- Cancelar peças pendentes de uma linha (Bloco 6) ----

/** Por que peças que ainda não chegaram saem do pedido (sem custo). */
export const MOTIVOS_DE_CANCELAMENTO_DE_PECA = ["NAO_VEM_MAIS", "PEDIDO_MUDOU", "FORNECEDOR_NAO_FABRICOU", "OUTRO"] as const;
export type MotivoDeCancelamentoDePeca = (typeof MOTIVOS_DE_CANCELAMENTO_DE_PECA)[number];

export const ROTULO_MOTIVO_DE_CANCELAMENTO_DE_PECA: Record<MotivoDeCancelamentoDePeca, string> = {
  NAO_VEM_MAIS: "Não vem mais",
  PEDIDO_MUDOU: "O pedido mudou",
  FORNECEDOR_NAO_FABRICOU: "O fornecedor não fabricou",
  OUTRO: "Outro motivo",
};

export type ErrosDoCancelamentoDePecas = Partial<Record<"motivo" | "observacao" | "pecas", string>>;

/**
 * Confere o cancelamento de peças PENDENTES de uma linha: motivo obrigatório ("outro" com texto) e de 1 até as peças que ainda faltam
 * chegar (pedido − já recebidas). Peça que já chegou não se cancela por aqui.
 */
export function conferirCancelamentoDePecas(e: { motivo: string | null; observacao: string | null; pecas: number | null; pecasDoPedido: number; jaRecebidas: number }): ErrosDoCancelamentoDePecas {
  const erros: ErrosDoCancelamentoDePecas = {};
  if (!e.motivo || !(MOTIVOS_DE_CANCELAMENTO_DE_PECA as readonly string[]).includes(e.motivo)) erros.motivo = "Escolha o motivo do cancelamento.";
  if (e.motivo === "OUTRO" && (e.observacao ?? "").trim().length < 3) erros.observacao = "Descreva o motivo.";
  const pendentes = e.pecasDoPedido - e.jaRecebidas;
  if (pendentes <= 0) erros.pecas = "Nenhuma peça desta linha está pendente: o que já chegou não se cancela.";
  else if (e.pecas === null || !positivoInteiro(e.pecas) || e.pecas > pendentes) erros.pecas = `Peças a cancelar: de 1 a ${pendentes}.`;
  return erros;
}

/** Texto do registro (na observação da compra): "Item 2: 2 peças canceladas do pedido (o fornecedor não fabricou: texto), sem custo." */
export function descreverCancelamentoDePecas(ordemDoItem: number, pecasCanceladas: number, motivo: MotivoDeCancelamentoDePeca, observacao: string | null): string {
  const detalhe = observacao?.trim() ? `${ROTULO_MOTIVO_DE_CANCELAMENTO_DE_PECA[motivo].toLowerCase()}: ${observacao.trim()}` : ROTULO_MOTIVO_DE_CANCELAMENTO_DE_PECA[motivo].toLowerCase();
  return `Item ${ordemDoItem}: ${pecas(pecasCanceladas)} ${pecasCanceladas === 1 ? "cancelada" : "canceladas"} do pedido (${detalhe}), sem custo.`;
}
