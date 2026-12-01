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
  usuarios: { id: string; nome: string; login: string; /** Celular de quem confirma visita pelo WhatsApp (só dígitos, com 55), ou nulo. */ telefone: string | null }[];
  /** Almoço, passo, antecedência, folga e limite de fotos (Fase 8-A4). */
  agenda: { almocoInicio: string | null; almocoFim: string | null; passoMin: number; antecedenciaMin: number | null; folgaMinimaMin: number; limiteFotosPedido: number; expedienteInicio: string | null; expedienteFim: string | null };
  /** Os escolhidos que ainda estão ativos (na ordem guardada; o primeiro é o responsável do projeto). */
  selecionados: string[];
  /** Há ao menos um responsável ativo? Sem isso a criação de chave fica bloqueada. */
  completa: boolean;
};

export async function obterConfiguracaoDoAgente(): Promise<ConfiguracaoDoAgente> {
  const [config, usuarios] = await Promise.all([
    prisma.configuracaoEmpresa.findUnique({
      where: { id: "singleton" },
      select: { agenteResponsaveisIds: true, almocoInicio: true, almocoFim: true, visitaPassoMin: true, visitaAntecedenciaMin: true, visitaFolgaMinimaMin: true, limiteFotosPedido: true, horarioSemanaInicio: true, horarioSemanaFim: true },
    }),
    prisma.usuario.findMany({ where: { ativo: true, deletadoEm: null }, orderBy: { nome: "asc" }, select: { id: true, nome: true, login: true, telefone: true } }),
  ]);
  const ativos = new Set(usuarios.map((u) => u.id));
  const selecionados = (config?.agenteResponsaveisIds ?? []).filter((id) => ativos.has(id));
  return {
    usuarios,
    selecionados,
    completa: selecionados.length > 0,
    agenda: {
      almocoInicio: config?.almocoInicio ?? null,
      almocoFim: config?.almocoFim ?? null,
      passoMin: config?.visitaPassoMin ?? 60,
      antecedenciaMin: config?.visitaAntecedenciaMin ?? null,
      folgaMinimaMin: config?.visitaFolgaMinimaMin ?? 120,
      limiteFotosPedido: config?.limiteFotosPedido ?? 6,
      expedienteInicio: config?.horarioSemanaInicio ?? null,
      expedienteFim: config?.horarioSemanaFim ?? null,
    },
  };
}
