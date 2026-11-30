import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { ErroApi } from "@/lib/api-v1/erros";
import { chaveApiIdDoAtor, type Ator } from "@/lib/ator";
import { registrarAuditoria } from "@/lib/auditoria";
import { registrarInteracao } from "@/modules/interacoes/registrar";
import { responsaveisDoAgente } from "@/modules/leads/servico";
import { criarNotificacoes } from "@/modules/notificacoes/criar";

type Tx = Prisma.TransactionClient;

/**
 * `POST /projetos/{id}/timeline`: registra o resumo da conversa do agente na linha do tempo do projeto (interação WhatsApp ligada à
 * chave), atualiza o resumo de atendimento do projeto e avisa quem recebe os pedidos do agente. O texto é guardado COMO DADO: nunca
 * interpretado como HTML, nunca cortado em silêncio (o limite de 4.000 caracteres é do Zod: acima disso, 422).
 */
export async function registrarResumoDoAgente(tx: Tx, ator: Ator, projetoId: string, texto: string, ctx: { ip: string | null }): Promise<{ registroId: string }> {
  const chaveApiId = chaveApiIdDoAtor(ator);
  const projeto = await tx.projeto.findFirst({ where: { id: projetoId, deletadoEm: null }, select: { id: true, titulo: true, clienteId: true } });
  if (!projeto) throw new ErroApi("NAO_ENCONTRADO", "Projeto não encontrado.");

  const registroId = await registrarInteracao(tx, { tipo: "WHATSAPP", texto, clienteId: projeto.clienteId, projetoId, chaveApiId });
  await tx.projeto.update({ where: { id: projetoId }, data: { resumoAtendimento: texto } });
  await registrarAuditoria(tx, { usuario: null, ator, entidade: "Projeto", entidadeId: projetoId, acao: "RESUMO_AGENTE", depois: { interacaoId: registroId }, ip: ctx.ip });

  const responsaveis = await responsaveisDoAgente(tx);
  await criarNotificacoes(tx, {
    usuarioIds: responsaveis.destinatarios,
    tipo: "RESUMO_AGENTE",
    titulo: `Resumo do agente: ${projeto.titulo}`,
    texto: texto.length > 200 ? `${texto.slice(0, 200)}…` : texto,
    link: `/projetos/${projetoId}`,
    chavePrefixo: `agente:resumo:${registroId}`,
  });
  return { registroId };
}
