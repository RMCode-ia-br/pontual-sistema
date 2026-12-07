import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GET as getDisponibilidade } from "@/app/api/v1/agenda/disponibilidade/route";
import { GET as getVisitas, POST as postVisitas } from "@/app/api/v1/visitas/route";
import { PATCH as patchVisita } from "@/app/api/v1/visitas/[visitaId]/route";
import { POST as postConfirmar } from "@/app/api/v1/visitas/[visitaId]/confirmar/route";
import { POST as postLembrete } from "@/app/api/v1/visitas/[visitaId]/lembrete-confirmacao-enviado/route";
import { POST as postRecusar } from "@/app/api/v1/visitas/[visitaId]/recusar/route";
import { atorDeUsuario } from "@/lib/ator";
import { somarDias } from "@/lib/dominio/calendario";
import { diasBloqueados, ehDiaUtilDoAgente } from "@/lib/dominio/janelas-visita";
import { criarClientePrisma } from "@/lib/db/criar-cliente";
import { dataLocalDoInstante } from "@/lib/formatadores";
import { emitirChaveApi } from "@/modules/integracoes/servico";

import { conferirContrato } from "../contrato/conferir";
import { achadosDeDadoSensivel } from "../contrato/dado-minimo";
import { comConexao, configurarResponsaveisDoAgente, criarUsuarioDeTeste } from "./banco-teste";

/**
 * Fase 8-A4: agenda e visitas da API do agente (rotas reais, banco compartilhado): disponibilidade, reserva pendente, confirmação e
 * recusa pelo Marcelo, expiração, remarcar/cancelar, lembrete e a lista por estado e por `atualizadasDesde`. Só toca registros
 * "Int Vis ..." (cliente, projetos, propostas, eventos), a chave "Int Api Vis " e o usuário "int-vis-dest" (com telefone FALSO).
 * A lista real de responsáveis do agente é guardada e devolvida. Os dias são escolhidos dois meses à frente pelo próprio endpoint
 * (nenhum teste supõe a configuração de horário do dono); a hora real do servidor vale para tudo (a expiração é provocada gravando o
 * prazo no passado, nunca esperando).
 */
const PREFIXO = "Int Vis";
const PREFIXO_CHAVE = "Int Api Vis ";
const LOGIN_DESTINO = "int-vis-dest";
const TELEFONE_DO_RESPONSAVEL = "5522900000011"; // falso
const TELEFONE_DO_CLIENTE = "5522988776655"; // falso
const IP = "198.51.100.154";
const prisma = criarClientePrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL);
const dono = atorDeUsuario({ id: `int-vis-${randomUUID()}`, nome: "Int Vis Dono" });

let chave = "";
let destinoId = "";
let clienteId = "";
let cidade: string | null = null;
let restaurarResponsaveis: () => Promise<void>;
let duracaoMin = 60;
const fimDe = (inicio: string) => new Date(Date.parse(inicio) + duracaoMin * 60_000).toISOString();
let dias: string[] = [];

async function limpar() {
  await comConexao(async (c) => {
    const clientes = `SELECT id FROM "Cliente" WHERE nome LIKE '${PREFIXO} %'`;
    const projetos = `SELECT id FROM "Projeto" WHERE "clienteId" IN (${clientes})`;
    const eventos = `SELECT id FROM "EventoAgenda" WHERE "projetoId" IN (${projetos}) OR "clienteId" IN (${clientes})`;
    await c.query(`DELETE FROM "Notificacao" WHERE "chaveUnica" LIKE 'agente:visita:%' AND split_part("chaveUnica", ':', 3) IN (${eventos})`);
    await c.query(`DELETE FROM "Notificacao" WHERE "usuarioId" IN (SELECT id FROM "Usuario" WHERE login = $1)`, [LOGIN_DESTINO]);
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'EventoAgenda' AND "entidadeId" IN (${eventos})`);
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'Projeto' AND "entidadeId" IN (${projetos})`);
    await c.query(`DELETE FROM "EventoAgenda" WHERE id IN (${eventos})`);
    await c.query(`DELETE FROM "Tarefa" WHERE "projetoId" IN (${projetos})`);
    await c.query(`DELETE FROM "Proposta" WHERE "projetoId" IN (${projetos})`);
    await c.query(`DELETE FROM "HistoricoFaseProjeto" WHERE "projetoId" IN (${projetos})`);
    await c.query(`DELETE FROM "Interacao" WHERE "projetoId" IN (${projetos}) OR "clienteId" IN (${clientes})`);
    await c.query(`DELETE FROM "Projeto" WHERE "clienteId" IN (${clientes})`);
    await c.query(`DELETE FROM "Cliente" WHERE nome LIKE '${PREFIXO} %'`);
    const minhas = `SELECT id FROM "ChaveApi" WHERE nome LIKE $1`;
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'ChaveApi' AND "entidadeId" IN (${minhas})`, [`${PREFIXO_CHAVE}%`]);
    await c.query(`DELETE FROM "LogAuditoria" WHERE "chaveApiId" IN (${minhas})`, [`${PREFIXO_CHAVE}%`]);
    await c.query(`DELETE FROM "RequisicaoIdempotente" WHERE "chaveApiId" IN (${minhas})`, [`${PREFIXO_CHAVE}%`]);
    await c.query(`DELETE FROM "LimiteRequisicao" WHERE alvo LIKE 'chave:%' AND substring(alvo from 7) IN (${minhas})`, [`${PREFIXO_CHAVE}%`]);
    await c.query(`DELETE FROM "LimiteRequisicao" WHERE alvo LIKE $1`, [`ip:${IP}%`]);
    await c.query(`DELETE FROM "ChaveApi" WHERE nome LIKE $1`, [`${PREFIXO_CHAVE}%`]);
    await c.query(`DELETE FROM "Usuario" WHERE login = $1`, [LOGIN_DESTINO]);
  });
}

let sequencia = 0;
const base = Date.now() % 1_000_000;
const codigoDeProjeto = () => `P-9999-${base * 100 + sequencia++}`;

/** Dias úteis do agente (sem feriado nem bloqueio) a partir de dois meses à frente. */
async function escolherDias(quantos: number): Promise<string[]> {
  const bloqueios = await prisma.feriado.findMany({ where: { ativo: true, deletadoEm: null, bloqueiaVisitaAgente: true }, select: { data: true, dataFim: true } });
  const bloqueados = diasBloqueados(bloqueios.map((b) => ({ data: b.data.toISOString().slice(0, 10), dataFim: b.dataFim?.toISOString().slice(0, 10) ?? null })));
  const achados: string[] = [];
  for (let d = somarDias(dataLocalDoInstante(new Date()), 60); achados.length < quantos; d = somarDias(d, 1)) if (ehDiaUtilDoAgente(d, bloqueados)) achados.push(d);
  return achados;
}

beforeAll(async () => {
  await limpar();
  await criarUsuarioDeTeste(LOGIN_DESTINO, "Senha-Int-Vis-1");
  destinoId = await comConexao(async (c) => {
    const id = (await c.query<{ id: string }>(`SELECT id FROM "Usuario" WHERE login = $1`, [LOGIN_DESTINO])).rows[0]!.id;
    await c.query(`UPDATE "Usuario" SET telefone = $1, nome = 'Int Vis Responsavel' WHERE id = $2`, [TELEFONE_DO_RESPONSAVEL, id]);
    return id;
  });
  restaurarResponsaveis = (await configurarResponsaveisDoAgente([destinoId])).restaurar;
  cidade = (await prisma.configuracaoEmpresa.findUnique({ where: { id: "singleton" }, select: { cidade: true } }))?.cidade ?? null;
  const criada = await prisma.$transaction((tx) => emitirChaveApi(tx, dono, { nome: `${PREFIXO_CHAVE}agente`, limitePorMinuto: 1000 }, null));
  chave = criada.chave;
  clienteId = (await prisma.cliente.create({ data: { nome: `${PREFIXO} Cliente`, telefone: TELEFONE_DO_CLIENTE, origemDetalhe: PREFIXO }, select: { id: true } })).id;
  dias = await escolherDias(18);
  // A duração da visita é configuração do dono (o Luan a mudou de 60 para 90): o teste LÊ o valor e nunca supõe 60 (decisão 121).
  duracaoMin = (await prisma.configuracaoEmpresa.findUnique({ where: { id: "singleton" }, select: { visitaDuracaoMin: true } }))?.visitaDuracaoMin ?? 60;
});

afterAll(async () => {
  await limpar();
  await restaurarResponsaveis();
  await prisma.$disconnect();
});

// ---------------------------------------------------------------------------------------------------------------------
// Ajudantes
// ---------------------------------------------------------------------------------------------------------------------
type Extra = { params: Promise<{ visitaId: string }> };
type Handler = (req: NextRequest, extra: Extra) => Promise<Response>;
const novoProjeto = async (titulo: string, extra: Record<string, unknown> = {}) =>
  (await prisma.projeto.create({ data: { codigo: codigoDeProjeto(), titulo: `${PREFIXO} ${titulo}`, clienteId, status: "NOVO_LEAD", ...extra }, select: { id: true } })).id;

function escrever(handler: Handler, metodo: "POST" | "PATCH", caminho: string, visitaId: string, corpo: unknown, idem = `vis-${randomUUID()}`) {
  const req = new NextRequest(`http://localhost/api/v1${caminho}`, {
    method: metodo,
    headers: { authorization: `Bearer ${chave}`, "x-forwarded-for": IP, "idempotency-key": idem, "content-type": "application/json" },
    body: JSON.stringify(corpo),
  });
  return handler(req, { params: Promise.resolve({ visitaId }) });
}
function ler(handler: Handler, caminho: string) {
  const req = new NextRequest(`http://localhost/api/v1${caminho}`, { headers: { authorization: `Bearer ${chave}`, "x-forwarded-for": IP } });
  return handler(req, { params: Promise.resolve({ visitaId: "" }) });
}
const disponibilidade = (consulta: string) => ler(getDisponibilidade as Handler, `/agenda/disponibilidade?${consulta}`);
const visitas = (consulta: string) => ler(getVisitas as Handler, `/visitas?${consulta}`);
const agendar = (corpo: unknown, idem?: string) => escrever(postVisitas as Handler, "POST", "/visitas", "", corpo, idem);
const alterar = (id: string, corpo: unknown) => escrever(patchVisita as Handler, "PATCH", `/visitas/${id}`, id, corpo);
const confirmar = (id: string, corpo: unknown, idem?: string) => escrever(postConfirmar as Handler, "POST", `/visitas/${id}/confirmar`, id, corpo, idem);
const recusar = (id: string, corpo: unknown, idem?: string) => escrever(postRecusar as Handler, "POST", `/visitas/${id}/recusar`, id, corpo, idem);
const lembrar = (id: string) => escrever(postLembrete as Handler, "POST", `/visitas/${id}/lembrete-confirmacao-enviado`, id, {});

type Janela = { inicio: string; fim: string };
type VisitaApi = { id: string; projetoId: string; clienteId?: string; telefone?: string; inicio: string; fim: string; status: string; origem: string; statusAtualizadoEm: string; codigoConfirmacao?: string; expiraEm?: string; lembreteConfirmacaoApos?: string; lembreteConfirmacaoEnviadoEm?: string; motivoRecusa?: string; presencaConfirmadaEm?: string };

async function janelas(dia: string): Promise<Janela[]> {
  const r = await disponibilidade(`de=${dia}&ate=${dia}${cidade ? `&cidade=${encodeURIComponent(cidade)}` : ""}`);
  expect(r.status, await r.clone().text()).toBe(200);
  return ((await r.json()) as { janelas: Janela[] }).janelas;
}
/** Reserva a janela `indice` do dia para o projeto e devolve a visita (a janela vem do endpoint: nada de horário fixo no teste). */
async function reservar(projetoId: string, dia: string, indice = 0): Promise<{ visita: VisitaApi; janela: Janela }> {
  const lista = await janelas(dia);
  const janela = lista[indice];
  if (!janela) throw new Error(`O dia ${dia} não tem a janela ${indice} (${lista.length} janelas).`);
  const r = await agendar({ projetoId, inicio: janela.inicio, fim: janela.fim, endereco: "Rua de Teste, 10", observacoes: "Portão azul." });
  const corpo = await r.json();
  expect(r.status, JSON.stringify(corpo)).toBe(200);
  return { visita: corpo as VisitaApi, janela };
}
const doResponsavel = (v: { codigoConfirmacao?: string }, extra: Record<string, unknown> = {}) => ({ codigo: v.codigoConfirmacao, remetenteTelefone: TELEFONE_DO_RESPONSAVEL, ...extra });
const statusDoProjeto = async (id: string) => (await prisma.projeto.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
const evento = (id: string) => prisma.eventoAgenda.findUniqueOrThrow({ where: { id } });
const venceu = (id: string) => prisma.eventoAgenda.update({ where: { id }, data: { expiraEm: new Date(Date.now() - 60_000) } });

// ---------------------------------------------------------------------------------------------------------------------
describe("GET /agenda/disponibilidade", () => {
  it("devolve janelas com a duração configurada no dia pedido, no formato do contrato e sem dado sensível", async () => {
    const r = await disponibilidade(`de=${dias[0]}&ate=${dias[0]}${cidade ? `&cidade=${encodeURIComponent(cidade)}` : ""}`);
    const corpo = await r.json();
    expect(r.status).toBe(200);
    expect(conferirContrato("consultarDisponibilidade", r.status, corpo)).toEqual([]);
    expect(achadosDeDadoSensivel(corpo)).toEqual([]);
    expect(corpo.janelas.length).toBeGreaterThan(0);
    for (const j of corpo.janelas as Janela[]) {
      expect(j.inicio.startsWith(dias[0]!)).toBe(true);
      expect(j.inicio.endsWith("-03:00")).toBe(true);
      expect(new Date(j.fim).getTime() - new Date(j.inicio).getTime()).toBe(duracaoMin * 60_000);
    }
  });

  it("sábado e domingo nunca têm janela; cidade diferente da empresa devolve lista vazia", async () => {
    let sabado = dias[0]!;
    while (new Date(`${sabado}T12:00:00Z`).getUTCDay() !== 6) sabado = somarDias(sabado, 1);
    expect(await janelas(sabado)).toEqual([]);
    expect(await janelas(somarDias(sabado, 1))).toEqual([]);
    const outra = await disponibilidade(`de=${dias[0]}&ate=${dias[0]}&cidade=${encodeURIComponent("Cidade Inventada do Teste")}`);
    expect(await outra.json()).toEqual({ janelas: [] });
  });

  it("período invertido, de mais de 31 dias e parâmetro desconhecido são 422 DADOS_INVALIDOS", async () => {
    for (const q of [`de=${dias[1]}&ate=${somarDias(dias[1]!, -1)}`, `de=${dias[1]}&ate=${somarDias(dias[1]!, 40)}`, `de=${dias[1]}&ate=${dias[1]}&intruso=1`, `de=2026-02-30&ate=2026-03-02`]) {
      const r = await disponibilidade(q);
      const corpo = await r.json();
      expect([r.status, corpo.codigo]).toEqual([422, "DADOS_INVALIDOS"]);
      expect(conferirContrato("consultarDisponibilidade", r.status, corpo)).toEqual([]);
    }
  });
});

describe("POST /visitas: a reserva pendente", () => {
  it("nasce PENDENTE_CONFIRMACAO com código e prazo; o horário some da oferta; o projeto NÃO muda de fase; fica na linha do tempo e no sino", async () => {
    const projeto = await novoProjeto("reserva");
    const { visita, janela } = await reservar(projeto, dias[0]!);
    expect(visita.status).toBe("PENDENTE_CONFIRMACAO");
    expect(visita.origem).toBe("AGENTE_WHATSAPP");
    expect(visita.codigoConfirmacao).toMatch(/^[A-HJ-KM-NP-Z2-9]{5}$/);
    expect(visita.codigoConfirmacao).not.toMatch(/^(OK|NAO|SEM)/);
    expect(visita.telefone).toBe(TELEFONE_DO_CLIENTE);
    expect(new Date(visita.expiraEm!).getTime()).toBeLessThanOrEqual(new Date(janela.inicio).getTime());
    expect(new Date(visita.expiraEm!).getTime()).toBeGreaterThan(Date.now());
    expect(conferirContrato("agendarVisita", 200, visita)).toEqual([]);
    expect(achadosDeDadoSensivel(visita)).toEqual([]);
    expect((await janelas(dias[0]!)).map((j) => j.inicio)).not.toContain(janela.inicio);

    expect(await statusDoProjeto(projeto)).toBe("NOVO_LEAD"); // só avança quando o Marcelo confirma
    const e = await evento(visita.id);
    expect([e.origem, e.confirmacao, e.status, e.chaveApiId !== null, e.criadoPorId]).toEqual(["AGENTE_WHATSAPP", "PENDENTE", "AGENDADO", true, null]);
    expect(await prisma.interacao.count({ where: { projetoId: projeto, texto: { contains: "aguardando confirmação" } } })).toBe(1);
    const sino = await prisma.notificacao.findMany({ where: { usuarioId: destinoId, chaveUnica: { startsWith: `agente:visita:${visita.id}:` } } });
    expect(sino).toHaveLength(1);
    expect(sino[0]!.link).toBe(`/agenda/${visita.id}`);
    expect(sino[0]!.texto).toContain(visita.codigoConfirmacao!);
  });

  it("duas conversas disputando o mesmo horário: a segunda não o recebe e a gravação perde com 409", async () => {
    const [a, b] = [await novoProjeto("disputa A"), await novoProjeto("disputa B")];
    const { visita, janela } = await reservar(a, dias[1]!);
    expect((await janelas(dias[1]!)).map((j) => j.inicio)).not.toContain(janela.inicio); // a conversa B nem vê o horário
    const r = await agendar({ projetoId: b, inicio: janela.inicio, fim: janela.fim });
    const corpo = await r.json();
    expect([r.status, corpo.codigo]).toEqual([409, "HORARIO_INDISPONIVEL"]);
    expect(conferirContrato("agendarVisita", r.status, corpo)).toEqual([]);

    // Depois da recusa o horário volta a aparecer e a conversa B consegue reservá-lo.
    expect((await recusar(visita.id, doResponsavel(visita))).status).toBe(200);
    expect((await janelas(dias[1]!)).map((j) => j.inicio)).toContain(janela.inicio);
    expect((await agendar({ projetoId: b, inicio: janela.inicio, fim: janela.fim })).status).toBe(200);
  });

  it("duas gravações simultâneas no mesmo horário: UMA visita e um 409", async () => {
    const [a, b] = [await novoProjeto("corrida A"), await novoProjeto("corrida B")];
    const janela = (await janelas(dias[2]!))[0]!;
    const resultados = await Promise.all([a, b].map((p) => agendar({ projetoId: p, inicio: janela.inicio, fim: janela.fim })));
    expect(resultados.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await prisma.eventoAgenda.count({ where: { projetoId: { in: [a, b] }, inicio: new Date(janela.inicio), deletadoEm: null } })).toBe(1);
  });

  it("repetir a mesma Idempotency-Key devolve a mesma visita sem duplicar", async () => {
    const projeto = await novoProjeto("idempotente");
    const janela = (await janelas(dias[3]!))[0]!;
    const idem = `vis-${randomUUID()}`;
    const primeira = await agendar({ projetoId: projeto, inicio: janela.inicio, fim: janela.fim }, idem);
    const repetida = await agendar({ projetoId: projeto, inicio: janela.inicio, fim: janela.fim }, idem);
    expect(await repetida.json()).toEqual(await primeira.json());
    expect(repetida.headers.get("idempotent-replayed")).toBe("true");
    expect(await prisma.eventoAgenda.count({ where: { projetoId: projeto } })).toBe(1);
  });

  it("regras do agente: sábado, fim errado, projeto inexistente ou fora do início do funil, horário fora do passo", async () => {
    const projeto = await novoProjeto("regras");
    let sabado = dias[4]!;
    while (new Date(`${sabado}T12:00:00Z`).getUTCDay() !== 6) sabado = somarDias(sabado, 1);
    const janela = (await janelas(dias[4]!))[0]!;
    const casos: [string, unknown, number, string][] = [
      ["sábado", { projetoId: projeto, inicio: `${sabado}T10:00:00-03:00`, fim: fimDe(`${sabado}T10:00:00-03:00`) }, 422, "DIA_SEM_VISITA"],
      ["fim errado", { projetoId: projeto, inicio: janela.inicio, fim: new Date(new Date(janela.inicio).getTime() + 30 * 60_000).toISOString() }, 422, "DADOS_INVALIDOS"],
      ["fora do passo", { projetoId: projeto, inicio: new Date(new Date(janela.inicio).getTime() + 15 * 60_000).toISOString(), fim: new Date(new Date(janela.inicio).getTime() + (15 + duracaoMin) * 60_000).toISOString() }, 422, "DADOS_INVALIDOS"],
      ["no passado", { projetoId: projeto, inicio: "2026-11-30T10:00:00-03:00", fim: fimDe("2026-11-30T10:00:00-03:00") }, 422, "DADOS_INVALIDOS"],
      ["ano sem calendário", { projetoId: projeto, inicio: "2020-01-07T10:00:00-03:00", fim: fimDe("2020-01-07T10:00:00-03:00") }, 422, "DIA_SEM_VISITA"],
      ["projeto inexistente", { projetoId: "nao-existe", inicio: janela.inicio, fim: janela.fim }, 404, "NAO_ENCONTRADO"],
      ["campo desconhecido", { projetoId: projeto, inicio: janela.inicio, fim: janela.fim, intruso: 1 }, 422, "DADOS_INVALIDOS"],
    ];
    for (const [nome, corpo, status, codigo] of casos) {
      const r = await agendar(corpo);
      const json = await r.json();
      expect([nome, r.status, json.codigo]).toEqual([nome, status, codigo]);
      expect(conferirContrato("agendarVisita", r.status, json), nome).toEqual([]);
    }
    const encerrado = await novoProjeto("encerrado", { status: "PERDIDO" });
    const r = await agendar({ projetoId: encerrado, inicio: janela.inicio, fim: janela.fim });
    expect([r.status, (await r.json()).codigo]).toEqual([422, "DADOS_INVALIDOS"]);
    expect(await prisma.eventoAgenda.count({ where: { projetoId: { in: [projeto, encerrado] } } })).toBe(0);
  });

  it("PATCH REMARCAR segue o POST: pedido já adiantado (proposta em elaboração) não ganha nova reserva do agente (422), e a visita fica como estava", async () => {
    const projeto = await novoProjeto("remarcar adiantado");
    const { visita } = await reservar(projeto, dias[14]!, 0);
    const nova = (await janelas(dias[14]!))[1]!;
    await prisma.projeto.update({ where: { id: projeto }, data: { status: "ELABORANDO_PROPOSTA" } });
    const antes = await evento(visita.id);
    const r = await alterar(visita.id, { acao: "REMARCAR", novoInicio: nova.inicio, novoFim: nova.fim });
    const corpo = await r.json();
    expect([r.status, corpo.codigo]).toEqual([422, "DADOS_INVALIDOS"]);
    expect(conferirContrato("alterarVisita", r.status, corpo)).toEqual([]);
    const depois = await evento(visita.id);
    expect([depois.inicio.getTime(), depois.codigoConfirmacao]).toEqual([antes.inicio.getTime(), antes.codigoConfirmacao]);
  });

  it("horário com segundos é recusado (hora marcada, como a disponibilidade oferece)", async () => {
    const projeto = await novoProjeto("segundos");
    const janela = (await janelas(dias[4]!))[0]!;
    const comSegundos = (t: string) => new Date(new Date(t).getTime() + 30_000).toISOString();
    const r = await agendar({ projetoId: projeto, inicio: comSegundos(janela.inicio), fim: comSegundos(janela.fim) });
    expect([r.status, (await r.json()).codigo]).toEqual([422, "DADOS_INVALIDOS"]);
    expect(await prisma.eventoAgenda.count({ where: { projetoId: projeto } })).toBe(0);
  });

  it("uma só visita aberta por pedido: a segunda é 409 VISITA_JA_ABERTA (outra visita, mesmo horário livre); depois de recusada ou vencida, outra pode ser marcada", async () => {
    const projeto = await novoProjeto("visita dupla");
    const primeira = await reservar(projeto, dias[5]!, 0);
    const outra = (await janelas(dias[5]!))[1]!;
    const r = await agendar({ projetoId: projeto, inicio: outra.inicio, fim: outra.fim });
    const corpo = await r.json();
    expect([r.status, corpo.codigo]).toEqual([409, "VISITA_JA_ABERTA"]);
    expect(conferirContrato("agendarVisita", r.status, corpo)).toEqual([]);
    expect(await prisma.eventoAgenda.count({ where: { projetoId: projeto, deletadoEm: null } })).toBe(1);

    // duas chamadas simultâneas com horários diferentes: UMA visita
    const livre = await novoProjeto("visita dupla simultânea");
    const [j0, j1] = [(await janelas(dias[15]!))[0]!, (await janelas(dias[15]!))[1]!];
    const paralelas = await Promise.all([j0, j1].map((j) => agendar({ projetoId: livre, inicio: j.inicio, fim: j.fim })));
    expect(paralelas.map((x) => x.status).sort()).toEqual([200, 409]);

    // visita da equipe (confirmacao nula) também é visita aberta
    const daEquipe = await novoProjeto("visita da equipe");
    const inicioEquipe = new Date(new Date(outra.inicio).getTime() + 400 * 86_400_000);
    await prisma.eventoAgenda.create({ data: { tipo: "VISITA_TECNICA", inicio: inicioEquipe, fim: new Date(inicioEquipe.getTime() + 3_600_000), projetoId: daEquipe, clienteId, status: "AGENDADO" } });
    const j7 = (await janelas(dias[15]!))[0]!; // horário livre: a recusa vem da visita da equipe, não do horário
    const rEquipe = await agendar({ projetoId: daEquipe, inicio: j7.inicio, fim: j7.fim });
    expect([rEquipe.status, (await rEquipe.json()).codigo]).toEqual([409, "VISITA_JA_ABERTA"]);

    // a vencida não conta
    await venceu(primeira.visita.id);
    expect((await agendar({ projetoId: projeto, inicio: outra.inicio, fim: outra.fim })).status).toBe(200);
  });
});

describe("confirmar", () => {
  it("código e remetente certos confirmam: o projeto vira Visita agendada; repetir (outra chave) devolve a mesma visita", async () => {
    const projeto = await novoProjeto("confirma");
    const { visita } = await reservar(projeto, dias[5]!);
    const r = await confirmar(visita.id, doResponsavel(visita, { codigo: visita.codigoConfirmacao!.toLowerCase() }));
    const corpo = (await r.json()) as VisitaApi;
    expect([r.status, corpo.status]).toEqual([200, "CONFIRMADA"]);
    expect(conferirContrato("confirmarVisita", r.status, corpo)).toEqual([]);
    expect(achadosDeDadoSensivel(corpo)).toEqual([]);
    expect(corpo.codigoConfirmacao).toBeUndefined();
    expect(await statusDoProjeto(projeto)).toBe("VISITA_AGENDADA");
    const e = await evento(visita.id);
    expect([e.confirmacao, e.confirmadaVia, e.decididaPorId, e.decididaTelefone]).toEqual(["CONFIRMADA", "AGENTE_WHATSAPP", destinoId, TELEFONE_DO_RESPONSAVEL]);
    expect(await prisma.interacao.count({ where: { projetoId: projeto, texto: { contains: "confirmada por Int Vis Responsavel (pelo WhatsApp)" } } })).toBe(1);

    const outra = await confirmar(visita.id, doResponsavel(visita)); // outra Idempotency-Key, mesma confirmação
    expect([outra.status, await outra.json()]).toEqual([200, corpo]);
    const depois = await recusar(visita.id, doResponsavel(visita)); // recusar visita já confirmada
    expect([depois.status, (await depois.json()).codigo]).toEqual([409, "VISITA_NAO_PENDENTE"]);
  });

  it("código errado é 422, telefone que não é de responsável é 403 e a visita continua pendente", async () => {
    const projeto = await novoProjeto("confirma errado");
    const { visita } = await reservar(projeto, dias[6]!);
    const erradoCodigo = await confirmar(visita.id, doResponsavel(visita, { codigo: "ZZZZZ" }));
    expect([erradoCodigo.status, (await erradoCodigo.json()).codigo]).toEqual([422, "CODIGO_INVALIDO"]);
    for (const tel of ["5522988887777", "5522900000099"]) {
      const r = await confirmar(visita.id, doResponsavel(visita, { remetenteTelefone: tel }));
      const corpo = await r.json();
      expect([r.status, corpo.codigo]).toEqual([403, "REMETENTE_NAO_AUTORIZADO"]);
      expect(conferirContrato("confirmarVisita", r.status, corpo)).toEqual([]);
    }
    expect((await evento(visita.id)).confirmacao).toBe("PENDENTE");
    // Responsável SEM telefone cadastrado: ninguém consegue confirmar (nem o número que seria o dele).
    await prisma.usuario.update({ where: { id: destinoId }, data: { telefone: null } });
    try {
      const r = await confirmar(visita.id, doResponsavel(visita));
      expect([r.status, (await r.json()).codigo]).toEqual([403, "REMETENTE_NAO_AUTORIZADO"]);
    } finally {
      await prisma.usuario.update({ where: { id: destinoId }, data: { telefone: TELEFONE_DO_RESPONSAVEL } });
    }
  });

  it("duas confirmações simultâneas: as duas dão 200 e a visita é confirmada UMA vez (uma auditoria só)", async () => {
    const projeto = await novoProjeto("confirma corrida");
    const { visita } = await reservar(projeto, dias[7]!);
    const rs = await Promise.all([confirmar(visita.id, doResponsavel(visita)), confirmar(visita.id, doResponsavel(visita))]);
    expect(rs.map((r) => r.status)).toEqual([200, 200]);
    expect(await prisma.logAuditoria.count({ where: { entidade: "EventoAgenda", entidadeId: visita.id, acao: "CONFIRMAR_VISITA" } })).toBe(1);
    expect(await prisma.historicoFaseProjeto.count({ where: { projetoId: projeto, para: "VISITA_AGENDADA" } })).toBe(1);
  });

  it("depois do prazo: 409 VISITA_EXPIRADA, o horário já volta à oferta e o lembrete também é recusado", async () => {
    const projeto = await novoProjeto("confirma vencida");
    const { visita, janela } = await reservar(projeto, dias[8]!);
    await venceu(visita.id); // o job NÃO rodou: a leitura é a verdade
    const r = await confirmar(visita.id, doResponsavel(visita));
    const corpo = await r.json();
    expect([r.status, corpo.codigo]).toEqual([409, "VISITA_EXPIRADA"]);
    expect(conferirContrato("confirmarVisita", r.status, corpo)).toEqual([]);
    expect((await janelas(dias[8]!)).map((j) => j.inicio)).toContain(janela.inicio);
    const l = await lembrar(visita.id);
    expect([l.status, (await l.json()).codigo]).toEqual([409, "VISITA_EXPIRADA"]);
    expect(await statusDoProjeto(projeto)).toBe("NOVO_LEAD");
  });
});

describe("recusar", () => {
  it("HORARIO_INDISPONIVEL libera o horário e NUNCA encerra o pedido; recusar de novo só com o mesmo motivo", async () => {
    const projeto = await novoProjeto("recusa horario");
    const { visita, janela } = await reservar(projeto, dias[9]!);
    const r = await recusar(visita.id, doResponsavel(visita)); // motivo omitido = HORARIO_INDISPONIVEL
    const corpo = (await r.json()) as VisitaApi;
    expect([r.status, corpo.status, corpo.motivoRecusa]).toEqual([200, "RECUSADA", "HORARIO_INDISPONIVEL"]);
    expect(conferirContrato("recusarVisita", r.status, corpo)).toEqual([]);
    expect(await statusDoProjeto(projeto)).toBe("NOVO_LEAD");
    expect((await janelas(dias[9]!)).map((j) => j.inicio)).toContain(janela.inicio);
    const e = await evento(visita.id);
    expect([e.status, e.confirmacao, e.motivoRecusa]).toEqual(["CANCELADO", "RECUSADA", "HORARIO_INDISPONIVEL"]);

    const mesma = await recusar(visita.id, doResponsavel(visita, { motivo: "HORARIO_INDISPONIVEL" }));
    expect([mesma.status, await mesma.json()]).toEqual([200, corpo]);
    const diferente = await recusar(visita.id, doResponsavel(visita, { motivo: "NAO_ATENDEMOS" }));
    expect([diferente.status, (await diferente.json()).codigo]).toEqual([409, "VISITA_NAO_PENDENTE"]);
    expect(await statusDoProjeto(projeto)).toBe("NOVO_LEAD"); // a segunda tentativa não encerrou nada
    const confirma = await confirmar(visita.id, doResponsavel(visita));
    expect([confirma.status, (await confirma.json()).codigo]).toEqual([409, "VISITA_NAO_PENDENTE"]);
    const motivoRuim = await recusar(visita.id, doResponsavel(visita, { motivo: "QUALQUER" }));
    expect(motivoRuim.status).toBe(422);
  });

  it("NAO_ATENDEMOS em projeto inicial, sem proposta nem outra visita: ENCERRA o pedido (Perdido, Não atendemos) e cancela só as tarefas do agente", async () => {
    const projeto = await novoProjeto("nao atendemos");
    await prisma.tarefa.createMany({
      data: [
        { titulo: "Int Vis tarefa do agente", projetoId: projeto, clienteId, chaveUnica: `agente:${projeto}:contatar-valor-estimado` },
        { titulo: "Int Vis tarefa do pedido especial", projetoId: projeto, clienteId, chaveUnica: `agente:${projeto}:pedido-especial` },
        { titulo: "Int Vis tarefa da equipe", projetoId: projeto, clienteId },
      ],
    });
    const { visita, janela } = await reservar(projeto, dias[10]!);
    const r = await recusar(visita.id, doResponsavel(visita, { motivo: "NAO_ATENDEMOS" }));
    const corpo = (await r.json()) as VisitaApi;
    expect([r.status, corpo.status, corpo.motivoRecusa]).toEqual([200, "RECUSADA", "NAO_ATENDEMOS"]);
    expect(achadosDeDadoSensivel(corpo)).toEqual([]);

    const p = await prisma.projeto.findUniqueOrThrow({ where: { id: projeto }, select: { status: true, perdidoEm: true, motivoPerda: { select: { nome: true } }, motivoPerdaDetalhe: true } });
    expect([p.status, p.motivoPerda?.nome, p.perdidoEm !== null]).toEqual(["PERDIDO", "Não atendemos", true]);
    expect(p.motivoPerdaDetalhe).toContain("não vamos atender");
    const tarefas = await prisma.tarefa.findMany({ where: { projetoId: projeto }, select: { titulo: true, status: true } });
    expect(Object.fromEntries(tarefas.map((t) => [t.titulo, t.status]))).toEqual({ "Int Vis tarefa do agente": "CANCELADA", "Int Vis tarefa do pedido especial": "CANCELADA", "Int Vis tarefa da equipe": "ABERTA" });
    expect(await prisma.interacao.count({ where: { projetoId: projeto, texto: "Visita recusada: não vamos atender; pedido encerrado." } })).toBe(1);
    expect(await prisma.historicoFaseProjeto.count({ where: { projetoId: projeto, para: "PERDIDO" } })).toBe(1);
    const sino = await prisma.notificacao.count({ where: { usuarioId: destinoId, chaveUnica: `agente:visita:${visita.id}:recusada:${destinoId}` } });
    expect(sino).toBe(1);
    expect((await janelas(dias[10]!)).map((j) => j.inicio)).toContain(janela.inicio); // o horário foi liberado
    expect(await prisma.motivoPerda.count({ where: { nome: "Não atendemos", ativo: true, deletadoEm: null } })).toBe(1);
  });

  it("se alguém inativar o motivo 'Não atendemos', o sistema o reativa na hora de encerrar (nunca falha por edição do catálogo)", async () => {
    const projeto = await novoProjeto("motivo inativo");
    const { visita } = await reservar(projeto, dias[11]!);
    await prisma.motivoPerda.update({ where: { nome: "Não atendemos" }, data: { ativo: false } });
    const r = await recusar(visita.id, doResponsavel(visita, { motivo: "NAO_ATENDEMOS" }));
    expect(r.status, await r.clone().text()).toBe(200);
    expect(await statusDoProjeto(projeto)).toBe("PERDIDO");
    expect((await prisma.motivoPerda.findUniqueOrThrow({ where: { nome: "Não atendemos" } })).ativo).toBe(true);
  });

  it("NAO_ATENDEMOS NÃO encerra com proposta, com outra visita aberta (de qualquer origem) ou fora do início do funil: só recusa a visita", async () => {
    // (a) com proposta
    const comProposta = await novoProjeto("recusa com proposta");
    const tarefaAgente = await prisma.tarefa.create({ data: { titulo: "Int Vis tarefa aberta", projetoId: comProposta, clienteId, chaveUnica: `agente:${comProposta}:contatar-valor-estimado` }, select: { id: true } });
    const a = await reservar(comProposta, dias[12]!, 0);
    await prisma.proposta.create({ data: { projetoId: comProposta, numero: `INT-VIS-${base}`, numeroSequencial: 7_800_000 + (base % 100_000), ano: 2030, data: new Date("2030-01-02T00:00:00Z"), clienteNome: `${PREFIXO} Cliente`, status: "RASCUNHO" } });
    expect((await recusar(a.visita.id, doResponsavel(a.visita, { motivo: "NAO_ATENDEMOS" }))).status).toBe(200);
    expect(await statusDoProjeto(comProposta)).toBe("NOVO_LEAD");
    expect((await prisma.tarefa.findUniqueOrThrow({ where: { id: tarefaAgente.id } })).status).toBe("ABERTA");
    expect(await prisma.interacao.count({ where: { projetoId: comProposta, texto: { contains: "não foi encerrado" } } })).toBe(1);
    expect((await evento(a.visita.id)).motivoRecusa).toBe("NAO_ATENDEMOS");

    // (b) com outra visita aberta, de OUTRA origem (marcada pela equipe)
    const comOutraVisita = await novoProjeto("recusa com outra visita");
    const b = await reservar(comOutraVisita, dias[12]!, 1);
    const outraInicio = new Date(new Date(b.janela.inicio).getTime() + 3 * 86_400_000);
    await prisma.eventoAgenda.create({ data: { tipo: "VISITA_TECNICA", inicio: outraInicio, fim: new Date(outraInicio.getTime() + 3_600_000), projetoId: comOutraVisita, clienteId, status: "AGENDADO" } });
    expect((await recusar(b.visita.id, doResponsavel(b.visita, { motivo: "NAO_ATENDEMOS" }))).status).toBe(200);
    expect(await statusDoProjeto(comOutraVisita)).toBe("NOVO_LEAD");

    // (c) fora do início do funil (o projeto já está elaborando proposta)
    const adiantado = await novoProjeto("recusa adiantado");
    const c = await reservar(adiantado, dias[13]!, 0);
    await prisma.projeto.update({ where: { id: adiantado }, data: { status: "ELABORANDO_PROPOSTA" } });
    expect((await recusar(c.visita.id, doResponsavel(c.visita, { motivo: "NAO_ATENDEMOS" }))).status).toBe(200);
    expect(await statusDoProjeto(adiantado)).toBe("ELABORANDO_PROPOSTA");
  });

  it("com outra visita PENDENTE VENCIDA no projeto o pedido ainda encerra (a vencida não é visita aberta)", async () => {
    const projeto = await novoProjeto("recusa com vencida");
    const velha = await reservar(projeto, dias[13]!, 1);
    await venceu(velha.visita.id);
    const nova = await reservar(projeto, dias[13]!, 2);
    expect((await recusar(nova.visita.id, doResponsavel(nova.visita, { motivo: "NAO_ATENDEMOS" }))).status).toBe(200);
    expect(await statusDoProjeto(projeto)).toBe("PERDIDO");
  });
});

describe("PATCH /visitas/{id}, lembrete e visita de outra origem", () => {
  it("remarcar volta a pendente com NOVO código e prazo, libera o horário antigo e o código velho deixa de valer", async () => {
    const projeto = await novoProjeto("remarcar");
    const { visita, janela } = await reservar(projeto, dias[3]!, 1);
    await confirmar(visita.id, doResponsavel(visita)); // já confirmada pelo Marcelo
    const nova = (await janelas(dias[3]!)).find((j) => j.inicio !== janela.inicio)!;
    const r = await alterar(visita.id, { acao: "REMARCAR", novoInicio: nova.inicio, novoFim: nova.fim });
    const corpo = (await r.json()) as VisitaApi;
    expect([r.status, corpo.status, corpo.inicio]).toEqual([200, "PENDENTE_CONFIRMACAO", nova.inicio]);
    expect(conferirContrato("alterarVisita", r.status, corpo)).toEqual([]);
    expect(corpo.codigoConfirmacao).not.toBe(visita.codigoConfirmacao);
    expect((await janelas(dias[3]!)).map((j) => j.inicio)).toContain(janela.inicio); // o horário antigo voltou
    const velho = await confirmar(visita.id, doResponsavel(visita));
    expect([velho.status, (await velho.json()).codigo]).toEqual([422, "CODIGO_INVALIDO"]);
    expect((await confirmar(visita.id, doResponsavel(corpo))).status).toBe(200);
    // remarcar para horário ocupado: 409
    const outroProjeto = await novoProjeto("remarcar ocupado");
    const outra = await reservar(outroProjeto, dias[3]!, 3);
    const ocupado = await alterar(outra.visita.id, { acao: "REMARCAR", novoInicio: nova.inicio, novoFim: nova.fim });
    expect([ocupado.status, (await ocupado.json()).codigo]).toEqual([409, "HORARIO_INDISPONIVEL"]);
    const semHorarios = await alterar(outra.visita.id, { acao: "REMARCAR" });
    expect(semHorarios.status).toBe(422);
  });

  it("cancelar libera o horário; confirmar presença do cliente não muda o estado; visita encerrada é 409 VISITA_ENCERRADA", async () => {
    const projeto = await novoProjeto("cancelar");
    const { visita, janela } = await reservar(projeto, dias[4]!, 1);
    const presenca = (await (await alterar(visita.id, { acao: "CONFIRMAR_PRESENCA" })).json()) as VisitaApi;
    expect([presenca.status, typeof presenca.presencaConfirmadaEm]).toEqual(["PENDENTE_CONFIRMACAO", "string"]); // continua pendente do Marcelo
    const r = await alterar(visita.id, { acao: "CANCELAR" });
    const corpo = (await r.json()) as VisitaApi;
    expect([r.status, corpo.status]).toEqual([200, "CANCELADA"]);
    expect(conferirContrato("alterarVisita", r.status, corpo)).toEqual([]);
    expect((await janelas(dias[4]!)).map((j) => j.inicio)).toContain(janela.inicio);
    const de_novo = await alterar(visita.id, { acao: "CANCELAR" });
    expect([de_novo.status, (await de_novo.json()).codigo]).toEqual([409, "VISITA_ENCERRADA"]);
    const confirma = await confirmar(visita.id, doResponsavel(visita));
    expect([confirma.status, (await confirma.json()).codigo]).toEqual([409, "VISITA_NAO_PENDENTE"]);
    expect(await prisma.interacao.count({ where: { projetoId: projeto, texto: { contains: "cancelada pelo agente" } } })).toBe(1);
  });

  it("lembrete de confirmação: marca uma vez, é idempotente e a pendente traz lembreteConfirmacaoApos", async () => {
    const projeto = await novoProjeto("lembrete");
    const { visita } = await reservar(projeto, dias[5]!, 1);
    const r = await lembrar(visita.id);
    const corpo = (await r.json()) as VisitaApi;
    expect(r.status).toBe(200);
    expect(conferirContrato("marcarLembreteDeConfirmacaoEnviado", r.status, corpo)).toEqual([]);
    expect(achadosDeDadoSensivel(corpo)).toEqual([]);
    expect(typeof corpo.lembreteConfirmacaoEnviadoEm).toBe("string");
    const de_novo = (await (await lembrar(visita.id)).json()) as VisitaApi;
    expect(de_novo.lembreteConfirmacaoEnviadoEm).toBe(corpo.lembreteConfirmacaoEnviadoEm); // não mexe na hora já gravada
    await confirmar(visita.id, doResponsavel(visita));
    const depois = await lembrar(visita.id);
    expect([depois.status, (await depois.json()).codigo]).toEqual([409, "VISITA_NAO_PENDENTE"]);
  });

  it("visita criada à mão (outra origem): 403 VISITA_DE_OUTRA_ORIGEM em confirmar, recusar, lembrete e PATCH, e a lista não traz o telefone", async () => {
    const projeto = await novoProjeto("manual");
    const inicio = new Date(`${dias[6]}T13:00:00-03:00`);
    const manual = await prisma.eventoAgenda.create({ data: { tipo: "VISITA_TECNICA", inicio, fim: new Date(inicio.getTime() + 3_600_000), projetoId: projeto, clienteId, status: "AGENDADO" } });
    for (const [nome, r] of [
      ["confirmar", await confirmar(manual.id, { codigo: "ABCDE", remetenteTelefone: TELEFONE_DO_RESPONSAVEL })],
      ["recusar", await recusar(manual.id, { codigo: "ABCDE", remetenteTelefone: TELEFONE_DO_RESPONSAVEL })],
      ["lembrete", await lembrar(manual.id)],
      ["patch", await alterar(manual.id, { acao: "CANCELAR" })],
    ] as const) {
      const corpo = await r.json();
      expect([nome, r.status, corpo.codigo]).toEqual([nome, 403, "VISITA_DE_OUTRA_ORIGEM"]);
      expect(conferirContrato("alterarVisita", r.status, corpo)).toEqual([]);
    }
    const lista = (await (await visitas(`data=${dias[6]}`)).json()) as { visitas: VisitaApi[] };
    const dela = lista.visitas.find((v) => v.id === manual.id)!;
    expect([dela.origem, dela.status, dela.telefone, dela.clienteId]).toEqual(["MANUAL", "CONFIRMADA", undefined, undefined]);
    expect((await evento(manual.id)).status).toBe("AGENDADO"); // nada mudou
    const inexistente = await confirmar("nao-existe", { codigo: "ABCDE", remetenteTelefone: TELEFONE_DO_RESPONSAVEL });
    expect([inexistente.status, (await inexistente.json()).codigo]).toEqual([404, "NAO_ENCONTRADO"]);
  });
});

describe("GET /visitas", () => {
  // Dia só deste teste e janela 0 a cada vez: com visita de 90 minutos as janelas vizinhas se sobrepõem.
  it("por dia, por estado e por atualizadasDesde (ordem de statusAtualizadoEm, com a vencida como EXPIRADA mesmo sem o job)", async () => {
    const desde = new Date(Date.now() - 120_000).toISOString(); // folga para a diferença entre o relógio do banco e o desta máquina
    const [pa, pb, pc] = [await novoProjeto("lista A"), await novoProjeto("lista B"), await novoProjeto("lista C")];
    const a = await reservar(pa, dias[16]!, 0);
    const b = await reservar(pb, dias[16]!, 0);
    const c = await reservar(pc, dias[16]!, 0);
    await confirmar(a.visita.id, doResponsavel(a.visita));
    await recusar(b.visita.id, doResponsavel(b.visita, { motivo: "NAO_ATENDEMOS" }));
    await venceu(c.visita.id);

    const porDia = await visitas(`data=${dias[16]}&origem=AGENTE_WHATSAPP`);
    const doDia = (await porDia.json()) as { visitas: VisitaApi[] };
    expect(porDia.status).toBe(200);
    expect(conferirContrato("listarVisitas", porDia.status, doDia)).toEqual([]);
    expect(achadosDeDadoSensivel(doDia)).toEqual([]);
    const por = new Map(doDia.visitas.map((v) => [v.id, v]));
    expect([por.get(a.visita.id)?.status, por.get(b.visita.id)?.status, por.get(c.visita.id)?.status]).toEqual(["CONFIRMADA", "RECUSADA", "EXPIRADA"]);
    expect(por.get(b.visita.id)?.motivoRecusa).toBe("NAO_ATENDEMOS");
    expect(por.get(c.visita.id)?.codigoConfirmacao).toBeUndefined(); // vencida: sem código nem prazo

    const recentes = (await (await visitas(`origem=AGENTE_WHATSAPP&atualizadasDesde=${encodeURIComponent(desde)}`)).json()) as { visitas: VisitaApi[] };
    const ids = recentes.visitas.map((v) => v.id);
    for (const v of [a.visita, b.visita, c.visita]) expect(ids).toContain(v.id);
    const marcas = recentes.visitas.map((v) => Date.parse(v.statusAtualizadoEm));
    expect(marcas).toEqual([...marcas].sort((x, y) => x - y));
    expect(recentes.visitas.length).toBeLessThanOrEqual(200);

    const soVencidas = (await (await visitas(`status=EXPIRADA&data=${dias[16]}`)).json()) as { visitas: VisitaApi[] };
    expect(soVencidas.visitas.map((v) => v.id)).toContain(c.visita.id);
    expect(soVencidas.visitas.every((v) => v.status === "EXPIRADA")).toBe(true);
    const pendentes = (await (await visitas(`status=PENDENTE_CONFIRMACAO&data=${dias[16]}`)).json()) as { visitas: VisitaApi[] };
    expect(pendentes.visitas.map((v) => v.id)).not.toContain(c.visita.id); // a vencida nunca aparece como pendente
  });

  it("sem nenhum filtro, status desconhecido e parâmetro desconhecido são 422", async () => {
    for (const q of ["", "status=QUALQUER", `data=${dias[8]}&intruso=1`, "atualizadasDesde=ontem", "origem=OUTRA&data=2030-01-02"]) {
      const r = await visitas(q);
      const corpo = await r.json();
      expect([q, r.status, corpo.codigo]).toEqual([q, 422, "DADOS_INVALIDOS"]);
      expect(conferirContrato("listarVisitas", r.status, corpo)).toEqual([]);
    }
  });
});
