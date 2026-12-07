import { Document, Image, Page, Text, View } from "@react-pdf/renderer";
import { Fragment, type ReactNode } from "react";

import type { FormaPagamentoConteudo } from "@/lib/dominio/alternativas-pagamento";
import { resolverDesenhoDoItem } from "@/lib/dominio/desenho-item";
import { itensDoRodape, linhasDaForma, linhasDePagamento, linhasDePrazo, notasNumeradas, textoDoCartao, TITULO_PRAZO_ANTIGO } from "@/lib/dominio/texto-proposta";
import { formatarTelefone } from "@/lib/formatadores";
import { pontosBaseParaPercentual } from "@/lib/dominio/preco";
import { linhasDoTexto } from "@/lib/validadores/texto-multilinha";

import type { ConteudoProposta } from "../conteudo";
import { CaixaTitulo, COR_PDF, corDaMarca, DesenhoPdf, dataBr, FAMILIA_PDF, ImagemDoDesenhoPdf, moeda, NEGRITO, Rodape } from "./comum";
import { notasIndivisiveis } from "./notas";
import { CAIXAS_DA_IMAGEM, CAIXAS_DO_DESENHO_AUTOMATICO, imagemParaPdf, type CaixasPorTamanho, type ImagensDoDesenho } from "./imagens";

export type LogoPdf = { data: Buffer; format: "png" | "jpg" } | null;

/** Títulos dos termos comerciais sublinhados (Fase 3.6c). */
const SUBLINHADO = { textDecoration: "underline" as const };

/** Nome genérico dado pelo sistema a opções sem nome próprio ("Opção 1"): não vai para o "VALOR TOTAL". */
const nomeGenerico = (nome: string) => /^op[cç][aã]o\s*\d+$/i.test(nome.trim());

/**
 * PDF da proposta (A4 retrato), na estrutura das propostas reais da Pontual: cabeçalho em duas colunas (cliente à
 * esquerda; nº, data e consultor à direita), "ESCOPO DO SERVIÇO", seções "• NOME;", cada item num quadro com as colunas
 * nº | quantidade | descrição, local, medidas e desenho | valor (nunca quebra entre páginas), totais com a nota fiscal em
 * linha separada, notas importantes, termos comerciais, assinatura e rodapé em todas as páginas.
 * Nunca mostra custo, markup nem comissões (o conteúdo nem os contém).
 */
export function PropostaPdf({ c, logo, aviso = null, imagens = {}, caixas = CAIXAS_DA_IMAGEM }: { c: ConteudoProposta; logo: LogoPdf; aviso?: string | null; imagens?: ImagensDoDesenho; caixas?: CaixasPorTamanho }) {
  const cor = corDaMarca(c.empresa.corPrimaria);
  const maiusculas = (t: string) => (c.descricoesMaiusculas ? t.toUpperCase() : t);
  const nomeEmpresa = c.empresa.nomeFantasia ?? "";
  const varias = c.opcoes.length > 1;
  const prazo = linhasDePrazo({ ...c.prazo, tipoDias: c.prazo.tipoDias ?? "UTEIS" });
  const nomeNoTotal = (nome: string) => (varias || !nomeGenerico(nome) ? `${nome.toUpperCase()} ` : "");
  // Com formas de pagamento extras (Fase 3.6a) os termos mudam; sem elas o PDF é EXATAMENTE o de antes.
  const formas = c.formasPagamento ?? [];
  const comFormas = formas.length > 1;
  const quebravel = comFormas ? { wrap: false as const } : {};

  return (
    <Document title={`Proposta ${c.numero}`} author={nomeEmpresa} subject="Proposta comercial">
      <Page size="A4" style={{ paddingTop: 36, paddingBottom: 60, paddingHorizontal: 36, fontFamily: FAMILIA_PDF, fontSize: 9, color: COR_PDF.texto }}>
        <Rodape cor={cor} itens={itensDoRodape({ ...c.empresa })} />
        {aviso ? (
          <Text fixed style={{ position: "absolute", top: 14, left: 36, right: 36, fontSize: 8, ...NEGRITO, color: COR_PDF.alerta, textAlign: "center" }}>
            {aviso}
          </Text>
        ) : null}

        {/* Identidade */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 8 }}>
          {/* eslint-disable-next-line jsx-a11y/alt-text -- Image do react-pdf (PDF), não é <img> HTML */}
          {logo ? <Image src={logo} style={{ width: 44, height: 44, objectFit: "contain" }} /> : null}
          <View>
            <Text style={{ fontSize: 13, ...NEGRITO, color: cor }}>{nomeEmpresa}</Text>
            {c.empresa.razaoSocial && c.empresa.razaoSocial !== nomeEmpresa ? <Text style={{ fontSize: 8, color: COR_PDF.suave }}>{c.empresa.razaoSocial}</Text> : null}
          </View>
        </View>

        {/* Cabeçalho em duas colunas, como na proposta real */}
        <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 10 }}>
          <View style={{ flex: 1, paddingRight: 10 }}>
            <Campo rotulo="Cliente" valor={c.cliente.nome} />
            {c.cliente.contato ? <Campo rotulo="Contato" valor={c.cliente.contato} /> : null}
            {c.cliente.telefone ? <Campo rotulo="Telefone" valor={c.cliente.telefone} /> : null}
            {c.cliente.email ? <Campo rotulo="E-mail" valor={c.cliente.email} /> : null}
            {c.cliente.enderecoObra ? <Campo rotulo="Endereço da obra" valor={c.cliente.enderecoObra} /> : null}
          </View>
          <View style={{ width: 235 }}>
            <Direita rotulo="Nº DA PROPOSTA" valor={`${c.numero}${c.revisao > 0 ? ` — Rev. ${c.revisao}` : ""}`} destaque />
            {c.parte ? <Direita rotulo="PARTE" valor={c.parte} /> : null}
            <Direita rotulo="DATA DA PROPOSTA" valor={dataBr(c.data)} />
            {c.consultor.nome ? <Direita rotulo="CONSULTOR RESPONSÁVEL" valor={c.consultor.nome.toUpperCase()} /> : null}
            {c.empresa.email ? <Direita rotulo="E-MAIL" valor={c.empresa.email} /> : null}
            {c.empresa.telefone ? <Direita rotulo="TELEFONE" valor={formatarTelefone(c.empresa.telefone)} /> : null}
          </View>
        </View>

        <CaixaTitulo texto={c.tituloEscopo} />

        {/* Escopo */}
        {c.opcoes.map((o) => (
          <View key={o.id} style={{ paddingBottom: 10 }}>
            {varias ? <Text style={{ fontSize: 10, ...NEGRITO, backgroundColor: cor, color: "#ffffff", padding: 4, marginTop: 6, marginBottom: 4 }}>{o.nome.toUpperCase()}</Text> : null}
            {o.secoes.map((s, si) => (
              <View key={si}>
                {s.grupo ? <Text style={{ fontSize: 9.5, ...NEGRITO, marginTop: 8, marginBottom: 4 }}>• {s.grupo.toUpperCase()};</Text> : null}
                {s.itens.map((i) => {
                  const comAnotacoes = i.medidas.some((m) => !!m.local);
                  const desenho = resolverDesenhoDoItem(i);
                  return (
                    <View key={i.numero} wrap={false} style={{ flexDirection: "row", borderWidth: 1, borderColor: COR_PDF.texto, marginBottom: -1 }}>
                      <Text style={{ width: 24, flexShrink: 0, textAlign: "center", paddingTop: 3, borderRightWidth: 1, borderRightColor: COR_PDF.texto }}>{String(i.numero).padStart(2, "0")}</Text>
                      <Text style={{ width: 24, flexShrink: 0, textAlign: "center", paddingTop: 3, borderRightWidth: 1, borderRightColor: COR_PDF.texto }}>{String(i.quantidade).padStart(2, "0")}</Text>
                      <View style={{ flex: 1, padding: 5 }}>
                        <Text>{maiusculas(i.descricao)}</Text>
                        {i.local ? <Text style={{ fontSize: 8.5, marginTop: 4 }}>LOCAL: {maiusculas(i.local)}</Text> : null}
                        {comAnotacoes ? (
                          <View style={{ marginTop: 4 }}>
                            {i.medidas.map((m, k) => (
                              <Text key={k} style={{ fontSize: 8.5 }}>
                                {k === 0 ? "MED. " : ""}
                                {m.larguraMm} X {m.alturaMm} = {String(m.quantidade).padStart(2, "0")}
                                {m.local ? ` ${maiusculas(m.local)}` : ""}
                              </Text>
                            ))}
                          </View>
                        ) : null}
                        {i.observacoes ? <Text style={{ fontSize: 8.5, marginTop: 4 }}>OBS: {maiusculas(i.observacoes)}</Text> : null}
                        <View style={{ marginTop: 6, alignSelf: "center" }}>
                          {desenho.tipo === "imagem" ? (
                            <ImagemDoDesenhoPdf imagem={imagemParaPdf(imagens, desenho.imagem, i.numero)} largura={caixas[desenho.tamanho].proposta.largura} altura={caixas[desenho.tamanho].proposta.altura} />
                          ) : (
                            <DesenhoPdf tipo={i.tipoDesenho} folhas={i.folhas} larguraMm={i.medidas[0]?.larguraMm ?? 2000} alturaMm={i.medidas[0]?.alturaMm ?? 1200} largura={CAIXAS_DO_DESENHO_AUTOMATICO.proposta.largura} />
                          )}
                        </View>
                      </View>
                      {c.exibirValorPorItem ? (
                        <View style={{ width: 84, flexShrink: 0, borderLeftWidth: 1, borderLeftColor: COR_PDF.texto, justifyContent: "center", alignItems: "center" }}>
                          <Text>{moeda(i.precoTotalCentavos)}</Text>
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            ))}

            {/* Totais da opção: a nota fiscal aparece em linha separada */}
            <View wrap={false} style={{ alignSelf: "flex-end", width: 250, marginTop: 10, borderTopWidth: 1, borderTopColor: cor, paddingTop: 4 }}>
              {o.totais.descontoCentavos > 0 || c.comNotaFiscal ? <Totais rotulo="Subtotal dos itens" valor={moeda(o.totais.itensCentavos)} /> : null}
              {o.totais.descontoCentavos > 0 ? <Totais rotulo="Desconto" valor={`− ${moeda(o.totais.descontoCentavos)}`} /> : null}
              {c.comNotaFiscal ? <Totais rotulo={`Acréscimo da nota fiscal (${pontosBaseParaPercentual(c.acrescimoNotaPb)}%)`} valor={moeda(o.totais.acrescimoNotaCentavos)} /> : null}
              <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 2 }}>
                <Text style={{ ...NEGRITO, fontSize: 10 }}>{varias ? `TOTAL ${o.nome.toUpperCase()}` : "TOTAL"}</Text>
                <Text style={{ ...NEGRITO, fontSize: 10, color: cor }}>{moeda(o.totais.totalCentavos)}</Text>
              </View>
            </View>
          </View>
        ))}

        {/* Notas importantes */}
        {c.notas.length > 0 ? (
          // Indivisível (título + todos os itens juntos) quando as notas são curtas; acima do limite quebra, para nunca cortar texto.
          <View style={{ marginTop: 8 }} wrap={!notasIndivisiveis(c.notas)}>
            <CaixaTitulo texto="NOTAS IMPORTANTES" />
            {notasNumeradas(c.notas).map((n, i) => (
              <Text key={i} style={{ fontSize: 8.5, marginBottom: 3, textAlign: "justify" }}>
                {n}
              </Text>
            ))}
          </View>
        ) : null}

        {/* Termos comerciais */}
        <Termos plano={comFormas}>
          {comFormas ? (
            // Título + cabeçalho + 1º quadro formam um bloco só: nunca ficam sozinhos no pé da página.
            <FormasDePagamento
              c={c}
              formas={formas}
              cor={cor}
              varias={varias}
              cabecalho={
                <>
                  {/* Textos com minPresenceAhead (um View com a mesma propriedade não segura o título no react-pdf): o título dos termos só fica numa página se o 1º quadro de pagamento couber nela. */}
                  <Text minPresenceAhead={200} style={{ backgroundColor: COR_PDF.fundoSuave, borderWidth: 1, borderColor: COR_PDF.texto, paddingVertical: 5, marginBottom: 8, fontSize: 9.5, ...NEGRITO, textAlign: "center" }}>
                    TERMOS COMERCIAIS
                  </Text>
                  <Text minPresenceAhead={170} style={{ ...NEGRITO, ...SUBLINHADO, fontSize: 9.5, marginBottom: 4 }}>
                    1.0 FORMA DE PAGAMENTO:
                  </Text>
                </>
              }
            />
          ) : (
            <>
              <CaixaTitulo texto="TERMOS COMERCIAIS" />
              <Text style={{ ...NEGRITO, ...SUBLINHADO, fontSize: 9.5, marginBottom: 4 }}>1.0 FORMA DE PAGAMENTO:</Text>
            </>
          )}
          {comFormas ? null : c.opcoes.map((o) => (
            <View key={o.id} style={{ marginBottom: 4 }}>
              <Text style={{ ...NEGRITO }}>
                • VALOR TOTAL {nomeNoTotal(o.nome)}
                {moeda(o.totais.totalCentavos)}
                {c.comNotaFiscal ? " (com nota fiscal)" : ""};
              </Text>
              {linhasDePagamento(o.totais.totalCentavos, c.pagamento.parcelas, c.pagamento.textoLivre).map((l, i) => (
                <Text key={i} style={{ fontSize: 8.5, marginLeft: 14, marginTop: 1 }}>
                  {l.toUpperCase()};
                </Text>
              ))}
            </View>
          ))}
          {c.pagamento.dadosPagamento ? (
            // Uma linha de texto por linha digitada (favorecido, banco, agência, conta, Pix). Linha em branco vira espaço.
            // Peso NORMAL, não negrito: no negrito (Geist SemiBold) o "c" minúsculo some do texto copiado do PDF (ver PENDENCIAS),
            // e quem copia a chave Pix não pode perder letra.
            <View style={{ marginTop: 6 }} {...quebravel}>
              <Text style={{ ...NEGRITO, ...SUBLINHADO, fontSize: 9, marginBottom: 2 }}>• DADOS PARA PAGAMENTOS:</Text>
              {linhasDoTexto(c.pagamento.dadosPagamento).map((l, i) => (
                <Text key={i} style={{ fontFamily: FAMILIA_PDF, fontWeight: 400, fontSize: 8.5 }}>
                  {l === "" ? " " : l}
                </Text>
              ))}
            </View>
          ) : null}

          {prazo.length > 0 ? (
            <View style={{ marginTop: 8 }} {...quebravel}>
              <Text style={{ ...NEGRITO, ...SUBLINHADO, fontSize: 9 }}>• {c.prazo.titulo ?? TITULO_PRAZO_ANTIGO}</Text>
              {prazo.map((l, i) => (
                <Text key={i} style={{ fontSize: 8.5, marginLeft: 14, marginTop: 1 }}>
                  {l};
                </Text>
              ))}
            </View>
          ) : null}

          <View style={{ marginTop: 8 }} {...quebravel}>
            <Text style={{ ...NEGRITO, ...SUBLINHADO, fontSize: 9 }}>• Validade da proposta:</Text>
            <Text style={{ fontSize: 8.5, marginLeft: 14, marginTop: 1 }}>
              {c.validade.encerradaPorReajuste ? "Encerrada por reajuste de fornecedor." : `${[c.validade.texto, c.validade.ate ? `até ${dataBr(c.validade.ate)}` : null].filter(Boolean).join(" — ") || "Até alteração dos fornecedores"}.`}
            </Text>
            {/* A assinatura fica DENTRO do último bloco dos termos: acompanha os "Termos comerciais" e nunca sobra sozinha numa página. */}
            {c.consultor.nome ? (
              <View style={{ marginTop: 16 }}>
                <Text style={{ fontSize: 9 }}>Att,</Text>
                <Text style={{ ...NEGRITO, fontSize: 10, marginTop: 14 }}>{c.consultor.nome.toUpperCase()}</Text>
                {c.consultor.cargo ? <Text style={{ fontSize: 8.5 }}>{c.consultor.cargo.toUpperCase()}</Text> : null}
              </View>
            ) : null}
          </View>
        </Termos>
      </Page>
    </Document>
  );
}

/** Um quadro de pagamento: uma forma só, ou o quadro "À PRAZO" que reúne todos os parcelamentos no cartão (Fase 3.6c). */
type QuadroDePagamento = { tipo: "forma"; f: FormaPagamentoConteudo } | { tipo: "aprazo"; formas: FormaPagamentoConteudo[] };

/** Ordem dos quadros: a principal, o "À PRAZO" (parcelamentos com a parcela digitada, por número de parcelas), depois as outras formas. */
function quadrosDePagamento(formas: FormaPagamentoConteudo[]): QuadroDePagamento[] {
  const aPrazo = formas.filter((f) => f.parcelamento).sort((a, b) => (a.parcelamento?.vezes ?? 0) - (b.parcelamento?.vezes ?? 0));
  const quadros: QuadroDePagamento[] = [];
  let colocou = aPrazo.length === 0;
  for (const f of formas.filter((x) => !x.parcelamento)) {
    quadros.push({ tipo: "forma", f });
    if (f.principal && !colocou) {
      quadros.push({ tipo: "aprazo", formas: aPrazo });
      colocou = true;
    }
  }
  if (!colocou) quadros.unshift({ tipo: "aprazo", formas: aPrazo });
  return quadros;
}

/**
 * Formas de pagamento no estilo das propostas do Marcelo: por opção de produto, quadros VERTICAIS em no máximo DUAS colunas
 * (nunca três). Cada quadro tem o nome da forma, as parcelas ("03x de R$ 5.400,00 – CARTÃO DE CRÉDITO") e o VALOR TOTAL no pé. Os
 * parcelamentos no cartão ficam juntos num quadro "À PRAZO", uma linha para cada, com o total do próprio parcelamento logo abaixo
 * (não existe um total único para o quadro). Um quadro nunca se parte entre páginas; a linha de dois quadros também não.
 */
function FormasDePagamento({ c, formas, cor, varias, cabecalho }: { c: ConteudoProposta; formas: FormaPagamentoConteudo[]; cor: string; varias: boolean; cabecalho: ReactNode }) {
  const quadros = quadrosDePagamento(formas);
  const linhas: QuadroDePagamento[][] = [];
  for (let i = 0; i < quadros.length; i += 2) linhas.push(quadros.slice(i, i + 2));
  // Peso normal no sufixo: no negrito (Geist SemiBold) o "c" minúsculo some do texto copiado do PDF (ver o bloco dos dados bancários).
  const nota = c.comNotaFiscal ? <Text style={{ fontFamily: FAMILIA_PDF, fontWeight: 400 }}> (com nota fiscal)</Text> : null;
  // Tudo irmão no mesmo nível (sem Views de agrupamento): `minPresenceAhead` mantém o título e o rótulo da opção junto do 1º quadro,
  // e cada linha de quadros é indivisível. Agrupar tudo num wrap={false} aninhado desmonta o desenho no react-pdf.
  return (
    <>
      {cabecalho}
      {c.opcoes.map((o) => {
        const totalDe = (f: FormaPagamentoConteudo) => f.porOpcao.find((x) => x.opcaoId === o.id)?.totalCentavos ?? o.totais.totalCentavos;
        return (
          <Fragment key={o.id}>
            {varias ? (
              <Text minPresenceAhead={150} style={{ ...NEGRITO, fontSize: 9, marginTop: 4, marginBottom: 3, color: cor }}>
                • {o.nome.toUpperCase()}:
              </Text>
            ) : null}
            {linhas.map((par, k) => (
              <View key={k} wrap={false} style={{ flexDirection: "row", marginBottom: 5 }}>
                {par.map((q, j) => (
                  <View key={q.tipo === "forma" ? `${q.f.nome}-${j}` : "a-prazo"} style={{ flex: 1, borderWidth: 1.5, borderColor: COR_PDF.quadro, padding: 6, marginRight: j === 0 && par.length > 1 ? 6 : 0 }}>
                    {q.tipo === "forma" ? (
                      <>
                        <Text style={{ ...NEGRITO, fontSize: 9.5, color: cor }}>{q.f.nome.toUpperCase()}</Text>
                        {linhasDaForma(totalDe(q.f), q.f.parcelas, q.f.textoLivre, { caixaAlta: true }).map((l, i) => (
                          <Text key={i} style={{ fontSize: 8.5, marginTop: 2 }}>
                            {l};
                          </Text>
                        ))}
                        <Text style={{ ...NEGRITO, fontSize: 9, marginTop: 5 }}>
                          VALOR TOTAL {moeda(totalDe(q.f))}
                          {nota}
                        </Text>
                      </>
                    ) : (
                      <>
                        <Text style={{ ...NEGRITO, fontSize: 9.5, color: cor }}>À PRAZO</Text>
                        {q.formas.map((f) => (
                          <View key={f.nome} style={{ marginTop: 3 }}>
                            <Text style={{ fontSize: 8.5 }}>{textoDoCartao(totalDe(f), f.parcelamento?.vezes ?? 1)};</Text>
                            <Text style={{ ...NEGRITO, fontSize: 8.5, marginLeft: 14, marginTop: 1 }}>
                              Total {moeda(totalDe(f))}
                              {nota}
                            </Text>
                          </View>
                        ))}
                      </>
                    )}
                  </View>
                ))}
                {par.length === 1 ? <View style={{ flex: 1, marginLeft: 6 }} /> : null}
              </View>
            ))}
          </Fragment>
        );
      })}
    </>
  );
}

/**
 * Contêiner dos termos comerciais. Sem formas extras é o de sempre (um bloco indivisível). Com formas extras os filhos ficam
 * soltos na página (sem View aninhada): assim a paginação e o `minPresenceAhead` do react-pdf enxergam os quadros de verdade.
 */
function Termos({ plano, children }: { plano: boolean; children: ReactNode }) {
  if (!plano) return <View style={{ marginTop: 12 }} wrap={false}>{children}</View>;
  return (
    <>
      <View style={{ height: 12 }} />
      {children}
    </>
  );
}

function Campo({ rotulo, valor }: { rotulo: string; valor: string }) {
  return (
    <Text style={{ fontSize: 8.5, marginBottom: 2 }}>
      <Text style={{ ...NEGRITO }}>{rotulo}: </Text>
      {valor}
    </Text>
  );
}

function Direita({ rotulo, valor, destaque = false }: { rotulo: string; valor: string; destaque?: boolean }) {
  return (
    <View style={{ flexDirection: "row", marginBottom: 2 }}>
      <Text style={{ width: 128, textAlign: "right", fontSize: 7.5, paddingRight: 4, color: COR_PDF.textoForte }}>{rotulo} |</Text>
      <Text style={{ flex: 1, fontSize: destaque ? 10 : 8.5, ...(destaque ? NEGRITO : { fontFamily: FAMILIA_PDF }) }}>{valor}</Text>
    </View>
  );
}

function Totais({ rotulo, valor }: { rotulo: string; valor: string }) {
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 1 }}>
      <Text style={{ fontSize: 8.5, color: COR_PDF.textoForte }}>{rotulo}</Text>
      <Text style={{ fontSize: 8.5 }}>{valor}</Text>
    </View>
  );
}
