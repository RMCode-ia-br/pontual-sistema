import { CircleAlert } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { textoDoQueFalta } from "@/lib/dominio/proposta-rapida";

/**
 * Selo discreto "Cadastro incompleto" (decisão da proposta rápida). É DERIVADO dos dados (some sozinho quando completam) e nunca
 * bloqueia nada. `itens` é o que falta (vazio = não mostra). O detalhe fica no tooltip e no texto para leitor de tela.
 */
export function SeloCadastroIncompleto({ itens }: { itens: string[] }) {
  if (itens.length === 0) return null;
  const detalhe = textoDoQueFalta(itens);
  return (
    <Badge variant="outline" title={detalhe} className="gap-1 border-amber-500/60 text-amber-700 dark:text-amber-400">
      <CircleAlert aria-hidden className="size-3" />
      Cadastro incompleto
      <span className="sr-only">: {detalhe}</span>
    </Badge>
  );
}
