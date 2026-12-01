import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

function segredoConfere(recebido: string | null, esperado: string): boolean {
  if (!recebido) return false;
  const a = Buffer.from(recebido);
  const b = Buffer.from(esperado);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Protege uma rota de cron com `CRON_SECRET` (`Authorization: Bearer <segredo>`; a Vercel envia sozinha, o GitHub Actions recebe do segredo
 * do repositório). Bloco genérico, sem conhecimento do negócio. Devolve a RESPOSTA de recusa (503 sem segredo configurado, 401 se não
 * confere, comparação em tempo constante) ou `null` quando a chamada está autorizada.
 */
export function recusarSeNaoForCron(requisicao: Request): NextResponse | null {
  const segredo = process.env.CRON_SECRET;
  if (!segredo) {
    // Sem segredo configurado, recusa: nunca deixar a rotina aberta.
    return NextResponse.json({ erro: "Rotina desabilitada (CRON_SECRET não configurado)." }, { status: 503 });
  }
  const autorizacao = requisicao.headers.get("authorization");
  if (!segredoConfere(autorizacao?.replace(/^Bearer\s+/i, "") ?? null, segredo)) {
    return NextResponse.json({ erro: "Não autorizado." }, { status: 401 });
  }
  return null;
}
