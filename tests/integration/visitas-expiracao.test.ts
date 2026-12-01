import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { criarClientePrisma } from "@/lib/db/criar-cliente";
import { ALFABETO_DO_CODIGO } from "@/lib/dominio/reserva-visita";
import { confirmarVisita } from "@/modules/agenda/confirmacao-visita";
import { expirarVisitasVencidas } from "@/modules/agenda/expiracao-visitas";

import { comConexao, configurarResponsaveisDoAgente, criarUsuarioDeTeste } from "./banco-teste";

/**
 * Fase 8-A4, B7: o job que arruma o estado gravado das reservas de visita vencidas. Banco compartilhado; só toca "Int Exp ..." (cliente,
 * projetos, eventos) e o usuário "int-exp-dest". Nenhum teste espera o relógio: o prazo vencido é gravado no passado.
 */
const PREFIXO = "Int Exp";
const LOGIN_DESTINO = "int-exp-dest";
const prisma = criarClientePrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL);

let destinoId = "";
let clienteId = "";
let restaurarResponsaveis: () => Promise<void>;
let sequencia = 0;
const base = Date.now() % 1_000_000;

async function limpar() {
  await comConexao(async (c) => {
    const clientes = `SELECT id FROM "Cliente" WHERE nome LIKE '${PREFIXO} %'`;
    const projetos = `SELECT id FROM "Projeto" WHERE "clienteId" IN (${clientes})`;
    const eventos = `SELECT id FROM "EventoAgenda" WHERE "projetoId" IN (${projetos})`;
    await c.query(`DELETE FROM "Notificacao" WHERE "chaveUnica" LIKE 'agente:visita:%' AND split_part("chaveUnica", ':', 3) IN (${eventos})`);
    await c.query(`DELETE FROM "Notificacao" WHERE "usuarioId" IN (SELECT id FROM "Usuario" WHERE login = $1)`, [LOGIN_DESTINO]);
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'EventoAgenda' AND "entidadeId" IN (${eventos})`);
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'Projeto' AND "entidadeId" IN (${projetos})`);
    await c.query(`DELETE FROM "EventoAgenda" WHERE id IN (${eventos})`);
    await c.query(`DELETE FROM "HistoricoFaseProjeto" WHERE "projetoId" IN (${projetos})`);
    await c.query(`DELETE FROM "Interacao" WHERE "projetoId" IN (${projetos})`);
    await c.query(`DELETE FROM "Projeto" WHERE "clienteId" IN (${clientes})`);
    await c.query(`DELETE FROM "Cliente" WHERE nome LIKE '${PREFIXO} %'`);
    await c.query(`DELETE FROM "Usuario" WHERE login = $1`, [LOGIN_DESTINO]);
  });
}

beforeAll(async () => {
  await limpar();
  await criarUsuarioDeTeste(LOGIN_DESTINO, "Senha-Int-Exp-1");
  destinoId = await comConexao(async (c) => {
    const id = (await c.query<{ id: string }>(`SELECT id FROM "Usuario" WHERE login = $1`, [LOGIN_DESTINO])).rows[0]!.id;
    await c.query(`UPDATE "Usuario" SET nome = 'Int Exp Responsavel' WHERE id = $1`, [id]);
    return id;
  });
  restaurarResponsaveis = (await configurarResponsaveisDoAgente([destinoId])).restaurar;
  clienteId = (await prisma.cliente.create({ data: { nome: `${PREFIXO} Cliente`, origemDetalhe: PREFIXO }, select: { id: true } })).id;
});

afterAll(async () => {
  await limpar();
  await restaurarResponsaveis();
  await prisma.$disconnect();
});

/** Código de 5 caracteres do alfabeto do contrato, único por contador (o índice único parcial recusa dois pendentes iguais). */
let contadorDeCodigos = (base * 7) % 20_000_000;
function codigoUnico(): string {
  let n = contadorDeCodigos++;
  let codigo = "";
  for (let i = 0; i < 5; i++) {
    codigo = ALFABETO_DO_CODIGO[n % ALFABETO_DO_CODIGO.length] + codigo;
    n = Math.floor(n / ALFABETO_DO_CODIGO.length);
  }
  return codigo;
}

let ordem = 0;
/** Uma visita do agente pendente com o prazo em `expiraEm` (nenhum horário real é ocupado: o dia é de 2031). */
async function pendente(expiraEm: Date, extra: Record<string, unknown> = {}) {
  const projeto = await prisma.projeto.create({ data: { codigo: `P-9999-${base * 100 + sequencia++}`, titulo: `${PREFIXO} projeto ${sequencia}`, clienteId, status: "NOVO_LEAD" }, select: { id: true } });
  const inicio = new Date(Date.UTC(2031, 2, 3 + (ordem % 20), 13 + ordem++, 0));
  const visita = await prisma.eventoAgenda.create({
    data: {
      tipo: "VISITA_TECNICA",
      inicio,
      fim: new Date(inicio.getTime() + 3_600_000),
      projetoId: projeto.id,
      clienteId,
      origem: "AGENTE_WHATSAPP",
      confirmacao: "PENDENTE",
      codigoConfirmacao: codigoUnico(),
      expiraEm,
      statusAtualizadoEm: new Date(expiraEm.getTime() - 3_600_000),
      ...extra,
    },
  });
  return { projetoId: projeto.id, visita };
}
const lerVisita = (id: string) => prisma.eventoAgenda.findUniqueOrThrow({ where: { id } });
const passado = (ms = 60_000) => new Date(Date.now() - ms);
const futuro = (ms = 3_600_000) => new Date(Date.now() + ms);

describe("expirarVisitasVencidas", () => {
  it("arruma o estado gravado: CANCELADO + EXPIRADA, statusAtualizadoEm = o prazo, linha do tempo e aviso ao responsável", async () => {
    const venceu = passado(90_000);
    const { projetoId, visita } = await pendente(venceu);
    const r = await expirarVisitasVencidas(prisma);
    expect(r.expiradas).toBeGreaterThanOrEqual(1);
    expect(r.falhas).toBe(0);

    const depois = await lerVisita(visita.id);
    expect([depois.status, depois.confirmacao]).toEqual(["CANCELADO", "EXPIRADA"]);
    expect(depois.statusAtualizadoEm?.getTime()).toBe(venceu.getTime()); // o instante em que venceu, não o da rodada do job
    expect(await prisma.interacao.count({ where: { projetoId, texto: { contains: "expirou sem confirmação" } } })).toBe(1);
    const sino = await prisma.notificacao.findMany({ where: { usuarioId: destinoId, chaveUnica: { startsWith: `agente:visita:${visita.id}:expirada:` } } });
    expect(sino).toHaveLength(1);
    expect(sino[0]!.link).toBe(`/agenda/${visita.id}`);
    expect(await prisma.logAuditoria.count({ where: { entidade: "EventoAgenda", entidadeId: visita.id, acao: "EXPIRAR_VISITA" } })).toBe(1);
    expect(await prisma.projeto.findUniqueOrThrow({ where: { id: projetoId }, select: { status: true } })).toEqual({ status: "NOVO_LEAD" }); // o job NÃO mexe no projeto
  });

  it("é idempotente: a segunda rodada não muda nada, não duplica interação, aviso nem auditoria", async () => {
    const { projetoId, visita } = await pendente(passado());
    await expirarVisitasVencidas(prisma);
    const antes = await lerVisita(visita.id);
    await expirarVisitasVencidas(prisma);
    await expirarVisitasVencidas(prisma);
    const depois = await lerVisita(visita.id);
    expect(depois.atualizadoEm.getTime()).toBe(antes.atualizadoEm.getTime());
    expect(await prisma.interacao.count({ where: { projetoId, texto: { contains: "expirou sem confirmação" } } })).toBe(1);
    expect(await prisma.notificacao.count({ where: { chaveUnica: { startsWith: `agente:visita:${visita.id}:expirada:` } } })).toBe(1);
    expect(await prisma.logAuditoria.count({ where: { entidade: "EventoAgenda", entidadeId: visita.id, acao: "EXPIRAR_VISITA" } })).toBe(1);
  });

  it("não toca no que está em dia, confirmado, recusado, cancelado nem em visita da equipe", async () => {
    const emDia = await pendente(futuro());
    const confirmada = await pendente(passado(), { confirmacao: "CONFIRMADA", confirmadaEm: passado(120_000) });
    const recusada = await pendente(passado(), { status: "CANCELADO", confirmacao: "RECUSADA", motivoRecusa: "HORARIO_INDISPONIVEL" });
    const cancelada = await pendente(passado(), { status: "CANCELADO", confirmacao: null });
    const daEquipe = await pendente(passado(), { origem: "MANUAL", confirmacao: null, codigoConfirmacao: null, expiraEm: null });
    const exclusa = await pendente(passado(), { deletadoEm: new Date() });
    const antes = await Promise.all([emDia, confirmada, recusada, cancelada, daEquipe, exclusa].map((x) => lerVisita(x.visita.id)));
    await expirarVisitasVencidas(prisma);
    const depois = await Promise.all([emDia, confirmada, recusada, cancelada, daEquipe, exclusa].map((x) => lerVisita(x.visita.id)));
    expect(depois.map((d) => [d.status, d.confirmacao])).toEqual(antes.map((d) => [d.status, d.confirmacao]));
    expect(depois.map((d) => d.atualizadoEm.getTime())).toEqual(antes.map((d) => d.atualizadoEm.getTime()));
  });

  it("confirmar depois do prazo é recusado com a pendente ainda gravada como PENDENTE (sem o job), e depois do job o resultado é o mesmo", async () => {
    const { visita } = await pendente(passado());
    const tela = { via: "TELA" as const, usuario: { id: destinoId, nome: "Int Exp Responsavel" } };
    await expect(prisma.$transaction((tx) => confirmarVisita(tx, visita.id, tela, { ip: null }))).rejects.toMatchObject({ codigo: "VISITA_EXPIRADA" });
    expect((await lerVisita(visita.id)).confirmacao).toBe("PENDENTE"); // o job ainda não rodou: a LEITURA já decide
    await expirarVisitasVencidas(prisma);
    await expect(prisma.$transaction((tx) => confirmarVisita(tx, visita.id, tela, { ip: null }))).rejects.toMatchObject({ codigo: "VISITA_EXPIRADA" });
  });

  it("confirmar e expirar AO MESMO TEMPO: um vence e nunca sobra estado inválido", async () => {
    const tela = { via: "TELA" as const, usuario: { id: destinoId, nome: "Int Exp Responsavel" } };
    const disputas: { id: string }[] = [];
    for (let i = 0; i < 6; i++) {
      // O prazo cai alguns décimos de segundo à frente do relógio do banco: confirmar e o job disputam a fronteira.
      const agoraDoBanco = (await prisma.$queryRaw<{ t: Date }[]>`SELECT now() AS t`)[0]!.t;
      const { visita } = await pendente(new Date(agoraDoBanco.getTime() + 150 + i * 60));
      disputas.push({ id: visita.id });
      await Promise.allSettled([
        new Promise((ok) => setTimeout(ok, i * 40)).then(() => prisma.$transaction((tx) => confirmarVisita(tx, visita.id, tela, { ip: null }))),
        new Promise((ok) => setTimeout(ok, 200 + i * 20)).then(() => expirarVisitasVencidas(prisma)),
      ]);
    }
    await new Promise((ok) => setTimeout(ok, 600));
    await expirarVisitasVencidas(prisma); // garante que as que ainda estavam em dia e já venceram sejam arrumadas
    for (const { id } of disputas) {
      const v = await lerVisita(id);
      const confirmada = v.confirmacao === "CONFIRMADA" && v.status !== "CANCELADO" && v.confirmadaEm !== null;
      const expirada = v.confirmacao === "EXPIRADA" && v.status === "CANCELADO" && v.statusAtualizadoEm?.getTime() === v.expiraEm?.getTime() && v.confirmadaEm === null;
      expect(confirmada || expirada, `${id}: ${v.status}/${v.confirmacao}`).toBe(true);
    }
    // Quem foi confirmado dentro do prazo não pode ter sido expirado depois, e vice-versa: nenhuma visita com as duas marcas.
    expect(await prisma.eventoAgenda.count({ where: { id: { in: disputas.map((d) => d.id) }, confirmacao: "EXPIRADA", confirmadaEm: { not: null } } })).toBe(0);
  });
});
