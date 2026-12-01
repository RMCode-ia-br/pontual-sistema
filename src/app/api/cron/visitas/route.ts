import { NextResponse, type NextRequest } from "next/server";

import { recusarSeNaoForCron } from "@/lib/cron/autenticar";
import { prisma } from "@/lib/db";
import { expirarVisitasVencidas } from "@/modules/agenda/expiracao-visitas";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Expiração das reservas de visita do agente (Fase 8-A4). Chamada de hora em hora, de segunda a sexta (07h às 19h em Brasília), pelo GitHub
 * Actions (`.github/workflows/visitas-pendentes.yml`: o plano Hobby da Vercel só aceita cron diário); o cron diário repete como rede de
 * segurança. Protegida por CRON_SECRET. IDEMPOTENTE. O sistema NÃO depende dela para estar correto: a pendente vencida nunca bloqueia horário
 * nem aparece como pendente (a verdade é calculada na leitura); ela só arruma o estado gravado e avisa o responsável.
 */
export async function GET(requisicao: NextRequest) {
  const negada = recusarSeNaoForCron(requisicao);
  if (negada) return negada;
  const resultado = await expirarVisitasVencidas(prisma);
  console.log(JSON.stringify({ evento: "cron.visitas", ...resultado }));
  return NextResponse.json({ ok: true, ...resultado }, { headers: { "Cache-Control": "no-store" } });
}
