import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { atorDeUsuario } from "@/lib/ator";
import { criarClientePrisma } from "@/lib/db/criar-cliente";
import { ALFABETO_DO_CODIGO } from "@/lib/dominio/reserva-visita";
import { confirmarVisita, recusarVisita } from "@/modules/agenda/confirmacao-visita";
import { definirTelefoneDoResponsavel, salvarAgendaDoAgente } from "@/modules/integracoes/servico";
import { agendaDoAgenteSchema } from "@/modules/integracoes/schemas";

import { comConexao, configurarResponsaveisDoAgente, criarUsuarioDeTeste } from "./banco-teste";

/**
 * Fase 8-A4, B5: confirmar e recusar PELA TELA (o mesmo serviço da API), o celular do responsável e a agenda do agente em Configurações >
 * Integrações. Banco compartilhado; só toca "Int Tela ..." (cliente, projetos, eventos) e o usuário "int-tela-dest" (celular FALSO). A
 * agenda e o telefone da empresa em Configurações são guardados e devolvidos (nunca ficam alterados).
 */
const PREFIXO = "Int Tela";
const LOGIN = "int-tela-dest";
const TELEFONE_FALSO = "5522900000021";
const NUMERO_DA_EMPRESA_FALSO = "5522900000022";
const prisma = criarClientePrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL);

let usuarioId = "";
let clienteId = "";
let restaurarResponsaveis: () => Promise<void>;
let sequencia = 0;
const base = Date.now() % 1_000_000;
const ator = atorDeUsuario({ id: `int-tela-${base}`, nome: "Int Tela Dono" });
const tela = () => ({ via: "TELA" as const, usuario: { id: usuarioId, nome: "Int Tela Responsavel" } });

type Original = { almocoInicio: string | null; almocoFim: string | null; visitaPassoMin: number; visitaAntecedenciaMin: number | null; visitaFolgaMinimaMin: number; limiteFotosPedido: number; telefone: string | null; whatsapp: string | null };
let original: Original;

async function limpar() {
  await comConexao(async (c) => {
    const clientes = `SELECT id FROM "Cliente" WHERE nome LIKE '${PREFIXO} %'`;
    const projetos = `SELECT id FROM "Projeto" WHERE "clienteId" IN (${clientes})`;
    const eventos = `SELECT id FROM "EventoAgenda" WHERE "projetoId" IN (${projetos})`;
    await c.query(`DELETE FROM "Notificacao" WHERE "chaveUnica" LIKE 'agente:visita:%' AND split_part("chaveUnica", ':', 3) IN (${eventos})`);
    await c.query(`DELETE FROM "Notificacao" WHERE "usuarioId" IN (SELECT id FROM "Usuario" WHERE login = $1)`, [LOGIN]);
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'EventoAgenda' AND "entidadeId" IN (${eventos})`);
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'Projeto' AND "entidadeId" IN (${projetos})`);
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'Usuario' AND "entidadeId" IN (SELECT id FROM "Usuario" WHERE login = $1)`, [LOGIN]);
    await c.query(`DELETE FROM "EventoAgenda" WHERE id IN (${eventos})`);
    await c.query(`DELETE FROM "Tarefa" WHERE "projetoId" IN (${projetos})`);
    await c.query(`DELETE FROM "HistoricoFaseProjeto" WHERE "projetoId" IN (${projetos})`);
    await c.query(`DELETE FROM "Interacao" WHERE "projetoId" IN (${projetos})`);
    await c.query(`DELETE FROM "Projeto" WHERE "clienteId" IN (${clientes})`);
    await c.query(`DELETE FROM "Cliente" WHERE nome LIKE '${PREFIXO} %'`);
    await c.query(`DELETE FROM "Usuario" WHERE login = $1`, [LOGIN]);
  });
}

const lerConfig = async (): Promise<Original> =>
  (await prisma.configuracaoEmpresa.findUniqueOrThrow({ where: { id: "singleton" }, select: { almocoInicio: true, almocoFim: true, visitaPassoMin: true, visitaAntecedenciaMin: true, visitaFolgaMinimaMin: true, limiteFotosPedido: true, telefone: true, whatsapp: true } })) as Original;
const devolverConfig = () => prisma.configuracaoEmpresa.update({ where: { id: "singleton" }, data: { ...original } });

beforeAll(async () => {
  await limpar();
  await criarUsuarioDeTeste(LOGIN, "Senha-Int-Tela-1");
  usuarioId = await comConexao(async (c) => {
    const id = (await c.query<{ id: string }>(`SELECT id FROM "Usuario" WHERE login = $1`, [LOGIN])).rows[0]!.id;
    await c.query(`UPDATE "Usuario" SET nome = 'Int Tela Responsavel' WHERE id = $1`, [id]);
    return id;
  });
  restaurarResponsaveis = (await configurarResponsaveisDoAgente([usuarioId])).restaurar;
  clienteId = (await prisma.cliente.create({ data: { nome: `${PREFIXO} Cliente`, origemDetalhe: PREFIXO }, select: { id: true } })).id;
  original = await lerConfig();
});

afterAll(async () => {
  await devolverConfig(); // a agenda e os números da empresa do dono voltam exatamente como estavam
  await limpar();
  await restaurarResponsaveis();
  await prisma.$disconnect();
});

let contador = (base * 3) % 20_000_000;
function codigoUnico(): string {
  let n = contador++;
  let codigo = "";
  for (let i = 0; i < 5; i++) {
    codigo = ALFABETO_DO_CODIGO[n % ALFABETO_DO_CODIGO.length] + codigo;
    n = Math.floor(n / ALFABETO_DO_CODIGO.length);
  }
  return codigo;
}
let ordem = 0;
async function pendente(extraDoProjeto: Record<string, unknown> = {}) {
  const projeto = await prisma.projeto.create({ data: { codigo: `P-9999-${base * 100 + sequencia++}`, titulo: `${PREFIXO} projeto ${sequencia}`, clienteId, status: "NOVO_LEAD", ...extraDoProjeto }, select: { id: true } });
  const inicio = new Date(Date.UTC(2031, 5, 2 + (ordem % 25), 13 + (ordem++ % 6), 0));
  const visita = await prisma.eventoAgenda.create({
    data: { tipo: "VISITA_TECNICA", inicio, fim: new Date(inicio.getTime() + 3_600_000), projetoId: projeto.id, clienteId, origem: "AGENTE_WHATSAPP", confirmacao: "PENDENTE", codigoConfirmacao: codigoUnico(), expiraEm: new Date(Date.now() + 3_600_000), statusAtualizadoEm: new Date() },
  });
  return { projetoId: projeto.id, visita };
}

describe("confirmar e recusar PELA TELA (mesmo serviço da API)", () => {
  it("confirmar: sem código nem telefone; grava a via TELA e quem confirmou; o projeto vira Visita agendada", async () => {
    const { projetoId, visita } = await pendente();
    const r = await prisma.$transaction((tx) => confirmarVisita(tx, visita.id, tela(), { ip: null }));
    expect(r.status).toBe("CONFIRMADA");
    const e = await prisma.eventoAgenda.findUniqueOrThrow({ where: { id: visita.id } });
    expect([e.confirmacao, e.confirmadaVia, e.decididaPorId, e.decididaTelefone]).toEqual(["CONFIRMADA", "TELA", usuarioId, null]);
    expect((await prisma.projeto.findUniqueOrThrow({ where: { id: projetoId } })).status).toBe("VISITA_AGENDADA");
    expect(await prisma.interacao.count({ where: { projetoId, texto: { contains: "confirmada por Int Tela Responsavel (pela tela)" } } })).toBe(1);
    expect(await prisma.logAuditoria.count({ where: { entidade: "EventoAgenda", entidadeId: visita.id, acao: "CONFIRMAR_VISITA", usuarioId } })).toBe(1);
    // Confirmar de novo pela tela: a mesma visita, sem duplicar nada.
    const de_novo = await prisma.$transaction((tx) => confirmarVisita(tx, visita.id, tela(), { ip: null }));
    expect(de_novo).toEqual(r);
    expect(await prisma.logAuditoria.count({ where: { entidade: "EventoAgenda", entidadeId: visita.id, acao: "CONFIRMAR_VISITA" } })).toBe(1);
  });

  it("Não vamos atender, em projeto inicial: ENCERRA o pedido (Perdido, Não atendemos); Horário indisponível NUNCA encerra", async () => {
    const a = await pendente();
    await prisma.$transaction((tx) => recusarVisita(tx, a.visita.id, tela(), "NAO_ATENDEMOS", { ip: null }));
    const p = await prisma.projeto.findUniqueOrThrow({ where: { id: a.projetoId }, select: { status: true, motivoPerda: { select: { nome: true } } } });
    expect([p.status, p.motivoPerda?.nome]).toEqual(["PERDIDO", "Não atendemos"]);
    const e = await prisma.eventoAgenda.findUniqueOrThrow({ where: { id: a.visita.id } });
    expect([e.status, e.confirmacao, e.motivoRecusa, e.confirmadaVia, e.decididaPorId]).toEqual(["CANCELADO", "RECUSADA", "NAO_ATENDEMOS", "TELA", usuarioId]);

    const b = await pendente();
    await prisma.$transaction((tx) => recusarVisita(tx, b.visita.id, tela(), "HORARIO_INDISPONIVEL", { ip: null }));
    expect((await prisma.projeto.findUniqueOrThrow({ where: { id: b.projetoId } })).status).toBe("NOVO_LEAD");
  });

  it("depois do prazo a tela recebe a mesma recusa do contrato (VISITA_EXPIRADA), sem esperar o job", async () => {
    const { visita } = await pendente();
    await prisma.eventoAgenda.update({ where: { id: visita.id }, data: { expiraEm: new Date(Date.now() - 60_000) } });
    await expect(prisma.$transaction((tx) => confirmarVisita(tx, visita.id, tela(), { ip: null }))).rejects.toMatchObject({ codigo: "VISITA_EXPIRADA" });
    await expect(prisma.$transaction((tx) => recusarVisita(tx, visita.id, tela(), "NAO_ATENDEMOS", { ip: null }))).rejects.toMatchObject({ codigo: "VISITA_EXPIRADA" });
  });
});

describe("Integrações: celular do responsável", () => {
  const comTx = <T>(fn: Parameters<typeof prisma.$transaction>[0] extends (tx: infer Tx) => unknown ? (tx: Tx) => Promise<T> : never) => prisma.$transaction(fn as never) as Promise<T>;

  it("guarda só os dígitos com 55 (aceita máscara, com e sem 55), apaga com campo vazio e a auditoria nunca leva o número", async () => {
    for (const digitado of ["(22) 90000-0021", "22900000021", "5522900000021", "+55 22 90000-0021"]) {
      await comTx((tx) => definirTelefoneDoResponsavel(tx, ator, usuarioId, digitado, null));
      expect((await prisma.usuario.findUniqueOrThrow({ where: { id: usuarioId } })).telefone, digitado).toBe(TELEFONE_FALSO);
    }
    const logs = await prisma.logAuditoria.findMany({ where: { entidade: "Usuario", entidadeId: usuarioId } });
    expect(logs.length).toBeGreaterThan(0);
    expect(JSON.stringify(logs)).not.toContain("900000021");
    await comTx((tx) => definirTelefoneDoResponsavel(tx, ator, usuarioId, "   ", null));
    expect((await prisma.usuario.findUniqueOrThrow({ where: { id: usuarioId } })).telefone).toBeNull();
  });

  it("recusa número inválido, usuário inativo e o número da EMPRESA/agente (o celular tem de ser o da pessoa)", async () => {
    await expect(comTx((tx) => definirTelefoneDoResponsavel(tx, ator, usuarioId, "123", null))).rejects.toThrow(/celular brasileiro/);
    await expect(comTx((tx) => definirTelefoneDoResponsavel(tx, ator, "nao-existe", TELEFONE_FALSO, null))).rejects.toThrow(/usuário ativo/);
    try {
      if (!original.whatsapp) await prisma.configuracaoEmpresa.update({ where: { id: "singleton" }, data: { whatsapp: NUMERO_DA_EMPRESA_FALSO } });
      const daEmpresa = (await lerConfig()).whatsapp!;
      await expect(comTx((tx) => definirTelefoneDoResponsavel(tx, ator, usuarioId, daEmpresa, null))).rejects.toThrow(/número da empresa/);
      expect((await prisma.usuario.findUniqueOrThrow({ where: { id: usuarioId } })).telefone).toBeNull(); // nada foi gravado
    } finally {
      await prisma.configuracaoEmpresa.update({ where: { id: "singleton" }, data: { whatsapp: original.whatsapp } });
    }
  });
});

describe("Integrações: agenda do agente", () => {
  const comTx = <T>(fn: (tx: Parameters<Parameters<typeof prisma.$transaction>[0] & ((tx: never) => unknown)>[0]) => Promise<T>) => prisma.$transaction(fn as never) as Promise<T>;
  const dados = (extra: Record<string, unknown> = {}) => agendaDoAgenteSchema.parse({ almocoInicio: "12:00", almocoFim: "13:00", passoMin: 30, antecedenciaMin: 90, folgaMinimaMin: 60, limiteFotosPedido: 8, ...extra });

  it("salva, audita o antes e o depois e a configuração do dono é devolvida no fim", async () => {
    const config = await lerConfig();
    // O expediente da semana vem de Configurações; o almoço de teste fica dentro dele (ou o teste usa o do dono).
    const ini = (await prisma.configuracaoEmpresa.findUniqueOrThrow({ where: { id: "singleton" }, select: { horarioSemanaInicio: true, horarioSemanaFim: true } }));
    expect(ini.horarioSemanaInicio).toBeTruthy();
    try {
      await comTx((tx) => salvarAgendaDoAgente(tx as never, ator, dados(), null));
      const depois = await lerConfig();
      expect([depois.almocoInicio, depois.almocoFim, depois.visitaPassoMin, depois.visitaAntecedenciaMin, depois.visitaFolgaMinimaMin, depois.limiteFotosPedido]).toEqual(["12:00", "13:00", 30, 90, 60, 8]);
      const log = await prisma.logAuditoria.findFirst({ where: { entidade: "ConfiguracaoEmpresa", entidadeId: "singleton", acao: "ATUALIZAR" }, orderBy: { criadoEm: "desc" } });
      expect(JSON.stringify(log?.antes)).toContain(String(config.visitaPassoMin));
      expect(JSON.stringify(log?.depois)).toContain("12:00");
      // Antecedência vazia = "dia útil seguinte"; sem almoço = sem pausa.
      await comTx((tx) => salvarAgendaDoAgente(tx as never, ator, dados({ antecedenciaMin: null, almocoInicio: null, almocoFim: null }), null));
      const vazia = await lerConfig();
      expect([vazia.visitaAntecedenciaMin, vazia.almocoInicio, vazia.almocoFim]).toEqual([null, null, null]);
    } finally {
      await devolverConfig();
    }
    expect(await lerConfig()).toEqual(config);
  });

  it("recusa almoço fora do expediente e valores fora da faixa (o schema e o CHECK do banco concordam)", async () => {
    await expect(comTx((tx) => salvarAgendaDoAgente(tx as never, ator, dados({ almocoInicio: "05:00", almocoFim: "06:00" }), null))).rejects.toThrow(/dentro do expediente/);
    for (const ruim of [{ passoMin: 5 }, { passoMin: 500 }, { folgaMinimaMin: -1 }, { limiteFotosPedido: 0 }, { limiteFotosPedido: 31 }, { antecedenciaMin: -3 }, { passoMin: 1.5 }, { almocoInicio: "11:30", almocoFim: null }, { almocoInicio: "13:30", almocoFim: "11:30" }, { intruso: 1 }]) {
      expect(agendaDoAgenteSchema.safeParse({ almocoInicio: "12:00", almocoFim: "13:00", passoMin: 30, antecedenciaMin: 90, folgaMinimaMin: 60, limiteFotosPedido: 8, ...ruim }).success, JSON.stringify(ruim)).toBe(false);
    }
    expect(await lerConfig()).toEqual(original); // nada foi gravado
  });
});
