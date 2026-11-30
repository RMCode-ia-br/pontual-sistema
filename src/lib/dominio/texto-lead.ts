/**
 * Texto do pedido do agente, como aparece na observação do projeto e na linha do tempo (Fase 8-A2). Função pura.
 * É TEXTO PURO (nunca HTML): o que o cliente escreveu é guardado como dado e exibido sem interpretar.
 */
export type PedidoParaTexto = {
  produto: string;
  cidade: string;
  endereco?: string;
  medidas?: string;
  material?: string;
  atendimento: "VISITA" | "ORCAMENTO_SEM_VISITA";
  preferenciaVisita?: { dias: readonly string[]; turno: "MANHA" | "TARDE" | "INDIFERENTE" };
  faseObra?: "PLANTA" | "CONSTRUCAO" | "PRONTA" | "NAO_INFORMADA";
  prazoDesejadoCliente?: string;
  arquitetoEnvolvido?: boolean;
  condominio?: { aprovouFachada: "SIM" | "NAO" | "NAO_SABE"; horariosPermitidos?: string };
  sinais?: readonly string[];
  observacoes?: string;
  pedidoEspecial?: boolean;
  motivoPedidoEspecial?: string;
};

const DIAS: Record<string, string> = {
  segunda: "segunda-feira",
  terca: "terça-feira",
  quarta: "quarta-feira",
  quinta: "quinta-feira",
  sexta: "sexta-feira",
  sabado: "sábado",
  domingo: "domingo",
};
const TURNOS = { MANHA: "de manhã", TARDE: "à tarde", INDIFERENTE: "em qualquer horário" } as const;
const FASES = { PLANTA: "na planta", CONSTRUCAO: "em construção", PRONTA: "pronta", NAO_INFORMADA: "" } as const;
const FACHADA = { SIM: "fachada aprovada pelo condomínio", NAO: "fachada NÃO aprovada pelo condomínio", NAO_SABE: "não sabe se a fachada foi aprovada" } as const;

export const MOTIVO_NAO_INFORMADO = "não informado";

export function montarTextoDoPedido(p: PedidoParaTexto): string {
  const linhas: string[] = ["Pedido registrado pelo agente de atendimento (WhatsApp)."];
  linhas.push(`Produto: ${p.produto}`);
  linhas.push(`Cidade: ${p.cidade}`);
  if (p.endereco) linhas.push(`Endereço informado: ${p.endereco}`);
  if (p.medidas) linhas.push(`Medidas: ${p.medidas}`);
  if (p.material) linhas.push(`Material: ${p.material}`);
  linhas.push(`Atendimento: ${p.atendimento === "ORCAMENTO_SEM_VISITA" ? "orçamento sem visita (conferir as medidas se fechar)" : "visita técnica"}`);
  if (p.preferenciaVisita) {
    const dias = p.preferenciaVisita.dias.map((d) => DIAS[d] ?? d);
    const quando = dias.length > 0 ? dias.join(", ") : "qualquer dia útil";
    linhas.push(`Preferência de visita: ${quando}, ${TURNOS[p.preferenciaVisita.turno]}.`);
    if (p.preferenciaVisita.dias.some((d) => d === "sabado" || d === "domingo")) {
      linhas.push("Obs.: sábado e domingo foram anotados, mas a Pontual não faz visita no fim de semana; combinar outro dia.");
    }
  }
  if (p.faseObra && FASES[p.faseObra]) linhas.push(`Fase da obra: ${FASES[p.faseObra]}`);
  if (p.prazoDesejadoCliente) linhas.push(`Prazo desejado pelo cliente (apenas anotado): ${p.prazoDesejadoCliente}`);
  if (p.arquitetoEnvolvido !== undefined) linhas.push(`Arquiteto envolvido: ${p.arquitetoEnvolvido ? "sim" : "não"}`);
  if (p.condominio) {
    linhas.push(`Condomínio: ${FACHADA[p.condominio.aprovouFachada]}${p.condominio.horariosPermitidos ? `; horários permitidos: ${p.condominio.horariosPermitidos}` : ""}`);
  }
  if (p.sinais && p.sinais.length > 0) linhas.push(`Sinais: ${p.sinais.join(", ")}`);
  if (p.observacoes) linhas.push(`Observações: ${p.observacoes}`);
  if (p.pedidoEspecial) linhas.push(`PEDIDO ESPECIAL (nada foi agendado). Motivo: ${p.motivoPedidoEspecial?.trim() || MOTIVO_NAO_INFORMADO}`);
  return linhas.join("\n");
}
