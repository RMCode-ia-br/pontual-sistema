import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { permissoesEfetivas } from "@/lib/dominio/permissoes";

// A Server Action pede sessão e usa recursos do Next: simulados. O banco é o REAL (compartilhado), só com registros "Int Rapida".
const estado = vi.hoisted(() => ({
  usuario: { id: "", nome: "Int Rapida Usuario", login: "int-rapida", email: null as string | null, papel: "ADMIN", permissoes: null as unknown, precisaTrocarSenha: false },
  falharNaReserva: false,
}));
vi.mock("@/lib/auth/sessao", () => ({
  exigirSessao: vi.fn(async () => estado.usuario),
  obterUsuarioAtual: vi.fn(async () => estado.usuario),
  sessaoParaApi: vi.fn(async () => estado.usuario),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.152" }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), updateTag: vi.fn(), unstable_cache: <T,>(fn: T) => fn }));
// Falha FORÇADA depois de cliente, endereço e projeto já criados (a reserva do número é o penúltimo passo da transação).
vi.mock("@/modules/propostas/servico", async (importarOriginal) => {
  const original = await importarOriginal<typeof import("@/modules/propostas/servico")>();
  return {
    ...original,
    reservarNumeroDeProposta: vi.fn(async (...args: Parameters<typeof original.reservarNumeroDeProposta>) => {
      if (estado.falharNaReserva) throw new Error("falha proposital depois do projeto");
      return original.reservarNumeroDeProposta(...args);
    }),
  };
});

import { criarClientePrisma } from "@/lib/db/criar-cliente";
import { lerCadastroDoProjeto } from "@/modules/projetos/cadastro-incompleto";
import { criarPropostaRapidaAcao, sugerirClientesParaPropostaRapida, verificarNomeNaPropostaRapida } from "@/modules/propostas/actions/proposta-rapida";
import { criarPropostaRapida } from "@/modules/propostas/servico-proposta-rapida";

import { comConexao, criarUsuarioDeTeste } from "./banco-teste";

const PREFIXO = "Int Rapida";
// Todo nome "Int Rapida X" tem o MESMO primeiro nome ("Int"). Os casos que precisam de primeiros nomes diferentes usam "Int-Fulano Rapida".
const DO_TESTE = { OR: [{ nome: { startsWith: PREFIXO } }, { nome: { startsWith: "Int-" } }] };
const SQL_DO_TESTE = `(nome LIKE 'Int Rapida %' OR nome LIKE 'Int-% Rapida%')`;
const prisma = criarClientePrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL);

let usuario: { id: string; nome: string };
let contadorOriginal: { proximo: number | null; ano: number | null };

const permitido = { podeCriarCliente: true, podeVerCliente: true, podeGravarEnderecoEmClienteExistente: true };
const envio = () => `int-rapida-${randomUUID()}`;

async function chamar(dados: { nome: string; telefone?: string; endereco?: string; cidade?: string; produto?: string; clienteId?: string; envioId?: string }, permissoes = permitido) {
  return criarPropostaRapida(prisma, { usuario, ip: null, ...permissoes, dados: { envioId: dados.envioId ?? envio(), ...dados } });
}

async function contagens() {
  const [clientes, projetos, propostas, enderecos, auditorias] = await Promise.all([
    prisma.cliente.count({ where: DO_TESTE }),
    prisma.projeto.count({ where: { cliente: DO_TESTE } }),
    prisma.proposta.count({ where: { projeto: { cliente: DO_TESTE } } }),
    prisma.enderecoCliente.count({ where: { cliente: DO_TESTE } }),
    prisma.logAuditoria.count({ where: { usuarioId: usuario.id } }),
  ]);
  return { clientes, projetos, propostas, enderecos, auditorias };
}

const contadorAtual = async () => {
  const c = await prisma.configuracaoEmpresa.findUniqueOrThrow({ where: { id: "singleton" }, select: { proximoNumeroProposta: true } });
  return c.proximoNumeroProposta;
};

async function limpar() {
  await comConexao(async (c) => {
    const clientes = `SELECT id FROM "Cliente" WHERE ${SQL_DO_TESTE}`;
    const projetos = `SELECT id FROM "Projeto" WHERE "clienteId" IN (${clientes})`;
    const propostas = `SELECT id FROM "Proposta" WHERE "projetoId" IN (${projetos})`;
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'Proposta' AND "entidadeId" IN (${propostas})`);
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade IN ('Projeto','Cliente') AND "entidadeId" IN (${projetos} UNION ${clientes})`);
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'EnderecoCliente' AND "entidadeId" IN (SELECT id FROM "EnderecoCliente" WHERE "clienteId" IN (${clientes}))`);
    await c.query(`DELETE FROM "OpcaoProposta" WHERE "propostaId" IN (${propostas})`);
    await c.query(`DELETE FROM "Proposta" WHERE "projetoId" IN (${projetos})`);
    await c.query(`DELETE FROM "Tarefa" WHERE "projetoId" IN (${projetos})`);
    await c.query(`DELETE FROM "Interacao" WHERE "clienteId" IN (${clientes})`);
    await c.query(`DELETE FROM "HistoricoFaseProjeto" WHERE "projetoId" IN (${projetos})`);
    await c.query(`DELETE FROM "Projeto" WHERE "clienteId" IN (${clientes})`);
    await c.query(`DELETE FROM "EnderecoCliente" WHERE "clienteId" IN (${clientes})`);
    await c.query(`DELETE FROM "Cliente" WHERE ${SQL_DO_TESTE}`);
    await c.query(`DELETE FROM "Usuario" WHERE login = 'int-rapida'`);
    await c.query(`UPDATE "ContadorSequencia" SET valor = coalesce((SELECT max(substring("codigo" from 8)::int) FROM "Projeto" WHERE "codigo" LIKE 'P-' || extract(year from (now() AT TIME ZONE 'America/Sao_Paulo'))::text || '-%'), 0) WHERE chave = 'projeto:' || extract(year from (now() AT TIME ZONE 'America/Sao_Paulo'))::text`);
  });
}

beforeAll(async () => {
  await limpar();
  const cfg = await prisma.configuracaoEmpresa.findUniqueOrThrow({ where: { id: "singleton" }, select: { proximoNumeroProposta: true, anoNumeracaoProposta: true } });
  contadorOriginal = { proximo: cfg.proximoNumeroProposta, ano: cfg.anoNumeracaoProposta };
  await criarUsuarioDeTeste("int-rapida", "Senha-Int-Rapida-1");
  const id = await comConexao(async (c) => (await c.query<{ id: string }>(`SELECT id FROM "Usuario" WHERE login = 'int-rapida'`)).rows[0]!.id);
  usuario = { id, nome: "Int Rapida Usuario" };
  estado.usuario.id = id;
});

afterAll(async () => {
  await limpar();
  // Devolve o contador SEM condição (padrão da decisão 226): o dono pode ter número real em andamento.
  await comConexao((c) => c.query(`UPDATE "ConfiguracaoEmpresa" SET "proximoNumeroProposta" = $1, "anoNumeracaoProposta" = $2 WHERE id = 'singleton'`, [contadorOriginal.proximo, contadorOriginal.ano]));
  await prisma.$disconnect();
});

beforeEach(() => {
  estado.falharNaReserva = false;
  estado.usuario.papel = "ADMIN";
  estado.usuario.permissoes = permissoesEfetivas("ADMIN");
});

describe("proposta rápida: cliente, projeto e proposta numa transação só", () => {
  it("cria tudo ligado, com cabeçalho copiado, fase certa, sem tarefa e com auditoria da origem", async () => {
    const r = await chamar({ nome: "Int Rapida Ana  Souza", telefone: "(22) 98002-0101", endereco: "Rua Teste 10", cidade: "Macaé", produto: "Int Rapida box" });
    expect(r).toMatchObject({ repetida: false, clienteReaproveitado: false, telefoneDeOutroNome: false });

    const cliente = await prisma.cliente.findUniqueOrThrow({ where: { id: r.clienteId } });
    expect(cliente).toMatchObject({ nome: "Int Rapida Ana Souza", telefone: "+5522980020101", whatsapp: "+5522980020101", tipoPessoa: "PF", origem: null, criadoPorId: usuario.id, chaveApiId: null });

    const endereco = await prisma.enderecoCliente.findFirstOrThrow({ where: { clienteId: r.clienteId } });
    expect(endereco).toMatchObject({ tipo: "OBRA", logradouro: "Rua Teste 10", cidade: "Macaé", uf: null });

    const projeto = await prisma.projeto.findUniqueOrThrow({ where: { id: r.projetoId } });
    expect(projeto).toMatchObject({ titulo: "Int Rapida box", status: "ELABORANDO_PROPOSTA", responsavelId: usuario.id, origem: null, interesse: "INDEFINIDO", enderecoObraId: endereco.id, clienteId: r.clienteId });
    const historico = await prisma.historicoFaseProjeto.findMany({ where: { projetoId: r.projetoId }, orderBy: { criadoEm: "asc" }, select: { de: true, para: true } });
    expect(historico.map((h) => [h.de, h.para])).toEqual([[null, "NOVO_LEAD"], ["NOVO_LEAD", "ELABORANDO_PROPOSTA"]]);
    expect(await prisma.tarefa.count({ where: { projetoId: r.projetoId } })).toBe(0);

    const proposta = await prisma.proposta.findUniqueOrThrow({ where: { id: r.propostaId }, include: { opcoes: true } });
    expect(proposta).toMatchObject({ status: "RASCUNHO", projetoId: r.projetoId, clienteNome: "Int Rapida Ana Souza", clienteTelefone: "+5522980020101", enderecoObra: "Rua Teste 10 — Macaé", criadoPorId: usuario.id });
    expect(proposta.opcoes).toHaveLength(1);
    expect(r.numero).toBe(proposta.numero);

    // Auditoria das três criações, com a origem "proposta rápida" (e o envio na proposta).
    const log = async (entidade: string, id: string) => (await prisma.logAuditoria.findMany({ where: { entidade, entidadeId: id, acao: "CRIAR" } })).map((l) => l.depois as Record<string, unknown>);
    expect((await log("Cliente", r.clienteId))[0]).toMatchObject({ origemOperacao: "PROPOSTA_RAPIDA" });
    expect((await log("Projeto", r.projetoId))[0]).toMatchObject({ origemOperacao: "PROPOSTA_RAPIDA" });
    expect((await log("Proposta", r.propostaId))[0]).toMatchObject({ origemOperacao: "PROPOSTA_RAPIDA", numero: r.numero });
    expect((await log("EnderecoCliente", endereco.id))[0]).toMatchObject({ origemOperacao: "PROPOSTA_RAPIDA" });
  });

  it("só o nome funciona: cliente sem telefone, projeto 'Orçamento – primeiro nome', cabeçalho sem telefone nem endereço", async () => {
    const r = await chamar({ nome: "Int Rapida Beto" });
    const cliente = await prisma.cliente.findUniqueOrThrow({ where: { id: r.clienteId } });
    expect(cliente).toMatchObject({ telefone: null, whatsapp: null });
    const projeto = await prisma.projeto.findUniqueOrThrow({ where: { id: r.projetoId } });
    expect(projeto).toMatchObject({ titulo: "Orçamento – Int", enderecoObraId: null });
    const proposta = await prisma.proposta.findUniqueOrThrow({ where: { id: r.propostaId } });
    expect(proposta).toMatchObject({ clienteNome: "Int Rapida Beto", clienteTelefone: null, enderecoObra: null });
    expect(await prisma.enderecoCliente.count({ where: { clienteId: r.clienteId } })).toBe(0);
  });

  it("sem telefone, o mesmo nome duas vezes vira DOIS clientes (nunca se mescla pelo nome)", async () => {
    const a = await chamar({ nome: "Int Rapida Carla" });
    const b = await chamar({ nome: "Int Rapida Carla" });
    expect(a.clienteId).not.toBe(b.clienteId);
    expect(b.clienteReaproveitado).toBe(false);
  });
});

describe("proposta rápida: cliente existente", () => {
  it("escolher um cliente já cadastrado cria só o projeto e a proposta, herdando a origem dele", async () => {
    const primeira = await chamar({ nome: "Int Rapida Dora", telefone: "22980020102" });
    await prisma.cliente.update({ where: { id: primeira.clienteId }, data: { origem: "INSTAGRAM" } });
    const antes = await contagens();
    const segunda = await chamar({ nome: "Int Rapida Dora (outra obra)", clienteId: primeira.clienteId, produto: "Int Rapida porta" });
    const depois = await contagens();
    expect(segunda).toMatchObject({ clienteId: primeira.clienteId, clienteReaproveitado: true });
    expect([depois.clientes - antes.clientes, depois.projetos - antes.projetos, depois.propostas - antes.propostas]).toEqual([0, 1, 1]);
    const projeto = await prisma.projeto.findUniqueOrThrow({ where: { id: segunda.projetoId } });
    expect(projeto).toMatchObject({ origem: "INSTAGRAM", clienteId: primeira.clienteId });
    // O cabeçalho vem do cadastro do cliente, não do texto digitado.
    expect((await prisma.proposta.findUniqueOrThrow({ where: { id: segunda.propostaId } })).clienteNome).toBe("Int Rapida Dora");
  });

  it("cliente escolhido que não existe, está inativo ou foi excluído é recusado e nada é criado", async () => {
    const base = await chamar({ nome: "Int Rapida Eva", telefone: "22980020103" });
    await prisma.cliente.update({ where: { id: base.clienteId }, data: { ativo: false } });
    const antes = await contagens();
    const numero = await contadorAtual();
    await expect(chamar({ nome: "Int Rapida Eva", clienteId: base.clienteId })).rejects.toThrow(/cliente escolhido/);
    await expect(chamar({ nome: "Int Rapida Eva", clienteId: "nao-existe" })).rejects.toThrow(/cliente escolhido/);
    expect(await contagens()).toEqual(antes);
    expect(await contadorAtual()).toBe(numero);
  });

  it("endereço digitado para cliente existente sem permissão de endereço: recusa e não cria nada", async () => {
    const base = await chamar({ nome: "Int Rapida Fábio", telefone: "22980020104" });
    const antes = await contagens();
    const numero = await contadorAtual();
    await expect(chamar({ nome: "Int Rapida Fábio", clienteId: base.clienteId, endereco: "Rua X", cidade: "Macaé" }, { ...permitido, podeGravarEnderecoEmClienteExistente: false })).rejects.toThrow(/permissão para gravar endereço/);
    expect(await contagens()).toEqual(antes);
    expect(await contadorAtual()).toBe(numero);
  });
});

describe("proposta rápida: regra do telefone (a mesma do agente)", () => {
  it("o mesmo telefone em formatos diferentes, com o mesmo primeiro nome, é o MESMO cliente", async () => {
    const a = await chamar({ nome: "Int-Gabi Rapida Alves", telefone: "(22) 98002-0105" });
    const b = await chamar({ nome: "int-gabi rapida", telefone: "+55 22 98002-0105" });
    const c = await chamar({ nome: "Int-Gabi Rapida", telefone: "22980020105" });
    expect(b).toMatchObject({ clienteId: a.clienteId, clienteReaproveitado: true });
    expect(c.clienteId).toBe(a.clienteId);
    expect(await prisma.cliente.count({ where: { nome: { startsWith: "Int-Gabi" } } })).toBe(1);
  });

  it("o mesmo telefone com outro nome cria cliente SEPARADO e avisa; a ficha enxerga o telefone compartilhado", async () => {
    const a = await chamar({ nome: "Int-Hugo Rapida", telefone: "22980020106" });
    const b = await chamar({ nome: "Int-Irene Rapida", telefone: "22980020106" });
    expect(b.clienteId).not.toBe(a.clienteId);
    expect(b).toMatchObject({ clienteReaproveitado: false, telefoneDeOutroNome: true });
    const iguais = await prisma.cliente.findMany({ where: { telefone: "+5522980020106", deletadoEm: null }, select: { id: true } });
    expect(iguais.map((x) => x.id).sort()).toEqual([a.clienteId, b.clienteId].sort());
  });

  it("telefone digitado que não é brasileiro é recusado sem criar nada", async () => {
    const antes = await contagens();
    await expect(chamar({ nome: "Int Rapida Jair", telefone: "123" })).rejects.toThrow(/Telefone/);
    expect(await contagens()).toEqual(antes);
  });
});

describe("proposta rápida: tudo ou nada", () => {
  it("falha DEPOIS de cliente, endereço e projeto criados não deixa nada pela metade nem gasta número", async () => {
    const antes = await contagens();
    const numero = await contadorAtual();
    estado.falharNaReserva = true;
    await expect(chamar({ nome: "Int Rapida Kátia", telefone: "22980020107", endereco: "Rua Y", cidade: "Macaé" })).rejects.toThrow(/falha proposital/);
    estado.falharNaReserva = false;
    const depois = await contagens();
    expect(depois).toEqual(antes);
    expect(await prisma.cliente.count({ where: { nome: "Int Rapida Kátia" } })).toBe(0);
    expect(await contadorAtual()).toBe(numero);
  });

  it("sem permissão de criar cliente: recusa, mesmo com o cliente sendo criado no meio do caminho, e não deixa cliente órfão", async () => {
    const antes = await contagens();
    const numero = await contadorAtual();
    const semCliente = { ...permitido, podeCriarCliente: false };
    await expect(chamar({ nome: "Int Rapida Lúcia", telefone: "22980020108" }, semCliente)).rejects.toThrow(/permissão para cadastrar cliente/);
    await expect(chamar({ nome: "Int Rapida Lúcia" }, semCliente)).rejects.toThrow(/permissão para cadastrar cliente/);
    expect(await contagens()).toEqual(antes);
    expect(await contadorAtual()).toBe(numero);
  });

  it("sem permissão de criar cliente, usar um cliente que o telefone já identifica FUNCIONA (nada novo é cadastrado)", async () => {
    const base = await chamar({ nome: "Int Rapida Mário", telefone: "22980020109" });
    const r = await chamar({ nome: "Int Rapida Mário", telefone: "22980020109" }, { ...permitido, podeCriarCliente: false });
    expect(r).toMatchObject({ clienteId: base.clienteId, clienteReaproveitado: true });
  });
});

describe("proposta rápida: repetir o envio não duplica", () => {
  it("o mesmo envio, repetido em seguida, devolve a mesma proposta", async () => {
    const envioId = envio();
    const a = await chamar({ nome: "Int Rapida Nina", telefone: "22980020110", envioId });
    const antes = await contagens();
    const numero = await contadorAtual();
    const b = await chamar({ nome: "Int Rapida Nina", telefone: "22980020110", envioId });
    expect(b).toMatchObject({ propostaId: a.propostaId, projetoId: a.projetoId, clienteId: a.clienteId, repetida: true });
    expect(await contagens()).toEqual(antes);
    expect(await contadorAtual()).toBe(numero);
  });

  it("três envios simultâneos com o mesmo envio criam UMA proposta só", async () => {
    const envioId = envio();
    const antes = await contagens();
    const rs = await Promise.all([1, 2, 3].map(() => chamar({ nome: "Int Rapida Otávio", telefone: "22980020111", envioId })));
    expect(new Set(rs.map((r) => r.propostaId)).size).toBe(1);
    expect(rs.filter((r) => !r.repetida)).toHaveLength(1);
    const depois = await contagens();
    expect([depois.clientes - antes.clientes, depois.projetos - antes.projetos, depois.propostas - antes.propostas]).toEqual([1, 1, 1]);
  }, 60_000);

  it("envios diferentes (duas aberturas da tela) criam duas propostas, cada uma no seu projeto", async () => {
    const a = await chamar({ nome: "Int Rapida Paula", telefone: "22980020112" });
    const b = await chamar({ nome: "Int Rapida Paula", telefone: "22980020112" });
    expect(b.repetida).toBe(false);
    expect(b.clienteId).toBe(a.clienteId);
    expect(b.projetoId).not.toBe(a.projetoId);
    expect(b.propostaId).not.toBe(a.propostaId);
  });
});

describe("proposta rápida: a Server Action (sessão, permissão e validação)", () => {
  it("o Campo não cria nada", async () => {
    estado.usuario.papel = "CAMPO";
    estado.usuario.permissoes = permissoesEfetivas("CAMPO");
    const antes = await contagens();
    const numero = await contadorAtual();
    const r = await criarPropostaRapidaAcao({ envioId: envio(), nome: "Int Rapida Quirino" });
    expect(r).toMatchObject({ ok: false, erro: "Sem permissão." });
    expect(await contagens()).toEqual(antes);
    expect(await contadorAtual()).toBe(numero);
  });

  it("o Escritório cria só com o nome e recebe o id para abrir o editor", async () => {
    estado.usuario.papel = "ESCRITORIO";
    estado.usuario.permissoes = permissoesEfetivas("ESCRITORIO");
    const r = await criarPropostaRapidaAcao({ envioId: envio(), nome: "Int Rapida Rita" });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (r.ok && r.dados) {
      expect(r.dados.id).toBeTruthy();
      expect(r.dados).toMatchObject({ clienteReaproveitado: false, repetida: false });
      expect((await prisma.proposta.findUniqueOrThrow({ where: { id: r.dados.id } })).status).toBe("RASCUNHO");
    } else {
      expect.unreachable("a ação devia ter criado a proposta");
    }
  });

  it("entrada inválida (nome vazio, campo desconhecido) é recusada antes de tocar o banco", async () => {
    const antes = await contagens();
    expect((await criarPropostaRapidaAcao({ envioId: envio(), nome: "" })).ok).toBe(false);
    expect((await criarPropostaRapidaAcao({ envioId: envio(), nome: "Int Rapida Sandro", chaveApiId: "x" })).ok).toBe(false);
    expect((await criarPropostaRapidaAcao(new FormData())).ok).toBe(false);
    expect(await contagens()).toEqual(antes);
  });
});

describe("proposta rápida: sugestões e pergunta do nome repetido (Server Actions)", () => {
  it("sugere clientes ativos pelo nome ou pelo telefone, com telefone formatado e cidade da última obra", async () => {
    const a = await chamar({ nome: "Int Rapida Sugestao Silva", telefone: "22980020120", endereco: "Rua S 1", cidade: "Rio das Ostras" });
    const inativo = await chamar({ nome: "Int Rapida Sugestao Inativa", telefone: "22980020121" });
    await prisma.cliente.update({ where: { id: inativo.clienteId }, data: { ativo: false } });

    const porNome = await sugerirClientesParaPropostaRapida("Rapida Sugestao");
    expect(porNome.ok).toBe(true);
    const lista = porNome.ok ? (porNome.dados ?? []) : [];
    expect(lista.map((c) => c.id)).toEqual([a.clienteId]);
    expect(lista[0]).toMatchObject({ nome: "Int Rapida Sugestao Silva", telefone: "(22) 98002-0120", cidade: "Rio das Ostras" });

    const porTelefone = await sugerirClientesParaPropostaRapida("22980020120");
    expect((porTelefone.ok ? porTelefone.dados : [])?.map((c) => c.id)).toEqual([a.clienteId]);
  });

  it("termo curto, vazio ou que não é texto não consulta nada", async () => {
    for (const termo of ["", "a", "  ", 123, null, new FormData()]) {
      const r = await sugerirClientesParaPropostaRapida(termo);
      expect(r).toMatchObject({ ok: true, dados: [] });
    }
  });

  it("o Campo não recebe sugestões nem a pergunta", async () => {
    estado.usuario.papel = "CAMPO";
    estado.usuario.permissoes = permissoesEfetivas("CAMPO");
    expect(await sugerirClientesParaPropostaRapida("Rapida Sugestao")).toMatchObject({ ok: false, erro: "Sem permissão." });
    expect(await verificarNomeNaPropostaRapida("Int-Zelia")).toMatchObject({ ok: false, erro: "Sem permissão." });
  });

  it("a pergunta acha só quem tem o MESMO primeiro nome (sem acento nem maiúscula) e ignora inativos", async () => {
    const z = await chamar({ nome: "Int-Zélia Rapida Costa", telefone: "22980020122" });
    const inativa = await chamar({ nome: "Int-Zélia Rapida Antiga", telefone: "22980020123" });
    await prisma.cliente.update({ where: { id: inativa.clienteId }, data: { ativo: false } });

    const r = await verificarNomeNaPropostaRapida("int-zelia Souza");
    const achados = r.ok ? (r.dados ?? []) : [];
    expect(achados.map((c) => c.id)).toEqual([z.clienteId]);
    // Ordem invertida ("Sobrenome, Nome") também acha; nome com hífen só acha por inteiro.
    const invertido = await verificarNomeNaPropostaRapida("Souza, Int-Zélia");
    expect((invertido.ok ? (invertido.dados ?? []) : []).map((c) => c.id)).toEqual([z.clienteId]);
    // Outro primeiro nome, ou só um pedaço do nome, não pergunta.
    expect(await verificarNomeNaPropostaRapida("Int-Zeli Rapida")).toMatchObject({ ok: true, dados: [] });
    expect(await verificarNomeNaPropostaRapida("Fulano Inexistente Rapida")).toMatchObject({ ok: true, dados: [] });
  });
});

describe("cadastro incompleto: derivado dos dados, some sozinho quando completam", () => {
  it("só o nome: falta telefone e endereço; completando os dados, nada falta; endereço excluído volta a faltar", async () => {
    const r = await chamar({ nome: "Int Rapida Selo" });
    expect(await lerCadastroDoProjeto(r.projetoId)).toEqual({ clienteId: r.clienteId, projetoId: r.projetoId, faltaNoCliente: ["telefone"], faltaNoProjeto: ["endereço da obra"] });

    await prisma.cliente.update({ where: { id: r.clienteId }, data: { telefone: "+5522980020130" } });
    expect((await lerCadastroDoProjeto(r.projetoId))?.faltaNoCliente).toEqual([]);

    // Endereço só com a cidade: falta a rua. Completo: não falta nada.
    const e = await prisma.enderecoCliente.create({ data: { clienteId: r.clienteId, tipo: "OBRA", cidade: "Macaé" } });
    await prisma.projeto.update({ where: { id: r.projetoId }, data: { enderecoObraId: e.id } });
    expect((await lerCadastroDoProjeto(r.projetoId))?.faltaNoProjeto).toEqual(["rua da obra"]);
    await prisma.enderecoCliente.update({ where: { id: e.id }, data: { logradouro: "Rua Selo 5" } });
    expect(await lerCadastroDoProjeto(r.projetoId)).toMatchObject({ faltaNoCliente: [], faltaNoProjeto: [] });
    await prisma.enderecoCliente.update({ where: { id: e.id }, data: { deletadoEm: new Date() } });
    expect((await lerCadastroDoProjeto(r.projetoId))?.faltaNoProjeto).toEqual(["endereço da obra"]);
  });

  it("projeto inexistente ou excluído não tem cadastro", async () => {
    expect(await lerCadastroDoProjeto("nao-existe")).toBeNull();
    const r = await chamar({ nome: "Int Rapida Selo Excluido" });
    await prisma.projeto.update({ where: { id: r.projetoId }, data: { deletadoEm: new Date() } });
    expect(await lerCadastroDoProjeto(r.projetoId)).toBeNull();
  });
});

describe("proposta rápida: correções da revisão sênior (testes de defeito)", () => {
  it("cliente INATIVO com o mesmo telefone e nome NÃO recebe a proposta: nasce cliente novo (o inativo some das listas)", async () => {
    const antigo = await chamar({ nome: "Int Rapida Arquivado", telefone: "22980020140" });
    await prisma.cliente.update({ where: { id: antigo.clienteId }, data: { ativo: false } });
    const r = await chamar({ nome: "Int Rapida Arquivado", telefone: "22980020140" });
    expect(r.clienteId).not.toBe(antigo.clienteId);
    expect(r.clienteReaproveitado).toBe(false);
    expect((await prisma.cliente.findUniqueOrThrow({ where: { id: r.clienteId } })).ativo).toBe(true);
  });

  it("repetir um envio cuja proposta já foi excluída pede para recomeçar (não devolve a proposta excluída)", async () => {
    const envioId = envio();
    const a = await chamar({ nome: "Int Rapida Excluida", telefone: "22980020141", envioId });
    await prisma.proposta.update({ where: { id: a.propostaId }, data: { deletadoEm: new Date() } });
    const antes = await contagens();
    await expect(chamar({ nome: "Int Rapida Excluida", telefone: "22980020141", envioId })).rejects.toThrow(/já foi criada e depois excluída/);
    expect(await contagens()).toEqual(antes);
  });

  it("sem permissão de VER clientes: não usa cliente escolhido nem o achado pelo telefone, e não grava nada; cliente realmente novo funciona", async () => {
    const base = await chamar({ nome: "Int Rapida Reservado", telefone: "22980020142" });
    const semVer = { ...permitido, podeVerCliente: false };
    const antes = await contagens();
    const numero = await contadorAtual();
    await expect(chamar({ nome: "Int Rapida Reservado", clienteId: base.clienteId }, semVer)).rejects.toThrow(/permissão para usar cadastros de clientes/);
    await expect(chamar({ nome: "Int Rapida Reservado", telefone: "22980020142" }, semVer)).rejects.toThrow(/permissão para usar cadastros de clientes/);
    expect(await contagens()).toEqual(antes);
    expect(await contadorAtual()).toBe(numero);
    // Telefone que ainda não está cadastrado: cria o cliente novo normalmente.
    const novo = await chamar({ nome: "Int Rapida Reservado Novo", telefone: "22980020143" }, semVer);
    expect(novo.clienteReaproveitado).toBe(false);
  });

  it("cliente escolhido que foi EXCLUÍDO é recusado e nada é criado", async () => {
    const base = await chamar({ nome: "Int Rapida Removido", telefone: "22980020144" });
    await prisma.cliente.update({ where: { id: base.clienteId }, data: { deletadoEm: new Date() } });
    const antes = await contagens();
    await expect(chamar({ nome: "Int Rapida Removido", clienteId: base.clienteId })).rejects.toThrow(/cliente escolhido/);
    expect(await contagens()).toEqual(antes);
  });

  it("pela ação: cliente escolhido com nome vazio na entrada funciona (vale o nome do cadastro)", async () => {
    estado.usuario.papel = "ESCRITORIO";
    estado.usuario.permissoes = permissoesEfetivas("ESCRITORIO");
    const base = await chamar({ nome: "Int Rapida Escolhido", telefone: "22980020145" });
    const r = await criarPropostaRapidaAcao({ envioId: envio(), nome: "", clienteId: base.clienteId });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (r.ok && r.dados) expect((await prisma.proposta.findUniqueOrThrow({ where: { id: r.dados.id } })).clienteNome).toBe("Int Rapida Escolhido");
  });
});

describe("proposta rápida: aviso de telefone compartilhado (revisão, passe 3)", () => {
  it("telefone de um cadastro ARQUIVADO com outro nome: cliente novo E o aviso aparece; mesmo nome arquivado cria o novo sem dizer 'outra pessoa'", async () => {
    const ana = await chamar({ nome: "Int-Ana Rapida", telefone: "22980020150" });
    await prisma.cliente.update({ where: { id: ana.clienteId }, data: { ativo: false } });
    const pedro = await chamar({ nome: "Int-Pedro Rapida", telefone: "22980020150" });
    expect(pedro).toMatchObject({ clienteReaproveitado: false, telefoneDeOutroNome: true });
    const mesmo = await chamar({ nome: "Int-Ana Rapida", telefone: "22980020150" });
    expect(mesmo.clienteId).not.toBe(ana.clienteId);
    expect(mesmo.telefoneDeOutroNome).toBe(true); // existe também o "Pedro" no mesmo número
    const sozinho = await chamar({ nome: "Int-Rita Rapida", telefone: "22980020151" });
    await prisma.cliente.update({ where: { id: sozinho.clienteId }, data: { ativo: false } });
    const de_novo = await chamar({ nome: "Int-Rita Rapida", telefone: "22980020151" });
    expect(de_novo.telefoneDeOutroNome).toBe(false); // só havia a mesma pessoa, arquivada
  });

  it("quem não vê Clientes não recebe o aviso de telefone de outra pessoa (nem confirma que o telefone existe)", async () => {
    await chamar({ nome: "Int-Sara Rapida", telefone: "22980020152" });
    const r = await chamar({ nome: "Int-Tomas Rapida", telefone: "22980020152" }, { ...permitido, podeVerCliente: false });
    expect(r).toMatchObject({ clienteReaproveitado: false, telefoneDeOutroNome: false });
  });
});
