import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import { config } from "dotenv";
import { Client } from "pg";

import { aguardarHidratado, entrarEEsperarPainel, semRolagemHorizontal, toast } from "./ajudantes";
import { criarUsuarioDePerfil, prepararUsuarioE2E } from "./banco";
import { apagarOriginalGuardado, guardarOriginal, recuperarDeRodadaInterrompida } from "../contrato/responsaveis-original";
import { ipFalso, USUARIO_E2E, USUARIO_E2E_ESCRITORIO } from "./dados";

config({ path: ".env.local", quiet: true });

/**
 * Fase 8-A1: Configurações > Integrações. O Dono cria a chave (aparece UMA vez), a chave funciona em /api/v1, a lista mostra só o
 * prefixo e o último uso, e desligar vale na hora. Quem não é Dono (nem com Configurações em "Pode excluir e desfazer") não vê a
 * aba nem abre a página. Só toca chaves "E2E Api UI ".
 */
test.describe.configure({ mode: "serial" });
test.use({ extraHTTPHeaders: { "x-forwarded-for": ipFalso(161) } });

const SEM_ACESSO = "Você não tem acesso a esta área";
const NOME = `E2E Api UI ${randomUUID().slice(0, 8)}`;
const FORMATO = /^pnt_[a-km-np-z2-9]{8}_[A-Za-z0-9_-]{43}$/;

async function sql<T = unknown>(consulta: string, params: unknown[] = []): Promise<T[]> {
  const url = new URL(process.env.DIRECT_URL ?? process.env.DATABASE_URL ?? "");
  url.searchParams.delete("pgbouncer");
  const c = new Client({ connectionString: url.toString(), ssl: { rejectUnauthorized: false } });
  await c.connect();
  try {
    return (await c.query(consulta, params)).rows as T[];
  } finally {
    await c.end();
  }
}

async function limpar() {
  const minhas = `SELECT id FROM "ChaveApi" WHERE nome LIKE 'E2E Api UI %'`;
  await sql(`DELETE FROM "LogAuditoria" WHERE entidade = 'ChaveApi' AND "entidadeId" IN (${minhas})`);
  await sql(`DELETE FROM "RequisicaoIdempotente" WHERE "chaveApiId" IN (${minhas})`);
  await sql(`DELETE FROM "LimiteRequisicao" WHERE alvo LIKE 'chave:%' AND substring(alvo from 7) IN (${minhas})`);
  await sql(`DELETE FROM "LimiteRequisicao" WHERE alvo LIKE $1`, [`ip:${ipFalso(161)}%`]);
  await sql(`DELETE FROM "ChaveApi" WHERE nome LIKE 'E2E Api UI %'`);
}

let chave = "";
/** null = ainda não lido: o afterAll NÃO restaura nada (nunca grava [] por cima da lista real do dono). */
let responsaveisOriginais: string[] | null = null;

test.beforeAll(async () => {
  await prepararUsuarioE2E({ senhaDefinitiva: true });
  await limpar();
  // A lista REAL de responsáveis do agente é guardada e devolvida no fim; o teste começa com ela VAZIA (configuração incompleta).
  // Rodada anterior interrompida: devolve o valor do dono ANTES de mexer, mas só se a lista do banco ainda for de teste.
  await recuperarDeRodadaInterrompida(async (q, p) => ({ rows: await sql<Record<string, unknown>>(q, p) }));
  const lido = (await sql<{ ids: string[] | null }>(`SELECT "agenteResponsaveisIds" AS ids FROM "ConfiguracaoEmpresa" WHERE id = 'singleton'`))[0]?.ids ?? [];
  guardarOriginal(lido);
  responsaveisOriginais = lido;
  await sql(`UPDATE "ConfiguracaoEmpresa" SET "agenteResponsaveisIds" = '{}' WHERE id = 'singleton'`);
  // Escritório com Configurações em "Pode excluir e desfazer": mexe em Configurações, mas NÃO em chaves de API.
  await criarUsuarioDePerfil(USUARIO_E2E_ESCRITORIO, "ESCRITORIO", { modulos: { CONFIGURACOES: { nivel: "ALTERAR", destrutivo: true } } });
});

test.afterAll(async () => {
  await limpar();
  if (responsaveisOriginais !== null) {
    await sql(`UPDATE "ConfiguracaoEmpresa" SET "agenteResponsaveisIds" = $1::text[] WHERE id = 'singleton'`, [responsaveisOriginais]);
    apagarOriginalGuardado();
  }
  await sql(`DELETE FROM "LogAuditoria" WHERE entidade = 'ConfiguracaoEmpresa' AND "usuarioNome" = 'Usuário de Teste E2E' AND "criadoEm" > now() - interval '1 day'`);
});

test("o Dono cria a chave (mostrada uma vez), ela abre /api/v1 e a lista guarda só o prefixo", async ({ page }) => {
  await entrarEEsperarPainel(page, USUARIO_E2E.login, USUARIO_E2E.senhaNova);
  await page.goto("/configuracoes/integracoes");
  await expect(page.getByRole("heading", { name: "Integrações" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Seções de configurações" }).getByRole("link", { name: "Integrações" })).toBeVisible();
  await semRolagemHorizontal(page);

  const nova = page.getByRole("button", { name: "Nova chave" });
  await aguardarHidratado(nova);

  // Configuração INCOMPLETA (ninguém escolhido para receber os pedidos do agente): avisa e não deixa criar chave.
  await expect(page.getByRole("alert").filter({ hasText: "Configuração incompleta" })).toBeVisible();
  await expect(nova).toBeDisabled();
  const escolher = page.getByRole("checkbox", { name: /e2e-usuario/ });
  await aguardarHidratado(escolher);
  await escolher.check();
  await page.getByRole("button", { name: "Salvar responsáveis" }).click();
  await expect(toast(page, /Responsáveis salvos/)).toBeVisible();
  await expect(page.getByText("Configuração incompleta")).toHaveCount(0);
  await expect(nova).toBeEnabled();

  await nova.click();
  const dialogo = page.getByRole("dialog");
  await dialogo.getByLabel("Nome da chave").fill(NOME);
  await dialogo.getByRole("button", { name: "Criar chave" }).click();

  const campo = dialogo.getByLabel("Chave de API");
  await expect(campo).toBeVisible();
  chave = await campo.inputValue();
  expect(chave).toMatch(FORMATO);
  await expect(dialogo.getByText(/não será mostrada de novo/)).toBeVisible();

  // A chave funciona na API (sem sessão: só o Bearer).
  const ok = await page.request.get("/api/v1/ping", { headers: { authorization: `Bearer ${chave}` } });
  expect(ok.status()).toBe(200);
  expect(await ok.json()).toMatchObject({ ok: true, chave: { nome: NOME } });

  // Depois de fechar, a chave completa não aparece mais; só o prefixo e o nome.
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.getByText(NOME)).toBeVisible();
  await expect(page.getByText(chave)).toHaveCount(0);
  // getByText não enxerga o valor de um campo: confere também o HTML inteiro e reabrir o diálogo (nada de chave pronta nele).
  expect(await page.content()).not.toContain(chave);
  expect(await page.content()).not.toContain(chave.slice(chave.indexOf("_", 4) + 1));
  const novaDeNovo = page.getByRole("button", { name: "Nova chave" });
  await aguardarHidratado(novaDeNovo);
  await novaDeNovo.click();
  await expect(page.getByRole("dialog").getByLabel("Nome da chave")).toBeVisible();
  await expect(page.getByRole("dialog").getByLabel("Chave de API")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByText(chave.slice(0, 12) + "…")).toBeVisible();
  // Só o item desta chave (a tela pode ter outras chaves, inclusive as reais do dono).
  await expect(page.getByRole("listitem").filter({ hasText: NOME }).getByText(/último uso/)).toBeVisible();
});

test("desligar a chave vale na hora e a lista mostra a chave como desligada", async ({ page }) => {
  expect(chave).toMatch(FORMATO);
  await entrarEEsperarPainel(page, USUARIO_E2E.login, USUARIO_E2E.senhaNova);
  await page.goto("/configuracoes/integracoes");
  const desligar = page.getByRole("button", { name: `Desligar a chave ${NOME}` });
  await aguardarHidratado(desligar);
  await desligar.click();
  await expect(toast(page, /Chave desligada/)).toBeVisible();
  await expect(page.getByRole("button", { name: `Desligar a chave ${NOME}` })).toHaveCount(0);
  await expect(page.getByRole("listitem").filter({ hasText: NOME }).getByText("Desligada", { exact: true })).toBeVisible();

  const negada = await page.request.get("/api/v1/ping", { headers: { authorization: `Bearer ${chave}` } });
  expect(negada.status()).toBe(401);
});

test("quem não é Dono, nem com Configurações em 'Pode excluir e desfazer', não vê a aba nem abre a página", async ({ page }) => {
  await entrarEEsperarPainel(page, USUARIO_E2E_ESCRITORIO.login, USUARIO_E2E_ESCRITORIO.senha);
  // Com o ajuste, o Escritório entra em Configurações (as outras abas aparecem)...
  await page.goto("/configuracoes/empresa");
  const abas = page.getByRole("navigation", { name: "Seções de configurações" });
  await expect(abas.getByRole("link", { name: "Empresa" })).toBeVisible();
  // ...mas não existe a aba de Integrações...
  await expect(abas.getByRole("link", { name: "Integrações" })).toHaveCount(0);
  // ...e a página direta é negada.
  await page.goto("/configuracoes/integracoes");
  await expect(page.getByRole("heading", { name: SEM_ACESSO })).toBeVisible();
});
