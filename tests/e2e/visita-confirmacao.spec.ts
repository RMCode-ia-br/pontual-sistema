import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import { config } from "dotenv";
import { Client } from "pg";

import { aguardarHidratado, entrarEEsperarPainel, toast } from "./ajudantes";
import { criarUsuarioDePerfil, prepararUsuarioE2E } from "./banco";
import { apagarOriginalGuardado, guardarOriginal, recuperarDeRodadaInterrompida } from "../contrato/responsaveis-original";
import { ipFalso, USUARIO_E2E, USUARIO_E2E_CAMPO, USUARIO_E2E_ESCRITORIO } from "./dados";

config({ path: ".env.local", quiet: true });

/**
 * Fase 8-A4, B5: a ficha da visita que o agente reservou. O Dono confirma e recusa pela tela (o mesmo serviço da API), "Não vamos atender"
 * encerra o pedido, a reserva com prazo vencido aparece como "Vencida" na hora (sem esperar o job) e o Campo não vê os botões. Só toca
 * "E2E Vis ..." (cliente, projetos, visitas). A lista real de responsáveis do agente é guardada e devolvida (nenhum aviso vai para pessoa real).
 */
test.describe.configure({ mode: "serial" });
test.use({ extraHTTPHeaders: { "x-forwarded-for": ipFalso(162) } });

const PREFIXO = "E2E Vis";
const base = Date.now() % 1_000_000;
let sequencia = 0;
/** Código de 5 caracteres do alfabeto do contrato, único por teste. */
const ALFABETO = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function codigoUnico(): string {
  let n = (base * 11 + sequencia * 977) % 20_000_000;
  let c = "";
  for (let i = 0; i < 5; i++) {
    c = ALFABETO[n % ALFABETO.length] + c;
    n = Math.floor(n / ALFABETO.length);
  }
  return c;
}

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
  const clientes = `SELECT id FROM "Cliente" WHERE nome LIKE '${PREFIXO} %'`;
  const projetos = `SELECT id FROM "Projeto" WHERE "clienteId" IN (${clientes})`;
  const eventos = `SELECT id FROM "EventoAgenda" WHERE "projetoId" IN (${projetos})`;
  await sql(`DELETE FROM "Notificacao" WHERE "chaveUnica" LIKE 'agente:visita:%' AND split_part("chaveUnica", ':', 3) IN (${eventos})`);
  await sql(`DELETE FROM "LogAuditoria" WHERE entidade = 'EventoAgenda' AND "entidadeId" IN (${eventos})`);
  await sql(`DELETE FROM "LogAuditoria" WHERE entidade = 'Projeto' AND "entidadeId" IN (${projetos})`);
  await sql(`DELETE FROM "EventoAgenda" WHERE id IN (${eventos})`);
  await sql(`DELETE FROM "Tarefa" WHERE "projetoId" IN (${projetos})`);
  await sql(`DELETE FROM "HistoricoFaseProjeto" WHERE "projetoId" IN (${projetos})`);
  await sql(`DELETE FROM "Interacao" WHERE "projetoId" IN (${projetos})`);
  await sql(`DELETE FROM "Projeto" WHERE "clienteId" IN (${clientes})`);
  await sql(`DELETE FROM "Cliente" WHERE nome LIKE '${PREFIXO} %'`);
}

let clienteId = "";
let responsaveisOriginais: string[] | null = null;

/** Visita do agente pendente (o dia é de 2032: nenhum horário real é ocupado). `vencida` grava o prazo no passado. */
async function criarVisita(nome: string, opcoes: { vencida?: boolean; dia?: number } = {}) {
  const projetoId = randomUUID();
  await sql(`INSERT INTO "Projeto" ("id","codigo","titulo","clienteId","status","atualizadoEm","ultimaMovimentacaoEm") VALUES ($1,$2,$3,$4,'NOVO_LEAD',now(),now())`, [projetoId, `P-9999-${base * 100 + sequencia++}`, `${PREFIXO} ${nome}`, clienteId]);
  const id = randomUUID();
  const inicio = new Date(Date.UTC(2032, 2, 1 + (opcoes.dia ?? sequencia), 13, 0));
  const codigo = codigoUnico();
  const expira = opcoes.vencida ? new Date(Date.now() - 3_600_000) : new Date(Date.now() + 6 * 3_600_000);
  await sql(
    `INSERT INTO "EventoAgenda" ("id","tipo","inicio","fim","clienteId","projetoId","origem","confirmacao","codigoConfirmacao","expiraEm","statusAtualizadoEm","atualizadoEm") VALUES ($1,'VISITA_TECNICA',$2,$3,$4,$5,'AGENTE_WHATSAPP','PENDENTE',$6,$7,now(),now())`,
    [id, inicio, new Date(inicio.getTime() + 3_600_000), clienteId, projetoId, codigo, expira],
  );
  return { id, projetoId, codigo };
}
const statusDoProjeto = async (id: string) => (await sql<{ status: string }>(`SELECT status FROM "Projeto" WHERE id = $1`, [id]))[0]!.status;

test.beforeAll(async () => {
  await prepararUsuarioE2E({ senhaDefinitiva: true });
  await limpar();
  await recuperarDeRodadaInterrompida(async (q, p) => ({ rows: await sql<Record<string, unknown>>(q, p) }));
  const lido = (await sql<{ ids: string[] | null }>(`SELECT "agenteResponsaveisIds" AS ids FROM "ConfiguracaoEmpresa" WHERE id = 'singleton'`))[0]?.ids ?? [];
  guardarOriginal(lido);
  responsaveisOriginais = lido;
  const dono = (await sql<{ id: string }>(`SELECT id FROM "Usuario" WHERE login = $1`, [USUARIO_E2E.login]))[0]!.id;
  await sql(`UPDATE "ConfiguracaoEmpresa" SET "agenteResponsaveisIds" = $1::text[] WHERE id = 'singleton'`, [[dono]]);
  await criarUsuarioDePerfil(USUARIO_E2E_ESCRITORIO, "ESCRITORIO");
  await criarUsuarioDePerfil(USUARIO_E2E_CAMPO, "CAMPO");
  clienteId = randomUUID();
  await sql(`INSERT INTO "Cliente" ("id","nome","origemDetalhe","atualizadoEm") VALUES ($1,$2,$3,now())`, [clienteId, `${PREFIXO} Cliente`, PREFIXO]);
});

test.afterAll(async () => {
  await limpar();
  if (responsaveisOriginais !== null) {
    await sql(`UPDATE "ConfiguracaoEmpresa" SET "agenteResponsaveisIds" = $1::text[] WHERE id = 'singleton'`, [responsaveisOriginais]);
    apagarOriginalGuardado();
  }
});

test("o Dono vê o código e o prazo, confirma pela tela e o projeto vira Visita agendada", async ({ page }) => {
  const v = await criarVisita("confirma");
  await entrarEEsperarPainel(page, USUARIO_E2E.login, USUARIO_E2E.senhaNova);
  await page.goto(`/agenda/${v.id}`);
  const painel = page.getByRole("region", { name: "Confirmação da visita" });
  await expect(painel).toBeVisible();
  await expect(painel.getByText("Reserva do agente, aguardando confirmação.")).toBeVisible();
  await expect(painel.getByText(v.codigo)).toBeVisible();
  await expect(painel.getByText(/A reserva vale até/)).toBeVisible();
  // Antes da decisão não há os botões comuns "Confirmar" (do cliente), "Visita realizada" nem "Não compareceu": só o painel decide.
  await expect(page.getByRole("button", { name: "Visita realizada" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Não compareceu" })).toHaveCount(0);

  const confirmar = painel.getByRole("button", { name: "Confirmar visita" });
  await aguardarHidratado(confirmar);
  await confirmar.click();
  await expect(toast(page, "Visita confirmada.")).toBeVisible();
  await expect(painel.getByText(/Confirmada por .+ pela tela/)).toBeVisible();
  await expect(painel.getByRole("button", { name: "Confirmar visita" })).toHaveCount(0);
  expect(await statusDoProjeto(v.projetoId)).toBe("VISITA_AGENDADA");
});

test("reserva com o prazo vencido aparece como 'Vencida' na hora, sem botões de decisão", async ({ page }) => {
  const v = await criarVisita("vencida", { vencida: true });
  await entrarEEsperarPainel(page, USUARIO_E2E.login, USUARIO_E2E.senhaNova);
  await page.goto(`/agenda/${v.id}`);
  const painel = page.getByRole("region", { name: "Confirmação da visita" });
  await expect(painel.getByText("Reserva vencida.")).toBeVisible();
  await expect(painel.getByText(/O horário já foi liberado/)).toBeVisible();
  await expect(page.getByText("Vencida", { exact: true })).toBeVisible(); // o selo ao lado da situação
  await expect(painel.getByRole("button", { name: "Confirmar visita" })).toHaveCount(0);
  await expect(painel.getByRole("button", { name: "Não vamos atender" })).toHaveCount(0);
  // O job não rodou: o estado gravado ainda é "pendente"; a tela lê pela mesma regra da API.
  expect((await sql<{ confirmacao: string }>(`SELECT confirmacao FROM "EventoAgenda" WHERE id = $1`, [v.id]))[0]!.confirmacao).toBe("PENDENTE");
});

test("'Horário indisponível' recusa e libera o horário sem mexer no pedido; 'Não vamos atender' ENCERRA o pedido", async ({ page }) => {
  const a = await criarVisita("horario");
  const b = await criarVisita("sem atender");
  await entrarEEsperarPainel(page, USUARIO_E2E.login, USUARIO_E2E.senhaNova);

  await page.goto(`/agenda/${a.id}`);
  const botaoA = page.getByRole("region", { name: "Confirmação da visita" }).getByRole("button", { name: "Horário indisponível" });
  await aguardarHidratado(botaoA);
  await botaoA.click();
  await expect(toast(page, /Visita recusada: o horário foi liberado e o pedido continua aberto/)).toBeVisible();
  await expect(page.getByRole("region", { name: "Confirmação da visita" }).getByText(/Recusada: horário indisponível/)).toBeVisible();
  expect(await statusDoProjeto(a.projetoId)).toBe("NOVO_LEAD");

  await page.goto(`/agenda/${b.id}`);
  const botaoB = page.getByRole("region", { name: "Confirmação da visita" }).getByRole("button", { name: "Não vamos atender" });
  await aguardarHidratado(botaoB);
  await botaoB.click();
  const dialogo = page.getByRole("alertdialog");
  await expect(dialogo.getByText(/ENCERRADO/)).toBeVisible();
  await dialogo.getByRole("button", { name: "Não vamos atender" }).click();
  await expect(toast(page, /pedido encerrado \(perdido: Não atendemos\)/)).toBeVisible();
  await expect(page.getByRole("region", { name: "Confirmação da visita" }).getByText(/Recusada: não vamos atender/)).toBeVisible();
  expect(await statusDoProjeto(b.projetoId)).toBe("PERDIDO");
});

test("o Escritório vê os botões; o Campo vê o painel mas NÃO os botões", async ({ page }) => {
  const v = await criarVisita("perfis");

  await entrarEEsperarPainel(page, USUARIO_E2E_ESCRITORIO.login, USUARIO_E2E_ESCRITORIO.senha);
  await page.goto(`/agenda/${v.id}`);
  const painel = page.getByRole("region", { name: "Confirmação da visita" });
  await expect(painel.getByRole("button", { name: "Confirmar visita" })).toBeVisible();
  await expect(painel.getByRole("button", { name: "Horário indisponível" })).toBeVisible();
  await page.context().clearCookies();

  await entrarEEsperarPainel(page, USUARIO_E2E_CAMPO.login, USUARIO_E2E_CAMPO.senha);
  await page.goto(`/agenda/${v.id}`);
  await expect(painel.getByText("Reserva do agente, aguardando confirmação.")).toBeVisible();
  await expect(painel.getByText("Quem confirma ou recusa é o Dono/Gestão ou o Escritório.")).toBeVisible();
  await expect(painel.getByRole("button", { name: "Confirmar visita" })).toHaveCount(0);
  await expect(painel.getByRole("button", { name: "Não vamos atender" })).toHaveCount(0);
  expect((await sql<{ confirmacao: string }>(`SELECT confirmacao FROM "EventoAgenda" WHERE id = $1`, [v.id]))[0]!.confirmacao).toBe("PENDENTE");
});
