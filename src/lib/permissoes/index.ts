import { decidir, permissoesEfetivas, type PermissoesEfetivas } from "@/lib/dominio/permissoes";

export * from "@/lib/dominio/permissoes";

/**
 * Ponto ÚNICO de checagem de permissão (Fase 7C; a regra em si é pura e fica em `src/lib/dominio/permissoes.ts`).
 *
 * Quem chama passa a sessão (ou qualquer ator com `papel`). `permissoes` já calculadas (sessão) são usadas como estão;
 * sem elas, calcula-se a partir de `papel` + `ajustesPermissao`. Ponto de extensão da Parte A (chave de API com escopo):
 * um ator de API entra aqui trazendo `permissoes` próprias, sem passar por papel.
 */
export type UsuarioParaPermissao = {
  id: string;
  papel: string;
  ajustesPermissao?: unknown;
  permissoes?: PermissoesEfetivas;
};

/** Permissões efetivas de um ator (as da sessão, ou calculadas na hora). */
export function permissoesDe(usuario: UsuarioParaPermissao): PermissoesEfetivas {
  return usuario.permissoes ?? permissoesEfetivas(usuario.papel, usuario.ajustesPermissao);
}

/**
 * Ações destrutivas mais graves: desfazem trabalho já feito (parcelas, etapas, tarefas, valor vendido). O nível "destrutivo"
 * vem do verbo (`NIVEL_DO_VERBO` em `src/lib/dominio/permissoes.ts`); esta lista documenta os casos graves para a interface.
 */
export const ACOES_DESTRUTIVAS: readonly { acao: string; recurso: string; descricao: string }[] = [
  { acao: "desfazer", recurso: "aprovacao", descricao: "Desfazer ou trocar a aprovação de uma proposta (cancela parcelas, etapas e tarefas geradas e tira a venda do mês)." },
  { acao: "emitir", recurso: "chave_api", descricao: "Criar uma chave de API: quem tiver a chave grava no sistema como a integração (só o Dono/Gestão)." },
  { acao: "revogar", recurso: "chave_api", descricao: "Desligar uma chave de API na hora; a integração que a usa para de funcionar (só o Dono/Gestão)." },
];

/**
 * Recursos que só o Dono/Gestão (papel ADMIN) acessa. Nenhum ajuste por módulo concede isto a Escritório ou Campo: a 7C fechou
 * o escalonamento (só o Dono muda perfil e permissões) e as chaves de API abrem a porta do sistema para fora.
 */
export const RECURSOS_SO_DO_DONO: readonly string[] = ["chave_api"];

/**
 * Decisões (`acao:recurso`) que o perfil Campo NUNCA toma, mesmo com a Agenda liberada por ajuste (Fase 8-A4, decisão 212): confirmar ou
 * recusar a visita que o agente reservou é do Dono/Gestão e do Escritório. O papel é o perfil pronto; o ajuste por módulo não o muda.
 */
export const DECISOES_SEM_CAMPO: readonly string[] = ["confirmar:visita", "recusar:visita"];

export function can(usuario: UsuarioParaPermissao, acao: string, recurso?: string): boolean {
  if (recurso && RECURSOS_SO_DO_DONO.includes(recurso) && usuario.papel !== "ADMIN") return false;
  if (recurso && usuario.papel === "CAMPO" && DECISOES_SEM_CAMPO.includes(`${acao}:${recurso}`)) return false;
  return decidir(permissoesDe(usuario), acao, recurso);
}
