import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

import { CODIGOS_DE_ERRO } from "@/lib/api-v1/erros";
import { OPERACOES } from "@/lib/api-v1/escopos";
import { CHAVE_DE_TESTE, PREFIXO_DA_API, criarSimulador } from "../../scripts/api-simulada";
import { conferirContrato, contrato, exemplosDaMidia, operacoesDoContrato, resolverRef, validadorDoSchema, type Contrato } from "../contrato/conferir";

/**
 * Teste de contrato da API v1: o OpenAPI, as rotas reais e o simulador não podem divergir.
 */
const RAIZ = process.cwd();
const operacoes = operacoesDoContrato();

/** Operações do contrato cuja rota real ainda não foi escrita (cada subfase tira as suas daqui; o teste confere a lista). */
const AINDA_NAO_IMPLEMENTADAS = new Set<string>(); // 8-A4: todas as operações do contrato têm rota real

function arquivoDaRota(caminho: string): string {
  return join(RAIZ, "src/app/api/v1", caminho.replace(/\{([^}]+)\}/g, "[$1]"), "route.ts");
}

function listarRotasReais(pasta = join(RAIZ, "src/app/api/v1")): string[] {
  if (!existsSync(pasta)) return [];
  return readdirSync(pasta).flatMap((nome) => {
    const caminho = join(pasta, nome);
    if (statSync(caminho).isDirectory()) return listarRotasReais(caminho);
    return nome === "route.ts" ? [caminho] : [];
  });
}

describe("o contrato e o código andam juntos", () => {
  it("as operações do YAML são exatamente as do escopo (OPERACOES), sem repetir", () => {
    const ids = operacoes.map((o) => o.operationId);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual([...OPERACOES].sort());
  });

  it("os códigos de erro do YAML são exatamente os do código, cada um com o status certo nos exemplos", () => {
    const doc = contrato();
    expect([...doc.components.schemas.CodigoDeErro.enum].sort()).toEqual(Object.keys(CODIGOS_DE_ERRO).sort());
    for (const [nome, resposta] of Object.entries<Contrato>(doc.components.responses)) {
      const status = Number(/^Erro(\d{3})$/.exec(nome)![1]);
      const exemplo = resposta.content["application/json"].example;
      expect(CODIGOS_DE_ERRO[exemplo.codigo as keyof typeof CODIGOS_DE_ERRO], `${nome}: ${exemplo.codigo}`).toBe(status);
    }
  });

  it("cada operação tem rota real, exceto as da lista de pendentes (a lista não apodrece)", () => {
    const semRota = operacoes.filter((o) => !existsSync(arquivoDaRota(o.caminho))).map((o) => o.operationId);
    expect(new Set(semRota)).toEqual(AINDA_NAO_IMPLEMENTADAS);
  });

  it("cada rota real exporta o método do contrato e está no YAML (nenhuma rota fora do contrato)", () => {
    // O catch-all `[...resto]` é a ÚNICA rota fora do YAML: devolve 404 no formato do contrato e todo método é `naoEncontrada`.
    const catchAll = listarRotasReais().filter((a) => a.includes("[...resto]"));
    expect(catchAll).toHaveLength(1);
    const fonteDoCatchAll = readFileSync(catchAll[0]!, "utf8");
    expect([...fonteDoCatchAll.matchAll(/export const (\w+) = (\w+);/g)].filter((m) => m[1] !== "dynamic").map((m) => m[2])).toEqual(["naoEncontrada", "naoEncontrada", "naoEncontrada", "naoEncontrada", "naoEncontrada"]);

    for (const arquivo of listarRotasReais().filter((a) => !a.includes("[...resto]"))) {
      const caminho = "/" + relative(join(RAIZ, "src/app/api/v1"), arquivo).replace(/\\/g, "/").replace(/\/?route\.ts$/, "").replace(/\[([^\]]+)\]/g, "{$1}");
      const dessa = operacoes.filter((o) => o.caminho === caminho);
      expect(dessa.length, `rota ${caminho} não está no YAML`).toBeGreaterThan(0);
      const fonte = readFileSync(arquivo, "utf8");
      for (const o of dessa) expect(fonte, `${caminho} deve exportar ${o.metodo}`).toMatch(new RegExp(`export (const|async function|function) ${o.metodo}\\b`));
    }
  });

  it("TODO método HTTP exportado por uma rota de v1 é rotaV1(...) ou naoEncontrada (um POST cru não passa por um comentário)", () => {
    for (const arquivo of listarRotasReais()) {
      const semComentarios = readFileSync(arquivo, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      const exportados = [...semComentarios.matchAll(/export\s+(?:const|async function|function)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b([^;]*)/g)];
      expect(exportados.length, relative(RAIZ, arquivo)).toBeGreaterThan(0);
      expect(semComentarios, `${relative(RAIZ, arquivo)} não pode usar export { ... } nem export default`).not.toMatch(/export\s*\{|export\s+default/);
      for (const m of exportados) {
        expect(`${m[2]}`, `${relative(RAIZ, arquivo)} ${m[1]}`).toMatch(/^\s*=\s*(rotaV1\b|naoEncontrada\s*$)/);
      }
    }
  });

  it("toda rota usa rotaV1 com a operação do contrato (nenhum handler fora do embrulho)", () => {
    for (const o of operacoes) {
      const arquivo = arquivoDaRota(o.caminho);
      if (!existsSync(arquivo)) continue;
      const fonte = readFileSync(arquivo, "utf8");
      expect(fonte, o.operationId).toContain("rotaV1(");
      expect(fonte, o.operationId).toContain(`"${o.operationId}"`);
    }
  });
});

describe("exemplos e esquemas", () => {
  it("todo exemplo de requisição e de resposta valida contra o seu schema", () => {
    let conferidos = 0;
    for (const o of operacoes) {
      const corpo = o.operacao.requestBody?.content?.["application/json"];
      if (corpo) {
        const valida = validadorDoSchema(corpo.schema);
        for (const e of exemplosDaMidia(corpo)) {
          expect(valida(e.valor), `${o.operationId} requisição ${e.nome}: ${JSON.stringify(valida.errors)}`).toBe(true);
          conferidos += 1;
        }
      }
      for (const [status, r] of Object.entries<Contrato>(o.operacao.responses)) {
        const midia = resolverRef(r).content?.["application/json"];
        if (!midia) continue;
        const valida = validadorDoSchema(midia.schema);
        for (const e of exemplosDaMidia(midia)) {
          expect(valida(e.valor), `${o.operationId} ${status} ${e.nome}: ${JSON.stringify(valida.errors)}`).toBe(true);
          conferidos += 1;
        }
      }
    }
    expect(conferidos).toBeGreaterThan(40);
  });

  it("toda operação de escrita exige Idempotency-Key e nenhuma leitura exige", () => {
    for (const o of operacoes) {
      const params = (o.operacao.parameters ?? []).map((p: Contrato) => resolverRef(p));
      const temChave = params.some((p: Contrato) => p.name === "Idempotency-Key" && p.required === true);
      expect(temChave, o.operationId).toBe(["POST", "PATCH"].includes(o.metodo));
    }
  });

  it("todo corpo de entrada é fechado (additionalProperties: false): campo desconhecido é recusado", () => {
    for (const o of operacoes) {
      const esquema = o.operacao.requestBody?.content?.["application/json"]?.schema;
      if (!esquema) continue;
      expect(resolverRef(esquema).additionalProperties, o.operationId).toBe(false);
    }
  });

  it("todo schema de RESPOSTA é fechado (additionalProperties: false): campo fora do contrato nunca passa por 'conforme'", () => {
    const abertos: string[] = [];
    const usaCombinador: string[] = [];
    const percorrer = (no: Contrato, trilha: string, vistos: Set<string>) => {
      if (typeof no.$ref === "string") {
        if (vistos.has(no.$ref)) return;
        vistos.add(no.$ref);
      }
      const real = resolverRef(no);
      // allOf/oneOf/anyOf escapariam da varredura: proibidos nos schemas de resposta.
      if (real.allOf || real.oneOf || real.anyOf) usaCombinador.push(trilha);
      if (real.type === "object" && real.properties) {
        if (real.additionalProperties !== false) abertos.push(trilha);
        for (const [nome, filho] of Object.entries<Contrato>(real.properties)) percorrer(filho, `${trilha}.${nome}`, vistos);
      }
      if (real.items) percorrer(real.items, `${trilha}[]`, vistos);
    };
    for (const o of operacoes) {
      for (const [status, r] of Object.entries<Contrato>(o.operacao.responses)) {
        const esquema = resolverRef(r).content?.["application/json"]?.schema;
        if (esquema) percorrer(esquema, `${o.operationId}.${status}`, new Set());
      }
    }
    expect(usaCombinador).toEqual([]);
    expect(abertos).toEqual([]);
  });

  it("nenhum EXEMPLO do contrato traz texto com cara de CPF ou CNPJ", () => {
    const cpfOuCnpj = /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b|\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/;
    const texto = JSON.stringify(parse(readFileSync(join(RAIZ, "docs/api/openapi.yaml"), "utf8")));
    expect(cpfOuCnpj.test(texto)).toBe(false);
  });

  it("nenhum schema de RESPOSTA tem campo de valor, custo, documento ou endereço (dado mínimo)", () => {
    const proibido = /valor|preco|preço|custo|margem|centavos|total|cpf|cnpj|documento|endereco|endereço|logradouro|cep|bairro|e-?mail|senha|hash/i;
    const visitados = new Set<string>();
    const achados: string[] = [];
    const percorrer = (no: Contrato, trilha: string) => {
      const real = resolverRef(no);
      if (typeof no.$ref === "string") {
        if (visitados.has(no.$ref)) return;
        visitados.add(no.$ref);
      }
      for (const [nome, filho] of Object.entries<Contrato>(real.properties ?? {})) {
        if (proibido.test(nome)) achados.push(`${trilha}.${nome}`);
        percorrer(filho, `${trilha}.${nome}`);
      }
      if (real.items) percorrer(real.items, `${trilha}[]`);
    };
    for (const o of operacoes) {
      for (const [status, r] of Object.entries<Contrato>(o.operacao.responses)) {
        if (!status.startsWith("2")) continue;
        const esquema = resolverRef(r).content?.["application/json"]?.schema;
        if (esquema) percorrer(esquema, `${o.operationId}.${status}`);
      }
    }
    expect(achados).toEqual([]);
  });
});

describe("compatibilidade com o contrato provisório", () => {
  const provisorio = parse(readFileSync(join(RAIZ, "docs/api/referencia/openapi.provisorio.yaml"), "utf8")) as Contrato;
  const oficial = contrato();
  /** Esquemas renomeados ou removidos de propósito (listados nas diferenças do YAML). */
  const RENOMEADOS: Record<string, string | null> = { Cliente: "ClienteEncontrado", NovoAnexo: null, ErroApi: "ErroApi" };
  /** Valores de enum do provisório que saíram de propósito (diferenças 12 e 13 do YAML), com o que os substitui. */
  const VALORES_SUBSTITUIDOS: Record<string, string> = {
    "StatusVisita.AGENDADA": "PENDENTE_CONFIRMACAO ou CONFIRMADA (a visita do agente nasce pendente; a da equipe nasce firme)",
    "AlteracaoVisita.acao.CONFIRMAR": "CONFIRMAR_PRESENCA",
  };
  const substituido = (chave: string) => chave in VALORES_SUBSTITUIDOS;

  it("todo caminho e método do provisório continua existindo, com o mesmo operationId", () => {
    for (const [caminho, metodos] of Object.entries<Contrato>(provisorio.paths)) {
      for (const [metodo, op] of Object.entries<Contrato>(metodos)) {
        expect(oficial.paths[caminho]?.[metodo]?.operationId, `${metodo.toUpperCase()} ${caminho}`).toBe(op.operationId);
      }
    }
  });

  it("todo campo e todo valor de enum do provisório continuam no oficial (só se acrescenta)", () => {
    for (const [nome, esquema] of Object.entries<Contrato>(provisorio.components.schemas)) {
      const nomeNovo = nome in RENOMEADOS ? RENOMEADOS[nome] : nome;
      if (nomeNovo === null) continue;
      const novo = oficial.components.schemas[nomeNovo!];
      expect(novo, `${nome} → ${nomeNovo}`).toBeDefined();
      if (esquema.enum) for (const v of esquema.enum) if (!substituido(`${nome}.${v}`)) expect(novo.enum, `${nome}`).toContain(v);
      for (const [campo, def] of Object.entries<Contrato>(esquema.properties ?? {})) {
        expect(novo.properties?.[campo], `${nome}.${campo}`).toBeDefined();
        if (def.enum) for (const v of def.enum) if (!substituido(`${nome}.${campo}.${v}`)) expect(novo.properties[campo].enum, `${nome}.${campo}`).toContain(v);
      }
      for (const obrigatorio of esquema.required ?? []) expect(novo.required, `${nome} obrigatório ${obrigatorio}`).toContain(obrigatorio);
    }
  });

  it("as diferenças estão no YAML e em docs/API.md, com OBRA_CANCELADA e o aviso ao agente", () => {
    const descricao = String(oficial.info.description);
    expect(descricao).toContain("Diferenças em relação ao contrato provisório");
    for (const trecho of ["OBRA_CANCELADA", "iniciarEnvioAnexo", "requisicaoId", "sabado", "motivoPedidoEspecial", "verificarConexao", "Valor de status desconhecido"]) {
      expect(descricao, trecho).toContain(trecho);
    }
    expect(oficial.components.schemas.StatusProjeto.enum).toContain("OBRA_CANCELADA");
    // As substituições de propósito existem de fato no oficial e estão explicadas no YAML (a lista não apodrece).
    expect(oficial.components.schemas.StatusVisita.enum).not.toContain("AGENDADA");
    expect(oficial.components.schemas.StatusVisita.enum).toEqual(["PENDENTE_CONFIRMACAO", "CONFIRMADA", "RECUSADA", "EXPIRADA", "CANCELADA", "REALIZADA"]);
    expect(oficial.components.schemas.AlteracaoVisita.properties.acao.enum).toEqual(["REMARCAR", "CANCELAR", "CONFIRMAR_PRESENCA"]);
    for (const trecho of ["CONFIRMAR_PRESENCA", "PENDENTE_CONFIRMACAO", "confirmarVisita", "recusarVisita", "marcarLembreteDeConfirmacaoEnviado", "LIMITE_DE_FOTOS", "atualizadasDesde", "NAO_ATENDEMOS", "o pedido é ENCERRADO", "a mesma visita", "Marca d'água", "é o código de ERRO"]) {
      expect(descricao, trecho).toContain(trecho);
    }
    const api = readFileSync(join(RAIZ, "docs/API.md"), "utf8");
    expect(api).toContain("OBRA_CANCELADA");
    expect(api).toMatch(/antes de a API ser ligada/);
  });
});

describe("o simulador segue o contrato", () => {
  const servidor = criarSimulador();
  let base = "";
  beforeAll(async () => {
    await new Promise<void>((ok) => servidor.listen(0, ok));
    const porta = (servidor.address() as { port: number }).port;
    base = `http://127.0.0.1:${porta}${PREFIXO_DA_API}`;
  });
  afterAll(() => new Promise<void>((ok) => servidor.close(() => ok())));

  const auth = { authorization: `Bearer ${CHAVE_DE_TESTE}` };
  let contadorChave = 0;
  const chaveNova = () => `sim-${Date.now()}-${contadorChave++}`;

  function pedidoDe(o: (typeof operacoes)[number], exemplo?: unknown) {
    const caminho = o.caminho.replace(/\{([^}]+)\}/g, (_t, nome: string) => {
      const p = (o.operacao.parameters ?? []).map((x: Contrato) => resolverRef(x)).find((x: Contrato) => x.name === nome);
      return String(p?.example ?? "abc123");
    });
    const consulta = new URLSearchParams();
    for (const p of (o.operacao.parameters ?? []).map((x: Contrato) => resolverRef(x))) if (p.in === "query" && p.example !== undefined) consulta.set(p.name, String(p.example));
    const url = `${base}${caminho}${consulta.size ? `?${consulta}` : ""}`;
    const escrita = ["POST", "PATCH"].includes(o.metodo);
    return { url, init: { method: o.metodo, headers: { ...auth, ...(escrita ? { "content-type": "application/json", "idempotency-key": chaveNova() } : {}) }, body: escrita ? JSON.stringify(exemplo) : undefined } };
  }

  it("cada operação, com o exemplo do contrato, devolve 200 que valida contra o schema", async () => {
    for (const o of operacoes) {
      const corpo = o.operacao.requestBody?.content?.["application/json"];
      const exemplo = corpo ? exemplosDaMidia(corpo)[0]?.valor : undefined;
      // O passo 2 do anexo só vale depois do PUT do passo 1: feito abaixo, em teste próprio.
      if (o.operationId === "anexarArquivo") continue;
      const { url, init } = pedidoDe(o, exemplo);
      const r = await fetch(url, init);
      const json = await r.json();
      expect(r.status, `${o.operationId}: ${JSON.stringify(json)}`).toBe(200);
      expect(conferirContrato(o.operationId, r.status, json), o.operationId).toEqual([]);
      expect(r.headers.get("x-request-id")).toBeTruthy();
    }
  });

  it("anexos em dois passos: confirmar antes do PUT é 422; depois do PUT vale e repetir devolve o mesmo anexoId", async () => {
    const iniciar = operacoes.find((o) => o.operationId === "iniciarEnvioAnexo")!;
    const anexar = operacoes.find((o) => o.operationId === "anexarArquivo")!;
    const { url, init } = pedidoDe(iniciar, exemplosDaMidia(iniciar.operacao.requestBody.content["application/json"])[0]!.valor);
    const envio = await (await fetch(url, init)).json();
    expect(conferirContrato("iniciarEnvioAnexo", 200, envio)).toEqual([]);

    const confirmar = pedidoDe(anexar, { envioId: envio.envioId });
    const cedo = await fetch(confirmar.url, confirmar.init);
    expect(cedo.status).toBe(422);
    expect((await cedo.json()).codigo).toBe("ENVIO_NAO_CONCLUIDO");

    expect((await fetch(envio.url, { method: "PUT", headers: envio.cabecalhos, body: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) })).status).toBe(200);
    const depois = pedidoDe(anexar, { envioId: envio.envioId });
    const a = await fetch(depois.url, depois.init);
    const b = await fetch(depois.url, depois.init);
    const ja = await a.json();
    expect(a.status).toBe(200);
    expect(conferirContrato("anexarArquivo", 200, ja)).toEqual([]);
    expect(await b.json()).toEqual(ja);
    expect(b.headers.get("idempotent-replayed")).toBe("true");
  });

  it("cada erro forçado tem o corpo do contrato e o mesmo identificador no cabeçalho", async () => {
    const op = operacoes.find((o) => o.operationId === "registrarLead")!;
    for (const status of [400, 401, 403, 404, 409, 413, 422, 429, 500, 503]) {
      const { url, init } = pedidoDe(op, exemplosDaMidia(op.operacao.requestBody.content["application/json"])[0]?.valor);
      const r = await fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), "x-simular-erro": String(status) } });
      const json = await r.json();
      expect(r.status).toBe(status);
      expect(json.requisicaoId).toBe(r.headers.get("x-request-id"));
      expect(CODIGOS_DE_ERRO[json.codigo as keyof typeof CODIGOS_DE_ERRO]).toBe(status);
      if (status === 429) expect(r.headers.get("retry-after")).toBeTruthy();
      const documentado = op.operacao.responses[String(status)];
      if (documentado) expect(conferirContrato("registrarLead", status, json), String(status)).toEqual([]);
    }
  });

  it("chave errada: 401; sem Idempotency-Key: 400; campo desconhecido: 422; mesma chave com corpo diferente: 422; repetição devolve o mesmo", async () => {
    const op = operacoes.find((o) => o.operationId === "registrarLead")!;
    const exemplo = exemplosDaMidia(op.operacao.requestBody.content["application/json"])[0]!.valor as Record<string, unknown>;
    const { url, init } = pedidoDe(op, exemplo);
    const h = init.headers as Record<string, string>;

    expect((await fetch(url, { ...init, headers: { ...h, authorization: "Bearer pnt_abcdefgh_" + "A".repeat(43) } })).status).toBe(401);
    expect((await fetch(url, { ...init, headers: { ...h, "idempotency-key": "" } })).status).toBe(400);
    const desconhecido = await fetch(url, { ...init, headers: { ...h, "idempotency-key": chaveNova() }, body: JSON.stringify({ ...exemplo, intruso: 1 }) });
    expect(desconhecido.status).toBe(422);
    expect((await desconhecido.json()).codigo).toBe("DADOS_INVALIDOS");

    const k = chaveNova();
    const primeira = await fetch(url, { ...init, headers: { ...h, "idempotency-key": k } });
    const repetida = await fetch(url, { ...init, headers: { ...h, "idempotency-key": k } });
    expect(await repetida.json()).toEqual(await primeira.json());
    expect(repetida.headers.get("idempotent-replayed")).toBe("true");
    // Mesmo corpo com os campos em OUTRA ORDEM é o mesmo pedido (como no código real): replay, não 422.
    const outraOrdem = await fetch(url, { ...init, headers: { ...h, "idempotency-key": k }, body: JSON.stringify(Object.fromEntries(Object.entries(exemplo).reverse())) });
    expect(outraOrdem.status).toBe(200);
    expect(outraOrdem.headers.get("idempotent-replayed")).toBe("true");
    const outro = await fetch(url, { ...init, headers: { ...h, "idempotency-key": k }, body: JSON.stringify({ ...exemplo, nome: "Outra Pessoa" }) });
    expect(outro.status).toBe(422);
    expect((await outro.json()).codigo).toBe("CHAVE_IDEMPOTENCIA_REUTILIZADA");
  });

  it("visitas pendentes: reserva, segunda conversa sem o horário, confirmação, recusa, prazo vencido, tela e atualizadasDesde", async () => {
    const antes = new Date(Date.now() - 2000).toISOString();
    const FUSO = 3 * 3_600_000;
    let t = Date.now() + 8 * 86_400_000;
    while (new Date(t - FUSO).getUTCDay() !== 3) t += 86_400_000; // uma quarta-feira daqui a mais de uma semana
    const dia = new Date(t - FUSO).toISOString().slice(0, 10);
    const sabado = new Date(t - FUSO + 3 * 86_400_000).toISOString().slice(0, 10);
    const hora = (d: string, h: string, mais = 0) => {
      const [hh, mm] = h.split(":").map(Number);
      const total = hh! * 60 + mm! + mais;
      return `${d}T${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}:00-03:00`;
    };
    const REMETENTE = "5522900000001";
    const post = (caminho: string, corpo: unknown, chave = chaveNova()) =>
      fetch(`${base}${caminho}`, { method: "POST", headers: { ...auth, "content-type": "application/json", "idempotency-key": chave }, body: JSON.stringify(corpo) });
    const patch = (id: string, corpo: unknown) => fetch(`${base}/visitas/${id}`, { method: "PATCH", headers: { ...auth, "content-type": "application/json", "idempotency-key": chaveNova() }, body: JSON.stringify(corpo) });
    const get = (caminho: string) => fetch(`${base}${caminho}`, { headers: auth });
    /** Rotas só do simulador (fora de /api/v1): forçam a expiração e a confirmação pela tela. */
    const simulador = (caminho: string) => fetch(`${base.slice(0, -PREFIXO_DA_API.length)}${caminho}`, { method: "POST", headers: auth });
    const janelas = async () => ((await (await get(`/agenda/disponibilidade?de=${dia}&ate=${dia}&cidade=${encodeURIComponent("Macaé")}`)).json()) as { janelas: { inicio: string }[] }).janelas.map((j) => j.inicio);
    // Uma só visita aberta por pedido (409 VISITA_JA_ABERTA, como na API): cada reserva do fluxo usa um pedido diferente.
    let numeroDoPedido = 0;
    const projeto = () => `cm3x9k2a7001${String(++numeroDoPedido).padStart(2, "0")}abcd1234efgh`;
    const PEDIDO_DA_PRIMEIRA = projeto();
    const agendar = async (h: string, projetoId = projeto()) => {
      const r = await post("/visitas", { projetoId, inicio: hora(dia, h), fim: hora(dia, h, 60), origem: "AGENTE_WHATSAPP" });
      const json = await r.json();
      expect(r.status, JSON.stringify(json)).toBe(200);
      expect(conferirContrato("agendarVisita", 200, json), h).toEqual([]);
      return json as { id: string; status: string; codigoConfirmacao: string };
    };
    const codigoDe = (cod: string) => ({ codigo: cod, remetenteTelefone: REMETENTE });

    // Reserva: nasce pendente com código do alfabeto certo; o horário some da oferta (outra conversa não o recebe).
    expect(await janelas()).toContain(hora(dia, "09:00"));
    expect(await janelas()).not.toContain(hora(dia, "11:00")); // o almoço começa às 11h30
    const a = await agendar("09:00", PEDIDO_DA_PRIMEIRA);
    expect(a.status).toBe("PENDENTE_CONFIRMACAO");
    expect(a.codigoConfirmacao).toMatch(/^[A-HJ-KM-NP-Z2-9]{5}$/);
    expect(a.codigoConfirmacao).not.toMatch(/^(OK|NAO|SEM)/);
    expect(await janelas()).not.toContain(hora(dia, "09:00"));
    const segunda = await post("/visitas", { projetoId: projeto(), inicio: hora(dia, "09:00"), fim: hora(dia, "10:00"), origem: "AGENTE_WHATSAPP" });
    expect(segunda.status).toBe(409);
    expect((await segunda.json()).codigo).toBe("HORARIO_INDISPONIVEL");
    const sab = await post("/visitas", { projetoId: projeto(), inicio: hora(sabado, "09:00"), fim: hora(sabado, "10:00"), origem: "AGENTE_WHATSAPP" });
    expect((await sab.json()).codigo).toBe("DIA_SEM_VISITA");
    // Segunda visita aberta no MESMO pedido: 409 VISITA_JA_ABERTA (mesmo com o horário livre); horário com segundos: 422.
    const dupla = await post("/visitas", { projetoId: PEDIDO_DA_PRIMEIRA, inicio: hora(dia, "14:30"), fim: hora(dia, "15:30"), origem: "AGENTE_WHATSAPP" });
    const duplaJson = await dupla.json();
    expect([dupla.status, duplaJson.codigo]).toEqual([409, "VISITA_JA_ABERTA"]);
    expect(conferirContrato("agendarVisita", 409, duplaJson)).toEqual([]);
    const comSegundos = await post("/visitas", { projetoId: projeto(), inicio: hora(dia, "14:30").replace(":00-03:00", ":30-03:00"), fim: hora(dia, "15:30").replace(":00-03:00", ":30-03:00"), origem: "AGENTE_WHATSAPP" });
    expect([comSegundos.status, (await comSegundos.json()).codigo]).toEqual([422, "DADOS_INVALIDOS"]);

    // Confirmação: código errado, remetente fora dos responsáveis e o número do próprio agente são recusados.
    const confirmar = (id: string, corpo: unknown, chave?: string) => post(`/visitas/${id}/confirmar`, corpo, chave);
    const errado = await confirmar(a.id, codigoDe("ZZZZZ"));
    expect([errado.status, (await errado.json()).codigo]).toEqual([422, "CODIGO_INVALIDO"]);
    for (const tel of ["5522988887777", "5522900000002"]) {
      const r = await confirmar(a.id, { codigo: a.codigoConfirmacao, remetenteTelefone: tel });
      expect([r.status, (await r.json()).codigo]).toEqual([403, "REMETENTE_NAO_AUTORIZADO"]);
    }
    const chave = chaveNova();
    const corpoCerto = { codigo: a.codigoConfirmacao.toLowerCase(), remetenteTelefone: REMETENTE }; // minúscula: não diferencia caixa
    const certa = await confirmar(a.id, corpoCerto, chave);
    // Telefone com máscara não é aceito: o contrato pede só dígitos, com 55.
    expect((await confirmar(a.id, { codigo: a.codigoConfirmacao, remetenteTelefone: "+55 (22) 90000-0001" })).status).toBe(422);
    const confirmada = await certa.json();
    expect([certa.status, confirmada.status]).toEqual([200, "CONFIRMADA"]);
    expect(conferirContrato("confirmarVisita", 200, confirmada)).toEqual([]);
    expect(confirmada.codigoConfirmacao).toBeUndefined();
    const igual = await confirmar(a.id, corpoCerto, chave);
    expect(igual.headers.get("idempotent-replayed")).toBe("true");
    expect(await igual.json()).toEqual(confirmada);
    expect((await (await confirmar(a.id, codigoDe(a.codigoConfirmacao))).json()).status).toBe("CONFIRMADA"); // outra chave, mesma confirmação
    const aposConfirmar = await post(`/visitas/${a.id}/recusar`, codigoDe(a.codigoConfirmacao));
    expect([aposConfirmar.status, (await aposConfirmar.json()).codigo]).toEqual([409, "VISITA_NAO_PENDENTE"]);

    // Recusa devolve o horário; motivo fora do enum é 422.
    const b = await agendar("10:00");
    const motivoRuim = await post(`/visitas/${b.id}/recusar`, { ...codigoDe(b.codigoConfirmacao), motivo: "QUALQUER" });
    expect(motivoRuim.status).toBe(422);
    const recusada = await (await post(`/visitas/${b.id}/recusar`, { ...codigoDe(b.codigoConfirmacao), motivo: "NAO_ATENDEMOS" })).json();
    expect([recusada.status, recusada.motivoRecusa]).toEqual(["RECUSADA", "NAO_ATENDEMOS"]);
    expect(conferirContrato("recusarVisita", 200, recusada)).toEqual([]);
    expect(await janelas()).toContain(hora(dia, "10:00"));
    // Visita recusada: confirmar é 409 (não pendente); recusar de novo, com código e remetente certos, devolve a mesma visita.
    const confirmaRecusada = await confirmar(b.id, codigoDe(b.codigoConfirmacao));
    expect([confirmaRecusada.status, (await confirmaRecusada.json()).codigo]).toEqual([409, "VISITA_NAO_PENDENTE"]);
    const recusaDeNovo = await post(`/visitas/${b.id}/recusar`, { ...codigoDe(b.codigoConfirmacao), motivo: "NAO_ATENDEMOS" });
    expect([recusaDeNovo.status, await recusaDeNovo.json()]).toEqual([200, recusada]);
    // Com motivo DIFERENTE do original (aqui, o padrão HORARIO_INDISPONIVEL) não é a mesma recusa: 409, e a visita não muda.
    for (const outro of [{}, { motivo: "HORARIO_INDISPONIVEL" }]) {
      const diferente = await post(`/visitas/${b.id}/recusar`, { ...codigoDe(b.codigoConfirmacao), ...outro });
      expect([diferente.status, (await diferente.json()).codigo]).toEqual([409, "VISITA_NAO_PENDENTE"]);
    }
    expect(((await (await get(`/visitas?status=RECUSADA&data=${dia}`)).json()) as { visitas: { id: string; motivoRecusa: string }[] }).visitas.find((v) => v.id === b.id)?.motivoRecusa).toBe("NAO_ATENDEMOS");

    // Prazo vencido: nunca bloqueia, confirmar é 409 e o lembrete também; aparece como EXPIRADA.
    const c = await agendar("13:30");
    const lembrete = await (await post(`/visitas/${c.id}/lembrete-confirmacao-enviado`, {})).json();
    expect(typeof lembrete.lembreteConfirmacaoEnviadoEm).toBe("string");
    expect(conferirContrato("marcarLembreteDeConfirmacaoEnviado", 200, lembrete)).toEqual([]);
    expect((await simulador(`/simulador/visitas/${c.id}/expirar`)).status).toBe(200);
    const vencida = await confirmar(c.id, codigoDe(c.codigoConfirmacao));
    expect([vencida.status, (await vencida.json()).codigo]).toEqual([409, "VISITA_EXPIRADA"]);
    expect((await post(`/visitas/${c.id}/lembrete-confirmacao-enviado`, {})).status).toBe(409);
    expect(await janelas()).toContain(hora(dia, "13:30"));

    // Descobrir por consulta (sem webhook): confirmada, recusada e vencida aparecem em atualizadasDesde.
    const lista = (await (await get(`/visitas?origem=AGENTE_WHATSAPP&atualizadasDesde=${encodeURIComponent(antes)}`)).json()) as { visitas: { id: string; status: string; statusAtualizadoEm: string }[] };
    expect(conferirContrato("listarVisitas", 200, lista)).toEqual([]);
    // Em ordem de statusAtualizadoEm (a marca d'água do agente avança pelo último recebido); o filtro é inclusivo (>=).
    const marcas = lista.visitas.map((v) => Date.parse(v.statusAtualizadoEm));
    expect(marcas).toEqual([...marcas].sort((x, y) => x - y));
    const daUltima = (await (await get(`/visitas?origem=AGENTE_WHATSAPP&atualizadasDesde=${encodeURIComponent(lista.visitas.at(-1)!.statusAtualizadoEm)}`)).json()) as { visitas: { id: string }[] };
    expect(daUltima.visitas.map((v) => v.id)).toContain(lista.visitas.at(-1)!.id);
    const porId = new Map(lista.visitas.map((v) => [v.id, v.status]));
    expect([porId.get(a.id), porId.get(b.id), porId.get(c.id)]).toEqual(["CONFIRMADA", "RECUSADA", "EXPIRADA"]);
    const soVencidas = (await (await get(`/visitas?status=EXPIRADA&data=${dia}`)).json()) as { visitas: { id: string }[] };
    expect(soVencidas.visitas.map((v) => v.id)).toEqual([c.id]);
    expect((await get("/visitas")).status).toBe(422);

    // Confirmação pela tela, presença do cliente, remarcar (novo código, a confirmação antiga deixa de valer) e visita de outra origem.
    const d = await agendar("14:30");
    const pelaTela = await (await simulador(`/simulador/visitas/${d.id}/confirmar-pela-tela`)).json();
    expect(pelaTela.status).toBe("CONFIRMADA");
    // Já confirmada (aqui pela tela), confirmar de novo com código e remetente certos devolve 200 com a mesma visita.
    const aposTela = await confirmar(d.id, codigoDe(d.codigoConfirmacao));
    expect([aposTela.status, await aposTela.json()]).toEqual([200, pelaTela]);
    const presenca = await (await patch(d.id, { acao: "CONFIRMAR_PRESENCA" })).json();
    expect([presenca.status, typeof presenca.presencaConfirmadaEm]).toEqual(["CONFIRMADA", "string"]);
    const remarcada = await (await patch(d.id, { acao: "REMARCAR", novoInicio: hora(dia, "15:30"), novoFim: hora(dia, "16:30") })).json();
    expect(remarcada.status).toBe("PENDENTE_CONFIRMACAO");
    expect(remarcada.codigoConfirmacao).not.toBe(d.codigoConfirmacao);
    const velho = await confirmar(d.id, codigoDe(d.codigoConfirmacao));
    expect((await velho.json()).codigo).toBe("CODIGO_INVALIDO");
    const outraOrigem = await patch("cm3x9k2a70013abcd1234efgh", { acao: "CANCELAR" });
    expect([outraOrigem.status, (await outraOrigem.json()).codigo]).toEqual([403, "VISITA_DE_OUTRA_ORIGEM"]);
    expect((await confirmar("cm3x9k2a70013abcd1234efgh", codigoDe("K7M2P"))).status).toBe(403);
    const cancelada = await (await patch(d.id, { acao: "CANCELAR" })).json();
    expect(cancelada.status).toBe("CANCELADA");
    expect((await patch(d.id, { acao: "CANCELAR" })).status).toBe(409);
    // Visita cancelada: confirmar e recusar são 409 (não pendente).
    const confirmaCancelada = await confirmar(d.id, codigoDe(remarcada.codigoConfirmacao));
    expect([confirmaCancelada.status, (await confirmaCancelada.json()).codigo]).toEqual([409, "VISITA_NAO_PENDENTE"]);
    const recusaCancelada = await post(`/visitas/${d.id}/recusar`, codigoDe(remarcada.codigoConfirmacao));
    expect([recusaCancelada.status, (await recusaCancelada.json()).codigo]).toEqual([409, "VISITA_NAO_PENDENTE"]);
  });

  it("corpo acima de 64 KB: 413", async () => {
    const op = operacoes.find((o) => o.operationId === "registrarNaLinhaDoTempo")!;
    const { url, init } = pedidoDe(op, { tipo: "RESUMO_AGENTE", texto: "a".repeat(70 * 1024) });
    expect((await fetch(url, init)).status).toBe(413);
  });
});
