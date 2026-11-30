/**
 * Ator de uma ação: quem fez. Bloco genérico (sem conhecimento do negócio).
 *
 * Um ator é uma pessoa logada (usuário) ou uma chave de API. A chave NÃO é um usuário nem um perfil e não passa por
 * `can()` de sessão: quem a limita é o escopo (Fase 8-A). Nunca se cria usuário falso para uma integração.
 */
export type Ator =
  | { tipo: "USUARIO"; id: string; nome: string }
  | { tipo: "CHAVE_API"; chaveApiId: string; nome: string };

export function atorDeUsuario(usuario: { id: string; nome: string }): Ator {
  return { tipo: "USUARIO", id: usuario.id, nome: usuario.nome };
}

export function atorDeChaveApi(chave: { id: string; nome: string }): Ator {
  return { tipo: "CHAVE_API", chaveApiId: chave.id, nome: chave.nome };
}

/** Texto que a auditoria e a linha do tempo mostram para o ator. */
export function rotuloDoAtor(ator: Ator): string {
  return ator.tipo === "CHAVE_API" ? `Chave de API: ${ator.nome}` : ator.nome;
}

/** Id do usuário que vai em `criadoPorId` e afins: só existe para pessoa. Chave de API fica nula (a origem vai em `chaveApiId`). */
export function usuarioIdDoAtor(ator: Ator): string | null {
  return ator.tipo === "USUARIO" ? ator.id : null;
}

/** Id da chave de API que vai em `chaveApiId`: só existe para chave. */
export function chaveApiIdDoAtor(ator: Ator): string | null {
  return ator.tipo === "CHAVE_API" ? ator.chaveApiId : null;
}
