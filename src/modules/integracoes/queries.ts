import { prisma } from "@/lib/db";
import { situacaoDaChave, type SituacaoDaChave } from "@/lib/dominio/chave-api";

/** Dado da chave para a tela: NUNCA o hash. */
export type ChaveApiNaTela = {
  id: string;
  nome: string;
  prefixo: string;
  limitePorMinuto: number;
  situacao: SituacaoDaChave;
  criadoEm: Date;
  expiraEm: Date | null;
  revogadaEm: Date | null;
  ultimoUsoEm: Date | null;
  ultimoIp: string | null;
};

export async function listarChavesApi(agora = new Date()): Promise<ChaveApiNaTela[]> {
  const chaves = await prisma.chaveApi.findMany({
    where: { deletadoEm: null },
    orderBy: { criadoEm: "desc" },
    select: { id: true, nome: true, prefixo: true, limitePorMinuto: true, criadoEm: true, expiraEm: true, revogadaEm: true, ultimoUsoEm: true, ultimoIp: true },
  });
  return chaves.map((c) => ({ ...c, situacao: situacaoDaChave(c, agora) }));
}

export type ConfiguracaoDoAgente = {
  /** Usuários ativos que podem receber os pedidos do agente. */
  usuarios: { id: string; nome: string; login: string }[];
  /** Os escolhidos que ainda estão ativos (na ordem guardada; o primeiro é o responsável do projeto). */
  selecionados: string[];
  /** Há ao menos um responsável ativo? Sem isso a criação de chave fica bloqueada. */
  completa: boolean;
};

export async function obterConfiguracaoDoAgente(): Promise<ConfiguracaoDoAgente> {
  const [config, usuarios] = await Promise.all([
    prisma.configuracaoEmpresa.findUnique({ where: { id: "singleton" }, select: { agenteResponsaveisIds: true } }),
    prisma.usuario.findMany({ where: { ativo: true, deletadoEm: null }, orderBy: { nome: "asc" }, select: { id: true, nome: true, login: true } }),
  ]);
  const ativos = new Set(usuarios.map((u) => u.id));
  const selecionados = (config?.agenteResponsaveisIds ?? []).filter((id) => ativos.has(id));
  return { usuarios, selecionados, completa: selecionados.length > 0 };
}
