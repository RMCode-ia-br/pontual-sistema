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
