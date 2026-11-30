"use client";

import { Check, Copy, KeyRound, Loader2, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { Campo } from "@/components/formulario";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatarDataHora } from "@/lib/formatadores";

import { criarChaveApi, revogarChaveApiAcao } from "../actions";
import type { ChaveApiNaTela } from "../queries";

const ROTULO_DA_SITUACAO = { ATIVA: "Ativa", EXPIRADA: "Expirada", REVOGADA: "Desligada" } as const;

/**
 * Chaves de API do agente de atendimento. A chave completa aparece UMA vez, logo depois de criada; depois só dá para
 * ver o prefixo, o último uso e desligar. Só o Dono/Gestão chega aqui (o servidor confere).
 */
export function ChavesApi({ chaves, podeCriar }: { chaves: ChaveApiNaTela[]; podeCriar: boolean }) {
  const router = useRouter();
  const [aberto, setAberto] = useState(false);
  const [novaChave, setNovaChave] = useState<string | null>(null);
  const [copiada, setCopiada] = useState(false);
  const [pendente, iniciar] = useTransition();

  function criar(evento: React.FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    const dados = new FormData(evento.currentTarget);
    const nome = String(dados.get("nome") ?? "");
    const validade = String(dados.get("validadeDias") ?? "").trim();
    const limite = String(dados.get("limitePorMinuto") ?? "").trim();
    iniciar(async () => {
      const r = await criarChaveApi({
        nome,
        ...(validade ? { validadeDias: Number(validade) } : {}),
        ...(limite ? { limitePorMinuto: Number(limite) } : {}),
      });
      if (!r.ok || !r.dados) {
        toast.error(r.ok ? "Não foi possível criar a chave." : r.erro);
        return;
      }
      setNovaChave(r.dados.chave);
      setCopiada(false);
      router.refresh();
    });
  }

  function desligar(id: string) {
    iniciar(async () => {
      const r = await revogarChaveApiAcao(id);
      if (r.ok) {
        toast.success(r.mensagem ?? "Chave desligada.");
        router.refresh();
      } else toast.error(r.erro);
    });
  }

  async function copiar() {
    if (!novaChave) return;
    try {
      await navigator.clipboard.writeText(novaChave);
      setCopiada(true);
    } catch {
      toast.message("Não deu para copiar sozinho. Selecione a chave e copie à mão.");
    }
  }

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground max-w-prose text-sm">
          Cada chave dá ao agente de atendimento acesso só às operações dele (cadastrar contato, anexar fotos, agendar visita). Ela nunca vê valores, custos nem documentos de clientes.
        </p>
        <Button type="button" onClick={() => setAberto(true)} disabled={!podeCriar} title={podeCriar ? undefined : "Escolha quem recebe os pedidos do agente antes de criar uma chave."}>
          <Plus aria-hidden /> Nova chave
        </Button>
      </div>

      {chaves.length === 0 ? (
        <p className="text-muted-foreground rounded-lg border border-dashed p-6 text-center text-sm">Nenhuma chave criada ainda.</p>
      ) : (
        <ul className="grid gap-2">
          {chaves.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm">
              <span className="min-w-0">
                <span className="flex items-center gap-2 font-medium">
                  <KeyRound className="size-4 shrink-0" aria-hidden />
                  <span className="truncate">{c.nome}</span>
                  <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-xs font-normal">{ROTULO_DA_SITUACAO[c.situacao]}</span>
                </span>
                <span className="text-muted-foreground block font-mono text-xs">{c.prefixo}…</span>
                <span className="text-muted-foreground block text-xs">
                  Criada em {formatarDataHora(c.criadoEm)} · {c.limitePorMinuto} requisições por minuto ·{" "}
                  {c.ultimoUsoEm ? `último uso ${formatarDataHora(c.ultimoUsoEm)}${c.ultimoIp ? ` (IP ${c.ultimoIp})` : ""}` : "ainda não usada"}
                  {c.expiraEm ? ` · expira em ${formatarDataHora(c.expiraEm)}` : ""}
                  {c.revogadaEm ? ` · desligada em ${formatarDataHora(c.revogadaEm)}` : ""}
                </span>
              </span>
              {c.situacao === "ATIVA" ? (
                <Button type="button" variant="outline" size="sm" disabled={pendente} onClick={() => desligar(c.id)} aria-label={`Desligar a chave ${c.nome}`}>
                  <Trash2 aria-hidden /> Desligar
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <Dialog
        open={aberto}
        onOpenChange={(a) => {
          setAberto(a);
          if (!a) setNovaChave(null);
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Nova chave de API</DialogTitle>
            <DialogDescription>A chave completa aparece uma única vez. Guarde-a só no servidor do agente.</DialogDescription>
          </DialogHeader>

          {novaChave ? (
            <div className="grid gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3" role="status">
              <p className="text-sm font-medium">Chave criada. Copie agora: ela não será mostrada de novo.</p>
              <div className="flex gap-2">
                <Input readOnly value={novaChave} aria-label="Chave de API" onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
                <Button type="button" variant="outline" onClick={copiar}>
                  {copiada ? <Check aria-hidden /> : <Copy aria-hidden />} {copiada ? "Copiada" : "Copiar"}
                </Button>
              </div>
            </div>
          ) : (
            <form onSubmit={criar} className="grid gap-3">
              <Campo id="nome-da-chave" rotulo="Nome da chave">
                <Input id="nome-da-chave" name="nome" required minLength={2} maxLength={60} placeholder="Ex.: Agente de atendimento (produção)" autoComplete="off" />
              </Campo>
              <Campo id="validade-da-chave" rotulo="Validade em dias (opcional)" dica="Vazio = não expira.">
                <Input id="validade-da-chave" name="validadeDias" inputMode="numeric" pattern="[0-9]*" maxLength={4} autoComplete="off" />
              </Campo>
              <Campo id="limite-da-chave" rotulo="Requisições por minuto (opcional)" dica="Vazio = 60.">
                <Input id="limite-da-chave" name="limitePorMinuto" inputMode="numeric" pattern="[0-9]*" maxLength={3} autoComplete="off" />
              </Campo>
              <Button type="submit" disabled={pendente}>
                {pendente ? <Loader2 className="animate-spin" aria-hidden /> : null} Criar chave
              </Button>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
