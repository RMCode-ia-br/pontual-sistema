import { z } from "zod";

import { inputParaData } from "@/lib/formatadores";

/**
 * Entradas das operações de agenda e visitas da API do agente (Fase 8-A4; contrato em `docs/api/openapi.yaml`). ESTRITAS: campo
 * desconhecido é recusado (422). Telefone só com dígitos (com 55): o contrato não aceita máscara.
 */

/** "2026-12-02" (calendário válido). */
const dataDoCalendario = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a data no formato AAAA-MM-DD.")
  .refine((d) => inputParaData(d) !== null, "Data inválida.");

/** Data e hora ISO 8601 COM deslocamento ("2026-12-02T09:00:00-03:00" ou "...Z"). */
const instanteComFuso = z
  .string()
  .trim()
  .max(40)
  .refine((v) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/.test(v) && !Number.isNaN(Date.parse(v)), "Use data e hora ISO 8601 com fuso, por exemplo 2026-12-02T09:00:00-03:00.");

export const STATUS_DA_VISITA = ["PENDENTE_CONFIRMACAO", "CONFIRMADA", "RECUSADA", "EXPIRADA", "CANCELADA", "REALIZADA"] as const;
export const MOTIVOS_DE_RECUSA = ["HORARIO_INDISPONIVEL", "NAO_ATENDEMOS"] as const;
export type MotivoDeRecusa = (typeof MOTIVOS_DE_RECUSA)[number];

export const consultaDisponibilidadeSchema = z.strictObject({
  de: dataDoCalendario,
  ate: dataDoCalendario,
  cidade: z.string().trim().max(80).optional(),
});
export type ConsultaDisponibilidade = z.infer<typeof consultaDisponibilidadeSchema>;

export const consultaVisitasSchema = z
  .strictObject({
    data: dataDoCalendario.optional(),
    origem: z.enum(["AGENTE_WHATSAPP"]).optional(),
    status: z.enum(STATUS_DA_VISITA).optional(),
    atualizadasDesde: instanteComFuso.optional(),
  })
  .refine((c) => c.data !== undefined || c.status !== undefined || c.atualizadasDesde !== undefined, { message: "Informe ao menos um entre data, status e atualizadasDesde.", path: ["data"] });
export type ConsultaVisitas = z.infer<typeof consultaVisitasSchema>;

export const novaVisitaSchema = z.strictObject({
  projetoId: z.string().trim().min(1).max(64),
  inicio: instanteComFuso,
  fim: instanteComFuso,
  endereco: z.string().trim().max(300).optional(),
  observacoes: z.string().trim().max(1000).optional(),
  origem: z.literal("AGENTE_WHATSAPP").optional(),
});
export type NovaVisita = z.infer<typeof novaVisitaSchema>;

/** `REMARCAR` exige os dois horários novos; as outras ações ignoram-nos (o contrato os declara opcionais para todas). */
export const alteracaoVisitaSchema = z
  .strictObject({
    acao: z.enum(["REMARCAR", "CANCELAR", "CONFIRMAR_PRESENCA"]),
    novoInicio: instanteComFuso.optional(),
    novoFim: instanteComFuso.optional(),
  })
  .refine((a) => a.acao !== "REMARCAR" || (a.novoInicio !== undefined && a.novoFim !== undefined), { message: "REMARCAR exige novoInicio e novoFim.", path: ["novoInicio"] });
export type AlteracaoVisita = z.infer<typeof alteracaoVisitaSchema>;

const codigoDigitado = z.string().trim().min(1).max(16);
const telefoneDeQuemRespondeu = z.string().regex(/^[0-9]{10,15}$/, "Só dígitos, com 55 (10 a 15).");

export const respostaDoResponsavelSchema = z.strictObject({ codigo: codigoDigitado, remetenteTelefone: telefoneDeQuemRespondeu });
export type RespostaDoResponsavel = z.infer<typeof respostaDoResponsavelSchema>;

export const recusaDoResponsavelSchema = z.strictObject({ codigo: codigoDigitado, remetenteTelefone: telefoneDeQuemRespondeu, motivo: z.enum(MOTIVOS_DE_RECUSA).optional() });
export type RecusaDoResponsavel = z.infer<typeof recusaDoResponsavelSchema>;

export const corpoVazioSchema = z.strictObject({});
