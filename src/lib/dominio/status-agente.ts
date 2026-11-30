/**
 * Status do projeto como o agente de atendimento o enxerga (Fase 8-A2, decisão 189). Função pura.
 *
 * Conduta do agente por status: transfere a uma pessoa em EM_ANDAMENTO, INSTALADO, GARANTIA, PROPOSTA_ENVIADA e OBRA_CANCELADA;
 * trata como pedido novo em LEAD, VISITA_AGENDADA, CONCLUIDO e CANCELADO. Na dúvida entre dois valores, vale o que transfere.
 * Valor novo no sistema que esta função não conhece também vira "transferir" (nunca "pedido novo").
 */
import { somarDias } from "./calendario";

export type StatusDoAgente =
  | "LEAD"
  | "VISITA_AGENDADA"
  | "PROPOSTA_ENVIADA"
  | "EM_ANDAMENTO"
  | "INSTALADO"
  | "GARANTIA"
  | "CONCLUIDO"
  | "CANCELADO"
  | "OBRA_CANCELADA";

export type EntradaDoStatus = {
  /** `StatusProjeto` do sistema. */
  status: string;
  /** A etapa-marco da garantia (instalação) já foi concluída? */
  marcoConcluido: boolean;
  /** Data (aaaa-mm-dd) em que ela foi concluída, quando houver. */
  marcoConcluidoEm: string | null;
  /** Hoje, no fuso de São Paulo (aaaa-mm-dd). */
  hoje: string;
  /** Dias da garantia de regulagem (Configurações; padrão 90). */
  garantiaDias: number;
};

export function statusParaAgente(e: EntradaDoStatus): StatusDoAgente {
  switch (e.status) {
    case "NOVO_LEAD":
      return "LEAD";
    case "VISITA_AGENDADA":
      return "VISITA_AGENDADA";
    case "ELABORANDO_PROPOSTA":
    case "PROPOSTA_ENVIADA":
    case "NEGOCIACAO":
      return "PROPOSTA_ENVIADA";
    case "APROVADO":
    case "EM_EXECUCAO":
      return e.marcoConcluido ? "INSTALADO" : "EM_ANDAMENTO";
    case "CONCLUIDO": {
      // Sem data do marco não dá para dizer que a garantia acabou: na dúvida, transfere.
      if (!e.marcoConcluido || !e.marcoConcluidoEm) return "GARANTIA";
      return e.hoje <= somarDias(e.marcoConcluidoEm, e.garantiaDias) ? "GARANTIA" : "CONCLUIDO";
    }
    // Lead perdido: a negociação acabou sem obra; o agente trata como pedido novo.
    case "PERDIDO":
      return "CANCELADO";
    // Obra aprovada e depois cancelada (decisões 183 e 185): pode haver valor a devolver; vai a uma pessoa. Nunca "pedido novo".
    case "CANCELADO":
      return "OBRA_CANCELADA";
    default:
      return "EM_ANDAMENTO";
  }
}
