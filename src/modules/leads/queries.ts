import "server-only";

import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { primeiroNomeParaExibir } from "@/lib/dominio/nome-cliente";
import { statusParaAgente, type StatusDoAgente } from "@/lib/dominio/status-agente";
import { telefoneBrasileiroParaAgente } from "@/lib/dominio/telefone-agente";
import { dataLocalDoInstante } from "@/lib/formatadores";

type Db = PrismaClient | Prisma.TransactionClient;

export type ClienteParaAgente = { id: string; nome: string; projetos: { id: string; titulo: string; status: StatusDoAgente }[] };

const MAXIMO_DE_CLIENTES = 10;
const MAXIMO_DE_PROJETOS = 20;
const TAMANHO_MAXIMO_DO_TITULO = 80;

/**
 * `GET /api/v1/clientes?telefone=`. O MÍNIMO para o agente decidir: id, PRIMEIRO nome e, de cada projeto, id, título e status
 * (já traduzido para os oito valores do contrato). SELEÇÃO PRÓPRIA de campos: nunca reaproveita a lista nem a busca de clientes
 * do sistema (que trazem CPF/CNPJ e e-mail). Telefone que não é brasileiro: lista vazia.
 */
export async function buscarClientesParaAgente(db: Db, telefoneDigitos: string, agora: Date): Promise<{ clientes: ClienteParaAgente[] }> {
  const telefone = telefoneBrasileiroParaAgente(telefoneDigitos);
  if (!telefone) return { clientes: [] };

  const config = await db.configuracaoEmpresa.findUnique({ where: { id: "singleton" }, select: { garantiaRegulagemDias: true } });
  const garantiaDias = config?.garantiaRegulagemDias ?? 90;
  const hoje = dataLocalDoInstante(agora);

  const clientes = await db.cliente.findMany({
    where: { deletadoEm: null, OR: [{ telefone: { in: telefone.variantes } }, { whatsapp: { in: telefone.variantes } }] },
    orderBy: { criadoEm: "asc" },
    take: MAXIMO_DE_CLIENTES,
    select: {
      id: true,
      nome: true,
      projetos: {
        where: { deletadoEm: null },
        orderBy: { criadoEm: "desc" },
        take: MAXIMO_DE_PROJETOS,
        select: {
          id: true,
          titulo: true,
          status: true,
          etapas: { where: { marcoGarantia: true, status: "CONCLUIDA", deletadoEm: null }, select: { fimReal: true } },
        },
      },
    },
  });

  return {
    clientes: clientes.map((c) => ({
      id: c.id,
      nome: primeiroNomeParaExibir(c.nome),
      projetos: c.projetos.map((p) => {
        const datas = p.etapas.map((e) => e.fimReal).filter((d): d is Date => d !== null);
        const maisRecente = datas.length > 0 ? new Date(Math.max(...datas.map((d) => d.getTime()))) : null;
        return {
          id: p.id,
          titulo: p.titulo.slice(0, TAMANHO_MAXIMO_DO_TITULO),
          status: statusParaAgente({
            status: p.status,
            marcoConcluido: p.etapas.length > 0,
            marcoConcluidoEm: maisRecente ? maisRecente.toISOString().slice(0, 10) : null,
            hoje,
            garantiaDias,
          }),
        };
      }),
    })),
  };
}
