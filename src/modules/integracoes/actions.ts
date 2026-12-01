"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";

import { executar, falha, falhaDeValidacao, sucesso, type ResultadoAcao } from "@/lib/acoes";
import { atorDeUsuario } from "@/lib/ator";
import { extrairIp } from "@/lib/auth/autenticar";
import { exigirSessao } from "@/lib/auth/sessao";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissoes";

import { agendaDoAgenteSchema, idChaveApiSchema, novaChaveApiSchema, responsaveisDoAgenteSchema, telefoneDoResponsavelSchema } from "./schemas";
import { definirResponsaveisDoAgente, definirTelefoneDoResponsavel, emitirChaveApi, revogarChaveApi, salvarAgendaDoAgente } from "./servico";

/**
 * Cria uma chave de API. Só o Dono/Gestão (`can` + `RECURSOS_SO_DO_DONO`). A chave em claro volta aqui uma vez, para ser
 * copiada e colocada no servidor do agente: nunca passa por chat nem por arquivo do repositório.
 */
export async function criarChaveApi(entrada: unknown): Promise<ResultadoAcao<{ chave: string; prefixo: string }>> {
  const sessao = await exigirSessao();
  // Só o Dono/Gestão (RECURSOS_SO_DO_DONO); a mensagem é a padrão que a matriz de permissões reconhece.
  if (!can(sessao, "emitir", "chave_api")) return falha("Sem permissão.");
  const lido = novaChaveApiSchema.safeParse(entrada ?? {});
  if (!lido.success) return falhaDeValidacao(lido.error);

  return executar("integracoes.chave.emitir", async () => {
    const ip = extrairIp(await headers());
    const criada = await prisma.$transaction((tx) => emitirChaveApi(tx, atorDeUsuario(sessao), lido.data, ip));
    revalidatePath("/configuracoes/integracoes");
    return sucesso({ chave: criada.chave, prefixo: criada.prefixo }, "Chave criada. Copie agora: ela não será mostrada de novo.");
  });
}

/** Desliga uma chave na hora: a próxima requisição dela recebe 401. */
export async function revogarChaveApiAcao(idBruto: string): Promise<ResultadoAcao> {
  const sessao = await exigirSessao();
  if (!can(sessao, "revogar", "chave_api")) return falha("Sem permissão.");
  const id = idChaveApiSchema.safeParse(idBruto);
  if (!id.success) return falha("Chave inválida.");

  return executar("integracoes.chave.revogar", async () => {
    const ip = extrairIp(await headers());
    await prisma.$transaction((tx) => revogarChaveApi(tx, atorDeUsuario(sessao), id.data, ip));
    revalidatePath("/configuracoes/integracoes");
    return sucesso(undefined, "Chave desligada.");
  });
}

/**
 * Escolhe quem recebe as tarefas e as notificações dos pedidos do agente (o primeiro é o responsável do projeto). Só o Dono/Gestão.
 * Enquanto a lista estiver vazia a configuração é incompleta e a tela não deixa criar chave.
 */
export async function definirResponsaveisDoAgenteAcao(entrada: unknown): Promise<ResultadoAcao> {
  const sessao = await exigirSessao();
  if (!can(sessao, "editar", "chave_api")) return falha("Sem permissão.");
  const lido = responsaveisDoAgenteSchema.safeParse(entrada ?? {});
  if (!lido.success) return falhaDeValidacao(lido.error);

  return executar("integracoes.responsaveis.definir", async () => {
    const ip = extrairIp(await headers());
    await prisma.$transaction((tx) => definirResponsaveisDoAgente(tx, atorDeUsuario(sessao), lido.data.usuarioIds, ip));
    revalidatePath("/configuracoes/integracoes");
    return sucesso(undefined, "Responsáveis salvos.");
  });
}

/**
 * Celular de quem confirma as visitas pelo WhatsApp (o do Marcelo, DIFERENTE do número do agente). Só o Dono/Gestão. O número real é digitado
 * aqui e nunca vai para código, teste, documento nem commit.
 */
export async function definirTelefoneDoResponsavelAcao(entrada: unknown): Promise<ResultadoAcao> {
  const sessao = await exigirSessao();
  if (!can(sessao, "editar", "chave_api")) return falha("Sem permissão.");
  const lido = telefoneDoResponsavelSchema.safeParse(entrada ?? {});
  if (!lido.success) return falhaDeValidacao(lido.error);

  return executar("integracoes.responsaveis.telefone", async () => {
    const ip = extrairIp(await headers());
    await prisma.$transaction((tx) => definirTelefoneDoResponsavel(tx, atorDeUsuario(sessao), lido.data.usuarioId, lido.data.telefone, ip));
    revalidatePath("/configuracoes/integracoes");
    return sucesso(undefined, lido.data.telefone.trim() === "" ? "Celular apagado." : "Celular salvo.");
  });
}

/** Almoço, passo, antecedência, folga e limite de fotos por pedido do agente. Só o Dono/Gestão. */
export async function salvarAgendaDoAgenteAcao(entrada: unknown): Promise<ResultadoAcao> {
  const sessao = await exigirSessao();
  if (!can(sessao, "editar", "chave_api")) return falha("Sem permissão.");
  const lido = agendaDoAgenteSchema.safeParse(entrada ?? {});
  if (!lido.success) return falhaDeValidacao(lido.error);

  return executar("integracoes.agenda.salvar", async () => {
    const ip = extrairIp(await headers());
    await prisma.$transaction((tx) => salvarAgendaDoAgente(tx, atorDeUsuario(sessao), lido.data, ip));
    revalidatePath("/configuracoes/integracoes");
    return sucesso(undefined, "Agenda do agente salva.");
  });
}
