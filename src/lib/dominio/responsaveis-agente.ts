/**
 * Quem recebe as tarefas e as notificações dos pedidos do agente (Fase 8-A2, decisão 194). Função pura.
 *
 * A lista de Configurações vazia (ou sem nenhum usuário ativo) é configuração INCOMPLETA: não significa "todos" nem "ninguém".
 * A tela de Integrações exige ao menos um responsável antes de criar uma chave. Se mesmo assim um lead chegar com a lista incompleta
 * (rede de segurança), ele NÃO se perde: as notificações vão para todos os administradores ativos e o responsável do projeto
 * fica em branco.
 */
export type ResolucaoDosResponsaveis = {
  /** A lista de Configurações tem ao menos um usuário ativo? */
  configurado: boolean;
  /** Quem recebe as notificações. */
  destinatarios: string[];
  /** Responsável do projeto e das tarefas: o primeiro da lista; vazio na rede de segurança. */
  responsavelId: string | null;
};

export function resolverResponsaveisDoAgente(configurados: readonly string[], ativos: ReadonlySet<string>, administradoresAtivos: readonly string[]): ResolucaoDosResponsaveis {
  const validos = [...new Set(configurados)].filter((id) => ativos.has(id));
  if (validos.length > 0) return { configurado: true, destinatarios: validos, responsavelId: validos[0]! };
  return { configurado: false, destinatarios: [...new Set(administradoresAtivos)], responsavelId: null };
}
