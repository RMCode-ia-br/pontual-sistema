import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Revisão sênior da 8-A4: cada teste abaixo existe porque uma correção da revisão precisa de prova que FALHE sem ela.
// As Server Actions pedem sessão e usam recursos do Next: simulados. O banco é o REAL (compartilhado), só com registros "Int Rev8".
const estado = vi.hoisted(() => ({
  usuario: { id: "", nome: "Int Rev8 Usuario", login: "int-rev8", email: null as string | null, papel: "ADMIN", ajustesPermissao: null as unknown, precisaTrocarSenha: false },
  falharFase: false,
}));
vi.mock("@/lib/auth/sessao", () => ({
  exigirSessao: vi.fn(async () => estado.usuario),
  obterUsuarioAtual: vi.fn(async () => estado.usuario),
  sessaoParaApi: vi.fn(async () => estado.usuario),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.157" }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), updateTag: vi.fn(), unstable_cache: <T extends (...a: never[]) => unknown>(fn: T) => fn }));
// A corrida de fase (outro usuário mexeu no projeto ao mesmo tempo) é simulada: `mudarFaseDoProjeto` lança ErroNegocio quando `falharFase` está ligado.
vi.mock("@/modules/projetos/servico", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/modules/projetos/servico")>();
  const { ErroNegocio } = await import("@/lib/acoes");
  return {
    ...real,
    mudarFaseDoProjeto: (...args: Parameters<typeof real.mudarFaseDoProjeto>) => (estado.falharFase ? Promise.reject(new ErroNegocio("Simulado: o projeto mudou de fase.")) : real.mudarFaseDoProjeto(...args)),
  };
});

import { criarClientePrisma } from "@/lib/db/criar-cliente";
import { somarDias } from "@/lib/dominio/calendario";
import { limitesDoDia } from "@/lib/dominio/agenda";
import { ALFABETO_DO_CODIGO } from "@/lib/dominio/reserva-visita";
import { dataLocalDoInstante, instanteParaInputDataHora } from "@/lib/formatadores";
import { confirmarVisitaPelaTela, recusarVisitaPelaTela } from "@/modules/agenda/actions/confirmacao";
import { editarEvento, excluirEvento, mudarSituacaoDoEvento } from "@/modules/agenda/actions/eventos";
import { confirmarVisita, recusarVisita } from "@/modules/agenda/confirmacao-visita";
import { proximaVisitaDoProjeto } from "@/modules/agenda/queries";
import { listarVisitas } from "@/modules/agente/servico-visitas";
import { resumoComercial } from "@/modules/comercial/resumo";

import { comConexao, criarUsuarioDeTeste } from "./banco-teste";

const PREFIXO = "Int Rev8";
const LOGIN = "int-rev8";
const prisma = criarClientePrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL);

let clienteId = "";
let sequencia = 0;
const base = Date.now() % 1_000_000;

async function limpar() {
  await comConexao(async (c) => {
    const clientes = `SELECT id FROM "Cliente" WHERE nome LIKE '${PREFIXO} %'`;
    const projetos = `SELECT id FROM "Projeto" WHERE "clienteId" IN (${clientes})`;
    const eventos = `SELECT id FROM "EventoAgenda" WHERE "projetoId" IN (${projetos})`;
    await c.query(`DELETE FROM "LogAuditoria" WHERE (entidade = 'EventoAgenda' AND "entidadeId" IN (${eventos})) OR (entidade = 'Projeto' AND "entidadeId" IN (${projetos}))`);
    await c.query(`DELETE FROM "Notificacao" WHERE "usuarioId" IN (SELECT id FROM "Usuario" WHERE login = $1)`, [LOGIN]);
    await c.query(`DELETE FROM "Tarefa" WHERE "projetoId" IN (${projetos})`);
    await c.query(`DELETE FROM "EventoAgenda" WHERE id IN (${eventos})`);
    await c.query(`DELETE FROM "Interacao" WHERE "projetoId" IN (${projetos})`);
    await c.query(`DELETE FROM "HistoricoFaseProjeto" WHERE "projetoId" IN (${projetos})`);
    await c.query(`DELETE FROM "Projeto" WHERE "clienteId" IN (${clientes})`);
    await c.query(`DELETE FROM "Cliente" WHERE nome LIKE '${PREFIXO} %'`);
    await c.query(`DELETE FROM "Usuario" WHERE login = $1`, [LOGIN]);
  });
}

beforeAll(async () => {
  await limpar();
  await criarUsuarioDeTeste(LOGIN, "Senha-Int-Rev8-1");
  estado.usuario.id = await comConexao(async (c) => (await c.query<{ id: string }>(`SELECT id FROM "Usuario" WHERE login = $1`, [LOGIN])).rows[0]!.id);
  clienteId = (await prisma.cliente.create({ data: { nome: `${PREFIXO} Cliente`, origemDetalhe: PREFIXO }, select: { id: true } })).id;
});

afterAll(async () => {
  estado.falharFase = false;
  await limpar();
  await prisma.$disconnect();
});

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

const novoProjeto = (status: "NOVO_LEAD" | "ELABORANDO_PROPOSTA" = "NOVO_LEAD") =>
  prisma.projeto.create({ data: { codigo: `P-9999-${base * 100 + sequencia++}`, titulo: `${PREFIXO} projeto ${sequencia}`, clienteId, status }, select: { id: true } }).then((p) => p.id);

let ordem = 0;
type Opcoes = { doAgente?: boolean; confirmacao?: "PENDENTE" | "CONFIRMADA"; vencida?: boolean; inicio?: Date; projetoId?: string };
/** Uma visita (do agente ou da equipe). O dia é de 2034 (nenhum horário real é ocupado), salvo quando o teste pede `inicio`. */
async function visita(o: Opcoes = {}) {
  const projetoId = o.projetoId ?? (await novoProjeto());
  const inicio = o.inicio ?? new Date(Date.UTC(2034, 2, 1 + (ordem % 25), 13 + (ordem++ % 5), 0));
  const doAgente = o.doAgente ?? true;
  const confirmacao = doAgente ? (o.confirmacao ?? "PENDENTE") : null;
  const e = await prisma.eventoAgenda.create({
    data: {
      tipo: "VISITA_TECNICA",
      inicio,
      fim: new Date(inicio.getTime() + 3_600_000),
      projetoId,
      clienteId,
      status: "AGENDADO",
      origem: doAgente ? "AGENTE_WHATSAPP" : "MANUAL",
      confirmacao,
      codigoConfirmacao: doAgente ? codigoUnico() : null,
      expiraEm: confirmacao === "PENDENTE" ? new Date(Date.now() + (o.vencida ? -3_600_000 : 6 * 3_600_000)) : null,
      statusAtualizadoEm: doAgente ? new Date(Date.now() - 3_600_000) : null,
    },
  });
  return { id: e.id, projetoId, inicio };
}

const ler = (id: string) => prisma.eventoAgenda.findUniqueOrThrow({ where: { id } });
const statusDoProjeto = async (id: string) => (await prisma.projeto.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
const comoAdmin = () => Object.assign(estado.usuario, { papel: "ADMIN", ajustesPermissao: null });
/** Escritório com o módulo Comercial sem acesso: confirma e recusa visita (Agenda), mas NÃO pode alterar o projeto (`can(editar, projeto)`). */
const semComercial = () => Object.assign(estado.usuario, { papel: "ESCRITORIO", ajustesPermissao: { modulos: { COMERCIAL: { nivel: "SEM_ACESSO" } } } });
const quem = () => ({ via: "TELA" as const, usuario: { id: estado.usuario.id, nome: estado.usuario.nome } });

function formulario(e: { id: string; projetoId: string; inicio: Date }, troca: Record<string, string> = {}): FormData {
  const f = new FormData();
  const campos: Record<string, string> = { id: e.id, tipo: "VISITA_TECNICA", inicio: instanteParaInputDataHora(e.inicio), duracaoMin: "60", projetoId: e.projetoId, clienteId, local: "Rua de Teste, 10", confirmarAvisos: "1", ...troca };
  for (const [k, v] of Object.entries(campos)) f.set(k, v);
  return f;
}

/**
 * Segura o bloqueio `chave` numa conexão à parte, dispara a ação e confere se ela ficou ESPERANDO (1,5 s) até o bloqueio ser solto. Sem o
 * `pg_advisory_xact_lock` na ação, ela termina na hora: é assim que o teste prova a trava.
 */
async function comTravaSegurada<T>(chave: string, acao: () => Promise<T>): Promise<{ resultado: T; esperou: boolean }> {
  return comConexao(async (c) => {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1::text))", [chave]);
    let terminou = false;
    const andamento = acao().then((r) => {
      terminou = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 1500));
    const esperou = !terminou;
    await c.query("COMMIT");
    return { resultado: await andamento, esperou };
  });
}

describe("(a) ações manuais da agenda sobre a visita do agente: a regra e a trava", () => {
  it("editar: horário de reserva PENDENTE e troca de projeto são recusados e nada muda no banco", async () => {
    comoAdmin();
    const pendente = await visita({ confirmacao: "PENDENTE" });
    const r1 = await editarEvento(null, formulario(pendente, { inicio: instanteParaInputDataHora(new Date(pendente.inicio.getTime() + 2 * 3_600_000)) }));
    expect(r1.ok).toBe(false);
    expect((await ler(pendente.id)).inicio.getTime()).toBe(pendente.inicio.getTime());

    const confirmada = await visita({ confirmacao: "CONFIRMADA" });
    const outroProjeto = await novoProjeto();
    const r2 = await editarEvento(null, formulario(confirmada, { projetoId: outroProjeto }));
    expect(r2.ok).toBe(false);
    expect((await ler(confirmada.id)).projetoId).toBe(confirmada.projetoId);

    // Editar só o texto de uma reserva pendente continua permitido.
    expect((await editarEvento(null, formulario(pendente, { local: "Outro endereço, 20" }))).ok).toBe(true);
  });

  it("mudar situação: reserva PENDENTE só aceita CANCELADO; a confirmada segue livre", async () => {
    comoAdmin();
    const pendente = await visita({ confirmacao: "PENDENTE" });
    const r = await mudarSituacaoDoEvento({ id: pendente.id, status: "CONFIRMADO" });
    expect(r.ok).toBe(false);
    expect((await ler(pendente.id)).status).toBe("AGENDADO");
    expect((await mudarSituacaoDoEvento({ id: pendente.id, status: "CANCELADO" })).ok).toBe(true);
    expect((await ler(pendente.id)).confirmacao).toBeNull();

    const confirmada = await visita({ confirmacao: "CONFIRMADA" });
    expect((await mudarSituacaoDoEvento({ id: confirmada.id, status: "REALIZADO" })).ok).toBe(true);
  });

  it("editar, mudar situação e excluir ESPERAM o bloqueio da visita (e a edição de horário também o da agenda de visitas)", async () => {
    comoAdmin();
    const v1 = await visita({ confirmacao: "CONFIRMADA" });
    const editar = await comTravaSegurada(`visita:${v1.id}`, () => editarEvento(null, formulario(v1, { local: "Endereço travado" })));
    expect(editar.esperou, "editar não esperou o bloqueio da visita").toBe(true);
    expect(editar.resultado.ok).toBe(true);

    const v2 = await visita({ confirmacao: "CONFIRMADA" });
    const agenda = await comTravaSegurada("agenda-visitas", () => editarEvento(null, formulario(v2, { local: "Endereço travado 2" })));
    expect(agenda.esperou, "editar visita técnica não esperou o bloqueio da agenda de visitas").toBe(true);
    expect(agenda.resultado.ok).toBe(true);

    const v3 = await visita({ confirmacao: "CONFIRMADA" });
    const situacao = await comTravaSegurada(`visita:${v3.id}`, () => mudarSituacaoDoEvento({ id: v3.id, status: "REALIZADO" }));
    expect(situacao.esperou, "mudar situação não esperou o bloqueio da visita").toBe(true);
    expect(situacao.resultado.ok).toBe(true);

    const v4 = await visita({ confirmacao: "CONFIRMADA" });
    const exclusao = await comTravaSegurada(`visita:${v4.id}`, () => excluirEvento(v4.id));
    expect(exclusao.esperou, "excluir não esperou o bloqueio da visita").toBe(true);
    expect(exclusao.resultado.ok).toBe(true);

    // Controle: o bloqueio de OUTRA visita não segura a exclusão (a espera acima vem do bloqueio certo, não de lentidão).
    const v5 = await visita({ confirmacao: "CONFIRMADA" });
    const controle = await comTravaSegurada(`visita:outra-${v5.id}`, () => excluirEvento(v5.id));
    expect(controle.esperou).toBe(false);
  }, 60_000);
});

describe("(b) confirmar e recusar pela tela sem a permissão de editar projeto", () => {
  it("confirma a visita, mas NÃO move o funil; com a permissão, move (controle)", async () => {
    semComercial();
    const v = await visita({ confirmacao: "PENDENTE" });
    const r = await confirmarVisitaPelaTela({ id: v.id });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect((await ler(v.id)).confirmacao).toBe("CONFIRMADA");
    expect(await statusDoProjeto(v.projetoId)).toBe("NOVO_LEAD");

    comoAdmin();
    const c = await visita({ confirmacao: "PENDENTE" });
    expect((await confirmarVisitaPelaTela({ id: c.id })).ok).toBe(true);
    expect(await statusDoProjeto(c.projetoId)).toBe("VISITA_AGENDADA");
  });

  it("recusa 'Não vamos atender' libera a visita, mas NÃO encerra o pedido e diz isso; com a permissão, encerra (controle)", async () => {
    semComercial();
    const v = await visita({ confirmacao: "PENDENTE" });
    const r = await recusarVisitaPelaTela({ id: v.id, motivo: "NAO_ATENDEMOS" });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (r.ok) {
      expect(r.dados?.pedidoEncerrado).toBe(false);
      expect(r.mensagem).toMatch(/permissão/);
    }
    expect((await ler(v.id)).confirmacao).toBe("RECUSADA");
    expect(await statusDoProjeto(v.projetoId)).toBe("NOVO_LEAD");

    comoAdmin();
    const c = await visita({ confirmacao: "PENDENTE" });
    const r2 = await recusarVisitaPelaTela({ id: c.id, motivo: "NAO_ATENDEMOS" });
    expect(r2.ok && r2.dados?.pedidoEncerrado).toBe(true);
    expect(await statusDoProjeto(c.projetoId)).toBe("PERDIDO");
  });

  it("a mensagem 'pedido encerrado' não depende de ler o projeto depois: projeto já perdido antes NÃO é dado como encerrado agora", async () => {
    comoAdmin();
    const projetoId = await novoProjeto();
    const v = await visita({ confirmacao: "PENDENTE", projetoId });
    await prisma.projeto.update({ where: { id: projetoId }, data: { status: "PERDIDO" } });
    const r = await recusarVisitaPelaTela({ id: v.id, motivo: "NAO_ATENDEMOS" });
    expect(r.ok && r.dados?.pedidoEncerrado).toBe(false);
  });
});

describe("(c) corrida de fase vira INDISPONIVEL (503) e a transação desfaz tudo", () => {
  it("confirmar e recusar 'Não atendemos' com o projeto mudando de fase ao mesmo tempo", async () => {
    comoAdmin();
    try {
      estado.falharFase = true;
      const a = await visita({ confirmacao: "PENDENTE" });
      await expect(prisma.$transaction((tx) => confirmarVisita(tx, a.id, quem(), { ip: null }))).rejects.toMatchObject({ codigo: "INDISPONIVEL" });
      expect((await ler(a.id)).confirmacao).toBe("PENDENTE");

      const b = await visita({ confirmacao: "PENDENTE" });
      await expect(prisma.$transaction((tx) => recusarVisita(tx, b.id, quem(), "NAO_ATENDEMOS", { ip: null }))).rejects.toMatchObject({ codigo: "INDISPONIVEL" });
      expect((await ler(b.id)).confirmacao).toBe("PENDENTE");
    } finally {
      estado.falharFase = false;
    }
  });
});

describe("(e) teto da lista de visitas", () => {
  it("acima do teto responde 422 (DADOS_INVALIDOS), nunca uma lista incompleta; dentro do teto lista tudo", async () => {
    const dia = new Date(Date.UTC(2034, 8, 12, 13, 0));
    const a = await visita({ inicio: dia });
    const b = await visita({ inicio: new Date(dia.getTime() + 2 * 3_600_000) });
    const data = dataLocalDoInstante(dia);
    const todas = (await listarVisitas(prisma, { data })).visitas.map((x) => x.id);
    expect(todas).toEqual(expect.arrayContaining([a.id, b.id]));
    await expect(listarVisitas(prisma, { data }, { limiteDeCandidatas: 1 })).rejects.toMatchObject({ codigo: "DADOS_INVALIDOS" });
    expect((await listarVisitas(prisma, { data }, { limiteDeCandidatas: todas.length })).visitas.length).toBe(todas.length);
  });
});

describe("(f) a reserva vencida não conta nas leituras internas; a visita da equipe (confirmacao nula) conta", () => {
  it("próxima visita do projeto", async () => {
    const vencida = await visita({ confirmacao: "PENDENTE", vencida: true });
    expect(await proximaVisitaDoProjeto(vencida.projetoId)).toBeNull();

    const vigente = await visita({ confirmacao: "PENDENTE" });
    expect((await proximaVisitaDoProjeto(vigente.projetoId))?.id).toBe(vigente.id);
    const confirmada = await visita({ confirmacao: "CONFIRMADA" });
    expect((await proximaVisitaDoProjeto(confirmada.projetoId))?.id).toBe(confirmada.id);
    const daEquipe = await visita({ doAgente: false });
    expect((await proximaVisitaDoProjeto(daEquipe.projetoId))?.id).toBe(daEquipe.id);
  });

  it("visitas de amanhã no painel comercial", async () => {
    const amanha = somarDias(dataLocalDoInstante(new Date()), 1);
    const inicio = (horas: number) => new Date(limitesDoDia(amanha).inicio.getTime() + horas * 3_600_000);
    const vencida = await visita({ confirmacao: "PENDENTE", vencida: true, inicio: inicio(2) });
    const vigente = await visita({ confirmacao: "PENDENTE", inicio: inicio(3) });
    const daEquipe = await visita({ doAgente: false, inicio: inicio(4) });
    const ids = (await resumoComercial()).visitas.map((v) => v.id);
    expect(ids).not.toContain(vencida.id);
    expect(ids).toEqual(expect.arrayContaining([vigente.id, daEquipe.id]));
  });
});
