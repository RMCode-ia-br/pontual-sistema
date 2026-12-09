"use client";

import { Ban, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { AreaTexto, Campo, Selecao } from "@/components/formulario";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { MOTIVOS_DE_CANCELAMENTO_DE_PECA, ROTULO_MOTIVO_DE_CANCELAMENTO_DE_PECA } from "@/lib/dominio/vidro-compra";

import { cancelarPecasPendentesAcao } from "../actions";

type Props = {
  itemCompraId: string;
  /** Número do item dentro da compra (para o texto). */
  ordem: number;
  /** Peças da linha e quantas já chegaram: o que a tela viu (o servidor recusa se mudou). */
  pecasDoPedido: number;
  jaRecebidas: number;
  /** A compra tem só esta linha e nada chegou: cancelar todas as peças CANCELA a compra (a tela avisa). */
  unicaLinhaSemRecebimento: boolean;
};

/**
 * "Cancelar peças pendentes": as peças que o fornecedor não vai mais entregar saem do pedido, SEM custo, com motivo. É o mesmo "sai do
 * pedido sem cobrança" da conferência do recebimento. Peça que já chegou não se cancela por aqui.
 */
export function BotaoCancelarPecasPendentes({ itemCompraId, ordem, pecasDoPedido, jaRecebidas, unicaLinhaSemRecebimento }: Props) {
  const router = useRouter();
  const pendentes = pecasDoPedido - jaRecebidas;
  const [aberto, setAberto] = useState(false);
  const [motivo, setMotivo] = useState<string>("NAO_VEM_MAIS");
  const [observacao, setObservacao] = useState("");
  const [quantas, setQuantas] = useState(String(pendentes));
  const [erros, setErros] = useState<Record<string, string>>({});
  const [geral, setGeral] = useState<string | null>(null);
  const [pendente, iniciar] = useTransition();

  const cancelaTudo = quantas.trim() === "" || Number(quantas) === pendentes;
  const vaiCancelarACompra = unicaLinhaSemRecebimento && cancelaTudo;

  /** A cada abertura os campos recomeçam do que está pendente AGORA (o botão fica montado enquanto a página recebe peças, então o estado inicial pode estar velho). */
  function abrir() {
    setMotivo("NAO_VEM_MAIS");
    setObservacao("");
    setQuantas(String(pendentes));
    setErros({});
    setGeral(null);
    setAberto(true);
  }

  function cancelar() {
    setErros({});
    setGeral(null);
    iniciar(async () => {
      const r = await cancelarPecasPendentesAcao({ itemCompraId, motivo, observacao, pecas: quantas, esperadoPecas: String(pecasDoPedido), esperadoRecebidas: String(jaRecebidas) });
      if (r.ok) {
        toast.success(r.mensagem ?? "Peças canceladas.");
        setAberto(false);
        router.refresh();
      } else {
        setErros(r.campos ?? {});
        setGeral(r.erro);
      }
    });
  }

  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={abrir} aria-label={`Cancelar peças pendentes do item ${ordem}`}>
        <Ban aria-hidden /> Cancelar peças pendentes
      </Button>
      {aberto ? (
        <Dialog open onOpenChange={(a) => !a && !pendente && setAberto(false)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Cancelar peças pendentes do item {ordem}</DialogTitle>
              <DialogDescription>
                {pendentes} {pendentes === 1 ? "peça ainda não chegou" : "peças ainda não chegaram"}. As que você cancelar saem do pedido, sem custo (os m² e a película saem junto, na proporção). O que já chegou não muda.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-3">
              <Campo id="cp-motivo" rotulo="Motivo" erro={erros.motivo} obrigatorio>
                <Selecao id="cp-motivo" value={motivo} onChange={(e) => setMotivo(e.target.value)}>
                  {MOTIVOS_DE_CANCELAMENTO_DE_PECA.map((m) => (
                    <option key={m} value={m}>
                      {ROTULO_MOTIVO_DE_CANCELAMENTO_DE_PECA[m]}
                    </option>
                  ))}
                </Selecao>
              </Campo>
              <Campo id="cp-obs" rotulo={motivo === "OUTRO" ? "Descreva o motivo" : "Observação (opcional)"} erro={erros.observacao} obrigatorio={motivo === "OUTRO"}>
                <AreaTexto id="cp-obs" rows={2} maxLength={300} value={observacao} onChange={(e) => setObservacao(e.target.value)} />
              </Campo>
              <Campo id="cp-pecas" rotulo={`Peças a cancelar (de 1 a ${pendentes})`} erro={erros.pecas} obrigatorio>
                <Input id="cp-pecas" inputMode="numeric" value={quantas} onChange={(e) => setQuantas(e.target.value)} maxLength={6} autoComplete="off" />
              </Campo>
              {vaiCancelarACompra ? (
                <p role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
                  Nada chegou desta compra e ela só tem esta linha: cancelar todas as peças <strong>cancela a compra</strong> (só quem pode cancelar compras faz isso).
                </p>
              ) : null}
            </div>
            {erros.esperado ? (
              <p role="alert" className="text-destructive text-sm">
                {erros.esperado}
              </p>
            ) : null}
            {geral ? (
              <p role="alert" className="text-destructive text-sm">
                {geral}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setAberto(false)} disabled={pendente}>
                Voltar
              </Button>
              <Button type="button" variant="destructive" onClick={cancelar} disabled={pendente}>
                {pendente ? <Loader2 className="animate-spin" aria-hidden /> : null} Cancelar peças
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
