import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { GET as getClientes } from "@/app/api/v1/clientes/route";
import { POST as postLeads } from "@/app/api/v1/leads/route";
import { atorDeChaveApi, atorDeUsuario } from "@/lib/ator";
import { criarClientePrisma } from "@/lib/db/criar-cliente";
import { dataLocalDoInstante } from "@/lib/formatadores";
import { clientesComOMesmoTelefone } from "@/modules/clientes/queries";
import { emitirChaveApi } from "@/modules/integracoes/servico";
import { registrarLead } from "@/modules/leads/servico";

import { conferirContrato } from "../contrato/conferir";
import { achadosDeDadoSensivel } from "../contrato/dado-minimo";
import { comConexao, configurarResponsaveisDoAgente, criarUsuarioDeTeste } from "./banco-teste";

/**
 * Fase 8-A2: `GET /clientes` e `POST /leads` (rotas reais, banco compartilhado). Só toca registros com telefone da faixa de teste
 * (+5522 98001 00NN), projetos "Int Lead ..." e a chave "Int Api Lead ...". Os destinatários são um usuário de teste
 * ("int-lead-dest"); a lista REAL de responsáveis do agente é guardada e devolvida ao fim.
 */
/** Marca os clientes criados à mão pelos testes (o nome fica natural: o primeiro nome importa para a regra de equivalência). */
const MARCADOR = "Int Lead teste";
const PREFIXO_CHAVE = "Int Api Lead ";
const LOGIN_DESTINO = "int-lead-dest";
const LOGIN_INATIVO = "int-lead-inativo";
const IP = "198.51.100.150";
const prisma = criarClientePrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL);
const dono = atorDeUsuario({ id: `int-lead-${randomUUID()}`, nome: "Int Lead Dono" });

let chave = "";
let chaveId = "";
let destinoId = "";
let inativoId = "";
let restaurarResponsaveis: () => Promise<void>;
let existiaContador2027 = false;

const hoje = () => dataLocalDoInstante(new Date());

/** Código `P-9999-...` único por projeto de teste (sem sorteio: sorteio colide). */
let contadorDeCodigos = 0;
const baseDeCodigos = Date.now() % 1_000_000;
const novoCodigoDeTeste = () => baseDeCodigos * 100 + contadorDeCodigos++;

async function limpar() {
  await comConexao(async (c) => {
    // SÓ o que é de teste: clientes criados pela chave "Int Api Lead ..." ou marcados com origemDetalhe = MARCADOR. Nunca por faixa de telefone.
    const clientes = `SELECT id FROM "Cliente" WHERE "origemDetalhe" = '${MARCADOR}' OR "chaveApiId" IN (SELECT id FROM "ChaveApi" WHERE nome LIKE $1)`;
    const params = [`${PREFIXO_CHAVE}%`];
    const projetos = `SELECT id FROM "Projeto" WHERE "clienteId" IN (${clientes})`;
    const ids = (await c.query<{ id: string }>(projetos, params)).rows.map((r) => r.id);
    for (const id of ids) {
      await c.query(`DELETE FROM "Notificacao" WHERE "chaveUnica" LIKE $1 OR "chaveUnica" LIKE $2`, [`agente:lead:${id}:%`, `agente:especial:${id}:%`]);
    }
    await c.query(`DELETE FROM "Tarefa" WHERE "projetoId" IN (${projetos})`, params);
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'Projeto' AND "entidadeId" IN (${projetos})`, params);
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'Cliente' AND "entidadeId" IN (${clientes})`, params);
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'EnderecoCliente' AND "entidadeId" IN (SELECT id FROM "EnderecoCliente" WHERE "clienteId" IN (${clientes}))`, params);
    await c.query(`DELETE FROM "Interacao" WHERE "clienteId" IN (${clientes})`, params);
    await c.query(`DELETE FROM "HistoricoFaseProjeto" WHERE "projetoId" IN (${projetos})`, params);
    await c.query(`DELETE FROM "EtapaProjeto" WHERE "projetoId" IN (${projetos})`, params);
    await c.query(`DELETE FROM "Projeto" WHERE "clienteId" IN (${clientes})`, params);
    await c.query(`DELETE FROM "EnderecoCliente" WHERE "clienteId" IN (${clientes})`, params);
    await c.query(`DELETE FROM "Cliente" WHERE "origemDetalhe" = '${MARCADOR}' OR "chaveApiId" IN (SELECT id FROM "ChaveApi" WHERE nome LIKE $1)`, params);
    const minhas = `SELECT id FROM "ChaveApi" WHERE nome LIKE $1`;
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'ChaveApi' AND "entidadeId" IN (${minhas})`, [`${PREFIXO_CHAVE}%`]);
    await c.query(`DELETE FROM "RequisicaoIdempotente" WHERE "chaveApiId" IN (${minhas})`, [`${PREFIXO_CHAVE}%`]);
    await c.query(`DELETE FROM "LimiteRequisicao" WHERE alvo LIKE 'chave:%' AND substring(alvo from 7) IN (${minhas})`, [`${PREFIXO_CHAVE}%`]);
    await c.query(`DELETE FROM "LimiteRequisicao" WHERE alvo LIKE $1`, [`ip:${IP}%`]);
    await c.query(`DELETE FROM "ChaveApi" WHERE nome LIKE $1`, [`${PREFIXO_CHAVE}%`]);
    await c.query(`DELETE FROM "Usuario" WHERE login IN ($1, $2)`, [LOGIN_DESTINO, LOGIN_INATIVO]);
    // O contador de códigos não pode "gastar" números dos testes: volta ao maior código real do ano de SÃO PAULO (e some o de 2027, se o teste criou).
    await c.query(`UPDATE "ContadorSequencia" SET valor = coalesce((SELECT max(substring("codigo" from 8)::int) FROM "Projeto" WHERE "codigo" LIKE 'P-' || extract(year from (now() AT TIME ZONE 'America/Sao_Paulo'))::text || '-%'), 0) WHERE chave = 'projeto:' || extract(year from (now() AT TIME ZONE 'America/Sao_Paulo'))::text`);
    if (!existiaContador2027) await c.query(`DELETE FROM "ContadorSequencia" WHERE chave = 'projeto:2027' AND NOT EXISTS (SELECT 1 FROM "Projeto" WHERE codigo LIKE 'P-2027-%')`);
  });
}

beforeAll(async () => {
  existiaContador2027 = await comConexao(async (c) => (await c.query(`SELECT 1 FROM "ContadorSequencia" WHERE chave = 'projeto:2027'`)).rowCount === 1);
  await limpar();
  await criarUsuarioDeTeste(LOGIN_DESTINO, "Senha-Int-Lead-1");
  await criarUsuarioDeTeste(LOGIN_INATIVO, "Senha-Int-Lead-2");
  const ids = await comConexao(async (c) => (await c.query<{ id: string; login: string }>(`SELECT id, login FROM "Usuario" WHERE login IN ($1, $2)`, [LOGIN_DESTINO, LOGIN_INATIVO])).rows);
  destinoId = ids.find((u) => u.login === LOGIN_DESTINO)!.id;
  inativoId = ids.find((u) => u.login === LOGIN_INATIVO)!.id;
  await comConexao((c) => c.query(`UPDATE "Usuario" SET ativo = false WHERE id = $1`, [inativoId]));
  restaurarResponsaveis = (await configurarResponsaveisDoAgente([destinoId])).restaurar;
  const criada = await prisma.$transaction((tx) => emitirChaveApi(tx, dono, { nome: `${PREFIXO_CHAVE}agente`, limitePorMinuto: 600 }, null));
  chave = criada.chave;
  chaveId = criada.id;
});

afterAll(async () => {
  await limpar();
  await restaurarResponsaveis();
  await prisma.$disconnect();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const definirResponsaveis = (ids: string[]) => comConexao((c) => c.query(`UPDATE "ConfiguracaoEmpresa" SET "agenteResponsaveisIds" = $1::text[] WHERE id = 'singleton'`, [ids]));

function pedido(metodo: "GET" | "POST", url: string, opcoes: { corpo?: unknown; bruto?: string; idempotencia?: string } = {}): NextRequest {
  const h: Record<string, string> = { authorization: `Bearer ${chave}`, "x-forwarded-for": IP };
  if (opcoes.idempotencia) h["idempotency-key"] = opcoes.idempotencia;
  const temCorpo = opcoes.corpo !== undefined || opcoes.bruto !== undefined;
  if (temCorpo) h["content-type"] = "application/json";
  return new NextRequest(`http://localhost${url}`, { method: metodo, headers: h, body: temCorpo ? (opcoes.bruto ?? JSON.stringify(opcoes.corpo)) : undefined });
}

const lead = (telefone: string, extra: Record<string, unknown> = {}) => ({
  nome: "Maria Souza",
  telefone,
  produto: "Int Lead guarda-corpo",
  cidade: "Macaé",
  origem: "AGENTE_WHATSAPP",
  ...extra,
});

const enviar = (corpo: unknown, idempotencia = `lead-${randomUUID()}`) => postLeads(pedido("POST", "/api/v1/leads", { corpo, idempotencia }));
const buscar = (telefone: string) => getClientes(pedido("GET", `/api/v1/clientes?telefone=${telefone}`));

describe("POST /leads: cliente novo", () => {
  it("cria cliente, projeto, linha do tempo, tarefa e notificação, tudo ligado à chave", async () => {
    const r = await enviar(
      lead("22980010001", {
        endereco: "Rua das Acácias, 120",
        medidas: "Sacada de 3,2 m",
        material: "Vidro temperado 10 mm",
        faseObra: "PRONTA",
        prazoDesejadoCliente: "antes do Natal",
        preferenciaVisita: { dias: ["terca", "quinta"], turno: "MANHA" },
        condominio: { aprovouFachada: "NAO_SABE", horariosPermitidos: "8h às 17h" },
        sinais: ["CASA_INTEIRA"],
        observacoes: "Prefere WhatsApp",
      }),
    );
    expect(r.status).toBe(200);
    const corpo = await r.json();
    expect(conferirContrato("registrarLead", 200, corpo)).toEqual([]);
    expect(achadosDeDadoSensivel(corpo)).toEqual([]); // dado mínimo: POST /leads
    expect(Object.keys(corpo).sort()).toEqual(["clienteId", "projetoId", "url"]);
    expect(corpo.url).toContain(`/projetos/${corpo.projetoId}`);

    const cliente = await prisma.cliente.findUniqueOrThrow({ where: { id: corpo.clienteId } });
    expect([cliente.nome, cliente.telefone, cliente.whatsapp, cliente.origem, cliente.chaveApiId, cliente.criadoPorId]).toEqual(["Maria Souza", "+5522980010001", "+5522980010001", "WHATSAPP", chaveId, null]);

    const projeto = await prisma.projeto.findUniqueOrThrow({ where: { id: corpo.projetoId } });
    expect(projeto.status).toBe("NOVO_LEAD");
    expect([projeto.titulo, projeto.origem, projeto.faseDaObra, projeto.prazoDesejado, projeto.chaveApiId, projeto.responsavelId, projeto.criadoPorId]).toEqual(["Int Lead guarda-corpo", "WHATSAPP", "PRONTA", "antes do Natal", chaveId, destinoId, null]);
    expect(projeto.canal).toContain("agente");
    expect(projeto.codigo).toMatch(/^P-\d{4}-\d{4}$/);
    for (const trecho of ["Medidas: Sacada de 3,2 m", "Material: Vidro temperado 10 mm", "terça-feira, quinta-feira, de manhã", "Condomínio: não sabe se a fachada foi aprovada", "Sinais: CASA_INTEIRA", "Observações: Prefere WhatsApp"]) {
      expect(projeto.observacoes, trecho).toContain(trecho);
    }
    const endereco = await prisma.enderecoCliente.findUniqueOrThrow({ where: { id: projeto.enderecoObraId! } });
    expect([endereco.logradouro, endereco.cidade, endereco.condominio, endereco.horariosPermitidos]).toEqual(["Rua das Acácias, 120", "Macaé", true, "8h às 17h"]);

    expect(await prisma.historicoFaseProjeto.count({ where: { projetoId: projeto.id, de: null, para: "NOVO_LEAD" } })).toBe(1);
    const interacoes = await prisma.interacao.findMany({ where: { projetoId: projeto.id } });
    expect(interacoes).toHaveLength(1);
    expect([interacoes[0]!.tipo, interacoes[0]!.chaveApiId, interacoes[0]!.criadoPorId, interacoes[0]!.clienteId]).toEqual(["WHATSAPP", chaveId, null, cliente.id]);
    expect(interacoes[0]!.texto).toContain("Pedido registrado pelo agente de atendimento");

    const tarefas = await prisma.tarefa.findMany({ where: { projetoId: projeto.id } });
    expect(tarefas.map((t) => t.titulo)).toEqual(["Contatar com valor estimado antes da visita"]);
    expect([tarefas[0]!.responsavelId, tarefas[0]!.clienteId, tarefas[0]!.status]).toEqual([destinoId, cliente.id, "ABERTA"]);
    expect([hoje(), dataLocalDoInstante(new Date(Date.now() + 5000))]).toContain(tarefas[0]!.vencimento!.toISOString().slice(0, 10));

    const notificacoes = await prisma.notificacao.findMany({ where: { chaveUnica: { startsWith: `agente:lead:${projeto.id}:` } } });
    expect(notificacoes.map((n) => [n.usuarioId, n.tipo, n.link])).toEqual([[destinoId, "LEAD_AGENTE", `/projetos/${projeto.id}`]]);
    expect(notificacoes[0]!.texto).toBe("Maria · Macaé");

    const auditorias = await prisma.logAuditoria.findMany({ where: { entidadeId: { in: [cliente.id, projeto.id] }, acao: "CRIAR" } });
    expect(auditorias).toHaveLength(2);
    for (const a of auditorias) expect([a.chaveApiId, a.usuarioId, a.usuarioNome]).toEqual([chaveId, null, `Chave de API: ${PREFIXO_CHAVE}agente`]);
    expect(await prisma.eventoAgenda.count({ where: { projetoId: projeto.id } })).toBe(0);
    // O endereço novo também é auditado (com a chave).
    expect(await prisma.logAuditoria.count({ where: { entidade: "EnderecoCliente", entidadeId: projeto.enderecoObraId!, acao: "CRIAR", chaveApiId: chaveId } })).toBe(1);
  });

  it("orçamento sem visita cria a tarefa de proposta (e não a de valor estimado); sem medidas e com visita, nenhuma", async () => {
    const semVisita = await (await enviar(lead("22980010002", { atendimento: "ORCAMENTO_SEM_VISITA", medidas: "1,2 x 1,9" }))).json();
    const tarefas = await prisma.tarefa.findMany({ where: { projetoId: semVisita.projetoId } });
    expect(tarefas.map((t) => t.titulo)).toEqual(["Montar proposta com as medidas e o material informados (conferir as medidas se fechar)"]);

    const semMedidas = await (await enviar(lead("22980010003"))).json();
    expect(await prisma.tarefa.count({ where: { projetoId: semMedidas.projetoId } })).toBe(0);
  });

  it("nenhuma tarefa promete valor ao cliente", async () => {
    const r = await (await enviar(lead("22980010004", { medidas: "2 x 2", pedidoEspecial: true }))).json();
    const tarefas = await prisma.tarefa.findMany({ where: { projetoId: r.projetoId } });
    expect(tarefas.length).toBeGreaterThan(0);
    // Nenhum valor em dinheiro, nenhuma estimativa em número, nenhuma promessa de preço ao cliente.
    for (const t of tarefas) expect(`${t.titulo} ${t.descricao}`).not.toMatch(/R\$|reais|\d[.,]\d{2}\b|estimativa de|orçamento de|custa/i);
  });
});

describe("POST /leads: mesmo telefone", () => {
  it("o mesmo telefone em formatos diferentes e o primeiro nome equivalente são o MESMO cliente; cada pedido é um projeto novo", async () => {
    const formatos = ["22980010005", "5522980010005", "2280010005", "552280010005"];
    const nomes = ["Maria Souza", "MARIA", "María da Silva", "maria"];
    const respostas = [];
    for (let i = 0; i < formatos.length; i++) respostas.push(await (await enviar(lead(formatos[i]!, { nome: nomes[i], produto: `Int Lead formato ${i}` }))).json());
    expect(new Set(respostas.map((r) => r.clienteId)).size).toBe(1);
    expect(new Set(respostas.map((r) => r.projetoId)).size).toBe(4);
    expect(await prisma.cliente.count({ where: { telefone: "+5522980010005" } })).toBe(1);
    // O cliente existente não foi sobrescrito (o nome do primeiro pedido continua).
    expect((await prisma.cliente.findUniqueOrThrow({ where: { id: respostas[0].clienteId } })).nome).toBe("Maria Souza");
  });

  it("celular antigo, já cadastrado SEM o 9, é achado e reaproveitado (a busca procura as duas formas)", async () => {
    const antigo = await prisma.cliente.create({ data: { nome: "Antônio Velho", telefone: "+552280010006", whatsapp: "+552280010006", origemDetalhe: MARCADOR }, select: { id: true } });
    const r = await (await enviar(lead("22980010006", { nome: "antonio" }))).json();
    expect(r.clienteId).toBe(antigo.id);
    const achado = await (await buscar("22980010006")).json();
    expect(achado.clientes.map((c: { id: string }) => c.id)).toEqual([antigo.id]);
  });

  it("mesmo telefone e nome DIFERENTE vira cliente separado ligado ao mesmo número (sem mesclar e sem rejeitar)", async () => {
    const maria = await (await enviar(lead("22980010007", { nome: "Maria Souza" }))).json();
    const irma = await (await enviar(lead("22980010007", { nome: "Rita Souza", produto: "Int Lead para a irmã" }))).json();
    expect(irma.clienteId).not.toBe(maria.clienteId);
    expect(await prisma.cliente.count({ where: { telefone: "+5522980010007" } })).toBe(2);
    const achado = await (await buscar("22980010007")).json();
    expect(achado.clientes.map((c: { nome: string }) => c.nome).sort()).toEqual(["Maria", "Rita"]);

    // Aviso na ficha do cliente (derivado na consulta, sem coluna): cada um enxerga o outro; quem está sozinho no número não vê aviso.
    expect((await clientesComOMesmoTelefone(maria.clienteId, ["+5522980010007"])).map((c) => c.nome)).toEqual(["Rita Souza"]);
    expect((await clientesComOMesmoTelefone(irma.clienteId, ["+5522980010007"])).map((c) => c.nome)).toEqual(["Maria Souza"]);
    expect((await clientesComOMesmoTelefone(irma.clienteId, ["+552280010007"])).map((c) => c.nome)).toEqual(["Maria Souza"]); // forma sem o 9
    expect(await clientesComOMesmoTelefone(maria.clienteId, [null, undefined])).toEqual([]);
    const sozinho = await (await enviar(lead("22980010022", { nome: "Solitário Souza", produto: "Int Lead sozinho" }))).json();
    expect(await clientesComOMesmoTelefone(sozinho.clienteId, ["+5522980010022"])).toEqual([]);
    // Cliente excluído (exclusão lógica) não conta no aviso.
    await prisma.cliente.update({ where: { id: irma.clienteId }, data: { deletadoEm: new Date() } });
    expect(await clientesComOMesmoTelefone(maria.clienteId, ["+5522980010007"])).toEqual([]);
  });

  it("pedidos simultâneos do mesmo telefone e nome criam UM cliente e um projeto para cada chave", async () => {
    const respostas = await Promise.all(Array.from({ length: 5 }, (_, i) => enviar(lead("22980010008", { produto: `Int Lead simultâneo ${i}` })).then((r) => r.json())));
    expect(new Set(respostas.map((r) => r.clienteId)).size).toBe(1);
    expect(new Set(respostas.map((r) => r.projetoId)).size).toBe(5);
    expect(await prisma.cliente.count({ where: { telefone: "+5522980010008" } })).toBe(1);
  });
});

describe("POST /leads: idempotência e validação", () => {
  it("repetir a MESMA chave devolve o mesmo resultado sem duplicar; três chaves diferentes criam três projetos", async () => {
    const k = `lead-${randomUUID()}`;
    const corpo = lead("22980010009", { produto: "Int Lead idempotente" });
    const a = await (await enviar(corpo, k)).json();
    const bRes = await enviar(corpo, k);
    expect(bRes.headers.get("idempotent-replayed")).toBe("true");
    expect(await bRes.json()).toEqual(a);
    expect(await prisma.projeto.count({ where: { clienteId: a.clienteId } })).toBe(1);
    expect(await prisma.interacao.count({ where: { projetoId: a.projetoId } })).toBe(1);
    expect(await prisma.notificacao.count({ where: { chaveUnica: { startsWith: `agente:lead:${a.projetoId}:` } } })).toBe(1);

    for (let i = 0; i < 2; i++) await enviar(corpo);
    expect(await prisma.projeto.count({ where: { clienteId: a.clienteId } })).toBe(3);
    expect(await prisma.cliente.count({ where: { telefone: "+5522980010009" } })).toBe(1);
  });

  it("campo desconhecido, corpo acima do limite e telefone não brasileiro são recusados", async () => {
    const grandeDemais = await enviar(lead("22980010010", { produto: "P".repeat(161) }));
    expect([grandeDemais.status, (await grandeDemais.json()).codigo]).toEqual([422, "DADOS_INVALIDOS"]);

    const desconhecido = await enviar({ ...lead("22980010010"), intruso: 1 });
    expect(desconhecido.status).toBe(422);
    expect((await desconhecido.json()).codigo).toBe("DADOS_INVALIDOS");

    const grande = await postLeads(pedido("POST", "/api/v1/leads", { bruto: JSON.stringify(lead("22980010010", { observacoes: "a".repeat(70 * 1024) })), idempotencia: `lead-${randomUUID()}` }));
    expect(grande.status).toBe(413);

    for (const telefone of ["14155550123", "441234567890", "5500980010010"]) {
      const r = await enviar(lead(telefone));
      expect([r.status, (await r.json()).codigo], telefone).toEqual([422, "TELEFONE_INVALIDO"]);
    }
    expect(await prisma.cliente.count({ where: { telefone: { startsWith: "+5522980010010" } } })).toBe(0);
  });

  it("não perde lead por detalhe: sábado e domingo são aceitos e anotados (nada é agendado) e pedido especial sem motivo vira 'não informado'", async () => {
    const r = await enviar(lead("22980010011", { preferenciaVisita: { dias: ["sabado", "domingo"], turno: "INDIFERENTE" }, pedidoEspecial: true, produto: "Int Lead especial" }));
    expect(r.status).toBe(200);
    const { projetoId } = await r.json();
    const projeto = await prisma.projeto.findUniqueOrThrow({ where: { id: projetoId } });
    expect(projeto.observacoes).toContain("sábado, domingo");
    expect(projeto.observacoes).toContain("a Pontual não faz visita no fim de semana");
    expect(projeto.observacoes).toContain("Motivo: não informado");
    expect(await prisma.eventoAgenda.count({ where: { projetoId } })).toBe(0);
    const tarefas = await prisma.tarefa.findMany({ where: { projetoId } });
    expect(tarefas.map((t) => t.tipo)).toEqual(["AGENTE_PEDIDO_ESPECIAL"]);
    expect(tarefas[0]!.descricao).toContain("Motivo: não informado");
    const especial = await prisma.notificacao.findMany({ where: { chaveUnica: { startsWith: `agente:especial:${projetoId}:` } } });
    expect(especial.map((n) => [n.usuarioId, n.tipo, n.texto])).toEqual([[destinoId, "PEDIDO_ESPECIAL_AGENTE", "Motivo: não informado"]]);

    const comMotivo = await (await enviar(lead("22980010012", { pedidoEspecial: true, motivoPedidoEspecial: "Fachada estrutural", produto: "Int Lead especial 2" }))).json();
    const n = await prisma.notificacao.findFirstOrThrow({ where: { chaveUnica: { startsWith: `agente:especial:${comMotivo.projetoId}:` } } });
    expect(n.texto).toBe("Motivo: Fachada estrutural");
  });

  it("o texto do cliente é guardado como dado (não é interpretado como HTML)", async () => {
    const r = await (await enviar(lead("22980010013", { produto: "Int Lead <b>x</b>", observacoes: "<script>alert(1)</script>" }))).json();
    const projeto = await prisma.projeto.findUniqueOrThrow({ where: { id: r.projetoId } });
    expect(projeto.titulo).toBe("Int Lead <b>x</b>");
    expect(projeto.observacoes).toContain("<script>alert(1)</script>");
  });
});

describe("responsáveis do agente: configuração incompleta não perde o lead", () => {
  it("com a lista configurada, só quem foi escolhido recebe (e é o responsável do projeto)", async () => {
    const { projetoId } = await (await enviar(lead("22980010014", { medidas: "1 x 1", produto: "Int Lead responsável" }))).json();
    const notificados = (await prisma.notificacao.findMany({ where: { chaveUnica: { startsWith: `agente:lead:${projetoId}:` } } })).map((n) => n.usuarioId);
    expect(notificados).toEqual([destinoId]);
    expect((await prisma.projeto.findUniqueOrThrow({ where: { id: projetoId } })).responsavelId).toBe(destinoId);
  });

  it("lista VAZIA: o lead é registrado, as notificações vão a todos os administradores ativos, com aviso no log, e o responsável fica em branco", async () => {
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await definirResponsaveis([]);
    try {
      const r = await enviar(lead("22980010015", { medidas: "1 x 1", produto: "Int Lead lista vazia" }));
      expect(r.status).toBe(200);
      const { projetoId } = await r.json();
      const admins = (await comConexao((c) => c.query<{ id: string }>(`SELECT id FROM "Usuario" WHERE papel = 'ADMIN' AND ativo AND "deletadoEm" IS NULL`))).rows.map((u) => u.id).sort();
      expect(admins.length).toBeGreaterThan(0);
      const notificados = (await prisma.notificacao.findMany({ where: { chaveUnica: { startsWith: `agente:lead:${projetoId}:` } } })).map((n) => n.usuarioId).sort();
      expect(notificados).toEqual(admins);
      const projeto = await prisma.projeto.findUniqueOrThrow({ where: { id: projetoId } });
      expect(projeto.responsavelId).toBeNull();
      expect((await prisma.tarefa.findMany({ where: { projetoId } })).every((t) => t.responsavelId === null)).toBe(true);
      const linhas = aviso.mock.calls.map((c) => String(c[0]));
      expect(linhas.some((l) => l.includes("api.v1.leads.responsaveis-incompletos"))).toBe(true);
      // O aviso não carrega dado do cliente.
      expect(linhas.join(" ")).not.toContain("Maria");
    } finally {
      await definirResponsaveis([destinoId]);
    }
  });

  it("lista só com usuário INATIVO também é incompleta (mesma rede de segurança)", async () => {
    await definirResponsaveis([inativoId]);
    try {
      const { projetoId } = await (await enviar(lead("22980010016", { produto: "Int Lead inativo" }))).json();
      const notificados = (await prisma.notificacao.findMany({ where: { chaveUnica: { startsWith: `agente:lead:${projetoId}:` } } })).map((n) => n.usuarioId);
      expect(notificados).not.toContain(inativoId);
      expect(notificados.length).toBeGreaterThan(0);
      expect((await prisma.projeto.findUniqueOrThrow({ where: { id: projetoId } })).responsavelId).toBeNull();
    } finally {
      await definirResponsaveis([destinoId]);
    }
  });
});

describe("fuso America/Sao_Paulo", () => {
  const ator = () => atorDeChaveApi({ id: chaveId, nome: `${PREFIXO_CHAVE}agente` });
  const registrarEm = (telefone: string, agora: string) => prisma.$transaction((tx) => registrarLead(tx, ator(), lead(telefone, { medidas: "1 x 1", produto: "Int Lead fuso" }) as never, { ip: null, agora: new Date(agora) }), { timeout: 30_000, maxWait: 10_000 });

  it("22h30 e 23h59 do último dia do ano em São Paulo ainda são 31/12 e o código é do ano de São Paulo", async () => {
    for (const [telefone, agora] of [["22980010017", "2027-01-01T01:30:00Z"], ["22980010018", "2027-01-01T02:59:00Z"]] as const) {
      const r = await registrarEm(telefone, agora);
      const projeto = await prisma.projeto.findUniqueOrThrow({ where: { id: r.projetoId } });
      expect(projeto.codigo.startsWith("P-2026-"), `${agora} ${projeto.codigo}`).toBe(true);
      const tarefa = await prisma.tarefa.findFirstOrThrow({ where: { projetoId: r.projetoId } });
      expect(tarefa.vencimento!.toISOString().slice(0, 10), agora).toBe("2026-12-31");
    }
  });

  it("à meia-noite de São Paulo (00h00 de 01/01) já é o dia e o ano seguintes", async () => {
    const r = await registrarEm("22980010019", "2027-01-01T03:00:00Z");
    const projeto = await prisma.projeto.findUniqueOrThrow({ where: { id: r.projetoId } });
    expect(projeto.codigo.startsWith("P-2027-")).toBe(true);
    const tarefa = await prisma.tarefa.findFirstOrThrow({ where: { projetoId: r.projetoId } });
    expect(tarefa.vencimento!.toISOString().slice(0, 10)).toBe("2027-01-01");
  });
});

describe("GET /clientes", () => {
  let clienteId = "";
  const STATUS: [string, string][] = [
    ["NOVO_LEAD", "LEAD"],
    ["VISITA_AGENDADA", "VISITA_AGENDADA"],
    ["ELABORANDO_PROPOSTA", "PROPOSTA_ENVIADA"],
    ["PROPOSTA_ENVIADA", "PROPOSTA_ENVIADA"],
    ["NEGOCIACAO", "PROPOSTA_ENVIADA"],
    ["APROVADO", "EM_ANDAMENTO"],
    ["EM_EXECUCAO", "EM_ANDAMENTO"],
    ["PERDIDO", "CANCELADO"],
    ["CANCELADO", "OBRA_CANCELADA"],
  ];

  beforeAll(async () => {
    const c = await prisma.cliente.create({
      data: { nome: "Carlos Eduardo Pereira", telefone: "+5522980010020", whatsapp: "+5522980010020", cpfCnpj: "12345678909", email: "carlos.sigiloso@exemplo.com", origemDetalhe: MARCADOR },
      select: { id: true },
    });
    clienteId = c.id;
    await prisma.enderecoCliente.create({ data: { clienteId, logradouro: "Rua Sigilosa dos Fundos, 999", cidade: "Macaé", cep: "27900000", bairro: "Bairro Sigiloso" } });
    const novoProjeto = (titulo: string, status: string) =>
      prisma.projeto.create({ data: { codigo: `P-9999-${novoCodigoDeTeste()}`, titulo, clienteId, status: status as never, chaveApiId: chaveId }, select: { id: true } });
    for (const [status] of STATUS) await novoProjeto(`Int Lead status ${status}`, status);
    const marco = async (titulo: string, status: string, dias: number) => {
      const p = await novoProjeto(titulo, status);
      const fim = new Date(`${dataLocalDoInstante(new Date(Date.now() - dias * 86_400_000))}T00:00:00.000Z`);
      await prisma.etapaProjeto.create({ data: { projetoId: p.id, tipo: "INSTALACAO_ESQUADRIAS", nome: "Instalação", ordem: 1, marcoGarantia: true, status: "CONCLUIDA", fimReal: fim } });
    };
    // Os dias saem da garantia que o dono configurou (nunca um número fixo): dentro dela e além dela.
    const garantia = (await prisma.configuracaoEmpresa.findUniqueOrThrow({ where: { id: "singleton" }, select: { garantiaRegulagemDias: true } })).garantiaRegulagemDias;
    await marco("Int Lead status EM_EXECUCAO instalada", "EM_EXECUCAO", 1);
    await marco("Int Lead status CONCLUIDO garantia", "CONCLUIDO", Math.max(1, Math.floor(garantia / 2)));
    await marco("Int Lead status CONCLUIDO vencida", "CONCLUIDO", garantia + 10);
  });

  it("devolve só o primeiro nome e, de cada projeto, id, título e status traduzido; achado por qualquer formato do telefone", async () => {
    const esperados = new Map<string, string>([...STATUS.map(([s, a]) => [`Int Lead status ${s}`, a] as [string, string]), ["Int Lead status EM_EXECUCAO instalada", "INSTALADO"], ["Int Lead status CONCLUIDO garantia", "GARANTIA"], ["Int Lead status CONCLUIDO vencida", "CONCLUIDO"]]);
    for (const formato of ["22980010020", "5522980010020", "2280010020", "552280010020"]) {
      const r = await buscar(formato);
      expect(r.status, formato).toBe(200);
      const corpo = await r.json();
      expect(conferirContrato("buscarClientes", 200, corpo)).toEqual([]);
      expect(achadosDeDadoSensivel(corpo)).toEqual([]); // dado mínimo: GET /clientes (todos os status e formatos do telefone)
      expect(corpo.clientes).toHaveLength(1);
      expect(corpo.clientes[0].id).toBe(clienteId);
      expect(corpo.clientes[0].nome).toBe("Carlos");
      expect(Object.keys(corpo.clientes[0]).sort()).toEqual(["id", "nome", "projetos"]);
      const recebidos = new Map<string, string>(corpo.clientes[0].projetos.map((p: { titulo: string; status: string }) => [p.titulo, p.status]));
      expect(Object.fromEntries(recebidos)).toEqual(Object.fromEntries(esperados));
      for (const p of corpo.clientes[0].projetos) expect(Object.keys(p).sort()).toEqual(["id", "status", "titulo"]);
    }
  });

  it("não revela CPF, e-mail, endereço nem sobrenome do cliente existente (dado mínimo)", async () => {
    const corpo = await (await buscar("22980010020")).json();
    const texto = JSON.stringify(corpo);
    for (const proibido of ["12345678909", "sigiloso", "Sigilosa", "27900000", "Pereira", "Eduardo", "Rua "]) expect(texto, proibido).not.toContain(proibido);
    expect(achadosDeDadoSensivel(corpo)).toEqual([]);
  });

  it("telefone sem cliente, ou que não é brasileiro, devolve lista vazia; formato fora do contrato é 422", async () => {
    expect(await (await buscar("22980019999")).json()).toEqual({ clientes: [] });
    expect(await (await buscar("14155550123")).json()).toEqual({ clientes: [] });
    for (const ruim of ["abc", "123", "(22)98001-0020", ""]) {
      const r = await getClientes(pedido("GET", `/api/v1/clientes?telefone=${encodeURIComponent(ruim)}`));
      expect(r.status, ruim).toBe(422);
    }
    const semParametro = await getClientes(pedido("GET", "/api/v1/clientes"));
    expect(semParametro.status).toBe(422);
    const extra = await getClientes(pedido("GET", "/api/v1/clientes?telefone=22980010020&nome=x"));
    expect(extra.status).toBe(422);
  });

  it("o cliente deixa de aparecer quando é excluído (exclusão lógica), e o projeto excluído também", async () => {
    const c = await prisma.cliente.create({ data: { nome: "Excluída Silva", telefone: "+5522980010021", whatsapp: "+5522980010021", origemDetalhe: MARCADOR }, select: { id: true } });
    const p = await prisma.projeto.create({ data: { codigo: `P-9999-${novoCodigoDeTeste()}`, titulo: "Int Lead excluído", clienteId: c.id }, select: { id: true } });
    expect((await (await buscar("22980010021")).json()).clientes[0].projetos).toHaveLength(1);
    await prisma.projeto.update({ where: { id: p.id }, data: { deletadoEm: new Date() } });
    expect((await (await buscar("22980010021")).json()).clientes[0].projetos).toHaveLength(0);
    await prisma.cliente.update({ where: { id: c.id }, data: { deletadoEm: new Date() } });
    expect(await (await buscar("22980010021")).json()).toEqual({ clientes: [] });
  });
});

describe("achados da revisão sênior (8-A2)", () => {
  const codigo = () => `P-9999-${novoCodigoDeTeste()}`;
  const novoCliente = (nome: string, telefone: string, extra: Record<string, unknown> = {}) =>
    prisma.cliente.create({ data: { nome, telefone, whatsapp: telefone, origemDetalhe: MARCADOR, ...extra }, select: { id: true } });

  it("o título digitado pela equipe (pode ter endereço e valor) NUNCA vai ao agente: só o tipo de serviço; o do agente aparece", async () => {
    const c = await novoCliente("Equipe Souza", "+5522980010023");
    await prisma.projeto.create({ data: { codigo: codigo(), titulo: "Janelas Rua Sigilosa 120 ap 301 - R$ 12.000", clienteId: c.id, tiposServico: ["JANELA", "BOX"] } });
    await prisma.projeto.create({ data: { codigo: codigo(), titulo: "Qualquer coisa na Rua Sigilosa", clienteId: c.id } });
    await prisma.projeto.create({ data: { codigo: codigo(), titulo: "Int Lead produto do agente", clienteId: c.id, chaveApiId: chaveId } });
    const corpo = await (await buscar("22980010023")).json();
    expect(corpo.clientes[0].projetos.map((p: { titulo: string }) => p.titulo).sort()).toEqual(["Int Lead produto do agente", "Janelas, Box de banheiro", "Projeto"]);
    const texto = JSON.stringify(corpo);
    for (const proibido of ["Sigilosa", "R$", "12.000", "ap 301"]) expect(texto, proibido).not.toContain(proibido);
  });

  it("projetos que fazem o agente transferir ficam na frente do corte (obra antiga não some atrás de 24 leads recentes)", async () => {
    const c = await novoCliente("Muitos Projetos", "+5522980010031");
    await prisma.projeto.create({ data: { codigo: codigo(), titulo: "obra antiga", clienteId: c.id, status: "EM_EXECUCAO", chaveApiId: chaveId } });
    for (let i = 0; i < 24; i++) await prisma.projeto.create({ data: { codigo: codigo(), titulo: `Int Lead recente ${i}`, clienteId: c.id, chaveApiId: chaveId } });
    const projetos = (await (await buscar("22980010031")).json()).clientes[0].projetos as { titulo: string; status: string }[];
    expect(projetos).toHaveLength(20);
    expect(projetos[0]).toMatchObject({ titulo: "obra antiga", status: "EM_ANDAMENTO" });
    expect(projetos.slice(1).every((p) => p.status === "LEAD")).toBe(true);
  });

  it("com mais de 20 clientes no mesmo telefone, aparecem os 20 MAIS NOVOS (o que o POST acabou de criar nunca some)", async () => {
    const base = Date.now() - 100_000;
    const dados = Array.from({ length: 21 }, (_, i) => ({ id: randomUUID(), nome: `Pessoa${String.fromCharCode(65 + i)} Teste`, telefone: "+5522980010030", whatsapp: "+5522980010030", origemDetalhe: MARCADOR, criadoEm: new Date(base + i * 1000) }));
    await prisma.cliente.createMany({ data: dados });
    const nomes = (await (await buscar("22980010030")).json()).clientes.map((c: { nome: string }) => c.nome);
    expect(nomes).toHaveLength(20);
    expect(nomes).toContain("PessoaU"); // o mais novo
    expect(nomes).not.toContain("PessoaA"); // o mais antigo ficou de fora
  });

  it("entre dois clientes equivalentes no mesmo telefone, o lead vai para o ATIVO (mesmo sendo mais novo)", async () => {
    const inativo = await novoCliente("Paulo Antigo", "+5522980010024", { ativo: false, criadoEm: new Date(Date.now() - 86_400_000) });
    const ativo = await novoCliente("Paulo Novo", "+5522980010024");
    const r = await (await enviar(lead("22980010024", { nome: "paulo", produto: "Int Lead ativo" }))).json();
    expect(r.clienteId).toBe(ativo.id);
    expect(r.clienteId).not.toBe(inativo.id);
  });

  it("o mesmo número em quatro formatos ao mesmo tempo cai no mesmo lock: um cliente só", async () => {
    const formatos = ["22980010025", "5522980010025", "2280010025", "552280010025"];
    const respostas = await Promise.all(formatos.map((t, i) => enviar(lead(t, { produto: `Int Lead formatos ${i}` })).then((r) => r.json())));
    expect(new Set(respostas.map((r) => r.clienteId)).size).toBe(1);
    expect(await prisma.cliente.count({ where: { telefone: "+5522980010025" } })).toBe(1);
  });

  it("zero de tronco no telefone é aceito (022 98001-0026 = +55 22 98001-0026)", async () => {
    const r = await enviar(lead("022980010026", { produto: "Int Lead zero de tronco" }));
    expect(r.status).toBe(200);
    expect((await prisma.cliente.findUniqueOrThrow({ where: { id: (await r.json()).clienteId } })).telefone).toBe("+5522980010026");
    expect((await (await buscar("022980010026")).json()).clientes).toHaveLength(1);
  });

  it("nome sem letras ('???') repetido é o MESMO cliente; 'Sobrenome, Nome' não vaza o sobrenome", async () => {
    const a = await (await enviar(lead("22980010027", { nome: "???", produto: "Int Lead sem letras A" }))).json();
    const b = await (await enviar(lead("22980010027", { nome: "???", produto: "Int Lead sem letras B" }))).json();
    expect(b.clienteId).toBe(a.clienteId);
    await enviar(lead("22980010028", { nome: "Pereira, Carlos", produto: "Int Lead invertido" }));
    const corpo = await (await buscar("22980010028")).json();
    expect(corpo.clientes[0].nome).toBe("Carlos");
    expect(JSON.stringify(corpo)).not.toContain("Pereira");
  });

  it("um endereço de COBRANÇA só com a cidade não vira o local da obra", async () => {
    const c = await novoCliente("Com Cobranca", "+5522980010029");
    const cobranca = await prisma.enderecoCliente.create({ data: { clienteId: c.id, tipo: "COBRANCA", cidade: "Macaé" }, select: { id: true } });
    const r = await (await enviar(lead("22980010029", { nome: "Com", produto: "Int Lead cobrança" }))).json();
    const projeto = await prisma.projeto.findUniqueOrThrow({ where: { id: r.projetoId } });
    expect(projeto.clienteId).toBe(c.id);
    expect(projeto.enderecoObraId).not.toBe(cobranca.id);
    expect(await prisma.logAuditoria.count({ where: { entidade: "EnderecoCliente", entidadeId: projeto.enderecoObraId!, acao: "CRIAR", chaveApiId: chaveId } })).toBe(1);
  });

  it("o pior pedido que o contrato aceita CABE no formulário de edição do projeto (observações até 8.000)", async () => {
    const r = await enviar(
      lead("22980010032", {
        produto: "P".repeat(160),
        endereco: "E".repeat(300),
        medidas: "M".repeat(1000),
        material: "T".repeat(500),
        prazoDesejadoCliente: "D".repeat(120),
        condominio: { aprovouFachada: "SIM", horariosPermitidos: "H".repeat(300) },
        sinais: Array.from({ length: 20 }, () => "S".repeat(60)),
        observacoes: "O".repeat(2000),
        pedidoEspecial: true,
        motivoPedidoEspecial: "X".repeat(500),
      }),
    );
    expect(r.status).toBe(200);
    const projeto = await prisma.projeto.findUniqueOrThrow({ where: { id: (await r.json()).projetoId } });
    expect(projeto.observacoes!.length).toBeLessThanOrEqual(8000);
    expect(projeto.titulo.length).toBeLessThanOrEqual(160);
    expect(projeto.prazoDesejado!.length).toBeLessThanOrEqual(120);
    // A linha do tempo corta de forma EXPLÍCITA (o pedido inteiro está nas observações do projeto).
    const interacao = await prisma.interacao.findFirstOrThrow({ where: { projetoId: projeto.id } });
    expect(interacao.texto.length).toBeLessThanOrEqual(4000);
  });
});
