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
