import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// As Server Actions da agenda pedem sessão e usam recursos do Next: simulados. O banco é o REAL (compartilhado), só com registros "Int Edic".
const estado = vi.hoisted(() => ({ usuario: { id: "", nome: "Int Edic Usuario", login: "int-edic", email: null as string | null, papel: "ADMIN", precisaTrocarSenha: false } }));
vi.mock("@/lib/auth/sessao", () => ({
  exigirSessao: vi.fn(async () => estado.usuario),
  obterUsuarioAtual: vi.fn(async () => estado.usuario),
  sessaoParaApi: vi.fn(async () => estado.usuario),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.156" }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), updateTag: vi.fn(), unstable_cache: <T extends (...a: never[]) => unknown>(fn: T) => fn }));

import { criarClientePrisma } from "@/lib/db/criar-cliente";
import { ALFABETO_DO_CODIGO } from "@/lib/dominio/reserva-visita";
import { instanteParaInputDataHora } from "@/lib/formatadores";
import { confirmarVisita } from "@/modules/agenda/confirmacao-visita";
import { editarEvento, excluirEvento } from "@/modules/agenda/actions/eventos";
import { ocupacoesDaAgenda } from "@/modules/agenda/visita-agente";
import { listarVisitas } from "@/modules/agente/servico-visitas";

import { comConexao, criarUsuarioDeTeste } from "./banco-teste";

/**
 * Fase 8-A4 (revisão de consumo): a EXCLUSÃO LÓGICA e a EDIÇÃO DE HORÁRIO pelo formulário comum da agenda atualizam `statusAtualizadoEm`; a
 * visita do agente excluída aparece como CANCELADA em `atualizadasDesde` e na lista do dia. Chama as Server Actions reais (sessão simulada).
 * Só toca "Int Edic ..." (cliente, projetos, eventos) e o usuário "int-edic".
 */
const PREFIXO = "Int Edic";
const LOGIN = "int-edic";
const prisma = criarClientePrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL);

let clienteId = "";
let sequencia = 0;
const base = Date.now() % 1_000_000;

async function limpar() {
  await comConexao(async (c) => {
    const clientes = `SELECT id FROM "Cliente" WHERE nome LIKE '${PREFIXO} %'`;
    const projetos = `SELECT id FROM "Projeto" WHERE "clienteId" IN (${clientes})`;
    const eventos = `SELECT id FROM "EventoAgenda" WHERE "projetoId" IN (${projetos})`;
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'EventoAgenda' AND "entidadeId" IN (${eventos})`);
    await c.query(`DELETE FROM "Notificacao" WHERE "usuarioId" IN (SELECT id FROM "Usuario" WHERE login = $1)`, [LOGIN]);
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
  await criarUsuarioDeTeste(LOGIN, "Senha-Int-Edic-1");
  estado.usuario.id = await comConexao(async (c) => (await c.query<{ id: string }>(`SELECT id FROM "Usuario" WHERE login = $1`, [LOGIN])).rows[0]!.id);
  clienteId = (await prisma.cliente.create({ data: { nome: `${PREFIXO} Cliente`, origemDetalhe: PREFIXO }, select: { id: true } })).id;
});

afterAll(async () => {
  await limpar();
  await prisma.$disconnect();
});

let contadorDeCodigos = (base * 5) % 20_000_000;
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
/** Uma visita (do agente ou da equipe). O dia é de 2033: nenhum horário real é ocupado. */
async function visita(opcoes: { doAgente?: boolean; status?: "AGENDADO" | "CANCELADO" | "REALIZADO"; confirmacao?: "PENDENTE" | "CONFIRMADA" } = {}) {
  const projeto = await prisma.projeto.create({ data: { codigo: `P-9999-${base * 100 + sequencia++}`, titulo: `${PREFIXO} projeto ${sequencia}`, clienteId, status: "NOVO_LEAD" }, select: { id: true } });
  const inicio = new Date(Date.UTC(2033, 2, 1 + (ordem % 25), 13 + (ordem++ % 5), 0));
  const doAgente = opcoes.doAgente ?? true;
  // Visita cancelada nunca fica "pendente": cancelar zera a confirmação (é assim que a ação da agenda grava).
  const confirmacao = doAgente && opcoes.status !== "CANCELADO" ? (opcoes.confirmacao ?? "PENDENTE") : null;
  const e = await prisma.eventoAgenda.create({
    data: {
      tipo: "VISITA_TECNICA",
      inicio,
      fim: new Date(inicio.getTime() + 3_600_000),
      projetoId: projeto.id,
      clienteId,
      status: opcoes.status ?? "AGENDADO",
      origem: doAgente ? "AGENTE_WHATSAPP" : "MANUAL",
      confirmacao,
      codigoConfirmacao: confirmacao === "PENDENTE" ? codigoUnico() : doAgente ? codigoUnico() : null,
      expiraEm: confirmacao === "PENDENTE" ? new Date(Date.now() + 6 * 3_600_000) : null,
      statusAtualizadoEm: doAgente ? new Date(Date.now() - 3_600_000) : null,
    },
  });
  return { id: e.id, projetoId: projeto.id, inicio };
}

const ler = (id: string) => prisma.eventoAgenda.findUniqueOrThrow({ where: { id } });
const diaLocal = (d: Date) => instanteParaInputDataHora(d).slice(0, 10);
const doDia = async (d: Date, extra: { status?: "CANCELADA" | "PENDENTE_CONFIRMACAO" | "CONFIRMADA" } = {}) =>
  (await listarVisitas(prisma, { data: diaLocal(d), ...extra })).visitas;
const desde = (ms = 120_000) => new Date(Date.now() - ms).toISOString(); // folga para a diferença entre o relógio do banco e o desta máquina

/** Formulário da edição, igual ao da tela, com os valores atuais da visita e as trocas pedidas. */
function formulario(e: { id: string; projetoId: string; inicio: Date }, troca: Record<string, string> = {}): FormData {
  const f = new FormData();
  const campos: Record<string, string> = { id: e.id, tipo: "VISITA_TECNICA", inicio: instanteParaInputDataHora(e.inicio), duracaoMin: "60", projetoId: e.projetoId, clienteId, local: "Rua de Teste, 10", confirmarAvisos: "1", ...troca };
  for (const [k, v] of Object.entries(campos)) f.set(k, v);
  return f;
}

describe("exclusão lógica da visita do agente pela agenda", () => {
  it("passa a aparecer como CANCELADA em atualizadasDesde e na lista do dia; libera o horário; o agente deixa de poder agir sobre ela", async () => {
    const v = await visita({ confirmacao: "CONFIRMADA" });
    expect((await doDia(v.inicio)).find((x) => x.id === v.id)?.status).toBe("CONFIRMADA");
    expect((await ocupacoesDaAgenda(prisma, { inicio: v.inicio, fim: new Date(v.inicio.getTime() + 3_600_000) }, new Date(), null)).length).toBe(1);

    const marca = desde();
    const antes = Date.now();
    const r = await excluirEvento(v.id);
    expect(r.ok, JSON.stringify(r)).toBe(true);

    const e = await ler(v.id);
    expect(e.deletadoEm).not.toBeNull();
    expect(e.statusAtualizadoEm!.getTime()).toBeGreaterThanOrEqual(antes - 5_000); // a exclusão atualiza a marca de mudança

    const dia = (await doDia(v.inicio)).find((x) => x.id === v.id)!;
    expect(dia.status).toBe("CANCELADA");
    expect(dia.codigoConfirmacao).toBeUndefined();
    expect(dia.origem).toBe("AGENTE_WHATSAPP");
    const recentes = (await listarVisitas(prisma, { origem: "AGENTE_WHATSAPP", atualizadasDesde: marca })).visitas;
    expect(recentes.find((x) => x.id === v.id)?.status).toBe("CANCELADA");
    expect((await doDia(v.inicio, { status: "CANCELADA" })).map((x) => x.id)).toContain(v.id);
    expect((await doDia(v.inicio, { status: "CONFIRMADA" })).map((x) => x.id)).not.toContain(v.id);
    expect((await ocupacoesDaAgenda(prisma, { inicio: v.inicio, fim: new Date(v.inicio.getTime() + 3_600_000) }, new Date(), null)).length).toBe(0); // horário liberado

    // O agente não confirma nem remarca o que foi excluído: a visita não existe mais para as operações.
    await expect(prisma.$transaction((tx) => confirmarVisita(tx, v.id, { via: "TELA", usuario: { id: estado.usuario.id, nome: estado.usuario.nome } }, { ip: null }))).rejects.toMatchObject({ codigo: "NAO_ENCONTRADO" });
  });

  it("excluir uma reserva PENDENTE também aparece como CANCELADA (nunca como pendente), e a excluída de outra origem NÃO aparece", async () => {
    const pendente = await visita({ confirmacao: "PENDENTE" });
    const daEquipe = await visita({ doAgente: false });
    const marca = desde();
    expect((await excluirEvento(pendente.id)).ok).toBe(true);
    expect((await excluirEvento(daEquipe.id)).ok).toBe(true);

    expect((await doDia(pendente.inicio)).find((x) => x.id === pendente.id)?.status).toBe("CANCELADA");
    expect((await doDia(pendente.inicio, { status: "PENDENTE_CONFIRMACAO" })).map((x) => x.id)).not.toContain(pendente.id);
    const recentes = (await listarVisitas(prisma, { atualizadasDesde: marca })).visitas.map((x) => x.id);
    expect(recentes).toContain(pendente.id);
    expect(recentes).not.toContain(daEquipe.id); // a visita da equipe excluída some como sempre
    expect((await doDia(daEquipe.inicio)).map((x) => x.id)).not.toContain(daEquipe.id);
  });
});

describe("edição de horário pelo formulário comum da agenda", () => {
  it("mudar o início remarca (REMARCADO) e a visita do agente aparece em atualizadasDesde com o horário novo", async () => {
    const v = await visita({ confirmacao: "CONFIRMADA" });
    const marca = desde();
    const novoInicio = new Date(v.inicio.getTime() + 2 * 3_600_000);
    const r = await editarEvento(null, formulario(v, { inicio: instanteParaInputDataHora(novoInicio) }));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    const e = await ler(v.id);
    expect([e.status, e.inicio.getTime()]).toEqual(["REMARCADO", novoInicio.getTime()]);
    expect(e.statusAtualizadoEm!.getTime()).toBeGreaterThan(Date.now() - 60_000);
    const lida = (await listarVisitas(prisma, { origem: "AGENTE_WHATSAPP", atualizadasDesde: marca })).visitas.find((x) => x.id === v.id);
    expect(lida?.status).toBe("CONFIRMADA");
    expect(new Date(lida!.inicio).getTime()).toBe(novoInicio.getTime());
  });

  it("mudar só a DURAÇÃO também atualiza statusAtualizadoEm, sem mudar a situação", async () => {
    const v = await visita({ confirmacao: "CONFIRMADA" });
    const antes = (await ler(v.id)).statusAtualizadoEm!.getTime();
    const r = await editarEvento(null, formulario(v, { duracaoMin: "90" }));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    const e = await ler(v.id);
    expect(e.status).toBe("AGENDADO"); // não é remarcar
    expect(e.fim.getTime() - e.inicio.getTime()).toBe(90 * 60_000);
    expect(e.statusAtualizadoEm!.getTime()).toBeGreaterThan(antes);
  });

  it("editar só o texto (sem mudar o horário) NÃO mexe em statusAtualizadoEm; compromisso encerrado também não", async () => {
    const v = await visita({ confirmacao: "CONFIRMADA" });
    const antes = (await ler(v.id)).statusAtualizadoEm!.getTime();
    expect((await editarEvento(null, formulario(v, { local: "Outro endereço, 20" }))).ok).toBe(true);
    const e = await ler(v.id);
    expect([e.local, e.status, e.statusAtualizadoEm!.getTime()]).toEqual(["Outro endereço, 20", "AGENDADO", antes]);

    const cancelada = await visita({ status: "CANCELADO" });
    const antesC = (await ler(cancelada.id)).statusAtualizadoEm!.getTime();
    expect((await editarEvento(null, formulario(cancelada, { inicio: instanteParaInputDataHora(new Date(cancelada.inicio.getTime() + 3_600_000)) }))).ok).toBe(true);
    const c = await ler(cancelada.id);
    expect([c.status, c.statusAtualizadoEm!.getTime()]).toEqual(["CANCELADO", antesC]); // encerrado: não é remarcado nem marcado
  });
});
