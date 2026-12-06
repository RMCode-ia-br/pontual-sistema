"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";

import { ErroNegocio, executar, falha, falhaDeValidacao, sucesso, type ResultadoAcao } from "@/lib/acoes";
import { ErroApi } from "@/lib/api-v1/erros";
import { extrairIp } from "@/lib/auth/autenticar";
import { exigirSessao } from "@/lib/auth/sessao";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissoes";
import { campoIdObrigatorio } from "@/lib/validadores/campos";

import { confirmarVisita, recusarVisitaComResultado } from "../confirmacao-visita";

const confirmarSchema = z.strictObject({ id: campoIdObrigatorio("Visita inválida.") });
const recusarSchema = z.strictObject({ id: campoIdObrigatorio("Visita inválida."), motivo: z.enum(["HORARIO_INDISPONIVEL", "NAO_ATENDEMOS"], { message: "Escolha o motivo." }) });

/** Os erros de regra do serviço (feito para a API) viram mensagem na tela; o texto já é em português e nunca repete dado do cliente. */
async function comMensagemDaTela<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (erro) {
    if (erro instanceof ErroApi) throw new ErroNegocio(erro.message);
    throw erro;
  }
}

function revalidar(visitaId: string, projetoId: string | null) {
  revalidatePath("/agenda");
  revalidatePath(`/agenda/${visitaId}`);
  if (projetoId) {
    revalidatePath(`/projetos/${projetoId}`);
    revalidatePath("/funil");
  }
  revalidatePath("/", "layout");
}

/**
 * O Marcelo (ou quem tem a permissão) confirma pela tela a visita que o agente reservou. Mesmo serviço da API (`confirmarVisita`): a mesma
 * regra de prazo, de estado e de histórico. Só Dono/Gestão e Escritório (`can(..., "confirmar", "visita")`; Campo nunca).
 */
export async function confirmarVisitaPelaTela(entrada: unknown): Promise<ResultadoAcao<{ projetoId: string | null }>> {
  const sessao = await exigirSessao();
  if (!can(sessao, "confirmar", "visita")) return falha("Sem permissão.");
  const lido = confirmarSchema.safeParse(entrada);
  if (!lido.success) return falhaDeValidacao(lido.error);

  // Confirmar move o projeto para "Visita agendada": só quem também pode alterar o projeto (Comercial) move o funil; os demais só confirmam a visita.
  const podeAlterarProjeto = can(sessao, "editar", "projeto");
  return executar("agenda.visita.confirmar", async () => {
    const ip = extrairIp(await headers());
    const visita = await comMensagemDaTela(() =>
      prisma.$transaction((tx) => confirmarVisita(tx, lido.data.id, { via: "TELA", usuario: { id: sessao.id, nome: sessao.nome } }, { ip, podeAlterarProjeto }), { timeout: 30_000 }),
    );
    revalidar(visita.id, visita.projetoId || null);
    return sucesso({ projetoId: visita.projetoId || null }, "Visita confirmada.");
  });
}

/**
 * Recusa pela tela. "Horário indisponível" libera o horário e não mexe no pedido; "Não vamos atender" libera o horário e ENCERRA o pedido
 * quando ele está no início do funil, sem proposta e sem outra visita aberta (decisão 213); a mensagem diz o que aconteceu.
 */
export async function recusarVisitaPelaTela(entrada: unknown): Promise<ResultadoAcao<{ projetoId: string | null; pedidoEncerrado: boolean }>> {
  const sessao = await exigirSessao();
  if (!can(sessao, "recusar", "visita")) return falha("Sem permissão.");
  const lido = recusarSchema.safeParse(entrada);
  if (!lido.success) return falhaDeValidacao(lido.error);

  return executar("agenda.visita.recusar", async () => {
    const ip = extrairIp(await headers());
    // "Pedido encerrado" vem do serviço (nunca de ler o projeto depois: ele pode já estar perdido de antes). Encerrar mexe no projeto: exige a permissão do Comercial.
    const { visita, pedidoEncerrado: encerrou } = await comMensagemDaTela(() =>
      prisma.$transaction((tx) => recusarVisitaComResultado(tx, lido.data.id, { via: "TELA", usuario: { id: sessao.id, nome: sessao.nome } }, lido.data.motivo, { ip, podeAlterarProjeto: can(sessao, "editar", "projeto") }), { timeout: 30_000 }),
    );
    revalidar(visita.id, visita.projetoId || null);
    const mensagem =
      lido.data.motivo === "HORARIO_INDISPONIVEL"
        ? "Visita recusada: o horário foi liberado e o pedido continua aberto."
        : encerrou
          ? "Visita recusada e pedido encerrado (perdido: Não atendemos). Dá para reabrir pela ficha do projeto."
          : "Visita recusada. O pedido continua aberto (tem proposta, obra ou outra visita aberta, ou você não tem permissão para encerrá-lo).";
    return sucesso({ projetoId: visita.projetoId || null, pedidoEncerrado: encerrou }, mensagem);
  });
}
