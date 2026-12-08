import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// As Server Actions pedem sessão e usam recursos do Next: simulados. O banco é o REAL (compartilhado), só com registros "Int Paridade".
const estado = vi.hoisted(() => ({ usuario: { id: "", nome: "Int Paridade Usuario", login: "int-paridade", email: null as string | null, papel: "ADMIN", precisaTrocarSenha: false } }));
vi.mock("@/lib/auth/sessao", () => ({
  exigirSessao: vi.fn(async () => estado.usuario),
  obterUsuarioAtual: vi.fn(async () => estado.usuario),
  sessaoParaApi: vi.fn(async () => estado.usuario),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.151" }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), updateTag: vi.fn() }));

import { atorDeChaveApi, atorDeUsuario } from "@/lib/ator";
import { criarClientePrisma } from "@/lib/db/criar-cliente";
import { emitirChaveApi } from "@/modules/integracoes/servico";
import { criarCliente } from "@/modules/clientes/actions/clientes";
import { registrarLead } from "@/modules/leads/servico";
import { criarPropostaRapida } from "@/modules/propostas/servico-proposta-rapida";
import { criarProjeto } from "@/modules/projetos/actions/projetos";

import { comConexao, configurarResponsaveisDoAgente, criarUsuarioDeTeste } from "./banco-teste";

/**
 * REDE DE PROTEÇÃO (dívida técnica registrada em PENDENCIAS): o cliente e o projeto criados pelo caminho MANUAL (as Server Actions
 * `criarCliente` e `criarProjeto`) e pelo `registrarLead` (API do agente) precisam nascer iguais. O teste compara TODAS as colunas das
 * duas linhas, menos uma lista pequena e explicada de diferenças esperadas. Regra nova de criação de cliente ou de projeto (um padrão
 * novo, uma coluna preenchida, um efeito colateral) que entre só em UM dos caminhos faz este teste falhar: ela precisa entrar TAMBÉM no
 * `registrarLead` (ou a diferença entra na lista abaixo, com o motivo). Só toca registros "Int Paridade".
 */
const PREFIXO = "Int Paridade";
const PREFIXO_CHAVE = "Int Api Paridade ";
const prisma = criarClientePrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL);
let restaurarResponsaveis: () => Promise<void>;
let chaveId = "";
let usuarioId = "";
let contadorDePropostas: { proximo: number | null; ano: number | null };

/** Colunas do CLIENTE que podem diferir, e por quê. Todas as outras precisam ser IGUAIS. */
const DIFERENCAS_ESPERADAS_CLIENTE = new Set([
  "id", // identidade
  "nome", // dado do cenário
  "telefone", // dado do cenário (números diferentes para não virar o mesmo cliente)
  "whatsapp",
  "chaveApiId", // origem do registro: a chave de API (o manual não tem)
  "criadoPorId", // pessoa (manual) x chave (lead)
  "atualizadoPorId",
  "criadoEm",
  "atualizadoEm",
]);

/** Colunas do PROJETO que podem diferir, e por quê. Todas as outras precisam ser IGUAIS. */
const DIFERENCAS_ESPERADAS_PROJETO = new Set([
  "id",
  "codigo", // sequencial: só o FORMATO é comparado
  "titulo", // dado do cenário
  "clienteId",
  "enderecoObraId", // o lead grava o endereço informado; o manual deste teste não informa
  "canal", // só o lead preenche (WhatsApp do agente)
  "observacoes", // o lead monta o bloco do pedido
  "chaveApiId",
  "criadoPorId",
  "atualizadoPorId",
  "criadoEm",
  "atualizadoEm",
  "ultimaMovimentacaoEm", // instante da criação
]);

function colunasIguais(a: Record<string, unknown>, b: Record<string, unknown>, permitidas: ReadonlySet<string>): string[] {
  const chaves = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...chaves].filter((k) => !permitidas.has(k) && JSON.stringify(a[k]) !== JSON.stringify(b[k])).map((k) => `${k}: manual=${JSON.stringify(a[k])} lead=${JSON.stringify(b[k])}`);
}

async function limpar() {
  await comConexao(async (c) => {
    const clientes = `SELECT id FROM "Cliente" WHERE nome LIKE '${PREFIXO} %'`;
    const projetos = `SELECT id FROM "Projeto" WHERE "clienteId" IN (${clientes})`;
    for (const { id } of (await c.query<{ id: string }>(projetos)).rows) {
      await c.query(`DELETE FROM "Notificacao" WHERE "chaveUnica" LIKE $1 OR "chaveUnica" LIKE $2`, [`agente:lead:${id}:%`, `agente:especial:${id}:%`]);
    }
    await c.query(`DELETE FROM "Tarefa" WHERE "projetoId" IN (${projetos})`);
    // Proposta rápida: a proposta criada junto com o projeto (e a auditoria dela) também sai.
    const propostas = `SELECT id FROM "Proposta" WHERE "projetoId" IN (${projetos})`;
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'Proposta' AND "entidadeId" IN (${propostas})`);
    await c.query(`DELETE FROM "OpcaoProposta" WHERE "propostaId" IN (${propostas})`);
    await c.query(`DELETE FROM "Proposta" WHERE "projetoId" IN (${projetos})`);
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade IN ('Projeto','Cliente') AND "entidadeId" IN (${projetos} UNION ${clientes})`);
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'EnderecoCliente' AND "entidadeId" IN (SELECT id FROM "EnderecoCliente" WHERE "clienteId" IN (${clientes}))`);
    await c.query(`DELETE FROM "Interacao" WHERE "clienteId" IN (${clientes})`);
    await c.query(`DELETE FROM "HistoricoFaseProjeto" WHERE "projetoId" IN (${projetos})`);
    await c.query(`DELETE FROM "Projeto" WHERE "clienteId" IN (${clientes})`);
    await c.query(`DELETE FROM "EnderecoCliente" WHERE "clienteId" IN (${clientes})`);
    await c.query(`DELETE FROM "Cliente" WHERE nome LIKE '${PREFIXO} %'`);
    const minhas = `SELECT id FROM "ChaveApi" WHERE nome LIKE $1`;
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'ChaveApi' AND "entidadeId" IN (${minhas})`, [`${PREFIXO_CHAVE}%`]);
    await c.query(`DELETE FROM "ChaveApi" WHERE nome LIKE $1`, [`${PREFIXO_CHAVE}%`]);
    await c.query(`DELETE FROM "Usuario" WHERE login = 'int-paridade'`);
    await c.query(`UPDATE "ContadorSequencia" SET valor = coalesce((SELECT max(substring("codigo" from 8)::int) FROM "Projeto" WHERE "codigo" LIKE 'P-' || extract(year from (now() AT TIME ZONE 'America/Sao_Paulo'))::text || '-%'), 0) WHERE chave = 'projeto:' || extract(year from (now() AT TIME ZONE 'America/Sao_Paulo'))::text`);
  });
}

beforeAll(async () => {
  await limpar();
  const cfg = await prisma.configuracaoEmpresa.findUniqueOrThrow({ where: { id: "singleton" }, select: { proximoNumeroProposta: true, anoNumeracaoProposta: true } });
  contadorDePropostas = { proximo: cfg.proximoNumeroProposta, ano: cfg.anoNumeracaoProposta };
  await criarUsuarioDeTeste("int-paridade", "Senha-Int-Paridade-1");
  usuarioId = (await comConexao(async (c) => (await c.query<{ id: string }>(`SELECT id FROM "Usuario" WHERE login = 'int-paridade'`)).rows[0]!.id));
  estado.usuario.id = usuarioId;
  restaurarResponsaveis = (await configurarResponsaveisDoAgente([usuarioId])).restaurar;
  const criada = await prisma.$transaction((tx) => emitirChaveApi(tx, atorDeUsuario({ id: usuarioId, nome: "Int Paridade Usuario" }), { nome: `${PREFIXO_CHAVE}agente` }, null));
  chaveId = criada.id;
});

afterAll(async () => {
  await limpar();
  // Devolve o contador de propostas sem condição (decisão 226): a proposta rápida reserva número.
  await comConexao((c) => c.query(`UPDATE "ConfiguracaoEmpresa" SET "proximoNumeroProposta" = $1, "anoNumeracaoProposta" = $2 WHERE id = 'singleton'`, [contadorDePropostas.proximo, contadorDePropostas.ano]));
  await restaurarResponsaveis();
  await prisma.$disconnect();
});

function formulario(campos: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(campos)) f.set(k, v);
  return f;
}

describe("o caminho manual e o registrarLead criam cliente e projeto iguais", () => {
  it("o comparador ENXERGA uma regra que entra só em um dos caminhos (a rede de proteção não é vazia)", async () => {
    const c = await criarCliente(null, formulario({ tipoPessoa: "PF", nome: `${PREFIXO} Controle`, documento: "", telefone: "22980010045", whatsapp: "", email: "", clienteFinal: "on" }));
    const clienteId = (c as { dados: { id: string } }).dados.id;
    // O manual com colunas a mais (como se uma regra nova preenchesse temperatura e porte só nesse caminho).
    const a = await criarProjeto(null, formulario({ titulo: `${PREFIXO} controle`, clienteId, interesse: "COMPRA_REAL", temperatura: "QUENTE", porte: "GRANDE" }));
    const b = await criarProjeto(null, formulario({ titulo: `${PREFIXO} controle 2`, clienteId, interesse: "INDEFINIDO" }));
    const pa = await prisma.projeto.findUniqueOrThrow({ where: { id: (a as { dados: { id: string } }).dados.id } });
    const pb = await prisma.projeto.findUniqueOrThrow({ where: { id: (b as { dados: { id: string } }).dados.id } });
    const diferencas = colunasIguais(pa, pb, DIFERENCAS_ESPERADAS_PROJETO);
    expect(diferencas.map((d) => d.split(":")[0]).sort()).toEqual(["interesse", "porte", "temperatura"]);
    // E uma coluna da lista de diferenças esperadas NÃO é apontada.
    expect(colunasIguais({ titulo: "a" }, { titulo: "b" }, DIFERENCAS_ESPERADAS_PROJETO)).toEqual([]);
  });

  it("compara colunas, histórico de fase, auditoria, linha do tempo, origem e responsável", async () => {
    // ----- Caminho MANUAL: as Server Actions reais -----
    const clienteManual = await criarCliente(null, formulario({ tipoPessoa: "PF", nome: `${PREFIXO} Manual Souza`, documento: "", telefone: "22980010041", whatsapp: "22980010041", email: "", clienteFinal: "on", origem: "WHATSAPP", origemDetalhe: "Agente de atendimento" }));
    expect(clienteManual.ok, JSON.stringify(clienteManual)).toBe(true);
    const clienteManualId = (clienteManual as { dados: { id: string } }).dados.id;
    const projetoManual = await criarProjeto(null, formulario({ titulo: `${PREFIXO} projeto`, clienteId: clienteManualId, responsavelId: usuarioId, origem: "WHATSAPP", origemDetalhe: "Agente de atendimento", interesse: "INDEFINIDO", faseDaObra: "PRONTA", prazoDesejado: "antes do Natal" }));
    expect(projetoManual.ok, JSON.stringify(projetoManual)).toBe(true);
    const projetoManualId = (projetoManual as { dados: { id: string } }).dados.id;

    // ----- Caminho do LEAD: o serviço da API -----
    const lead = await prisma.$transaction(
      (tx) =>
        registrarLead(
          tx,
          atorDeChaveApi({ id: chaveId, nome: `${PREFIXO_CHAVE}agente` }),
          { nome: `${PREFIXO} Lead Souza`, telefone: "22980010042", produto: `${PREFIXO} projeto`, cidade: "Macaé", faseObra: "PRONTA", prazoDesejadoCliente: "antes do Natal", origem: "AGENTE_WHATSAPP" },
          { ip: null, agora: new Date() },
        ),
      { timeout: 30_000, maxWait: 10_000 },
    );

    // ----- CLIENTE: todas as colunas, menos as diferenças esperadas -----
    const cm = await prisma.cliente.findUniqueOrThrow({ where: { id: clienteManualId } });
    const cl = await prisma.cliente.findUniqueOrThrow({ where: { id: lead.clienteId } });
    expect(colunasIguais(cm, cl, DIFERENCAS_ESPERADAS_CLIENTE)).toEqual([]);
    expect([cm.chaveApiId, cm.criadoPorId]).toEqual([null, usuarioId]);
    expect([cl.chaveApiId, cl.criadoPorId]).toEqual([chaveId, null]);

    // ----- PROJETO: todas as colunas, menos as diferenças esperadas -----
    const pm = await prisma.projeto.findUniqueOrThrow({ where: { id: projetoManualId } });
    const pl = await prisma.projeto.findUniqueOrThrow({ where: { id: lead.projetoId } });
    expect(colunasIguais(pm, pl, DIFERENCAS_ESPERADAS_PROJETO)).toEqual([]);
    // O que mais importa, dito explicitamente:
    expect(pm.codigo).toMatch(/^P-\d{4}-\d{4}$/);
    expect(pl.codigo).toMatch(/^P-\d{4}-\d{4}$/);
    expect(pl.codigo.slice(0, 7)).toBe(pm.codigo.slice(0, 7)); // mesmo ano de São Paulo
    expect(pm.status).toBe("NOVO_LEAD");
    expect(pl.status).toBe("NOVO_LEAD");
    expect([pm.origem, pl.origem]).toEqual(["WHATSAPP", "WHATSAPP"]);
    expect([pm.responsavelId, pl.responsavelId]).toEqual([usuarioId, usuarioId]); // responsável definido
    expect([pm.chaveApiId, pl.chaveApiId]).toEqual([null, chaveId]);

    // ----- HISTÓRICO DE FASE: uma linha, de nada para NOVO_LEAD, nos dois -----
    const historico = async (id: string) => (await prisma.historicoFaseProjeto.findMany({ where: { projetoId: id }, select: { de: true, para: true, criadoPorId: true } })).map((h) => [h.de, h.para]);
    expect(await historico(projetoManualId)).toEqual([[null, "NOVO_LEAD"]]);
    expect(await historico(lead.projetoId)).toEqual([[null, "NOVO_LEAD"]]);

    // ----- AUDITORIA: Cliente CRIAR e Projeto CRIAR nos dois (com a pessoa, ou com a chave) -----
    const auditoria = async (clienteId: string, projetoId: string) =>
      (await prisma.logAuditoria.findMany({ where: { OR: [{ entidade: "Cliente", entidadeId: clienteId }, { entidade: "Projeto", entidadeId: projetoId }] }, select: { entidade: true, acao: true, usuarioId: true, chaveApiId: true } }))
        .map((a) => `${a.entidade}:${a.acao}`)
        .sort();
    expect(await auditoria(clienteManualId, projetoManualId)).toEqual(["Cliente:CRIAR", "Projeto:CRIAR"]);
    expect(await auditoria(lead.clienteId, lead.projetoId)).toEqual(["Cliente:CRIAR", "Projeto:CRIAR"]);
    const quem = await prisma.logAuditoria.findMany({ where: { entidade: "Projeto", entidadeId: { in: [projetoManualId, lead.projetoId] } }, select: { entidadeId: true, usuarioId: true, chaveApiId: true } });
    expect(quem.find((a) => a.entidadeId === projetoManualId)).toMatchObject({ usuarioId, chaveApiId: null });
    expect(quem.find((a) => a.entidadeId === lead.projetoId)).toMatchObject({ usuarioId: null, chaveApiId: chaveId });

    // ----- LINHA DO TEMPO: os dois deixam registro no projeto e no cliente (o tipo muda: sistema x WhatsApp) -----
    for (const projetoId of [projetoManualId, lead.projetoId]) {
      const interacoes = await prisma.interacao.findMany({ where: { projetoId }, select: { clienteId: true, tipo: true } });
      expect(interacoes.length, projetoId).toBeGreaterThan(0);
      expect(interacoes.every((i) => i.clienteId !== null)).toBe(true);
    }
  });

  it("a PROPOSTA RÁPIDA (terceiro caminho, decisão 199) cria cliente e projeto iguais aos do manual; só a fase e o responsável da proposta diferem, com motivo", async () => {
    const clienteManual = await criarCliente(null, formulario({ tipoPessoa: "PF", nome: `${PREFIXO} Manual Rapida`, documento: "", telefone: "22980010046", whatsapp: "22980010046", email: "", clienteFinal: "on" }));
    const clienteManualId = (clienteManual as { dados: { id: string } }).dados.id;
    const projetoManual = await criarProjeto(null, formulario({ titulo: `${PREFIXO} projeto rapida`, clienteId: clienteManualId, responsavelId: usuarioId, interesse: "INDEFINIDO" }));
    const projetoManualId = (projetoManual as { dados: { id: string } }).dados.id;

    const rapida = await criarPropostaRapida(prisma, {
      usuario: { id: usuarioId, nome: "Int Paridade Usuario" },
      ip: null,
      podeCriarCliente: true,
      podeVerCliente: true,
      podeGravarEnderecoEmClienteExistente: true,
      dados: { envioId: `int-paridade-${Date.now()}`, nome: `${PREFIXO} Rapida Souza`, telefone: "22980010047", produto: `${PREFIXO} projeto rapida` },
    });

    const cm = await prisma.cliente.findUniqueOrThrow({ where: { id: clienteManualId } });
    const cr = await prisma.cliente.findUniqueOrThrow({ where: { id: rapida.clienteId } });
    expect(colunasIguais(cm, cr, DIFERENCAS_ESPERADAS_CLIENTE)).toEqual([]);
    expect([cr.chaveApiId, cr.criadoPorId]).toEqual([null, usuarioId]); // pessoa, como no manual

    const pm = await prisma.projeto.findUniqueOrThrow({ where: { id: projetoManualId } });
    const pr = await prisma.projeto.findUniqueOrThrow({ where: { id: rapida.projetoId } });
    // "status": a rápida já nasce com proposta em rascunho, então o projeto passa a ELABORANDO_PROPOSTA (mesma regra de criar proposta).
    expect(colunasIguais(pm, pr, new Set([...DIFERENCAS_ESPERADAS_PROJETO, "status"]))).toEqual([]);
    expect([pm.status, pr.status]).toEqual(["NOVO_LEAD", "ELABORANDO_PROPOSTA"]);
    expect(pr.codigo).toMatch(/^P-\d{4}-\d{4}$/);

    const historico = async (id: string) => (await prisma.historicoFaseProjeto.findMany({ where: { projetoId: id }, orderBy: { criadoEm: "asc" }, select: { de: true, para: true } })).map((h) => [h.de, h.para]);
    expect(await historico(projetoManualId)).toEqual([[null, "NOVO_LEAD"]]);
    expect(await historico(rapida.projetoId)).toEqual([[null, "NOVO_LEAD"], ["NOVO_LEAD", "ELABORANDO_PROPOSTA"]]);

    const auditoria = async (clienteId: string, projetoId: string) =>
      (await prisma.logAuditoria.findMany({ where: { OR: [{ entidade: "Cliente", entidadeId: clienteId }, { entidade: "Projeto", entidadeId: projetoId }] }, select: { entidade: true, acao: true } })).map((a) => `${a.entidade}:${a.acao}`).sort();
    // Igual ao manual, mais UMA linha: a mudança de fase do projeto para "Elaborando proposta" (a mesma auditoria de criar proposta).
    expect(await auditoria(rapida.clienteId, rapida.projetoId)).toEqual([...(await auditoria(clienteManualId, projetoManualId)), "Projeto:ATUALIZAR"].sort());

    // Linha do tempo: os dois deixam registro no cliente e no projeto.
    for (const projetoId of [projetoManualId, rapida.projetoId]) {
      expect((await prisma.interacao.count({ where: { projetoId } })), projetoId).toBeGreaterThan(0);
    }
    // Nenhuma tarefa nasce em nenhum dos dois (o follow-up só nasce ao ENVIAR a proposta).
    expect(await prisma.tarefa.count({ where: { projetoId: { in: [projetoManualId, rapida.projetoId] } } })).toBe(0);
  });

  it("os dois caminhos usam o MESMO contador de código (a sequência continua única, sem pular nem repetir)", async () => {
    const antes = await prisma.contadorSequencia.findFirstOrThrow({ where: { chave: { startsWith: "projeto:" } }, orderBy: { chave: "desc" } });
    const c = await criarCliente(null, formulario({ tipoPessoa: "PF", nome: `${PREFIXO} Sequencia A`, documento: "", telefone: "22980010043", whatsapp: "", email: "", clienteFinal: "on" }));
    const clienteId = (c as { dados: { id: string } }).dados.id;
    const a = await criarProjeto(null, formulario({ titulo: `${PREFIXO} seq A`, clienteId, interesse: "INDEFINIDO" }));
    const manual = await prisma.projeto.findUniqueOrThrow({ where: { id: (a as { dados: { id: string } }).dados.id }, select: { codigo: true } });
    const lead = await prisma.$transaction((tx) => registrarLead(tx, atorDeChaveApi({ id: chaveId, nome: `${PREFIXO_CHAVE}agente` }), { nome: `${PREFIXO} Sequencia B`, telefone: "22980010044", produto: `${PREFIXO} seq B`, cidade: "Macaé", origem: "AGENTE_WHATSAPP" }, { ip: null, agora: new Date() }), { timeout: 30_000, maxWait: 10_000 });
    const depois = await prisma.projeto.findUniqueOrThrow({ where: { id: lead.projetoId }, select: { codigo: true } });
    const numero = (codigo: string) => Number(codigo.slice(7));
    expect(numero(depois.codigo)).toBe(numero(manual.codigo) + 1);
    expect(Number(antes.valor)).toBeLessThan(numero(manual.codigo));
  });
});
