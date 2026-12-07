"use client";

import { Copy, Plus, Trash2 } from "lucide-react";

import { CampoMascarado } from "@/components/campo-mascarado";
import { Selecao } from "@/components/formulario";
import { Button } from "@/components/ui/button";
import { calcularAlternativa, MAXIMO_FORMAS_PAGAMENTO, nomeDoParcelamento, parcelasDoCartao, PARCELAS_CARTAO_MAXIMAS, totalDoParcelamento } from "@/lib/dominio/alternativas-pagamento";
import { valorParaCentavos } from "@/lib/dominio/numeros";
import { pontosBaseParaPercentual } from "@/lib/dominio/preco";
import { formatarMoeda } from "@/lib/formatadores";
import { mascararMoeda } from "@/lib/formatadores/mascaras";

import { novaChave } from "./linhas-de-parcelas";
import { numeroDeVezes, ordenarParcelamentos, proximoVezesLivre, type LinhaParcelamento } from "../parcelamento-editor";

type Props = {
  parcelamentos: LinhaParcelamento[];
  aoMudar: (f: (a: LinhaParcelamento[]) => LinhaParcelamento[]) => void;
  opcoesDaProposta: { id: string; nome: string }[];
  /** Itens − desconto de cada opção (centavos), calculado ao vivo. */
  referencias: Record<string, number>;
  comNotaFiscal: boolean;
  acrescimoNotaPb: number;
  somenteLeitura: boolean;
  /** O limite de formas (a principal + as outras + cada linha daqui) foi atingido. */
  cheio: boolean;
  /** Quantas formas antigas de cartão foram trazidas para cá ao abrir o rascunho. */
  convertidas: number;
};

const VEZES = Array.from({ length: PARCELAS_CARTAO_MAXIMAS }, (_, i) => i + 1);

export function QuadroAPrazo({ parcelamentos, aoMudar, opcoesDaProposta, referencias, comNotaFiscal, acrescimoNotaPb, somenteLeitura: L, cheio, convertidas }: Props) {
  const mudar = (chave: string, f: (p: LinhaParcelamento) => LinhaParcelamento) => aoMudar((lista) => ordenarParcelamentos(lista.map((x) => (x.chave === chave ? f(x) : x))));
  const usadas = parcelamentos.map(numeroDeVezes).filter((n) => n > 0);

  return (
    <div className="grid gap-3 rounded-lg border p-3" role="group" aria-label="À prazo">
      <div>
        <h3 className="text-sm font-semibold">À prazo (cartão de crédito)</h3>
        <p className="text-muted-foreground text-xs">Digite o valor de cada parcela. O total (parcelas × valor) aparece na hora e vai na proposta, uma linha para cada parcelamento.</p>
      </div>
      {convertidas > 0 && !L ? (
        <p role="status" className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-2 text-xs">
          {convertidas === 1 ? "Uma forma de cartão que já estava neste rascunho foi trazida para cá" : `${convertidas} formas de cartão que já estavam neste rascunho foram trazidas para cá`} com o mesmo total. Confira os valores e salve.
        </p>
      ) : null}

      {parcelamentos.map((p) => {
        const n = numeroDeVezes(p);
        const rotulo = n > 0 ? nomeDoParcelamento(n) : "Parcelamento";
        return (
          <fieldset key={p.chave} className="grid min-w-0 gap-3 rounded-lg bg-muted/40 p-3" aria-label={`${rotulo} no cartão`}>
            <div className="flex flex-wrap items-end gap-2">
              <label className="order-1 grid w-32 gap-1 text-sm">
                Parcelas
                <Selecao value={p.vezes} disabled={L} aria-label={`${rotulo}: número de parcelas`} onChange={(e) => mudar(p.chave, (x) => ({ ...x, vezes: e.target.value }))}>
                  {VEZES.map((v) => <option key={v} value={String(v)} disabled={v !== n && usadas.includes(v)}>{`${String(v).padStart(2, "0")}x`}</option>)}
                </Selecao>
              </label>
              <div className="order-3 grid min-w-0 basis-full gap-2 sm:order-2 sm:flex-1 sm:basis-0 sm:grid-cols-2">
                {opcoesDaProposta.map((o) => {
                  const nome = `${rotulo}: valor da parcela${opcoesDaProposta.length > 1 ? ` — ${o.nome}` : ""}`;
                  return (
                    <label key={o.id} className="grid gap-1 text-sm">
                      Valor da parcela{opcoesDaProposta.length > 1 ? ` — ${o.nome}` : ""}
                      <div className="relative">
                        <CampoMascarado
                          mascara={mascararMoeda}
                          defaultValue={p.parcelas[o.id] ?? ""}
                          inputMode="numeric"
                          autoComplete="off"
                          maxLength={16}
                          disabled={L}
                          className="pl-10"
                          aria-label={nome}
                          onChange={(e) => { const v = e.currentTarget.value; mudar(p.chave, (x) => ({ ...x, parcelas: { ...x.parcelas, [o.id]: v } })); }}
                        />
                        <span className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm">R$</span>
                      </div>
                    </label>
                  );
                })}
              </div>
              {!L ? (
                <div className="order-2 ml-auto flex gap-1 sm:order-3 sm:ml-0">
                  <Button type="button" variant="ghost" size="sm" aria-label={`Duplicar o parcelamento ${rotulo}`} disabled={cheio || proximoVezesLivre(usadas) === ""} onClick={() => aoMudar((lista) => ordenarParcelamentos([...lista, { chave: novaChave(), vezes: proximoVezesLivre(lista.map(numeroDeVezes)), parcelas: { ...p.parcelas } }]))}><Copy aria-hidden /></Button>
                  <Button type="button" variant="ghost" size="sm" aria-label={`Remover o parcelamento ${rotulo}`} onClick={() => aoMudar((lista) => lista.filter((x) => x.chave !== p.chave))}><Trash2 aria-hidden /></Button>
                </div>
              ) : null}
            </div>

            <div className="grid gap-2" aria-label={`${rotulo}: totais`}>
              {opcoesDaProposta.map((o) => {
                const ref = referencias[o.id] ?? 0;
                const prefixo = opcoesDaProposta.length > 1 ? `${o.nome}: ` : "";
                if (ref <= 0) return <p key={o.id} className="text-muted-foreground text-xs">{prefixo}adicione itens com valor para ver o total.</p>;
                const texto = p.parcelas[o.id] ?? "";
                const parcela = texto === "" ? null : valorParaCentavos(texto);
                if (n < 1) return <p key={o.id} role="alert" className="text-destructive text-xs">{prefixo}Escolha o número de parcelas.</p>;
                if (parcela === null || parcela <= 0) return <p key={o.id} role="alert" className="text-destructive text-xs">{prefixo}Digite o valor da parcela.</p>;
                const t = totalDoParcelamento(n, parcela);
                if (!t.ok) return <p key={o.id} role="alert" className="text-destructive text-xs">{prefixo}{t.erro}</p>;
                const r = calcularAlternativa({ referenciaCentavos: ref, modo: "TOTAL_DIGITADO", totalDigitadoCentavos: t.baseCentavos, comNotaFiscal, acrescimoNotaPb });
                if (!r.ok) {
                  const passou = r.erro.includes("50%");
                  return <p key={o.id} role="alert" className="text-destructive text-xs">{prefixo}{passou ? `Esse parcelamento difere mais de 50% do valor da opção (${formatarMoeda(ref)}). Confira o valor da parcela.` : r.erro}</p>;
                }
                const iguais = comNotaFiscal ? parcelasDoCartao(r.totalCentavos, n) : null;
                return (
                  <div key={o.id} className="grid gap-0.5 text-sm" role="group" aria-label={`${rotulo}: total${opcoesDaProposta.length > 1 ? ` da opção ${o.nome}` : ""}`}>
                    {opcoesDaProposta.length > 1 ? <p className="font-medium">{o.nome}</p> : null}
                    <p className="font-semibold">{`${String(n).padStart(2, "0")}x de ${formatarMoeda(parcela)} · Total ${formatarMoeda(t.baseCentavos)}`}</p>
                    {iguais ? (
                      <p className="text-muted-foreground text-xs">
                        Com nota fiscal (+{formatarMoeda(r.acrescimoNotaCentavos)}): total {formatarMoeda(r.totalCentavos)}, em {n}x de {formatarMoeda(iguais[0])}
                        {iguais[n - 1] !== iguais[0] ? `, a última de ${formatarMoeda(iguais[n - 1])}` : ""}.
                      </p>
                    ) : null}
                    <p className="text-muted-foreground text-xs">
                      Acréscimo sobre o valor à vista ({formatarMoeda(ref)}): {r.ajusteCentavos < 0 ? "-" : "+"}{formatarMoeda(Math.abs(r.ajusteCentavos))} ({r.ajusteCentavos < 0 ? "-" : "+"}{pontosBaseParaPercentual(Math.abs(r.ajusteEfetivoPb))}%).
                    </p>
                  </div>
                );
              })}
            </div>
          </fieldset>
        );
      })}

      {!L ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="outline" disabled={cheio || proximoVezesLivre(usadas) === ""} onClick={() => aoMudar((lista) => ordenarParcelamentos([...lista, { chave: novaChave(), vezes: proximoVezesLivre(lista.map(numeroDeVezes)), parcelas: {} }]))}>
            <Plus aria-hidden /> Adicionar parcelamento
          </Button>
          {cheio ? <span className="text-muted-foreground text-xs">No máximo {MAXIMO_FORMAS_PAGAMENTO} formas por proposta (cada parcelamento conta uma).</span> : null}
        </div>
      ) : null}
    </div>
  );
}
