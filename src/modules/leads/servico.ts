import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { ErroApi } from "@/lib/api-v1/erros";
import { chaveApiIdDoAtor, usuarioIdDoAtor, type Ator } from "@/lib/ator";
import { registrarAuditoria } from "@/lib/auditoria";
import { nomesEquivalentes, primeiroNomeParaExibir } from "@/lib/dominio/nome-cliente";
import { resolverResponsaveisDoAgente } from "@/lib/dominio/responsaveis-agente";
import { telefoneBrasileiroParaAgente } from "@/lib/dominio/telefone-agente";
import { MOTIVO_NAO_INFORMADO, montarTextoDoPedido } from "@/lib/dominio/texto-lead";
import { dataLocalDoInstante } from "@/lib/formatadores";
import { montarUrlDoApp } from "@/lib/url-base";
import { registrarInteracao } from "@/modules/interacoes/registrar";
import { criarNotificacoes } from "@/modules/notificacoes/criar";
import { proximoCodigoDoProjeto } from "@/modules/projetos/servico";

import type { NovoLead } from "./schemas";

type Tx = Prisma.TransactionClient;

export type LeadRegistrado = {
  clienteId: string;
  projetoId: string;
  url: string;
};

const FASE_DA_OBRA = {
  PLANTA: "PLANTA",
  CONSTRUCAO: "EM_CONSTRUCAO",
  PRONTA: "PRONTA",
  NAO_INFORMADA: null,
} as const;
/**
 * Limite do texto da linha do tempo (`registrarInteracao`, 4.000). O pedido inteiro fica SEMPRE nas observações do projeto (limite 8.000,
 * acima do pior caso que o schema aceita); na linha do tempo, se passar, o corte é explícito.
 */
const LIMITE_DA_INTERACAO = 3900;

/** Quem recebe os pedidos do agente: a lista de Configurações, ou a rede de segurança (administradores) se estiver incompleta. */
export async function responsaveisDoAgente(tx: Tx) {
  const config = await tx.configuracaoEmpresa.findUnique({
    where: { id: "singleton" },
    select: { agenteResponsaveisIds: true },
  });
  const configurados = config?.agenteResponsaveisIds ?? [];
  const ativos = await tx.usuario.findMany({
    where: { id: { in: configurados }, ativo: true, deletadoEm: null },
    select: { id: true },
  });
  const administradores = await tx.usuario.findMany({
    where: { papel: "ADMIN", ativo: true, deletadoEm: null },
    select: { id: true },
    orderBy: { criadoEm: "asc" },
  });
  return resolverResponsaveisDoAgente(
    configurados,
    new Set(ativos.map((u) => u.id)),
    administradores.map((u) => u.id),
  );
}

/**
 * Registra um pedido do agente de atendimento: cliente (novo ou o mesmo), projeto no primeiro estágio do funil, linha do tempo,
 * tarefas e notificações. Roda DENTRO da transação da idempotência (`rotaV1`): cada `Idempotency-Key` diferente cria UM PROJETO
 * NOVO (nada sobrescreve o anterior) e repetir a mesma chave devolve o mesmo resultado sem duplicar nada.
 *
 * "Mesmo telefone, outra pessoa" (decisão do Marcelo): mesmo telefone e primeiro nome equivalente = mesmo cliente; mesmo telefone e
 * nome diferente = cliente SEPARADO ligado ao mesmo número (a tela do cliente avisa que o telefone é compartilhado). Nunca mescla
 * dois clientes por engano e nunca rejeita o lead. O lock do telefone serializa pedidos simultâneos do mesmo número.
 */
export async function registrarLead(tx: Tx, ator: Ator, lead: NovoLead, ctx: { ip: string | null; agora: Date }): Promise<LeadRegistrado> {
  const telefone = telefoneBrasileiroParaAgente(lead.telefone);
  if (!telefone) throw new ErroApi("TELEFONE_INVALIDO", "O telefone precisa ser brasileiro (DDD e número).");

  const chaveApiId = chaveApiIdDoAtor(ator);
  const usuarioId = usuarioIdDoAtor(ator);
  const atendimento = lead.atendimento ?? "VISITA";

  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`cliente-tel:${telefone.e164}`}))`;

  // 1. Cliente: o mesmo (telefone + primeiro nome equivalente) ou um novo.
  const candidatos = await tx.cliente.findMany({
    where: {
      deletadoEm: null,
      OR: [{ telefone: { in: telefone.variantes } }, { whatsapp: { in: telefone.variantes } }],
    },
    // Cliente ATIVO primeiro, depois o mais antigo; o id desempata (a escolha é sempre a mesma para o mesmo estado).
    orderBy: [{ ativo: "desc" }, { criadoEm: "asc" }, { id: "asc" }],
    select: { id: true, nome: true },
  });
  let clienteId = candidatos.find((c) => nomesEquivalentes(c.nome, lead.nome))?.id;
  if (!clienteId) {
    const novo = await tx.cliente.create({
      data: {
        tipoPessoa: "PF",
        nome: lead.nome,
        telefone: telefone.e164,
        whatsapp: telefone.e164,
        origem: "WHATSAPP",
        origemDetalhe: "Agente de atendimento",
        chaveApiId,
      },
      select: {
        id: true,
        nome: true,
        telefone: true,
        whatsapp: true,
        origem: true,
      },
    });
    clienteId = novo.id;
    await registrarAuditoria(tx, {
      usuario: null,
      ator,
      entidade: "Cliente",
      entidadeId: novo.id,
      acao: "CRIAR",
      depois: novo,
      ip: ctx.ip,
    });
  }

  // 2. Endereço da obra (texto livre do cliente; a cidade sempre vem). Não repete o mesmo endereço do mesmo cliente.
  const enderecoExistente = await tx.enderecoCliente.findFirst({
    where: {
      clienteId,
      deletadoEm: null,
      // Só endereço de OBRA (um endereço de cobrança só com a cidade não vira o local do pedido).
      tipo: "OBRA",
      cidade: { equals: lead.cidade, mode: "insensitive" },
      logradouro: lead.endereco ? { equals: lead.endereco, mode: "insensitive" } : null,
    },
    orderBy: [{ criadoEm: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  let enderecoObraId = enderecoExistente?.id;
  if (!enderecoObraId) {
    const novoEndereco = await tx.enderecoCliente.create({
      data: {
        clienteId,
        tipo: "OBRA",
        logradouro: lead.endereco || null,
        cidade: lead.cidade,
        condominio: Boolean(lead.condominio),
        fachadaAprovada: lead.condominio?.aprovouFachada === "SIM",
        horariosPermitidos: lead.condominio?.horariosPermitidos || null,
        criadoPorId: usuarioId,
        atualizadoPorId: usuarioId,
      },
      select: {
        id: true,
        tipo: true,
        logradouro: true,
        cidade: true,
        condominio: true,
      },
    });
    enderecoObraId = novoEndereco.id;
    await registrarAuditoria(tx, {
      usuario: null,
      ator,
      entidade: "EnderecoCliente",
      entidadeId: novoEndereco.id,
      acao: "CRIAR",
      depois: novoEndereco,
      ip: ctx.ip,
    });
  }

  // 3. Quem recebe (lista de Configurações, ou a rede de segurança) e o projeto.
  const responsaveis = await responsaveisDoAgente(tx);
  if (!responsaveis.configurado) {
    // Dado do cliente nunca vai ao log: só o fato e quantos destinatários.
    console.warn(
      JSON.stringify({
        evento: "api.v1.leads.responsaveis-incompletos",
        destinatarios: responsaveis.destinatarios.length,
      }),
    );
  }

  const texto = montarTextoDoPedido({
    produto: lead.produto,
    cidade: lead.cidade,
    endereco: lead.endereco || undefined,
    medidas: lead.medidas || undefined,
    material: lead.material || undefined,
    atendimento,
    preferenciaVisita: lead.preferenciaVisita,
    faseObra: lead.faseObra,
    prazoDesejadoCliente: lead.prazoDesejadoCliente || undefined,
    arquitetoEnvolvido: lead.arquitetoEnvolvido,
    condominio: lead.condominio
      ? {
          aprovouFachada: lead.condominio.aprovouFachada,
          horariosPermitidos: lead.condominio.horariosPermitidos || undefined,
        }
      : undefined,
    sinais: lead.sinais,
    observacoes: lead.observacoes || undefined,
    pedidoEspecial: lead.pedidoEspecial,
    motivoPedidoEspecial: lead.motivoPedidoEspecial,
  });

  const projeto = await tx.projeto.create({
    data: {
      codigo: await proximoCodigoDoProjeto(tx, ctx.agora),
      titulo: lead.produto,
      clienteId,
      enderecoObraId,
      responsavelId: responsaveis.responsavelId,
      origem: "WHATSAPP",
      origemDetalhe: "Agente de atendimento",
      canal: "WhatsApp (agente de atendimento)",
      faseDaObra: lead.faseObra ? FASE_DA_OBRA[lead.faseObra] : null,
      prazoDesejado: lead.prazoDesejadoCliente || null,
      observacoes: texto,
      chaveApiId,
      criadoPorId: usuarioId,
      atualizadoPorId: usuarioId,
    },
    select: {
      id: true,
      codigo: true,
      titulo: true,
      clienteId: true,
      status: true,
      origem: true,
      canal: true,
      responsavelId: true,
    },
  });
  await tx.historicoFaseProjeto.create({
    data: {
      projetoId: projeto.id,
      de: null,
      para: "NOVO_LEAD",
      criadoPorId: usuarioId,
    },
  });
  await registrarAuditoria(tx, {
    usuario: null,
    ator,
    entidade: "Projeto",
    entidadeId: projeto.id,
    acao: "CRIAR",
    depois: projeto,
    ip: ctx.ip,
  });

  // 4. Linha do tempo: o resumo do pedido (texto puro).
  await registrarInteracao(tx, {
    tipo: "WHATSAPP",
    texto:
      texto.length > LIMITE_DA_INTERACAO ? `${texto.slice(0, LIMITE_DA_INTERACAO)}\n[texto cortado; o pedido inteiro está nas observações do projeto]` : texto,
    clienteId,
    projetoId: projeto.id,
    chaveApiId,
  });

  // 5. Tarefas (idempotentes por chaveUnica). O texto de nenhuma delas promete valor ao cliente.
  const hoje = new Date(`${dataLocalDoInstante(ctx.agora)}T00:00:00.000Z`);
  const motivo = lead.motivoPedidoEspecial?.trim() || MOTIVO_NAO_INFORMADO;
  const tarefas: { tipo: string; titulo: string; descricao?: string }[] = [];
  if (atendimento === "ORCAMENTO_SEM_VISITA") {
    tarefas.push({
      tipo: "AGENTE_ORCAMENTO_SEM_VISITA",
      titulo: "Montar proposta com as medidas e o material informados (conferir as medidas se fechar)",
    });
  } else if (lead.medidas) {
    tarefas.push({
      tipo: "AGENTE_VALOR_ESTIMADO",
      titulo: "Contatar com valor estimado antes da visita",
    });
  }
  if (lead.pedidoEspecial) {
    tarefas.push({
      tipo: "AGENTE_PEDIDO_ESPECIAL",
      titulo: "Pedido especial pelo agente: avaliar e retornar ao cliente",
      descricao: `Motivo: ${motivo}. Nada foi agendado.`,
    });
  }
  if (tarefas.length > 0) {
    await tx.tarefa.createMany({
      data: tarefas.map((t) => ({
        titulo: t.titulo,
        descricao: t.descricao ?? `Projeto ${projeto.codigo}.`,
        tipo: t.tipo,
        responsavelId: responsaveis.responsavelId,
        vencimento: hoje,
        clienteId,
        projetoId: projeto.id,
        chaveUnica: `agente:${projeto.id}:${t.tipo}`,
        criadoPorId: usuarioId,
        atualizadoPorId: usuarioId,
      })),
      skipDuplicates: true,
    });
  }

  // 6. Notificações (uma por pessoa).
  const link = `/projetos/${projeto.id}`;
  await criarNotificacoes(tx, {
    usuarioIds: responsaveis.destinatarios,
    tipo: "LEAD_AGENTE",
    titulo: `Novo pedido pelo agente: ${lead.produto}`,
    texto: `${primeiroNomeParaExibir(lead.nome)} · ${lead.cidade}`,
    link,
    chavePrefixo: `agente:lead:${projeto.id}`,
  });
  if (lead.pedidoEspecial) {
    await criarNotificacoes(tx, {
      usuarioIds: responsaveis.destinatarios,
      tipo: "PEDIDO_ESPECIAL_AGENTE",
      titulo: `Pedido especial pelo agente: ${lead.produto}`,
      texto: `Motivo: ${motivo}`,
      link,
      chavePrefixo: `agente:especial:${projeto.id}`,
    });
  }

  return { clienteId, projetoId: projeto.id, url: montarUrlDoApp(link) };
}
