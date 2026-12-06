import { readFileSync } from "node:fs";
import { join } from "node:path";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ prisma: {} }));
const expirar = vi.fn();
vi.mock("@/modules/agenda/expiracao-visitas", () => ({ expirarVisitasVencidas: (...a: unknown[]) => expirar(...a) }));

import { GET } from "@/app/api/cron/visitas/route";

const RAIZ = process.cwd();
const SEGREDO_DE_TESTE = "segredo-de-teste-do-cron-0123456789";
const chamar = (cabecalho?: string) => GET(new NextRequest("http://localhost/api/cron/visitas", { headers: cabecalho ? { authorization: cabecalho } : {} }));

let segredoOriginal: string | undefined;
beforeEach(() => {
  segredoOriginal = process.env.CRON_SECRET;
  expirar.mockReset();
  expirar.mockResolvedValue({ expiradas: 2, falhas: 0 });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  if (segredoOriginal === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = segredoOriginal;
  vi.restoreAllMocks();
});

describe("GET /api/cron/visitas", () => {
  it("sem CRON_SECRET configurado a rotina fica desligada (503) e não toca no banco", async () => {
    delete process.env.CRON_SECRET;
    expect((await chamar(`Bearer ${SEGREDO_DE_TESTE}`)).status).toBe(503);
    expect(expirar).not.toHaveBeenCalled();
  });

  it("sem cabeçalho, com segredo errado ou de outro tamanho: 401 e nada é expirado", async () => {
    process.env.CRON_SECRET = SEGREDO_DE_TESTE;
    for (const cab of [undefined, "Bearer errado", `Bearer ${SEGREDO_DE_TESTE}x`, SEGREDO_DE_TESTE.slice(0, -1), "Basic abc"]) {
      expect((await chamar(cab)).status, String(cab)).toBe(401);
    }
    expect(expirar).not.toHaveBeenCalled();
  });

  it("com o segredo certo expira as reservas vencidas e devolve só a contagem", async () => {
    process.env.CRON_SECRET = SEGREDO_DE_TESTE;
    const r = await chamar(`Bearer ${SEGREDO_DE_TESTE}`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, expiradas: 2, falhas: 0 });
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(expirar).toHaveBeenCalledTimes(1);
  });
});

describe("o job de hora em hora e o cron diário", () => {
  const workflow = readFileSync(join(RAIZ, ".github/workflows/visitas-pendentes.yml"), "utf8");

  it("o workflow roda de hora em hora, segunda a sexta, das 07h às 19h de Brasília (10 a 22 UTC)", () => {
    expect(workflow).toMatch(/cron: "7 10-22 \* \* 1-5"/);
    expect(workflow).toContain("workflow_dispatch:");
  });

  it("os dois segredos têm os nomes combinados, e nenhum endereço ou segredo fica escrito no arquivo", () => {
    expect(workflow).toContain("PONTUAL_URL: ${{ secrets.PONTUAL_URL }}");
    expect(workflow).toContain("CRON_SECRET: ${{ secrets.CRON_SECRET }}");
    expect(workflow).toContain("permissions: {}");
    // Fora dos comentários: nenhuma URL literal (o endereço do Pontual só vem do segredo).
    const semComentarios = workflow.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    expect(semComentarios).not.toMatch(/https?:\/\//);
    expect(semComentarios).not.toMatch(/Bearer [A-Za-z0-9_-]{16,}/);
  });

  it("o curl é silencioso: a mensagem de erro dele traria o endereço do Pontual para o log de um repositório público", () => {
    expect(workflow).not.toMatch(/curl -sS/);
    expect(workflow).toMatch(/curl -s .*2>\/dev\/null/);
  });

  it("sem os segredos o workflow avisa e sai sem falhar (o sistema segue correto pela leitura)", () => {
    expect(workflow).toContain("::warning::");
    expect(workflow).toMatch(/exit 0/);
  });

  it("o cron diário repete a expiração como rede de segurança, isolada, ANTES das recorrências do financeiro", () => {
    const rota = readFileSync(join(RAIZ, "src/app/api/cron/diario/route.ts"), "utf8");
    expect(rota).toContain("expirarVisitasVencidas(prisma)");
    expect(rota).toContain("cron.diario.expirar-visitas");
    expect(rota.indexOf("expirarVisitasVencidas(prisma)")).toBeLessThan(rota.indexOf("estenderRecorrencias(tx"));
  });

  it("as duas rotas de cron usam a MESMA conferência de segredo (comparação em tempo constante)", () => {
    for (const arquivo of ["src/app/api/cron/diario/route.ts", "src/app/api/cron/visitas/route.ts"]) {
      expect(readFileSync(join(RAIZ, arquivo), "utf8"), arquivo).toContain("recusarSeNaoForCron(requisicao)");
    }
    expect(readFileSync(join(RAIZ, "src/lib/cron/autenticar.ts"), "utf8")).toContain("timingSafeEqual");
  });
});
