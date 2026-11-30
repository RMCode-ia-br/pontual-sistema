import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { limparDadosVencidosDaApi } from "@/modules/integracoes/manutencao";

describe("limparDadosVencidosDaApi (cron diário)", () => {
  const agora = new Date("2026-11-29T12:00:00.000Z");

  it("apaga as respostas de Idempotency-Key vencidas e os contadores com janela de mais de um dia", async () => {
    const idempotentes = vi.fn().mockResolvedValue({ count: 3 });
    const limites = vi.fn().mockResolvedValue({ count: 7 });
    const db = { requisicaoIdempotente: { deleteMany: idempotentes }, limiteRequisicao: { deleteMany: limites } } as never;

    const r = await limparDadosVencidosDaApi(db, agora);

    expect(idempotentes).toHaveBeenCalledWith({ where: { expiraEm: { lt: agora } } });
    expect(limites).toHaveBeenCalledWith({ where: { janela: { lt: new Date("2026-11-28T12:00:00.000Z") } } });
    expect(r).toEqual({ requisicoesIdempotentesRemovidas: 3, limitesRemovidos: 7 });
  });

  it("nunca toca na chave de API", async () => {
    const db = {
      requisicaoIdempotente: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      limiteRequisicao: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      chaveApi: new Proxy({}, { get: () => { throw new Error("tocou na chave de API"); } }),
    } as never;
    await expect(limparDadosVencidosDaApi(db, agora)).resolves.toBeDefined();
  });

  it("a rota do cron diário chama a limpeza", () => {
    const rota = readFileSync(join(process.cwd(), "src/app/api/cron/diario/route.ts"), "utf8");
    expect(rota).toContain("limparDadosVencidosDaApi(");
  });
});
