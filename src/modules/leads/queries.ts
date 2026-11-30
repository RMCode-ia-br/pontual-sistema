import "server-only";

import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { primeiroNomeParaExibir } from "@/lib/dominio/nome-cliente";
import { statusParaAgente, type StatusDoAgente } from "@/lib/dominio/status-agente";
import { telefoneBrasileiroParaAgente } from "@/lib/dominio/telefone-agente";
import { dataLocalDoInstante } from "@/lib/formatadores";
import { ROTULO_TIPO_SERVICO } from "@/modules/projetos/schemas";

type Db = PrismaClient | Prisma.TransactionClient;

export type ClienteParaAgente = {
  id: string;
  nome: string;
  projetos: { id: string; titulo: string; status: StatusDoAgente }[];
};

const MAXIMO_DE_CLIENTES = 20;
const MAXIMO_DE_PROJETOS = 20;
/** Quantos projetos lê do banco por cliente antes de ordenar e cortar (o corte nunca esconde o que faz o agente transferir). */
const LEITURA_DE_PROJETOS = 200;
const TAMANHO_MAXIMO_DO_TITULO = 80;

/** Status que fazem o agente transferir a uma pessoa: aparecem sempre primeiro. */
const STATUS_QUE_TRANSFEREM: ReadonlySet<StatusDoAgente> = new Set(["EM_ANDAMENTO", "INSTALADO", "GARANTIA", "PROPOSTA_ENVIADA", "OBRA_CANCELADA"]);

/**
 * Título que o agente vê. Só o projeto que nasceu pelo agente (`chaveApiId`) mostra o título (é o produto que o cliente pediu). O
 * título dos projetos cadastrados pela equipe é texto livre (pode ter endereço ou valor: "Janelas Rua X, 120 - R$ 12.000"): no
 * lugar vai o tipo de serviço ("Janelas, Box de banheiro"), ou "Projeto" quando não há tipo.
 */
export function tituloParaAgente(p: { titulo: string; chaveApiId: string | null; tiposServico: readonly string[] }): string {
  if (p.chaveApiId) return p.titulo.slice(0, TAMANHO_MAXIMO_DO_TITULO);
  const tipos = p.tiposServico.map((t) => (ROTULO_TIPO_SERVICO as Record<string, string>)[t]).filter(Boolean);
  return tipos.length > 0 ? tipos.join(", ").slice(0, TAMANHO_MAXIMO_DO_TITULO) : "Projeto";
}

/**
 * `GET /api/v1/clientes?telefone=`. O MÍNIMO para o agente decidir: id, PRIMEIRO nome e, de cada projeto, id, título e status
 * (já traduzido para os nove valores do contrato). SELEÇÃO PRÓPRIA de campos: nunca reaproveita a lista nem a busca de clientes
 * do sistema (que trazem CPF/CNPJ e e-mail). Telefone que não é brasileiro: lista vazia.
 */
export async function buscarClientesParaAgente(db: Db, telefoneDigitos: string, agora: Date): Promise<{ clientes: ClienteParaAgente[] }> {
  const telefone = telefoneBrasileiroParaAgente(telefoneDigitos);
  if (!telefone) return { clientes: [] };

  const config = await db.configuracaoEmpresa.findUnique({
    where: { id: "singleton" },
    select: { garantiaRegulagemDias: true },
  });
  const garantiaDias = config?.garantiaRegulagemDias ?? 90;
  const hoje = dataLocalDoInstante(agora);

  const clientes = await db.cliente.findMany({
    where: {
      deletadoEm: null,
      OR: [{ telefone: { in: telefone.variantes } }, { whatsapp: { in: telefone.variantes } }],
    },
    // Os mais recentes primeiro (o cliente que o POST acabou de criar nunca some atrás de cadastros antigos); id desempata.
    orderBy: [{ criadoEm: "desc" }, { id: "asc" }],
    take: MAXIMO_DE_CLIENTES,
    select: {
      id: true,
      nome: true,
      projetos: {
        where: { deletadoEm: null },
        orderBy: [{ criadoEm: "desc" }, { id: "asc" }],
        take: LEITURA_DE_PROJETOS,
        select: {
          id: true,
          titulo: true,
          status: true,
          chaveApiId: true,
          tiposServico: true,
          etapas: {
            where: {
              marcoGarantia: true,
              status: "CONCLUIDA",
              deletadoEm: null,
            },
            select: { fimReal: true },
          },
        },
      },
    },
  });

  return {
    clientes: clientes.map((c) => {
      const projetos = c.projetos.map((p) => {
        const datas = p.etapas.map((e) => e.fimReal).filter((d): d is Date => d !== null);
        const maisRecente = datas.length > 0 ? new Date(Math.max(...datas.map((d) => d.getTime()))) : null;
        return {
          id: p.id,
          titulo: tituloParaAgente(p),
          status: statusParaAgente({
            status: p.status,
            marcoConcluido: p.etapas.length > 0,
            marcoConcluidoEm: maisRecente ? maisRecente.toISOString().slice(0, 10) : null,
            hoje,
            garantiaDias,
          }),
        };
      });
      // Estável: dentro de cada grupo continua do mais novo para o mais antigo. O que faz o agente transferir vai na frente do corte.
      const ordenados = [...projetos.filter((p) => STATUS_QUE_TRANSFEREM.has(p.status)), ...projetos.filter((p) => !STATUS_QUE_TRANSFEREM.has(p.status))];
      return {
        id: c.id,
        nome: primeiroNomeParaExibir(c.nome),
        projetos: ordenados.slice(0, MAXIMO_DE_PROJETOS),
      };
    }),
  };
}
