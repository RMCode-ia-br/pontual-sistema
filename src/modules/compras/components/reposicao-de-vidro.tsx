"use client";

import { Loader2, RotateCcw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { AreaTexto, Campo, Selecao } from "@/components/formulario";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { MOTIVOS_DE_REPOSICAO, ROTULO_MOTIVO_DE_REPOSICAO } from "@/lib/dominio/vidro-compra";
import { CampoFornecedor } from "@/modules/fornecedores/components/campo-fornecedor";

import { abrirReposicaoDeVidroAcao } from "../actions";

type Props = {
  itemCompraId: string;
  /** Número do item dentro da compra (para o texto). */
  ordem: number;
  /** Peças da linha original: a reposição é de 1 até elas. */
  pecas: number;
  fornecedor: { id: string; nome: string };
  /** Motivo já escolhido em outro lugar (ex.: a divergência do recebimento). */
  motivoInicial?: (typeof MOTIVOS_DE_REPOSICAO)[number];
};

/**
 * "Repor peça": abre uma COMPRA NOVA em rascunho, da mesma obra, com a peça, o motivo e a ligação com a original. O preço é
 * digitado na compra nova (é outro preço) e o custo entra na obra pelo recebimento dela. A original não muda.
 */
export function BotaoReporPeca({ itemCompraId, ordem, pecas, fornecedor, motivoInicial }: Props) {
  const router = useRouter();
  const [aberto, setAberto] = useState(false);
  const [motivo, setMotivo] = useState<string>(motivoInicial ?? "PECA_QUEBRADA");
  const [observacao, setObservacao] = useState("");
  const [quantas, setQuantas] = useState("1");
  const [largura, setLargura] = useState("");
  const [altura, setAltura] = useState("");
  const [novoFornecedor, setNovoFornecedor] = useState<{ id: string; nome: string }>(fornecedor);
  const [erros, setErros] = useState<Record<string, string>>({});
  const [geral, setGeral] = useState<string | null>(null);
  const [pendente, iniciar] = useTransition();

  function abrirReposicao() {
    setErros({});
    setGeral(null);
    iniciar(async () => {
      const r = await abrirReposicaoDeVidroAcao({ itemCompraId, fornecedorId: novoFornecedor.id, motivo, observacao, pecas: quantas, larguraMm: motivo === "MEDIDA_CORRIGIDA" ? largura : "", alturaMm: motivo === "MEDIDA_CORRIGIDA" ? altura : "" });
      if (r.ok && r.dados) {
        toast.success(r.mensagem ?? "Reposição aberta.");
        setAberto(false);
        // A compra nova nasce em rascunho, sem preço: leva direto para completar.
        router.push(`/compras/${r.dados.id}/editar`);
      } else if (!r.ok) {
        setErros(r.campos ?? {});
        setGeral(r.erro);
      }
    });
  }

  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => setAberto(true)} aria-label={`Repor peça do item ${ordem}`}>
        <RotateCcw aria-hidden /> Repor peça
      </Button>
      {aberto ? (
        <Dialog open onOpenChange={(a) => !a && !pendente && setAberto(false)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Repor peça do item {ordem}</DialogTitle>
              <DialogDescription>Abre uma compra nova em rascunho, da mesma obra, ligada a esta peça. O pedido original não muda; o preço da reposição você digita na compra nova, e o custo entra na obra quando ela for recebida.</DialogDescription>
            </DialogHeader>
            <div className="grid gap-3">
              <Campo id="rp-motivo" rotulo="Motivo" erro={erros.motivo} obrigatorio>
                <Selecao id="rp-motivo" value={motivo} onChange={(e) => setMotivo(e.target.value)}>
                  {MOTIVOS_DE_REPOSICAO.map((m) => (
                    <option key={m} value={m}>
                      {ROTULO_MOTIVO_DE_REPOSICAO[m]}
                    </option>
                  ))}
                </Selecao>
              </Campo>
              {motivo === "MEDIDA_CORRIGIDA" ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Campo id="rp-largura" rotulo="Largura corrigida (mm)" erro={erros.larguraMm} obrigatorio>
                    <Input id="rp-largura" inputMode="numeric" value={largura} onChange={(e) => setLargura(e.target.value)} maxLength={6} autoComplete="off" />
                  </Campo>
                  <Campo id="rp-altura" rotulo="Altura corrigida (mm)" erro={erros.alturaMm} obrigatorio>
                    <Input id="rp-altura" inputMode="numeric" value={altura} onChange={(e) => setAltura(e.target.value)} maxLength={6} autoComplete="off" />
                  </Campo>
                </div>
              ) : null}
              <Campo id="rp-pecas" rotulo={`Peças a repor (de 1 a ${pecas})`} erro={erros.pecas} obrigatorio>
                <Input id="rp-pecas" inputMode="numeric" value={quantas} onChange={(e) => setQuantas(e.target.value)} maxLength={6} autoComplete="off" />
              </Campo>
              <Campo id="rp-obs" rotulo={motivo === "OUTRO" ? "Descreva o motivo" : "Observação (opcional)"} erro={erros.observacao} obrigatorio={motivo === "OUTRO"}>
                <AreaTexto id="rp-obs" rows={2} maxLength={300} value={observacao} onChange={(e) => setObservacao(e.target.value)} />
              </Campo>
              <Campo id="rp-fornecedor" rotulo="Fornecedor da reposição" erro={erros.fornecedorId} obrigatorio dica="Começa no fornecedor do pedido original; pode ser outro.">
                <CampoFornecedor id="rp-fornecedor" name="rp-fornecedorId" inicial={fornecedor} aoMudar={(f) => f && setNovoFornecedor({ id: f.id, nome: f.nome })} />
              </Campo>
            </div>
            {geral && Object.keys(erros).length === 0 ? (
              <p role="alert" className="text-destructive text-sm">
                {geral}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setAberto(false)} disabled={pendente}>
                Voltar
              </Button>
              <Button type="button" onClick={abrirReposicao} disabled={pendente}>
                {pendente ? <Loader2 className="animate-spin" aria-hidden /> : null} Abrir reposição
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
