import { z } from "zod";

/**
 * Entrada de `POST /api/v1/leads` e `GET /api/v1/clientes` (contrato em `docs/api/openapi.yaml`). ESTRITO: campo desconhecido é
 * recusado (422). Os campos que só ANOTAM são tolerantes (sábado e domingo em `preferenciaVisita.dias` são aceitos e anotados;
 * `pedidoEspecial` sem motivo vira "não informado"): detalhe nunca faz perder o lead.
 */
const texto = (max: number) => z.string().trim().max(max).optional();

const DIAS = ["segunda", "terca", "quarta", "quinta", "sexta", "sabado", "domingo"] as const;

export const novoLeadSchema = z.strictObject({
  nome: z.string().trim().min(1).max(120),
  telefone: z.string().regex(/^[0-9]{10,15}$/, "só dígitos, de 10 a 15"),
  produto: z.string().trim().min(1).max(160),
  cidade: z.string().trim().min(1).max(80),
  endereco: texto(300),
  medidas: texto(1000),
  material: texto(500),
  atendimento: z.enum(["VISITA", "ORCAMENTO_SEM_VISITA"]).optional(),
  preferenciaVisita: z
    .strictObject({
      dias: z.array(z.enum(DIAS)).max(7),
      turno: z.enum(["MANHA", "TARDE", "INDIFERENTE"]),
    })
    .optional(),
  faseObra: z.enum(["PLANTA", "CONSTRUCAO", "PRONTA", "NAO_INFORMADA"]).optional(),
  prazoDesejadoCliente: texto(120),
  arquitetoEnvolvido: z.boolean().optional(),
  condominio: z
    .strictObject({
      aprovouFachada: z.enum(["SIM", "NAO", "NAO_SABE"]),
      horariosPermitidos: texto(300),
    })
    .optional(),
  sinais: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  observacoes: texto(2000),
  pedidoEspecial: z.boolean().optional(),
  motivoPedidoEspecial: texto(500),
  origem: z.literal("AGENTE_WHATSAPP"),
});
export type NovoLead = z.infer<typeof novoLeadSchema>;

export const consultaClientesSchema = z.strictObject({
  telefone: z.string().regex(/^[0-9]{10,15}$/, "só dígitos, de 10 a 15"),
});
