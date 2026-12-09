"use client";

import { Loader2, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { CampoMascarado } from "@/components/campo-mascarado";
import { AreaTexto, CaixaMarcacao, Campo, Selecao } from "@/components/formulario";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { lerQuantidade } from "@/lib/dominio/estoque";
import { textoParaInteiro } from "@/lib/dominio/numeros";
import { areaRealMilesimosM2, cobradoMenorQueAreaReal, formatarM2, totalDaLinhaDeVidroCentavos } from "@/lib/dominio/vidro-compra";
import { formatarMoeda, parseMoedaParaCentavos } from "@/lib/formatadores";
import { centavosParaCampo, mascararMoeda } from "@/lib/formatadores/mascaras";
import { CampoProjeto } from "@/modules/agenda/components/campo-projeto";
import { CampoFornecedor } from "@/modules/fornecedores/components/campo-fornecedor";
import { CampoProduto } from "@/modules/produtos/components/campo-produto";
import type { ProdutoParaEscolha } from "@/modules/produtos/actions/rapido";
import { ROTULO_UNIDADE, UNIDADES } from "@/modules/produtos/schemas";

import { atualizarCompraAcao, criarCompraAcao } from "../actions";
import type { CompraDetalhe } from "../queries";

export type ItemInicial = {
  id?: string;
  produto: {
    id: string;
    rotulo: string;
    unidade: string;
    custoPorKg: boolean;
  } | null;
  descricao: string;
  unidadeCompra: string;
  /** Texto digitado ("2,5"). */
  quantidade: string;
  preco: string;
  larguraMm?: string;
  alturaMm?: string;
  espessuraMm?: string;
  tipoVidroId?: string;
  beneficiamentos?: string;
  itemPropostaId?: string;
  itemPropostaMedidaId?: string;
  recebida?: boolean;
  /** Vidro por peça: peças, m² cobrado por peça ("1,520") e película em reais (digitados). */
  pecas?: string;
  m2Cobrado?: string;
  pelicula?: string;
};

/** `legado`: linha de vidro antiga já salva sem peças (segue como estava). `m2Manual`: a pessoa digitou o m² cobrado (a área real deixa de preencher sozinha). */
type ItemEstado = ItemInicial & {
  chave: string;
  avulso: boolean;
  legado?: boolean;
  m2Manual?: boolean;
};

type Props = {
  opcoes: {
    tiposDeVidro: { id: string; nome: string }[];
    espessurasDeVidro: { mm: number }[];
    podeCadastrarCatalogo: boolean;
  };
  compra?: CompraDetalhe;
  /** Valores de partida de uma compra nova (ex.: vinda da lista de materiais ou do pedido de vidro da obra). */
  inicial?: {
    tipo?: "MATERIAL" | "VIDRO";
    destino?: "ESTOQUE" | "OBRA";
    projeto?: { id: string; rotulo: string } | null;
    itens?: ItemInicial[];
    observacao?: string;
  };
};

let contador = 0;
const novaChave = () => `i${++contador}`;

const itemVazio = (tipo: "MATERIAL" | "VIDRO"): ItemEstado => ({
  chave: novaChave(),
  produto: null,
  avulso: false,
  descricao: tipo === "VIDRO" ? "Vidro" : "",
  unidadeCompra: tipo === "VIDRO" ? "M2" : "UN",
  quantidade: "",
  preco: "",
  pecas: tipo === "VIDRO" ? "1" : "",
  m2Cobrado: "",
  pelicula: "",
});

function doItemDetalhe(i: CompraDetalhe["itens"][number]): ItemEstado {
  return {
    chave: novaChave(),
    id: i.id,
    produto: i.produtoId
      ? {
          id: i.produtoId,
          rotulo: `${i.codigoProduto} · ${i.produto}`,
          unidade: i.unidadeProduto ?? "UN",
          custoPorKg: i.custoPorKg,
        }
      : null,
    avulso: !i.produtoId,
    descricao: i.descricao ?? "",
    unidadeCompra: i.unidadeCompra,
    quantidade: (i.quantidadeMilesimos / 1000).toLocaleString("pt-BR", {
      maximumFractionDigits: 3,
    }),
    preco: centavosParaCampo(i.precoUnitarioCentavos),
    larguraMm: i.larguraMm?.toString() ?? "",
    alturaMm: i.alturaMm?.toString() ?? "",
    espessuraMm: i.espessuraMm?.toString() ?? "",
    tipoVidroId: i.tipoVidroId ?? "",
    beneficiamentos: i.beneficiamentos ?? "",
    itemPropostaId: i.itemPropostaId ?? "",
    itemPropostaMedidaId: i.itemPropostaMedidaId ?? "",
    recebida: i.recebidaMilesimos > 0,
    pecas: i.pecas != null ? String(i.pecas) : "",
    m2Cobrado: i.m2CobradoPecaMilesimos != null ? formatarM2(i.m2CobradoPecaMilesimos) : "",
    pelicula: centavosParaCampo(i.peliculaCentavos),
    legado: i.pecas == null,
    m2Manual: i.pecas != null,
  };
}

/** Unidades que o item pode ter: a do produto e, em perfil (barra ou metro), também kg; item avulso, qualquer uma. */
function unidadesDoItem(i: ItemEstado): readonly string[] {
  if (i.produto && !i.avulso) return i.produto.unidade === "BARRA" || i.produto.unidade === "M" ? [i.produto.unidade, "KG"] : [i.produto.unidade];
  return UNIDADES;
}

export function FormCompra({ opcoes, compra, inicial }: Props) {
  const router = useRouter();
  const editando = !!compra;
  const recebeu = !!compra?.itens.some((i) => i.recebidaMilesimos > 0);
  const [fornecedor, setFornecedor] = useState<{
    id: string;
    nome: string;
  } | null>(compra ? { id: compra.fornecedorId, nome: compra.fornecedor } : null);
  const [tipo, setTipo] = useState<"MATERIAL" | "VIDRO">(compra?.tipo ?? inicial?.tipo ?? "MATERIAL");
  const [destino, setDestino] = useState<"ESTOQUE" | "OBRA">(compra?.destino ?? inicial?.destino ?? "ESTOQUE");
  const [projeto, setProjeto] = useState<{ id: string; rotulo: string } | null>(compra?.projetoId ? { id: compra.projetoId, rotulo: compra.obra ?? "" } : (inicial?.projeto ?? null));
  const [previsao, setPrevisao] = useState(compra?.previsaoEntrega ?? "");
  const [condicoes, setCondicoes] = useState(compra?.condicoes ?? "");
  const [observacao, setObservacao] = useState(compra?.observacao ?? inicial?.observacao ?? "");
  const [itens, setItens] = useState<ItemEstado[]>(() =>
    compra
      ? compra.itens.map(doItemDetalhe)
      : inicial?.itens?.length
        ? inicial.itens.map((i) => ({
            ...i,
            chave: novaChave(),
            avulso: !i.produto,
          }))
        : [itemVazio(inicial?.tipo ?? "MATERIAL")],
  );
  const [erros, setErros] = useState<Record<string, string>>({});
  const [geral, setGeral] = useState<string | null>(null);
  const [pendente, iniciar] = useTransition();

  const mudarItem = (chave: string, mudanca: Partial<ItemEstado>) => setItens((l) => l.map((i) => (i.chave === chave ? { ...i, ...mudanca } : i)));

  /** No vidro sob medida, cada linha é por peça (peças, m² cobrado por peça, preço do m², película); só a linha antiga já salva sem peças segue como era. */
  const porPeca = (i: ItemEstado) => tipo === "VIDRO" && !i.legado;

  /**
   * Largura e altura são as medidas REAIS da peça. Enquanto a pessoa não digitou o m² cobrado, ele acompanha a área real (sem
   * arredondar nada: o fornecedor arredonda e a pessoa digita o que ele cobra).
   */
  function mudarMedida(chave: string, campo: "larguraMm" | "alturaMm", valor: string) {
    setItens((l) =>
      l.map((i) => {
        if (i.chave !== chave) return i;
        const novo = { ...i, [campo]: valor };
        if (!i.m2Manual && !i.recebida) {
          const area = areaRealMilesimosM2(textoParaInteiro(novo.larguraMm ?? ""), textoParaInteiro(novo.alturaMm ?? ""));
          novo.m2Cobrado = area === null ? "" : formatarM2(area);
        }
        return novo;
      }),
    );
  }

  /** Linha nova; no vidro herda tipo, espessura e preço do m² da última linha (a pessoa só confere e digita as medidas). */
  function novaLinha(atuais: ItemEstado[]): ItemEstado {
    const nova = itemVazio(tipo);
    const ultima = tipo === "VIDRO" ? [...atuais].reverse().find((x) => !x.legado) : undefined;
    return ultima
      ? {
          ...nova,
          tipoVidroId: ultima.tipoVidroId,
          espessuraMm: ultima.espessuraMm,
          preco: ultima.preco,
        }
      : nova;
  }

  /** Outra peça do mesmo vão da proposta (ex.: a fixa e a de correr de uma porta de 2 folhas): mesmo tipo, espessura e preço, medidas vazias. */
  function adicionarOutraPecaDoVao(origem: ItemEstado) {
    setItens((l) => {
      const nova: ItemEstado = {
        ...itemVazio("VIDRO"),
        descricao: origem.descricao,
        tipoVidroId: origem.tipoVidroId,
        espessuraMm: origem.espessuraMm,
        preco: origem.preco,
        itemPropostaId: origem.itemPropostaId,
        itemPropostaMedidaId: origem.itemPropostaMedidaId,
        larguraMm: "",
        alturaMm: "",
      };
      const posicao = l.findIndex((x) => x.chave === origem.chave);
      return [...l.slice(0, posicao + 1), nova, ...l.slice(posicao + 1)];
    });
  }

  function enviar(fazerPedido: boolean) {
    setErros({});
    setGeral(null);
    const payload = {
      fornecedorId: fornecedor?.id ?? "",
      tipo,
      destino,
      projetoId: destino === "OBRA" ? (projeto?.id ?? "") : "",
      previsaoEntrega: previsao,
      condicoes,
      observacao,
      fazerPedido,
      itens: itens.map((i) => ({
        id: i.id ?? null,
        produtoId: i.avulso || porPeca(i) ? null : (i.produto?.id ?? null),
        descricao: i.avulso || tipo === "VIDRO" || !i.produto ? i.descricao : null,
        unidadeCompra: porPeca(i) ? "M2" : i.unidadeCompra,
        quantidade: porPeca(i) ? "" : i.quantidade,
        preco: i.preco,
        pecas: porPeca(i) ? (i.pecas ?? "") : "",
        m2Cobrado: porPeca(i) ? (i.m2Cobrado ?? "") : "",
        pelicula: porPeca(i) ? (i.pelicula ?? "") : "",
        larguraMm: i.larguraMm ?? "",
        alturaMm: i.alturaMm ?? "",
        espessuraMm: i.espessuraMm ?? "",
        tipoVidroId: i.tipoVidroId ?? "",
        beneficiamentos: i.beneficiamentos ?? "",
        itemPropostaId: i.itemPropostaId ?? "",
        itemPropostaMedidaId: i.itemPropostaMedidaId ?? "",
      })),
    };
    iniciar(async () => {
      const r = editando ? await atualizarCompraAcao(compra!.id, payload) : await criarCompraAcao(payload);
      if (r.ok && r.dados) {
        toast.success(r.mensagem ?? "Salvo.");
        router.push(`/compras/${r.dados.id}`);
      } else if (!r.ok) {
        setErros(r.campos ?? {});
        setGeral(r.erro);
      }
    });
  }

  /** Total da linha de vidro por peça (mesma regra do servidor); null quando falta peça, m² cobrado ou preço do m². */
  const totalDaLinha = (i: ItemEstado): number | null => {
    const pecas = textoParaInteiro((i.pecas ?? "").trim());
    const m2 = lerQuantidade(i.m2Cobrado ?? "");
    const preco = i.preco.trim() === "" ? null : parseMoedaParaCentavos(i.preco);
    const pelicula = (i.pelicula ?? "").trim() === "" ? 0 : parseMoedaParaCentavos(i.pelicula ?? "");
    if (pecas === null || pecas <= 0 || m2 === null || m2 <= 0 || preco === null || preco <= 0 || pelicula === null || pelicula < 0) return null;
    return totalDaLinhaDeVidroCentavos({
      pecas,
      m2CobradoPecaMilesimos: m2,
      precoM2Centavos: preco,
      peliculaCentavos: pelicula,
    });
  };

  const totalItens = itens.reduce(
    (s, i) => {
      if (porPeca(i)) {
        const t = totalDaLinha(i);
        return t === null ? { ...s, semPreco: s.semPreco + 1 } : { ...s, total: s.total + t };
      }
      const q = lerQuantidade(i.quantidade);
      const p = i.preco.trim() === "" ? null : parseMoedaParaCentavos(i.preco);
      if (q === null || p === null) return { ...s, semPreco: s.semPreco + (q === null ? 0 : 1) };
      return { ...s, total: s.total + Math.round((q * p) / 1000) };
    },
    { total: 0, semPreco: 0 },
  );

  return (
    <form
      className="grid gap-5"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        enviar(false);
      }}
    >
      {recebeu ? (
        <p role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
          Esta compra já recebeu material: fornecedor, tipo, destino e obra não mudam mais, e os itens recebidos ficam travados (dá para ajustar a quantidade do pedido, sem ficar abaixo do que já chegou).
        </p>
      ) : null}

      <section aria-labelledby="sec-compra" className="grid gap-4 rounded-xl border p-4 sm:grid-cols-2">
        <h2 id="sec-compra" className="font-medium sm:col-span-2">
          Pedido
        </h2>
        <Campo id="cmp-fornecedor" rotulo="Fornecedor" erro={erros.fornecedorId} obrigatorio className="sm:col-span-2" dica="Não está na lista? Digite o nome e use “Cadastrar”.">
          {recebeu ? <span className="bg-muted flex min-h-9 items-center rounded-lg px-3 text-sm">{fornecedor?.nome}</span> : <CampoFornecedor id="cmp-fornecedor" name="fornecedorId" inicial={fornecedor} aoMudar={setFornecedor} />}
        </Campo>
        <Campo id="cmp-tipo" rotulo="Tipo" erro={erros.tipo} obrigatorio>
          <Selecao id="cmp-tipo" value={tipo} disabled={recebeu} onChange={(e) => setTipo(e.target.value as typeof tipo)}>
            <option value="MATERIAL">Material (perfis, ferragens, acessórios)</option>
            <option value="VIDRO">Vidro sob medida</option>
          </Selecao>
        </Campo>
        <Campo id="cmp-destino" rotulo="Destino" erro={erros.destino} obrigatorio dica={destino === "OBRA" ? "Custo direto da obra: não passa pelo estoque (típico dos vidros sob medida)." : "Dá entrada no estoque ao receber."}>
          <Selecao id="cmp-destino" value={destino} disabled={recebeu} onChange={(e) => setDestino(e.target.value as typeof destino)}>
            <option value="ESTOQUE">Estoque</option>
            <option value="OBRA">Obra (custo direto)</option>
          </Selecao>
        </Campo>
        {destino === "OBRA" ? (
          <Campo id="cmp-obra" rotulo="Obra" erro={erros.projetoId} obrigatorio className="sm:col-span-2" dica="Obras aprovadas, em execução ou concluídas.">
            {recebeu ? <span className="bg-muted flex min-h-9 items-center rounded-lg px-3 text-sm">{projeto?.rotulo}</span> : <CampoProjeto id="cmp-obra" name="projetoId" inicial={projeto} aoMudar={(p) => setProjeto(p ? { id: p.id, rotulo: p.rotulo } : null)} />}
          </Campo>
        ) : null}
        <Campo id="cmp-previsao" rotulo="Previsão de entrega (opcional)" erro={erros.previsaoEntrega}>
          <Input id="cmp-previsao" type="date" value={previsao} onChange={(e) => setPrevisao(e.target.value)} />
        </Campo>
        <Campo id="cmp-condicoes" rotulo="Condições (opcional)" erro={erros.condicoes} dica="Ex.: pagamento em 28 dias, frete por conta do fornecedor.">
          <Input id="cmp-condicoes" value={condicoes} onChange={(e) => setCondicoes(e.target.value)} maxLength={300} autoComplete="off" />
        </Campo>
      </section>

      <section aria-labelledby="sec-itens" className="grid gap-3 rounded-xl border p-4">
        <h2 id="sec-itens" className="font-medium">
          Itens
        </h2>
        {erros.itens ? (
          <p role="alert" className="text-destructive text-sm">
            {erros.itens}
          </p>
        ) : null}
        <ul className="grid gap-3">
          {itens.map((i, n) => {
            const travado = i.recebida === true;
            const e = (c: string) => erros[`item:${n}:${c}`];
            return (
              <li key={i.chave} className="grid gap-3 rounded-lg border p-3" aria-label={`Item ${n + 1}`}>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium">Item {n + 1}</p>
                  <Button type="button" variant="ghost" size="sm" disabled={travado || itens.length === 1} onClick={() => setItens((l) => l.filter((x) => x.chave !== i.chave))} aria-label={`Remover o item ${n + 1}`}>
                    <Trash2 aria-hidden /> Remover
                  </Button>
                </div>

                {tipo === "VIDRO" && porPeca(i) ? (
                  (() => {
                    // Depois do pedido feito, as medidas da linha já salva travam (corrigir = reposição); depois de receber, o valor também.
                    const travadoMedida = !!i.id && !!compra && compra.status !== "RASCUNHO";
                    const travadoValor = travado;
                    const larguraNum = textoParaInteiro((i.larguraMm ?? "").trim());
                    const alturaNum = textoParaInteiro((i.alturaMm ?? "").trim());
                    const areaReal = areaRealMilesimosM2(larguraNum, alturaNum);
                    const m2Digitado = lerQuantidade(i.m2Cobrado ?? "");
                    const menorQueReal = cobradoMenorQueAreaReal(m2Digitado, larguraNum, alturaNum);
                    const totalLinha = totalDaLinha(i);
                    return (
                      <div className="grid gap-3 sm:grid-cols-4">
                        <Campo id={`d-${i.chave}`} rotulo="Descrição" className="sm:col-span-4" erro={e("descricao")}>
                          <Input id={`d-${i.chave}`} value={i.descricao} disabled={travadoMedida} onChange={(ev) => mudarItem(i.chave, { descricao: ev.target.value })} maxLength={200} autoComplete="off" />
                        </Campo>
                        <Campo id={`l-${i.chave}`} rotulo="Largura real (mm)" erro={e("larguraMm")} obrigatorio dica="A medida real da peça (a da Medição exata).">
                          <Input id={`l-${i.chave}`} inputMode="numeric" value={i.larguraMm ?? ""} disabled={travadoMedida} onChange={(ev) => mudarMedida(i.chave, "larguraMm", ev.target.value)} maxLength={6} autoComplete="off" />
                        </Campo>
                        <Campo id={`a-${i.chave}`} rotulo="Altura real (mm)" erro={e("alturaMm")} obrigatorio>
                          <Input id={`a-${i.chave}`} inputMode="numeric" value={i.alturaMm ?? ""} disabled={travadoMedida} onChange={(ev) => mudarMedida(i.chave, "alturaMm", ev.target.value)} maxLength={6} autoComplete="off" />
                        </Campo>
                        <Campo id={`e-${i.chave}`} rotulo="Espessura (mm)" erro={e("espessuraMm")} obrigatorio>
                          <Selecao
                            id={`e-${i.chave}`}
                            value={i.espessuraMm ?? ""}
                            disabled={travadoMedida}
                            onChange={(ev) =>
                              mudarItem(i.chave, {
                                espessuraMm: ev.target.value,
                              })
                            }
                          >
                            <option value="">—</option>
                            {opcoes.espessurasDeVidro.map((x) => (
                              <option key={x.mm} value={String(x.mm)}>
                                {x.mm} mm
                              </option>
                            ))}
                            {/* Valor já salvo que saiu do catálogo (inativa ou excluída): continua visível até a pessoa trocar. */}
                            {i.espessuraMm && !opcoes.espessurasDeVidro.some((x) => String(x.mm) === i.espessuraMm) ? <option value={i.espessuraMm}>{i.espessuraMm} mm (fora do catálogo)</option> : null}
                          </Selecao>
                          {opcoes.podeCadastrarCatalogo ? (
                            <Link href="/configuracoes/catalogos?c=espessuras-vidro" className="text-muted-foreground mt-1 block text-xs underline" target="_blank" rel="noopener">
                              Espessura nova? Cadastre em Catálogos
                            </Link>
                          ) : null}
                        </Campo>
                        <Campo id={`t-${i.chave}`} rotulo="Tipo de vidro" erro={e("tipoVidroId")} obrigatorio>
                          <Selecao
                            id={`t-${i.chave}`}
                            value={i.tipoVidroId ?? ""}
                            disabled={travadoMedida}
                            onChange={(ev) =>
                              mudarItem(i.chave, {
                                tipoVidroId: ev.target.value,
                              })
                            }
                          >
                            <option value="">—</option>
                            {opcoes.tiposDeVidro.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.nome}
                              </option>
                            ))}
                          </Selecao>
                        </Campo>
                        <Campo id={`pc-${i.chave}`} rotulo="Peças" erro={e("pecas")} obrigatorio dica="Peças iguais ficam numa linha só.">
                          <Input id={`pc-${i.chave}`} inputMode="numeric" value={i.pecas ?? ""} disabled={travadoMedida} onChange={(ev) => mudarItem(i.chave, { pecas: ev.target.value })} maxLength={6} autoComplete="off" />
                        </Campo>
                        <Campo id={`m2-${i.chave}`} rotulo="m² cobrado por peça" erro={e("m2Cobrado")} obrigatorio className="sm:col-span-2" dica="Digite o que o fornecedor cobra. O sistema não arredonda.">
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <Input
                              id={`m2-${i.chave}`}
                              className="w-32"
                              inputMode="decimal"
                              value={i.m2Cobrado ?? ""}
                              disabled={travadoValor}
                              onChange={(ev) =>
                                mudarItem(i.chave, {
                                  m2Cobrado: ev.target.value,
                                  m2Manual: true,
                                })
                              }
                              maxLength={14}
                              autoComplete="off"
                            />
                            <span id={`area-${i.chave}`} className="text-muted-foreground text-xs tabular-nums">
                              {areaReal !== null ? `Área real: ${formatarM2(areaReal)} m²` : "Informe largura e altura para ver a área real."}
                            </span>
                          </div>
                          {menorQueReal ? (
                            <p id={`aviso-m2-${i.chave}`} aria-live="polite" className="text-muted-foreground mt-1 text-xs">
                              O m² cobrado está menor que a área real: o fornecedor costuma arredondar para cima; confira.
                            </p>
                          ) : null}
                        </Campo>
                        <Campo id={`pr-${i.chave}`} rotulo="Preço do m² (R$)" erro={e("preco")} dica="Vazio = sem preço (“sem custo”).">
                          <CampoMascarado
                            id={`pr-${i.chave}`}
                            mascara={mascararMoeda}
                            defaultValue={i.preco}
                            disabled={travadoValor}
                            onChange={(ev) =>
                              mudarItem(i.chave, {
                                preco: ev.currentTarget.value,
                              })
                            }
                            inputMode="numeric"
                            autoComplete="off"
                            placeholder="0,00"
                          />
                        </Campo>
                        <Campo id={`pel-${i.chave}`} rotulo="Película da linha (R$)" erro={e("pelicula")} dica="Opcional. Única cobrança extra.">
                          <CampoMascarado
                            id={`pel-${i.chave}`}
                            mascara={mascararMoeda}
                            defaultValue={i.pelicula ?? ""}
                            disabled={travadoValor}
                            onChange={(ev) =>
                              mudarItem(i.chave, {
                                pelicula: ev.currentTarget.value,
                              })
                            }
                            inputMode="numeric"
                            autoComplete="off"
                            placeholder="0,00"
                          />
                        </Campo>
                        <Campo id={`b-${i.chave}`} rotulo="Beneficiamentos (opcional)" className="sm:col-span-4" dica="Ex.: temperado, lapidado, furos, canto arredondado.">
                          <Input
                            id={`b-${i.chave}`}
                            value={i.beneficiamentos ?? ""}
                            disabled={travadoMedida}
                            onChange={(ev) =>
                              mudarItem(i.chave, {
                                beneficiamentos: ev.target.value,
                              })
                            }
                            maxLength={200}
                            autoComplete="off"
                          />
                        </Campo>
                        <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-4">
                          {i.itemPropostaMedidaId ? (
                            <Button type="button" variant="outline" size="sm" onClick={() => adicionarOutraPecaDoVao(i)}>
                              <Plus aria-hidden /> Outra peça deste vão
                            </Button>
                          ) : (
                            <span />
                          )}
                          <p className="text-sm tabular-nums" role="status">
                            Total da linha: {totalLinha === null ? <span className="text-muted-foreground">sem preço</span> : <strong>{formatarMoeda(totalLinha)}</strong>}
                          </p>
                        </div>
                      </div>
                    );
                  })()
                ) : tipo === "VIDRO" ? (
                  <div className="grid gap-3 sm:grid-cols-4">
                    <Campo id={`d-${i.chave}`} rotulo="Descrição" className="sm:col-span-4">
                      <Input id={`d-${i.chave}`} value={i.descricao} disabled={travado} onChange={(ev) => mudarItem(i.chave, { descricao: ev.target.value })} maxLength={200} autoComplete="off" />
                    </Campo>
                    <Campo id={`l-${i.chave}`} rotulo="Largura (mm)" erro={e("larguraMm")}>
                      <Input id={`l-${i.chave}`} inputMode="numeric" value={i.larguraMm ?? ""} onChange={(ev) => mudarItem(i.chave, { larguraMm: ev.target.value })} maxLength={6} autoComplete="off" />
                    </Campo>
                    <Campo id={`a-${i.chave}`} rotulo="Altura (mm)" erro={e("alturaMm")}>
                      <Input id={`a-${i.chave}`} inputMode="numeric" value={i.alturaMm ?? ""} onChange={(ev) => mudarItem(i.chave, { alturaMm: ev.target.value })} maxLength={6} autoComplete="off" />
                    </Campo>
                    <Campo id={`e-${i.chave}`} rotulo="Espessura (mm)" erro={e("espessuraMm")}>
                      <Selecao id={`e-${i.chave}`} value={i.espessuraMm ?? ""} onChange={(ev) => mudarItem(i.chave, { espessuraMm: ev.target.value })}>
                        <option value="">—</option>
                        {opcoes.espessurasDeVidro.map((x) => (
                          <option key={x.mm} value={String(x.mm)}>
                            {x.mm} mm
                          </option>
                        ))}
                        {/* Valor já salvo que saiu do catálogo (inativa ou excluída): continua visível até a pessoa trocar. */}
                        {i.espessuraMm && !opcoes.espessurasDeVidro.some((x) => String(x.mm) === i.espessuraMm) ? <option value={i.espessuraMm}>{i.espessuraMm} mm (fora do catálogo)</option> : null}
                      </Selecao>
                      {opcoes.podeCadastrarCatalogo ? (
                        <Link href="/configuracoes/catalogos?c=espessuras-vidro" className="text-muted-foreground mt-1 block text-xs underline" target="_blank" rel="noopener">
                          Espessura nova? Cadastre em Catálogos
                        </Link>
                      ) : null}
                    </Campo>
                    <Campo id={`t-${i.chave}`} rotulo="Tipo de vidro">
                      <Selecao id={`t-${i.chave}`} value={i.tipoVidroId ?? ""} onChange={(ev) => mudarItem(i.chave, { tipoVidroId: ev.target.value })}>
                        <option value="">—</option>
                        {opcoes.tiposDeVidro.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.nome}
                          </option>
                        ))}
                      </Selecao>
                    </Campo>
                    <Campo id={`b-${i.chave}`} rotulo="Beneficiamentos (opcional)" className="sm:col-span-4" dica="Ex.: temperado, lapidado, furos, canto arredondado.">
                      <Input
                        id={`b-${i.chave}`}
                        value={i.beneficiamentos ?? ""}
                        onChange={(ev) =>
                          mudarItem(i.chave, {
                            beneficiamentos: ev.target.value,
                          })
                        }
                        maxLength={200}
                        autoComplete="off"
                      />
                    </Campo>
                  </div>
                ) : (
                  <div className="grid gap-3">
                    {i.avulso ? (
                      <Campo id={`d-${i.chave}`} rotulo="Descrição do item avulso" erro={e("descricao")}>
                        <Input id={`d-${i.chave}`} value={i.descricao} disabled={travado} onChange={(ev) => mudarItem(i.chave, { descricao: ev.target.value })} maxLength={200} autoComplete="off" />
                      </Campo>
                    ) : (
                      <Campo id={`p-${i.chave}`} rotulo="Produto" dica="Não está na lista? Digite o nome e use “Cadastrar”.">
                        {travado ? (
                          <span className="bg-muted flex min-h-9 items-center rounded-lg px-3 text-sm">{i.produto?.rotulo}</span>
                        ) : (
                          <CampoProduto
                            id={`p-${i.chave}`}
                            name={`produto-${i.chave}`}
                            inicial={
                              i.produto
                                ? ({
                                    id: i.produto.id,
                                    rotulo: i.produto.rotulo,
                                    unidade: i.produto.unidade as ProdutoParaEscolha["unidade"],
                                    custoUnitarioCentavos: null,
                                    custoPorKg: i.produto.custoPorKg,
                                  } as ProdutoParaEscolha)
                                : null
                            }
                            aoMudar={(p) =>
                              mudarItem(
                                i.chave,
                                p
                                  ? {
                                      produto: {
                                        id: p.id,
                                        rotulo: p.rotulo,
                                        unidade: p.unidade,
                                        custoPorKg: p.custoPorKg,
                                      },
                                      unidadeCompra: p.custoPorKg && p.unidade === "BARRA" ? "KG" : p.unidade,
                                    }
                                  : { produto: null },
                              )
                            }
                          />
                        )}
                      </Campo>
                    )}
                    {!travado ? (
                      <CaixaMarcacao
                        id={`av-${i.chave}`}
                        rotulo="Item avulso (sem cadastro de produto)"
                        checked={i.avulso}
                        onChange={(ev) =>
                          mudarItem(i.chave, {
                            avulso: ev.target.checked,
                            produto: ev.target.checked ? null : i.produto,
                          })
                        }
                      />
                    ) : null}
                  </div>
                )}

                {!porPeca(i) ? (
                  <>
                    <div className="grid gap-3 sm:grid-cols-3">
                      <Campo id={`u-${i.chave}`} rotulo="Unidade de compra" erro={e("unidade")}>
                        <Selecao
                          id={`u-${i.chave}`}
                          value={i.unidadeCompra}
                          disabled={travado}
                          onChange={(ev) =>
                            mudarItem(i.chave, {
                              unidadeCompra: ev.target.value,
                            })
                          }
                        >
                          {unidadesDoItem(i).map((u) => (
                            <option key={u} value={u}>
                              {ROTULO_UNIDADE[u as keyof typeof ROTULO_UNIDADE] ?? u}
                            </option>
                          ))}
                        </Selecao>
                      </Campo>
                      <Campo id={`q-${i.chave}`} rotulo="Quantidade" erro={e("quantidade")} obrigatorio>
                        <Input id={`q-${i.chave}`} inputMode="decimal" value={i.quantidade} onChange={(ev) => mudarItem(i.chave, { quantidade: ev.target.value })} autoComplete="off" />
                      </Campo>
                      <Campo id={`pr-${i.chave}`} rotulo={`Preço por ${i.unidadeCompra === "KG" ? "kg" : "unidade"} (R$)`} erro={e("preco")} dica="Vazio = sem preço (“sem custo”).">
                        <CampoMascarado
                          id={`pr-${i.chave}`}
                          mascara={mascararMoeda}
                          defaultValue={i.preco}
                          onChange={(ev) =>
                            mudarItem(i.chave, {
                              preco: ev.currentTarget.value,
                            })
                          }
                          inputMode="numeric"
                          autoComplete="off"
                          placeholder="0,00"
                        />
                      </Campo>
                    </div>
                    {i.unidadeCompra === "KG" && i.produto && !i.avulso && i.produto.unidade !== "KG" ? <p className="text-muted-foreground text-xs">Comprado por kg: ao receber, você informa quantas {i.produto.unidade === "BARRA" ? "barras" : "unidades"} entraram no estoque.</p> : null}
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button type="button" variant="outline" onClick={() => setItens((l) => [...l, novaLinha(l)])}>
            <Plus aria-hidden /> Adicionar item
          </Button>
          <p className="text-sm" role="status">
            Total do pedido: <strong className="tabular-nums">{formatarMoeda(totalItens.total)}</strong>
            {totalItens.semPreco > 0 ? <span className="text-muted-foreground"> ({totalItens.semPreco} item(ns) sem preço)</span> : null}
          </p>
        </div>
      </section>

      <Campo id="cmp-obs" rotulo="Observação (opcional)" erro={erros.observacao}>
        <AreaTexto id="cmp-obs" value={observacao} onChange={(e) => setObservacao(e.target.value)} rows={2} maxLength={1000} />
      </Campo>

      {geral && Object.keys(erros).length === 0 ? (
        <p role="alert" className="text-destructive text-sm">
          {geral}
        </p>
      ) : null}
      {geral && Object.keys(erros).length > 0 ? (
        <p role="alert" className="text-destructive text-sm">
          {geral}
        </p>
      ) : null}

      <div className="bg-background/95 sticky bottom-14 z-10 -mx-1 flex flex-wrap gap-2 border-t px-1 py-3 backdrop-blur md:bottom-0">
        {editando ? (
          <Button type="submit" disabled={pendente}>
            {pendente ? <Loader2 className="animate-spin" aria-hidden /> : null} Salvar alterações
          </Button>
        ) : (
          <>
            <Button type="button" disabled={pendente} onClick={() => enviar(true)}>
              {pendente ? <Loader2 className="animate-spin" aria-hidden /> : null} Salvar e fazer o pedido
            </Button>
            <Button type="submit" variant="outline" disabled={pendente}>
              Salvar como rascunho
            </Button>
          </>
        )}
        <Link href={editando ? `/compras/${compra!.id}` : "/compras"} className="inline-flex h-8 items-center px-3 text-sm hover:underline">
          Cancelar
        </Link>
      </div>
    </form>
  );
}
