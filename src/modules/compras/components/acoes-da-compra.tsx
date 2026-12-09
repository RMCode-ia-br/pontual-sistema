"use client";

import { Ban, Loader2, PackageCheck, Pencil, RotateCcw, Send } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { CampoMascarado } from "@/components/campo-mascarado";
import { ConfirmarAcao } from "@/components/confirmar-acao";
import { AreaTexto, CaixaMarcacao, Campo, Selecao } from "@/components/formulario";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatarQuantidade, lerQuantidade } from "@/lib/dominio/estoque";
import { barrasInteirasSugeridas } from "@/lib/dominio/perfil-kg";
import { formatarM2, PROBLEMAS_DE_RECEBIMENTO, ROTULO_MOTIVO_DE_REPOSICAO } from "@/lib/dominio/vidro-compra";
import { formatarMoeda } from "@/lib/formatadores";
import { mascararMoeda } from "@/lib/formatadores/mascaras";
import { FORMAS_PAGAMENTO, ROTULO_FORMA } from "@/lib/dominio/parcelas";

import { cancelarCompraAcao, estornarRecebimentoAcao, fazerPedidoAcao, receberCompraAcao } from "../actions";
import type { CompraDetalhe } from "../queries";

type Item = CompraDetalhe["itens"][number];

/** Conferência de uma linha de vidro por peça no recebimento (textos digitados; "" = zero). */
type Conferencia = { certas: string; comProblema: string; cobrar: "" | "sim" | "nao"; problema: string; problemaObs: string; faltaram: string; abrirReposicao: boolean };

/** Inteiro digitado: vazio = 0; texto que não é número inteiro, null (o servidor recusa com mensagem). */
const lerInteiro = (t: string | undefined): number | null => {
  const texto = (t ?? "").trim();
  if (texto === "") return 0;
  return /^\d{1,6}$/.test(texto) ? Number(texto) : null;
};

const quantidadeTexto = (m: number) => formatarQuantidade(m);

function DialogoDeRecebimento({ compra, categoriasDeDespesa, hoje, aoFechar }: { compra: CompraDetalhe; categoriasDeDespesa: { id: string; nome: string }[]; hoje: string; aoFechar: () => void }) {
  const router = useRouter();
  const pendentes = compra.itens.filter((i) => i.recebidaMilesimos < i.quantidadeMilesimos);
  const [valores, setValores] = useState<Record<string, { quantidade: string; estoque: string; valor: string; precoKg: boolean }>>(() =>
    Object.fromEntries(pendentes.map((i) => [i.id, { quantidade: quantidadeTexto(i.quantidadeMilesimos - i.recebidaMilesimos).replace(/\./g, ""), estoque: "", valor: "", precoKg: true }])),
  );
  // Linha de vidro por peça: o que chegou certo, com problema (cobrado ou não) e o que faltou. Começa com TODAS as peças pendentes como certas.
  const pecasPendentes = (i: Item) => (i.pecas ?? 0) - (i.m2CobradoPecaMilesimos ? Math.round(i.recebidaMilesimos / i.m2CobradoPecaMilesimos) : 0);
  const [conferencia, setConferencia] = useState<Record<string, Conferencia>>(() => Object.fromEntries(pendentes.filter((i) => i.pecas != null).map((i) => [i.id, { certas: String(pecasPendentes(i)), comProblema: "", cobrar: "", problema: "PECA_QUEBRADA", problemaObs: "", faltaram: "", abrirReposicao: false }])));
  const mudarConferencia = (id: string, c: Partial<Conferencia>) => setConferencia((v) => ({ ...v, [id]: { ...v[id], ...c } }));
  const [gerarConta, setGerarConta] = useState(false);
  const [conta, setConta] = useState({ vencimento: "", parcelas: "1", categoriaId: "", forma: "" });
  const [data, setData] = useState(hoje);
  const [observacao, setObservacao] = useState("");
  const [erros, setErros] = useState<Record<string, string>>({});
  const [geral, setGeral] = useState<string | null>(null);
  const [pendente, iniciar] = useTransition();

  const mudar = (id: string, c: Partial<(typeof valores)[string]>) => setValores((v) => ({ ...v, [id]: { ...v[id], ...c } }));
  const precisaEstoque = (i: Item) => !!i.produtoId && !!i.unidadeProduto && i.unidadeCompra !== i.unidadeProduto;
  const semPreco = pendentes.every((i) => i.precoUnitarioCentavos === null);

  function salvar() {
    setErros({});
    setGeral(null);
    // Peças com problema exigem dizer se o fornecedor cobra: a pergunta é feita aqui, sem valor pré-escolhido.
    const semResposta = pendentes.find((i) => i.pecas != null && (lerInteiro(conferencia[i.id]?.comProblema) ?? 0) > 0 && conferencia[i.id].cobrar === "");
    if (semResposta) {
      setErros({ [`item:${pendentes.findIndex((x) => x.id === semResposta.id)}:cobrar`]: "Diga se o fornecedor vai cobrar estas peças." });
      setGeral(`Item ${semResposta.ordem}: diga se o fornecedor vai cobrar as peças com problema.`);
      return;
    }
    const itensTodos = compra.itens.map((i) => (i.pecas != null && conferencia[i.id] ? { itemCompraId: i.id, quantidade: "", pecasCertas: conferencia[i.id].certas, pecasComProblema: conferencia[i.id].comProblema, problemaCobrar: conferencia[i.id].cobrar === "sim", problema: (lerInteiro(conferencia[i.id].comProblema) ?? 0) > 0 ? conferencia[i.id].problema : "", problemaObs: conferencia[i.id].problemaObs, pecasFaltaram: conferencia[i.id].faltaram, abrirReposicao: conferencia[i.id].abrirReposicao, esperadoPecas: String(i.pecas), esperadoRecebidas: String(i.m2CobradoPecaMilesimos ? Math.round(i.recebidaMilesimos / i.m2CobradoPecaMilesimos) : 0) } : valores[i.id] ? { itemCompraId: i.id, quantidade: valores[i.id].quantidade, quantidadeEstoque: valores[i.id].estoque, valorTotal: valores[i.id].valor, atualizarPrecoKg: valores[i.id].precoKg && i.custoPorKg && i.unidadeCompra === "KG" } : null)).filter((x) => x !== null);
    iniciar(async () => {
      const r = await receberCompraAcao({ compraId: compra.id, data, observacao, itens: itensTodos, gerarConta, contaVencimento: conta.vencimento, contaParcelas: conta.parcelas, contaCategoriaId: conta.categoriaId, contaForma: conta.forma });
      if (r.ok) {
        toast.success(r.mensagem ?? "Recebimento registrado.");
        aoFechar();
        router.refresh();
      } else {
        setErros(r.campos ?? {});
        setGeral(r.erro);
      }
    });
  }

  return (
    <Dialog open onOpenChange={(a) => !a && !pendente && aoFechar()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Receber material</DialogTitle>
          <DialogDescription>
            {compra.numero} · {compra.fornecedor}. Informe o que chegou agora (pode ser parte). {compra.destino === "ESTOQUE" ? "A entrada vai para o estoque." : "É custo direto da obra: não passa pelo estoque."}
          </DialogDescription>
        </DialogHeader>
        <div className="grid max-h-[62vh] gap-4 overflow-y-auto pr-1">
          <div className="grid gap-3 sm:grid-cols-2">
            <Campo id="rc-data" rotulo="Data do recebimento" erro={erros.data} obrigatorio>
              <Input id="rc-data" type="date" value={data} max={hoje} onChange={(e) => setData(e.target.value)} />
            </Campo>
            <Campo id="rc-obs" rotulo="Observação (opcional)">
              <Input id="rc-obs" value={observacao} onChange={(e) => setObservacao(e.target.value)} maxLength={300} autoComplete="off" />
            </Campo>
          </div>

          <ul className="grid gap-3">
            {pendentes.map((i) => {
              if (i.pecas != null && conferencia[i.id]) {
                const cf = conferencia[i.id];
                const ec = (c: string) => erros[`item:${pendentes.findIndex((x) => x.id === i.id)}:${c}`];
                const pend = pecasPendentes(i);
                const comProblema = lerInteiro(cf.comProblema) ?? 0;
                return (
                  <li key={i.id} className="grid gap-3 rounded-lg border p-3" aria-label={`Item ${i.ordem}`}>
                    <p className="text-sm font-medium">
                      Item {i.ordem}: {i.descricao}
                      <span className="text-muted-foreground font-normal">
                        {" "}
                        · {i.larguraMm} × {i.alturaMm} mm · {i.pecas} {i.pecas === 1 ? "peça" : "peças"} no pedido, faltam chegar {pend}
                        {i.m2CobradoPecaMilesimos ? ` (${formatarM2(i.m2CobradoPecaMilesimos)} m² cada)` : ""}
                      </span>
                    </p>
                    <div className="grid gap-3 sm:grid-cols-3">
                      <Campo id={`rcc-${i.id}`} rotulo="Chegaram certas" erro={ec("certas")} dica="Entram no custo da obra.">
                        <Input id={`rcc-${i.id}`} inputMode="numeric" value={cf.certas} onChange={(ev) => mudarConferencia(i.id, { certas: ev.target.value })} autoComplete="off" />
                      </Campo>
                      <Campo id={`rcp-${i.id}`} rotulo="Chegaram com problema" erro={ec("comProblema")} dica="Quebradas ou erradas.">
                        <Input id={`rcp-${i.id}`} inputMode="numeric" value={cf.comProblema} onChange={(ev) => mudarConferencia(i.id, { comProblema: ev.target.value })} autoComplete="off" />
                      </Campo>
                      <Campo id={`rcf-${i.id}`} rotulo="Faltaram" erro={ec("faltaram")} dica="Continuam pendentes, sem custo.">
                        <Input id={`rcf-${i.id}`} inputMode="numeric" value={cf.faltaram} onChange={(ev) => mudarConferencia(i.id, { faltaram: ev.target.value })} autoComplete="off" />
                      </Campo>
                    </div>
                    {comProblema > 0 ? (
                      <div className="grid gap-3 rounded-lg border border-dashed p-3">
                        <div className="grid gap-3 sm:grid-cols-2">
                          <Campo id={`rcm-${i.id}`} rotulo="Qual o problema?" erro={ec("problema")} obrigatorio>
                            <Selecao id={`rcm-${i.id}`} value={cf.problema} onChange={(ev) => mudarConferencia(i.id, { problema: ev.target.value })}>
                              {PROBLEMAS_DE_RECEBIMENTO.map((m) => (
                                <option key={m} value={m}>
                                  {ROTULO_MOTIVO_DE_REPOSICAO[m]}
                                </option>
                              ))}
                            </Selecao>
                          </Campo>
                          <Campo id={`rco-${i.id}`} rotulo={cf.problema === "OUTRO" ? "Descreva o problema" : "Observação (opcional)"} erro={ec("problemaObs")} obrigatorio={cf.problema === "OUTRO"}>
                            <Input id={`rco-${i.id}`} value={cf.problemaObs} onChange={(ev) => mudarConferencia(i.id, { problemaObs: ev.target.value })} maxLength={200} autoComplete="off" />
                          </Campo>
                        </div>
                        <fieldset className="grid gap-1" aria-describedby={`rcq-${i.id}`}>
                          <legend className="text-sm font-medium">O fornecedor vai cobrar estas peças? *</legend>
                          <div className="flex flex-wrap gap-4">
                            <label className="flex items-center gap-2 text-sm">
                              <input type="radio" name={`rcq-${i.id}`} checked={cf.cobrar === "sim"} onChange={() => mudarConferencia(i.id, { cobrar: "sim" })} /> Sim, cobra (contam como recebidas)
                            </label>
                            <label className="flex items-center gap-2 text-sm">
                              <input type="radio" name={`rcq-${i.id}`} checked={cf.cobrar === "nao"} onChange={() => mudarConferencia(i.id, { cobrar: "nao" })} /> Não cobra (saem do pedido, sem custo)
                            </label>
                          </div>
                          {ec("cobrar") ? (
                            <p role="alert" className="text-destructive text-xs">
                              {ec("cobrar")}
                            </p>
                          ) : null}
                          <p id={`rcq-${i.id}`} className="text-muted-foreground text-xs">
                            Se não cobra, o total da linha passa a valer só para as peças que ficaram no pedido.
                          </p>
                        </fieldset>
                        <CaixaMarcacao id={`rcr-${i.id}`} rotulo={`Abrir reposição destas ${comProblema === 1 ? "peça" : "peças"} (compra nova em rascunho, mesma obra e fornecedor)`} checked={cf.abrirReposicao} onChange={(ev) => mudarConferencia(i.id, { abrirReposicao: ev.target.checked })} />
                      </div>
                    ) : null}
                  </li>
                );
              }
              const v = valores[i.id];
              const restante = i.quantidadeMilesimos - i.recebidaMilesimos;
              const kgDigitado = lerQuantidade(v.quantidade || "0") ?? 0;
              const sugestao = precisaEstoque(i) && i.unidadeCompra === "KG" && i.unidadeProduto === "BARRA" ? barrasInteirasSugeridas(kgDigitado, { pesoMilesimosKgPorMetro: i.pesoMilesimosKgPorMetro, comprimentoBarraMm: i.comprimentoBarraMm }) : null;
              const e = (c: string) => erros[`item:${pendentes.findIndex((x) => x.id === i.id)}:${c}`];
              return (
                <li key={i.id} className="grid gap-3 rounded-lg border p-3" aria-label={`Item ${i.ordem}`}>
                  <p className="text-sm font-medium">
                    Item {i.ordem}: {i.produto ?? i.descricao}
                    <span className="text-muted-foreground font-normal">
                      {" "}
                      · faltam {quantidadeTexto(restante)} {i.unidadeCompra.toLowerCase()}
                    </span>
                  </p>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <Campo id={`rq-${i.id}`} rotulo={`Chegou (${i.unidadeCompra.toLowerCase()})`} erro={e("quantidade")} dica="Vazio = não chegou agora.">
                      <Input id={`rq-${i.id}`} inputMode="decimal" value={v.quantidade} onChange={(ev) => mudar(i.id, { quantidade: ev.target.value })} autoComplete="off" />
                    </Campo>
                    {precisaEstoque(i) ? (
                      <Campo id={`re-${i.id}`} rotulo={`Entrou no estoque (${i.unidadeProduto === "BARRA" ? "barras" : i.unidadeProduto?.toLowerCase()})`} erro={e("estoque")} obrigatorio dica={sugestao !== null ? `Pelo peso nominal: ${sugestao} barra(s). Confira e confirme.` : "Conte e informe."}>
                        <div className="flex gap-2">
                          <Input id={`re-${i.id}`} inputMode="decimal" value={v.estoque} onChange={(ev) => mudar(i.id, { estoque: ev.target.value })} autoComplete="off" />
                          {sugestao !== null ? (
                            <Button type="button" variant="outline" size="sm" onClick={() => mudar(i.id, { estoque: String(sugestao) })}>
                              Usar {sugestao}
                            </Button>
                          ) : null}
                        </div>
                      </Campo>
                    ) : null}
                    <Campo id={`rv-${i.id}`} rotulo="Valor total desta entrega (opcional)" erro={e("valor")} dica={i.precoUnitarioCentavos !== null ? `Vazio: quantidade × ${formatarMoeda(i.precoUnitarioCentavos)}.` : "Sem preço no pedido: sem valor, o custo fica “sem custo”."}>
                      <CampoMascarado id={`rv-${i.id}`} mascara={mascararMoeda} defaultValue="" onChange={(ev) => mudar(i.id, { valor: ev.currentTarget.value })} inputMode="numeric" autoComplete="off" placeholder="0,00" />
                    </Campo>
                  </div>
                  {i.custoPorKg && i.unidadeCompra === "KG" && i.precoUnitarioCentavos !== null ? (
                    <CaixaMarcacao id={`rk-${i.id}`} rotulo={`Atualizar o preço do kg do acabamento ${i.acabamentoNome ?? ""} para ${formatarMoeda(i.precoUnitarioCentavos)}`} checked={v.precoKg} onChange={(ev) => mudar(i.id, { precoKg: ev.target.checked })} />
                  ) : null}
                </li>
              );
            })}
          </ul>

          <div className="grid gap-3 rounded-lg border p-3">
            <CaixaMarcacao id="rc-conta" rotulo="Gerar a conta a pagar do que foi recebido" checked={gerarConta} onChange={(e) => setGerarConta(e.target.checked)} />
            {gerarConta ? (
              <>
                {semPreco ? <p className="text-destructive text-sm">Nenhum item tem preço: não há valor para a conta.</p> : null}
                <div className="grid gap-3 sm:grid-cols-2">
                  <Campo id="rc-venc" rotulo="Vencimento (1ª parcela)" erro={erros.contaVencimento} obrigatorio>
                    <Input id="rc-venc" type="date" value={conta.vencimento} onChange={(e) => setConta({ ...conta, vencimento: e.target.value })} />
                  </Campo>
                  <Campo id="rc-parc" rotulo="Parcelas" erro={erros.contaParcelas}>
                    <Selecao id="rc-parc" value={conta.parcelas} onChange={(e) => setConta({ ...conta, parcelas: e.target.value })}>
                      {Array.from({ length: 12 }, (_, n) => n + 1).map((n) => (
                        <option key={n} value={n}>
                          {n === 1 ? "À vista (1x)" : `${n}x`}
                        </option>
                      ))}
                    </Selecao>
                  </Campo>
                  <Campo id="rc-cat" rotulo="Categoria da despesa" erro={erros.contaCategoriaId} obrigatorio>
                    <Selecao id="rc-cat" value={conta.categoriaId} onChange={(e) => setConta({ ...conta, categoriaId: e.target.value })}>
                      <option value="">Escolha...</option>
                      {categoriasDeDespesa.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.nome}
                        </option>
                      ))}
                    </Selecao>
                  </Campo>
                  <Campo id="rc-forma" rotulo="Forma (opcional)">
                    <Selecao id="rc-forma" value={conta.forma} onChange={(e) => setConta({ ...conta, forma: e.target.value })}>
                      <option value="">—</option>
                      {FORMAS_PAGAMENTO.map((f) => (
                        <option key={f} value={f}>
                          {ROTULO_FORMA[f]}
                        </option>
                      ))}
                    </Selecao>
                  </Campo>
                </div>
                <p className="text-muted-foreground text-xs">A conta é só o pagamento: o custo da obra vem desta compra, então nada é contado duas vezes.</p>
              </>
            ) : null}
          </div>

          {geral ? (
            <p role="alert" className="text-destructive text-sm">
              {geral}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={aoFechar} disabled={pendente}>
            Cancelar
          </Button>
          <Button type="button" onClick={salvar} disabled={pendente}>
            {pendente ? <Loader2 className="animate-spin" aria-hidden /> : null} Registrar recebimento
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DialogoCancelar({ compra, aoFechar }: { compra: CompraDetalhe; aoFechar: () => void }) {
  const router = useRouter();
  const [motivo, setMotivo] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [pendente, iniciar] = useTransition();
  return (
    <Dialog open onOpenChange={(a) => !a && !pendente && aoFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Cancelar a compra {compra.numero}?</DialogTitle>
          <DialogDescription>Nada é apagado: a compra fica cancelada, com o motivo. Só se cancela compra que não recebeu nada.</DialogDescription>
        </DialogHeader>
        <Campo id="cc-motivo" rotulo="Motivo" obrigatorio>
          <AreaTexto id="cc-motivo" rows={2} maxLength={300} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
        </Campo>
        {erro ? (
          <p role="alert" className="text-destructive text-sm">
            {erro}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={aoFechar} disabled={pendente}>
            Voltar
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={pendente}
            onClick={() =>
              iniciar(async () => {
                const r = await cancelarCompraAcao({ compraId: compra.id, motivo });
                if (r.ok) {
                  toast.success(r.mensagem ?? "Compra cancelada.");
                  aoFechar();
                  router.refresh();
                } else setErro(r.erro);
              })
            }
          >
            {pendente ? <Loader2 className="animate-spin" aria-hidden /> : null} Cancelar a compra
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Ações da compra conforme o status: editar, fazer o pedido, receber e cancelar. */
export function AcoesDaCompra({ compra, categoriasDeDespesa, hoje }: { compra: CompraDetalhe; categoriasDeDespesa: { id: string; nome: string }[]; hoje: string }) {
  const router = useRouter();
  const [dialogo, setDialogo] = useState<"receber" | "cancelar" | "pedir" | null>(null);
  const [pendente, iniciar] = useTransition();
  const aberta = compra.status === "RASCUNHO" || compra.status === "PEDIDO" || compra.status === "RECEBIDO_PARCIAL";
  const recebeuAlgo = compra.itens.some((i) => i.recebidaMilesimos > 0);
  const fechar = () => setDialogo(null);

  function pedir() {
    iniciar(async () => {
      const r = await fazerPedidoAcao({ compraId: compra.id });
      fechar();
      if (r.ok) {
        toast.success(r.mensagem ?? "Pedido registrado.");
        router.refresh();
      } else toast.error(r.erro);
    });
  }

  if (!aberta) return null;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {compra.status === "RASCUNHO" ? (
          <Button type="button" onClick={() => setDialogo("pedir")}>
            <Send aria-hidden /> Fazer o pedido
          </Button>
        ) : null}
        {/* Vidro por peça só se confere depois do pedido feito (o servidor recusa em rascunho): o botão aparece quando já dá para conferir. */}
        {compra.status === "RASCUNHO" && compra.itens.some((i) => i.pecas != null) ? null : (
          <Button type="button" variant={compra.status === "RASCUNHO" ? "outline" : "default"} onClick={() => setDialogo("receber")}>
            <PackageCheck aria-hidden /> Receber material
          </Button>
        )}
        <Link href={`/compras/${compra.id}/editar`} className={buttonVariants({ variant: "outline" })}>
          <Pencil aria-hidden /> Editar
        </Link>
        {!recebeuAlgo ? (
          <Button type="button" variant="ghost" onClick={() => setDialogo("cancelar")}>
            <Ban aria-hidden /> Cancelar compra
          </Button>
        ) : null}
      </div>
      {dialogo === "receber" ? <DialogoDeRecebimento compra={compra} categoriasDeDespesa={categoriasDeDespesa} hoje={hoje} aoFechar={fechar} /> : null}
      {dialogo === "cancelar" ? <DialogoCancelar compra={compra} aoFechar={fechar} /> : null}
      <ConfirmarAcao aberto={dialogo === "pedir"} aoFechar={fechar} titulo="Fazer o pedido?" descricao="A compra passa de rascunho para pedido feito ao fornecedor." botao="Fazer o pedido" pendente={pendente} aoConfirmar={pedir} />
    </>
  );
}

/** Estorna um recebimento (com motivo). */
export function BotaoEstornarRecebimento({ recebimentoId, rotulo }: { recebimentoId: string; rotulo: string }) {
  const router = useRouter();
  const [aberto, setAberto] = useState(false);
  const [motivo, setMotivo] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [pendente, iniciar] = useTransition();
  return (
    <>
      <Button type="button" variant="ghost" size="sm" onClick={() => setAberto(true)}>
        <RotateCcw aria-hidden /> Estornar
      </Button>
      {aberto ? (
        <Dialog open onOpenChange={(a) => !a && !pendente && setAberto(false)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Estornar o recebimento?</DialogTitle>
              <DialogDescription>{rotulo}. As entradas de estoque ganham o movimento contrário e a quantidade recebida volta. Se a compra tem conta a pagar ativa, cancele a conta antes.</DialogDescription>
            </DialogHeader>
            <Campo id="er-motivo" rotulo="Motivo" obrigatorio>
              <AreaTexto id="er-motivo" rows={2} maxLength={300} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
            </Campo>
            {erro ? (
              <p role="alert" className="text-destructive text-sm">
                {erro}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setAberto(false)} disabled={pendente}>
                Voltar
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={pendente}
                onClick={() =>
                  iniciar(async () => {
                    const r = await estornarRecebimentoAcao({ recebimentoId, motivo });
                    if (r.ok) {
                      toast.success(r.mensagem ?? "Estornado.");
                      setAberto(false);
                      router.refresh();
                    } else setErro(r.erro);
                  })
                }
              >
                {pendente ? <Loader2 className="animate-spin" aria-hidden /> : null} Estornar
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
