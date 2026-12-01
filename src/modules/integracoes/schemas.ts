import { z } from "zod";

import { campoIdObrigatorio, campoTexto } from "@/lib/validadores/campos";

/** Criar chave: estrito (campo desconhecido é recusado). O escopo é fixo no servidor: hoje só "agente-atendimento". */
export const novaChaveApiSchema = z.strictObject({
  nome: campoTexto("Nome", 60),
  /** Vazio = sem expiração. */
  validadeDias: z.number().int("Informe dias inteiros.").min(1, "Mínimo de 1 dia.").max(3650, "Máximo de 3650 dias.").optional(),
  /** Requisições por minuto (vazio = 60). */
  limitePorMinuto: z.number().int("Informe um número inteiro.").min(10, "Mínimo de 10 por minuto.").max(600, "Máximo de 600 por minuto.").optional(),
});
export type NovaChaveApi = z.infer<typeof novaChaveApiSchema>;

export const idChaveApiSchema = campoIdObrigatorio("Chave inválida.");

/** Quem recebe as tarefas e as notificações dos pedidos do agente: ao menos um (a lista vazia é configuração incompleta). */
export const responsaveisDoAgenteSchema = z.strictObject({
  usuarioIds: z.array(campoIdObrigatorio("Usuário inválido.")).min(1, "Escolha ao menos um responsável.").max(10, "No máximo 10 responsáveis."),
});

/** Celular de quem responde "OK <código>" no WhatsApp (o do Marcelo, DIFERENTE do número do agente). Vazio = apagar. Só dígitos; o servidor normaliza. */
export const telefoneDoResponsavelSchema = z.strictObject({
  usuarioId: campoIdObrigatorio("Usuário inválido."),
  telefone: z.string().trim().max(30, "Telefone longo demais."),
});

const horario = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM (exemplo: 11:30).");

/** Agenda do agente (Fase 8-A4): almoço, passo, antecedência, folga e limite de fotos por pedido. As faixas são as mesmas dos CHECK da migração. */
export const agendaDoAgenteSchema = z
  .strictObject({
    /** Os dois vazios = sem pausa de almoço. */
    almocoInicio: horario.nullable(),
    almocoFim: horario.nullable(),
    passoMin: z.number().int("Informe minutos inteiros.").min(15, "Mínimo de 15 minutos.").max(480, "Máximo de 480 minutos."),
    /** Vazio = a partir do dia útil seguinte (regra do Marcelo). Com valor: a partir de agora mais estes minutos. */
    antecedenciaMin: z.number().int("Informe minutos inteiros.").min(0, "Não pode ser negativo.").max(10080, "Máximo de 7 dias (10080 minutos).").nullable(),
    folgaMinimaMin: z.number().int("Informe minutos inteiros.").min(0, "Não pode ser negativo.").max(1440, "Máximo de 1440 minutos."),
    limiteFotosPedido: z.number().int("Informe um número inteiro.").min(1, "Mínimo de 1 foto.").max(30, "Máximo de 30 fotos."),
  })
  .refine((a) => (a.almocoInicio === null) === (a.almocoFim === null), { message: "Informe o início e o fim do almoço, ou deixe os dois vazios.", path: ["almocoFim"] })
  .refine((a) => a.almocoInicio === null || a.almocoFim === null || a.almocoInicio < a.almocoFim, { message: "O almoço precisa terminar depois de começar.", path: ["almocoFim"] });
export type AgendaDoAgente = z.infer<typeof agendaDoAgenteSchema>;
