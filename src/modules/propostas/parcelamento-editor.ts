/**
 * Quadro "À prazo" do editor (Fase 3.6c): regras puras, sem React. Cada linha é um parcelamento no cartão (parcelas + valor da
 * parcela por opção de produto) e vira, no banco, uma forma de pagamento comum em total digitado (`AlternativaPagamento`).
 */

import { converterParaParcelamento, MAXIMO_FORMAS_PAGAMENTO, nomeDoParcelamento, parcelaDoParcelamento, PARCELAS_CARTAO_MAXIMAS, nomeGenericoDoParcelamento, totalDoParcelamento, vezesDaLinhaSalva } from "@/lib/dominio/alternativas-pagamento";
import { valorParaCentavos } from "@/lib/dominio/numeros";
import { calcularTotais } from "@/lib/dominio/preco";
import { centavosParaCampo } from "@/lib/formatadores/mascaras";

import type { AlternativaSer, PropostaSer } from "./tipos";
import { alternativaDeSer, entradaDeAlternativa, type LinhaAlternativa } from "./components/formas-de-pagamento-extras";
import { entradaDeParcela, linhaDeParcela, novaChave } from "./components/linhas-de-parcelas";

/** Uma linha do quadro "À prazo" como a pessoa digita. */
export type LinhaParcelamento = {
  chave: string;
  /** Número de parcelas, de "1" a "12" (texto do seletor). */
  vezes: string;
  /** Valor de UMA parcela (texto de dinheiro) por opção de produto. */
  parcelas: Record<string, string>;
};

/** Ordem em que o sistema sugere o número de parcelas de uma linha nova (as três que o dono mais usa vêm primeiro). */
const ORDEM_SUGESTAO = [3, 6, 10, 2, 4, 5, 7, 8, 9, 11, 12, 1];

export const numeroDeVezes = (p: Pick<LinhaParcelamento, "vezes">): number => (/^\d{1,2}$/.test(p.vezes) ? Number(p.vezes) : 0);

/** Menor número de parcelas ainda não usado, na ordem de preferência; "" se as 12 já estão em uso. */
export function proximoVezesLivre(usadas: number[]): string {
  const livre = ORDEM_SUGESTAO.find((n) => !usadas.includes(n));
  return livre === undefined ? "" : String(livre);
}

/** As linhas ficam sempre em ordem crescente de parcelas (linha sem número, no fim). */
export function ordenarParcelamentos(lista: LinhaParcelamento[]): LinhaParcelamento[] {
  return [...lista].sort((a, b) => (numeroDeVezes(a) || 99) - (numeroDeVezes(b) || 99));
}

/** Valor de cada opção da proposta (itens − desconto, sem nota): o ponto de partida do ajuste de cada forma. */
export function referenciasDasOpcoes(proposta: Pick<PropostaSer, "opcoes" | "itens">, comNotaFiscal: boolean, acrescimoNotaPb: number): Record<string, number> {
  const itens = proposta.itens.map((i) => ({ opcaoId: i.opcaoId, precoTotalCentavos: i.precoTotalCentavos, medidas: [] }));
  return Object.fromEntries(calcularTotais(itens, proposta.opcoes, comNotaFiscal, acrescimoNotaPb).map((t) => [t.opcaoId, t.baseCentavos]));
}

/** Forma de uma única parcela de 100% no cartão (o que o rascunho antigo tinha), ainda que não dê para converter. */
const ehCartaoEmUmaParcela = (a: AlternativaSer) => !a.textoLivre && a.parcelas.length === 1 && a.parcelas[0].forma === "CARTAO_CREDITO" && a.parcelas[0].percentualPb === 10000 && !!a.parcelas[0].parcelasCartao;

export type FormasSeparadas = {
  parcelamentos: LinhaParcelamento[];
  /** Formas que seguem em "Outras formas de pagamento". */
  extras: LinhaAlternativa[];
  /** Quantas formas de cartão de ANTES do quadro "À prazo" foram trazidas para ele (a pessoa precisa conferir e salvar). Linha já salva no formato novo não conta. */
  convertidas: number;
};

/** O editor abre com alteração pendente (Salvar habilitado, proteção de saída) quando alguma forma antiga foi trazida para o quadro. */
export const abreComAlteracaoPendente = (f: FormasSeparadas): boolean => f.convertidas > 0;

/**
 * Abertura do editor. 1) A linha JÁ SALVA do "À prazo" (nome gerado + formato) volta ao quadro sempre, mesmo se uma opção ainda não
 * tem parcela, ficou sem itens ou o preço mudou (a parcela que falta fica em branco e o erro aparece no quadro): não é conversão.
 * 2) Com `converter` (rascunho): cada forma de cartão em uma parcela de 100%, COM a marca de repasse, cuja base de TODAS as opções
 * divide certo pelo número de parcelas vira linha do quadro (o total não muda, o nome passa a "Cartão Nx"); o que não converte
 * (centavo sobrando, número de parcelas já usado, sem a marca) continua em "Outras formas" com aviso. Sem `converter` (proposta
 * enviada ou aprovada, somente leitura) nada é convertido nem avisado: as formas aparecem como estão. Nada é gravado até salvar.
 */
export function separarFormas(alternativas: AlternativaSer[], opcoes: { id: string }[], referencias: Record<string, number>, o: { converter?: boolean } = {}): FormasSeparadas {
  const converter = o.converter ?? true;
  const parcelamentos: LinhaParcelamento[] = [];
  const extras: LinhaAlternativa[] = [];
  const usadas = new Set<number>();
  let convertidas = 0;
  // 1ª passagem: as linhas JÁ SALVAS ocupam o número delas antes de qualquer conversão (a ordem das formas não importa).
  const salvas = new Map<AlternativaSer, number>();
  for (const a of alternativas) {
    const n = vezesDaLinhaSalva({ nome: a.nome, modoAjuste: a.modoAjuste, repasseCartao: a.repasseCartao, textoLivre: a.textoLivre, parcelas: a.parcelas.map((p) => ({ ...p })), totais: a.totais });
    if (n !== null && !usadas.has(n)) {
      usadas.add(n);
      salvas.set(a, n);
    }
  }
  for (const a of alternativas) {
    const salva = salvas.get(a);
    if (salva !== undefined) {
      parcelamentos.push({ chave: novaChave(), vezes: String(salva), parcelas: Object.fromEntries(a.totais.filter((t) => opcoes.some((x) => x.id === t.opcaoId)).map((t) => [t.opcaoId, centavosParaCampo(t.baseCentavos / salva)])) });
      continue;
    }
    if (!converter) {
      extras.push({ ...alternativaDeSer(a), avisoCartaoAntigo: false });
      continue;
    }
    const conv = converterParaParcelamento(
      { modoAjuste: a.modoAjuste, ajustePb: a.ajustePb, textoLivre: a.textoLivre, parcelas: a.parcelas.map((p) => ({ ...p })), totais: a.totais },
      opcoes.map((o) => ({ id: o.id, referenciaCentavos: referencias[o.id] ?? 0 })),
    );
    // Sem a marca de repasse a forma NÃO converte: o quadro liga a marca sozinho e isso mudaria a margem da obra. Forma com NOME PRÓPRIO
    // ("Promo Black Friday 3x") também não: a conversão a renomearia para "Cartão 3x" e perderia o nome; ela já sai certa no PDF, em quadro próprio.
    if (conv.ok && a.repasseCartao && nomeGenericoDoParcelamento(a.nome, conv.vezes) && !usadas.has(conv.vezes)) {
      usadas.add(conv.vezes);
      convertidas += 1; // a linha já salva (nome gerado) foi tratada acima: aqui é sempre conversão de forma antiga
      parcelamentos.push({ chave: novaChave(), vezes: String(conv.vezes), parcelas: Object.fromEntries(conv.totais.map((t) => [t.opcaoId, centavosParaCampo(t.baseCentavos / conv.vezes)])) });
      continue;
    }
    extras.push({ ...alternativaDeSer(a), avisoCartaoAntigo: ehCartaoEmUmaParcela(a) });
  }
  return { parcelamentos: ordenarParcelamentos(parcelamentos), extras, convertidas };
}

/** Linha do quadro como ela é guardada: uma forma em total digitado, 100% no cartão, com a marca de repasse ligada. */
export function entradaDeParcelamento(p: LinhaParcelamento, opcoes: { id: string }[]) {
  const n = numeroDeVezes(p);
  const totais: { opcaoId: string; total: string }[] = [];
  for (const o of opcoes) {
    const c = valorParaCentavos(p.parcelas[o.id] ?? "");
    const t = c === null ? null : totalDoParcelamento(n, c);
    if (t?.ok) totais.push({ opcaoId: o.id, total: centavosParaCampo(t.baseCentavos) });
  }
  return {
    nome: nomeDoParcelamento(n),
    condicaoId: null,
    textoLivre: "",
    modoAjuste: "TOTAL_DIGITADO" as const,
    ajuste: "",
    repasseCartao: true,
    parcelas: [entradaDeParcela(linhaDeParcela({ ...parcelaDoParcelamento(n) }))],
    totais,
  };
}

/** O que falta numa linha para ela poder ser salva, em português simples (ou `null` se está pronta). */
export function problemaDoParcelamento(p: LinhaParcelamento, opcoes: { id: string; nome: string }[], referencias?: Record<string, number>): string | null {
  const n = numeroDeVezes(p);
  if (n < 1 || n > PARCELAS_CARTAO_MAXIMAS) return "Escolha o número de parcelas.";
  for (const o of opcoes) {
    // Opção sem itens com valor (referência 0): o servidor a pula, então ela não exige parcela (o quadro só diz "adicione itens").
    if (referencias && (referencias[o.id] ?? 0) <= 0) continue;
    const c = valorParaCentavos(p.parcelas[o.id] ?? "");
    const t = c === null ? null : totalDoParcelamento(n, c);
    if (!t?.ok) return `${nomeDoParcelamento(n)}${opcoes.length > 1 ? `, ${o.nome}` : ""}: ${t ? t.erro : "digite o valor da parcela."}`;
  }
  return null;
}

/** Tudo que vai ao servidor: primeiro as linhas do "À prazo" (já em ordem), depois as outras formas. */
export function alternativasParaSalvar(parcelamentos: LinhaParcelamento[], extras: LinhaAlternativa[], opcoes: { id: string }[]) {
  return [...ordenarParcelamentos(parcelamentos).map((p) => entradaDeParcelamento(p, opcoes)), ...extras.map(entradaDeAlternativa)];
}

/** O limite de 5 formas conta a principal e todas as outras, inclusive cada linha do "À prazo". */
export const limiteDeFormasAtingido = (qtdParcelamentos: number, qtdExtras: number): boolean => qtdParcelamentos + qtdExtras >= MAXIMO_FORMAS_PAGAMENTO - 1;
