import { NextResponse, type NextRequest } from "next/server";

import { recusarSeNaoForCron } from "@/lib/cron/autenticar";
import { prisma } from "@/lib/db";
import { dataLocalDoInstante } from "@/lib/formatadores";
import { expirarVisitasVencidas } from "@/modules/agenda/expiracao-visitas";
import { estenderRecorrencias } from "@/modules/financeiro/servico-pagar";
import { removerEnviosVencidosDeAnexo } from "@/modules/agente/limpeza";
import { limparDadosVencidosDaApi } from "@/modules/integracoes/manutencao";

export const dynamic = "force-dynamic";

const DIAS_DE_RETENCAO_TENTATIVAS = 30;

/**
 * Rotina diária (Vercel Cron). Protegida por CRON_SECRET: a Vercel envia
 * `Authorization: Bearer <CRON_SECRET>` automaticamente quando a variável existe.
 *
 * É IDEMPOTENTE: pode rodar atrasada ou mais de uma vez sem duplicar nada. O sistema NÃO depende
 * dela para estar correto (estados como atrasado/vencido são calculados na consulta; o fluxo projetado também enxerga
 * as recorrências ainda não geradas); ela só faz manutenção e gera as recorrências do financeiro (notificações: Fase 8).
 */
export async function GET(requisicao: NextRequest) {
  const negada = recusarSeNaoForCron(requisicao);
  if (negada) return negada;

  const limite = new Date(Date.now() - DIAS_DE_RETENCAO_TENTATIVAS * 24 * 60 * 60 * 1000);
  const { count: tentativasRemovidas } = await prisma.tentativaLogin.deleteMany({ where: { criadoEm: { lt: limite } } });

  // API v1 (Fase 8-A): respostas de Idempotency-Key vencidas e contadores de limite com janela de mais de um dia. Idempotente.
  // Isolada: se a limpeza falhar (tempo esgotado, banco ocupado), as recorrências do financeiro AINDA são estendidas hoje.
  let api: Awaited<ReturnType<typeof limparDadosVencidosDaApi>> | { erro: string };
  try {
    api = await limparDadosVencidosDaApi(prisma);
  } catch (erro) {
    api = { erro: erro instanceof Error ? erro.name : "Erro" };
    console.error(JSON.stringify({ evento: "cron.diario.limpeza-api", tipo: api.erro }));
  }

  // Anexos da API (Fase 8-A3): o objeto que subiu ao Storage e nunca foi confirmado, depois dos 15 minutos, sai do bucket. Idempotente e
  // isolado: se o Storage estiver fora do ar, as recorrências do financeiro AINDA são estendidas hoje.
  let anexosApi: { enviosRemovidos: number; falhas: number } | { erro: string };
  try {
    anexosApi = await removerEnviosVencidosDeAnexo(prisma);
  } catch (erro) {
    anexosApi = { erro: erro instanceof Error ? erro.name : "Erro" };
    console.error(JSON.stringify({ evento: "cron.diario.limpeza-anexos-api", tipo: anexosApi.erro }));
  }

  // Visitas pendentes do agente (Fase 8-A4): rede de segurança do job de hora em hora (GitHub Actions). A verdade da expiração é calculada na
  // leitura; isto só arruma o estado gravado e avisa. Idempotente e isolado: se falhar, as recorrências do financeiro AINDA são estendidas hoje.
  let visitas: Awaited<ReturnType<typeof expirarVisitasVencidas>> | { erro: string };
  try {
    visitas = await expirarVisitasVencidas(prisma);
  } catch (erro) {
    visitas = { erro: erro instanceof Error ? erro.name : "Erro" };
    console.error(JSON.stringify({ evento: "cron.diario.expirar-visitas", tipo: visitas.erro }));
  }

  // Recorrências do financeiro (aluguel, energia, DAS, salários): estende até o horizonte configurado. Idempotente:
  // a chave única (recorrência + competência) impede duplicar mesmo que a rotina rode atrasada ou duas vezes.
  const recorrencias = await prisma.$transaction((tx) => estenderRecorrencias(tx, dataLocalDoInstante(new Date())), { timeout: 60_000 });

  console.log(JSON.stringify({ evento: "cron.diario", tentativasRemovidas, api, anexosApi, visitas, ...recorrencias }));
  return NextResponse.json({ ok: true, tentativasRemovidas, api, anexosApi, visitas, recorrencias }, { headers: { "Cache-Control": "no-store" } });
}
