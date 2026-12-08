import { z } from "zod";

import { primeiroNomeNormalizado } from "@/lib/dominio/nome-cliente";
import { telefoneBrasileiroParaAgente } from "@/lib/dominio/telefone-agente";
import { campoTextoOpcional } from "@/lib/validadores/campos";

/** Limites dos textos da proposta rápida (texto puro: a tela escapa, nada vira HTML). */
export const LIMITES_RAPIDA = { nome: 120, endereco: 200, cidade: 80, produto: 120 } as const;

/**
 * Entrada da proposta rápida. SÓ o nome é obrigatório (decisão do dono). `strict`: campo desconhecido é recusado.
 * `envioId` identifica o ENVIO da tela (gerado ao abrir): repetir o mesmo envio devolve a mesma proposta.
 */
export const propostaRapidaSchema = z
  .object({
    envioId: z.string().trim().regex(/^[A-Za-z0-9_-]{8,64}$/, "Envio inválido. Recarregue a página."),
    nome: z
      .string()
      .trim()
      .max(LIMITES_RAPIDA.nome, `Use no máximo ${LIMITES_RAPIDA.nome} caracteres no nome.`),
    /** Cliente escolhido entre as sugestões (revalidado no servidor). */
    clienteId: z
      .string()
      .trim()
      .max(64)
      .transform((v) => (v === "" ? undefined : v))
      .optional(),
    /** Telefone brasileiro (DDD + número); vazio = sem telefone. Guardado como o servidor normaliza (+55…). */
    telefone: z
      .string()
      .trim()
      .max(30)
      .transform((v, ctx): string | undefined => {
        if (v === "") return undefined;
        if (!telefoneBrasileiroParaAgente(v)) {
          ctx.addIssue({ code: "custom", message: "Telefone: informe DDD e número (ex.: (22) 99999-9999)." });
          return z.NEVER;
        }
        return v;
      })
      .optional(),
    endereco: campoTextoOpcional(LIMITES_RAPIDA.endereco),
    cidade: campoTextoOpcional(LIMITES_RAPIDA.cidade),
    produto: campoTextoOpcional(LIMITES_RAPIDA.produto),
  })
  .strict()
  // Com cliente escolhido o nome digitado não é usado (vale o cadastro): só sem cliente escolhido ele precisa ter uma letra.
  .superRefine((d, ctx) => {
    if (!d.clienteId && primeiroNomeNormalizado(d.nome) === "") ctx.addIssue({ code: "custom", path: ["nome"], message: "Informe o nome do cliente." });
  });

export type EntradaPropostaRapida = z.infer<typeof propostaRapidaSchema>;
