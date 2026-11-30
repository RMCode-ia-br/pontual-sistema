import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import { config } from "dotenv";
import { Client } from "pg";

import { entrarEEsperarPainel, semRolagemHorizontal } from "./ajudantes";
import { prepararUsuarioE2E } from "./banco";
import { ipFalso, USUARIO_E2E } from "./dados";

config({ path: ".env.local", quiet: true });

/**
 * Fase 8-A2: a ficha do cliente avisa quando o telefone é compartilhado com outro cadastro (o pedido "para a minha irmã" do agente
 * vira cliente separado no mesmo número). O aviso é derivado na consulta. Só toca clientes "E2E Tel ..." (telefone +5522980019xxx).
 */
test.describe.configure({ mode: "serial" });
test.use({ extraHTTPHeaders: { "x-forwarded-for": ipFalso(162) } });

const SUFIXO = randomUUID().slice(0, 6);
const NOMES = { maria: `E2E Tel Maria ${SUFIXO}`, rita: `E2E Tel Rita ${SUFIXO}`, sozinho: `E2E Tel Solitário ${SUFIXO}` };
const ids: Record<string, string> = { maria: randomUUID(), rita: randomUUID(), sozinho: randomUUID() };

async function sql(consulta: string, params: unknown[] = []): Promise<void> {
  const url = new URL(process.env.DIRECT_URL ?? process.env.DATABASE_URL ?? "");
  url.searchParams.delete("pgbouncer");
  const c = new Client({ connectionString: url.toString(), ssl: { rejectUnauthorized: false } });
  await c.connect();
  try {
    await c.query(consulta, params);
  } finally {
    await c.end();
  }
}

const limpar = () => sql(`DELETE FROM "Cliente" WHERE nome LIKE 'E2E Tel %'`);

test.beforeAll(async () => {
  await prepararUsuarioE2E({ senhaDefinitiva: true });
  await limpar();
  const inserir = (id: string, nome: string, telefone: string) =>
    sql(`INSERT INTO "Cliente" (id, nome, telefone, whatsapp, "atualizadoEm") VALUES ($1, $2, $3, $3, now())`, [id, nome, telefone]);
  // Maria e Rita dividem o número (uma delas guardada sem o 9: a forma antiga também é achada); o solitário tem outro.
  await inserir(ids.maria!, NOMES.maria, "+5522980019001");
  await inserir(ids.rita!, NOMES.rita, "+552280019001");
  await inserir(ids.sozinho!, NOMES.sozinho, "+5522980019002");
});

test.afterAll(limpar);

test("a ficha avisa o telefone compartilhado, com link para o outro cadastro, nos dois sentidos", async ({ page }) => {
  await entrarEEsperarPainel(page, USUARIO_E2E.login, USUARIO_E2E.senhaNova);

  await page.goto(`/clientes/${ids.maria}`);
  await expect(page.getByRole("heading", { name: NOMES.maria })).toBeVisible();
  const aviso = page.getByRole("status").filter({ hasText: "Telefone compartilhado" });
  await expect(aviso).toBeVisible();
  await expect(aviso.getByRole("link", { name: NOMES.rita })).toHaveAttribute("href", `/clientes/${ids.rita}`);
  await expect(aviso.getByRole("link", { name: NOMES.sozinho })).toHaveCount(0);
  await semRolagemHorizontal(page);

  await aviso.getByRole("link", { name: NOMES.rita }).click();
  await expect(page.getByRole("heading", { name: NOMES.rita })).toBeVisible();
  const avisoDaRita = page.getByRole("status").filter({ hasText: "Telefone compartilhado" });
  await expect(avisoDaRita.getByRole("link", { name: NOMES.maria })).toBeVisible();
});

test("quem não divide o número não vê aviso, e o aviso some quando o outro cadastro é excluído", async ({ page }) => {
  await entrarEEsperarPainel(page, USUARIO_E2E.login, USUARIO_E2E.senhaNova);
  await page.goto(`/clientes/${ids.sozinho}`);
  await expect(page.getByRole("heading", { name: NOMES.sozinho })).toBeVisible();
  await expect(page.getByText("Telefone compartilhado")).toHaveCount(0);

  await sql(`UPDATE "Cliente" SET "deletadoEm" = now() WHERE id = $1`, [ids.rita]);
  await page.goto(`/clientes/${ids.maria}`);
  await expect(page.getByRole("heading", { name: NOMES.maria })).toBeVisible();
  await expect(page.getByText("Telefone compartilhado")).toHaveCount(0);
});
