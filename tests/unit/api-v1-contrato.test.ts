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
const AINDA_NAO_IMPLEMENTADAS = new Set([
  "buscarClientes",
  "registrarLead",
  "iniciarEnvioAnexo",
  "anexarArquivo",
  "registrarNaLinhaDoTempo",
  "consultarDisponibilidade",
  "agendarVisita",
  "listarVisitas",
  "alterarVisita",
]);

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
      if (esquema.enum) for (const v of esquema.enum) expect(novo.enum, `${nome}`).toContain(v);
      for (const [campo, def] of Object.entries<Contrato>(esquema.properties ?? {})) {
        expect(novo.properties?.[campo], `${nome}.${campo}`).toBeDefined();
        if (def.enum) for (const v of def.enum) expect(novo.properties[campo].enum, `${nome}.${campo}`).toContain(v);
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

  it("corpo acima de 64 KB: 413", async () => {
    const op = operacoes.find((o) => o.operationId === "registrarNaLinhaDoTempo")!;
    const { url, init } = pedidoDe(op, { tipo: "RESUMO_AGENTE", texto: "a".repeat(70 * 1024) });
    expect((await fetch(url, init)).status).toBe(413);
  });
});
