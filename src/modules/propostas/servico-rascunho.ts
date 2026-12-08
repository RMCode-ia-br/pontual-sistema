import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { ErroNegocio } from "@/lib/acoes";
import { registrarAuditoria } from "@/lib/auditoria";
import { preencherModelo } from "@/lib/dominio/modelos-texto";
import { hojeCalendario } from "@/lib/formatadores";
import { registrarInteracao } from "@/modules/interacoes/registrar";
import { mudarFaseDoProjeto } from "@/modules/projetos/servico";

import { reservarNumeroDeProposta } from "./servico";

type Tx = Prisma.TransactionClient;

export function textoDoEndereco(e: { logradouro: string | null; numero: string | null; complemento: string | null; bairro: string | null; cidade: string | null; uf: string | null } | null): string | null {
  if (!e) return null;
  const rua = [e.logradouro, e.numero].filter(Boolean).join(", ");
  const resto = [e.complemento, e.bairro, [e.cidade, e.uf].filter(Boolean).join("/")].filter(Boolean).join(" — ");
  return [rua, resto].filter(Boolean).join(" — ") || null;
}

/**
 * CAMINHO ÚNICO de criação do rascunho (tela "Nova proposta" e proposta rápida): cabeçalho copiado do cliente e do projeto, textos
 * padrão, primeira opção, número reservado na MESMA transação, fase do projeto e auditoria. `extraDaAuditoria` (ex.: a origem da
 * operação e o envio da proposta rápida) só entra no `depois` da auditoria.
 */
export async function criarRascunhoDeProposta(
  tx: Tx,
  entrada: { usuario: { id: string; nome: string }; projetoId: string; ip: string | null; extraDaAuditoria?: Record<string, unknown>; complementoDaInteracao?: string },
): Promise<{ id: string; projetoId: string; numero: string }> {
  const { usuario, ip } = entrada;
  const projeto = await tx.projeto.findFirst({
    where: { id: entrada.projetoId, deletadoEm: null, cliente: { deletadoEm: null } },
    select: {
      id: true,
      codigo: true,
      titulo: true,
      status: true,
      clienteId: true,
      cliente: { select: { nome: true, cpfCnpj: true, telefone: true, whatsapp: true, email: true, contatos: { where: { deletadoEm: null }, orderBy: { criadoEm: "asc" }, take: 1, select: { nome: true } } } },
      enderecoObra: { select: { logradouro: true, numero: true, complemento: true, bairro: true, cidade: true, uf: true } },
    },
  });
  if (!projeto) throw new ErroNegocio("Projeto não encontrado.");
  if (["APROVADO", "EM_EXECUCAO", "CONCLUIDO", "PERDIDO", "CANCELADO"].includes(projeto.status)) {
    throw new ErroNegocio("Este projeto já saiu do funil comercial. Reabra-o antes de criar uma nova proposta.");
  }

  const [config, notasModelo, validadeModelo] = await Promise.all([
    tx.configuracaoEmpresa.findUnique({ where: { id: "singleton" } }),
    tx.modeloTexto.findFirst({ where: { chave: "proposta.notas", deletadoEm: null }, select: { conteudo: true } }),
    tx.modeloTexto.findFirst({ where: { chave: "proposta.termos.validade", deletadoEm: null }, select: { conteudo: true } }),
  ]);
  const nomeFantasia = config?.nomeFantasia ?? undefined;
  const notas = (notasModelo?.conteudo ?? "")
    .split("\n")
    .map((l) => preencherModelo(l.trim(), { nomeFantasia }).texto)
    .filter((l) => l !== "");

  const { numero, sequencial, ano } = await reservarNumeroDeProposta(tx);
  const nova = await tx.proposta.create({
    data: {
      projetoId: projeto.id,
      numero,
      numeroSequencial: sequencial,
      ano,
      data: hojeCalendario(),
      consultorNome: config?.consultorNome ?? null,
      consultorCargo: config?.consultorCargo ?? null,
      clienteNome: projeto.cliente.nome,
      clienteDocumento: projeto.cliente.cpfCnpj,
      clienteContato: projeto.cliente.contatos[0]?.nome ?? null,
      clienteTelefone: projeto.cliente.whatsapp || projeto.cliente.telefone,
      clienteEmail: projeto.cliente.email,
      enderecoObra: textoDoEndereco(projeto.enderecoObra),
      acrescimoNotaPb: config?.acrescimoNotaPb ?? 500,
      validadeTexto: validadeModelo?.conteudo ?? "Até alteração dos fornecedores",
      dadosPagamento: config?.dadosPagamento ?? null,
      notas,
      exibirValorPorItem: config?.pdfExibirValorPorItem ?? true,
      descricoesMaiusculas: config?.pdfDescricoesMaiusculas ?? true,
      opcoes: { create: [{ nome: "Opção 1", ordem: 0, criadoPorId: usuario.id, atualizadoPorId: usuario.id }] },
      criadoPorId: usuario.id,
      atualizadoPorId: usuario.id,
    },
    select: { id: true, numero: true },
  });

  // Quem ainda estava só em lead/visita passa a "Elaborando proposta" (mesma regra do funil).
  if (projeto.status === "NOVO_LEAD" || projeto.status === "VISITA_AGENDADA") {
    await mudarFaseDoProjeto(tx, {
      usuario,
      projeto: { id: projeto.id, codigo: projeto.codigo, titulo: projeto.titulo, clienteId: projeto.clienteId, status: projeto.status },
      para: "ELABORANDO_PROPOSTA",
      ip,
    });
  }
  await registrarInteracao(tx, {
    tipo: "SISTEMA",
    texto: `Proposta ${nova.numero} criada (rascunho)${entrada.complementoDaInteracao ?? ""}.`,
    clienteId: projeto.clienteId,
    projetoId: projeto.id,
    usuarioId: usuario.id,
  });
  await registrarAuditoria(tx, {
    usuario,
    entidade: "Proposta",
    entidadeId: nova.id,
    acao: "CRIAR",
    depois: { numero: nova.numero, projetoId: projeto.id, ...(entrada.extraDaAuditoria ?? {}) },
    ip,
  });
  return { id: nova.id, projetoId: projeto.id, numero: nova.numero };
}
