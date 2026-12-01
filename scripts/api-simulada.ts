/**
 * Servidor SIMULADO da API v1 (Fase 8-A1). Serve os exemplos de `docs/api/openapi.yaml` para o agente rodar o teste de
 * integração dele SEM tocar em banco algum e sem depender do Pontual no ar.
 *
 *   npm run api:simulada            (porta 4010; PORTA_SIMULADA muda)
 *
 * Base: http://localhost:4010/api/v1   Chave de teste: CHAVE_DE_TESTE (abaixo, também no YAML).
 * Comporta-se como a API real nas regras gerais: Bearer, corpo estrito (Ajv contra os schemas do YAML), Idempotency-Key
 * obrigatória nas escritas (repetição devolve a mesma resposta; corpo diferente = 422), limite de 64 KB e erro no formato
 * {codigo, mensagem, requisicaoId}. `X-Simular-Erro: <status>` força o erro correspondente (400, 401, 403, 404, 409, 413,
 * 422, 429, 500, 503). O envio de anexo em dois passos aponta a URL de envio para o próprio simulador (PUT /storage/<id>).
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import Ajv, { type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";
import { parse } from "yaml";

import { resumoDoCorpo } from "../src/lib/api-v1/canonico";
import { criarVisitasSimuladas, type SaidaVisita } from "./api-simulada-visitas";

export const CHAVE_DE_TESTE = `pnt_simtest2_${"S".repeat(43)}`;
export const PREFIXO_DA_API = "/api/v1";
const LIMITE_DO_CORPO = 64 * 1024;
const ERROS_FORCAVEIS = [400, 401, 403, 404, 409, 413, 422, 429, 500, 503];

type Doc = {
  paths: Record<string, Record<string, Operacao>>;
  components: { responses: Record<string, { content: { "application/json": { example: unknown } } }> };
};
type Parametro = { name: string; in: string; required?: boolean; schema?: unknown; $ref?: string };
type Operacao = {
  operationId: string;
  parameters?: Parametro[];
  requestBody?: { content: { "application/json": { schema: unknown } } };
  responses: Record<string, { content?: { "application/json": { examples?: Record<string, { value: unknown }>; example?: unknown } } }>;
};

export function lerContrato(caminho = resolve(process.cwd(), "docs/api/openapi.yaml")): Doc {
  return parse(readFileSync(caminho, "utf8")) as Doc;
}

type Rota = { metodo: string; regex: RegExp; nomes: string[]; operacao: Operacao; escrita: boolean; validarCorpo?: ValidateFunction };

export function criarSimulador(doc: Doc = lerContrato()): Server {
  const ajv = new Ajv({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema(doc, "openapi");

  const rotas: Rota[] = [];
  for (const [caminho, metodos] of Object.entries(doc.paths)) {
    const nomes: string[] = [];
    const regex = new RegExp(`^${caminho.replace(/\{([^}]+)\}/g, (_t, n: string) => (nomes.push(n), "([^/]+)"))}$`);
    for (const [metodo, operacao] of Object.entries(metodos)) {
      const esquema = operacao.requestBody?.content["application/json"].schema as { $ref?: string } | undefined;
      rotas.push({
        metodo: metodo.toUpperCase(),
        regex,
        nomes,
        operacao,
        escrita: ["POST", "PATCH"].includes(metodo.toUpperCase()),
        validarCorpo: esquema?.$ref ? ajv.getSchema(`openapi${esquema.$ref}`) : undefined,
      });
    }
  }

  const guardadas = new Map<string, { resumo: string; status: number; corpo: unknown }>();
  const envios = new Map<string, { enviado: boolean }>();
  const visitas = criarVisitasSimuladas();
  const responderVisita = (res: ServerResponse, saida: SaidaVisita, requisicaoId: string) =>
    "erro" in saida
      ? responder(res, saida.erro.status, { codigo: saida.erro.codigo, mensagem: saida.erro.mensagem, requisicaoId }, requisicaoId)
      : responder(res, 200, saida.ok, requisicaoId);

  function exemplo200(op: Operacao): unknown {
    const conteudo = op.responses["200"]?.content?.["application/json"];
    const primeiro = conteudo?.examples ? Object.values(conteudo.examples)[0]?.value : conteudo?.example;
    return structuredClone(primeiro ?? {});
  }

  function erro(status: number, requisicaoId: string): { status: number; corpo: unknown } {
    const exemploDoContrato = doc.components.responses[`Erro${status}`]?.content["application/json"].example as Record<string, unknown> | undefined;
    return { status, corpo: { ...(exemploDoContrato ?? { codigo: "ERRO_INTERNO", mensagem: "Erro simulado." }), requisicaoId } };
  }

  async function lerCorpo(req: IncomingMessage, limite: number): Promise<Buffer | "grande"> {
    const partes: Buffer[] = [];
    let total = 0;
    for await (const parte of req) {
      total += (parte as Buffer).length;
      if (total > limite) return "grande";
      partes.push(parte as Buffer);
    }
    return Buffer.concat(partes);
  }

  function responder(res: ServerResponse, status: number, corpo: unknown, requisicaoId: string, extras: Record<string, string> = {}) {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-request-id": requisicaoId, ...extras });
    res.end(JSON.stringify(corpo));
  }

  return createServer(async (req, res) => {
    const requisicaoId = randomUUID();
    const url = new URL(req.url ?? "/", "http://localhost");
    const metodo = req.method ?? "GET";

    // Destino do PUT do passo 2 do anexo (simula o Storage).
    const storage = /^\/storage\/([^/]+)$/.exec(url.pathname);
    if (storage && metodo === "PUT") {
      const envio = envios.get(storage[1]!);
      if (!envio) return responder(res, 404, { erro: "envio desconhecido" }, requisicaoId);
      const corpo = await lerCorpo(req, 11 * 1024 * 1024);
      if (corpo === "grande") return responder(res, 413, { erro: "arquivo grande" }, requisicaoId);
      envio.enviado = true;
      return responder(res, 200, { ok: true }, requisicaoId);
    }

    // Rotas SÓ do simulador (não existem na API real): forçam a expiração e a confirmação pela tela do Pontual.
    const forcar = /^\/simulador\/visitas\/([^/]+)\/(expirar|confirmar-pela-tela)$/.exec(url.pathname);
    if (forcar && metodo === "POST") {
      if (req.headers.authorization !== `Bearer ${CHAVE_DE_TESTE}`) return responder(res, 401, erro(401, requisicaoId).corpo, requisicaoId);
      const id = decodeURIComponent(forcar[1]!);
      return responderVisita(res, forcar[2] === "expirar" ? visitas.expirar(id) : visitas.confirmarPelaTela(id), requisicaoId);
    }

    if (!url.pathname.startsWith(PREFIXO_DA_API)) {
      return responder(res, 404, erro(404, requisicaoId).corpo, requisicaoId);
    }
    const caminho = url.pathname.slice(PREFIXO_DA_API.length);
    let achada: { rota: Rota; params: Record<string, string> } | null = null;
    for (const rota of rotas) {
      const m = rota.regex.exec(caminho);
      if (m && rota.metodo === metodo) {
        achada = { rota, params: Object.fromEntries(rota.nomes.map((n, i) => [n, decodeURIComponent(m[i + 1]!)])) };
        break;
      }
    }
    if (!achada) {
      const e = erro(404, requisicaoId);
      return responder(res, e.status, e.corpo, requisicaoId);
    }
    const { rota, params } = achada;

    const forcado = Number(req.headers["x-simular-erro"]);
    if (ERROS_FORCAVEIS.includes(forcado)) {
      const e = erro(forcado, requisicaoId);
      return responder(res, e.status, e.corpo, requisicaoId, forcado === 429 || forcado === 503 ? { "retry-after": "5" } : {});
    }

    if (req.headers.authorization !== `Bearer ${CHAVE_DE_TESTE}`) {
      const e = erro(401, requisicaoId);
      return responder(res, e.status, e.corpo, requisicaoId);
    }

    // Consulta: obrigatórios presentes e nenhum parâmetro desconhecido.
    if (!rota.escrita) {
      const declarados = (rota.operacao.parameters ?? []).filter((p) => p.in === "query");
      const faltando = declarados.filter((p) => p.required && !url.searchParams.has(p.name)).map((p) => p.name);
      const sobrando = [...url.searchParams.keys()].filter((k) => !declarados.some((p) => p.name === k));
      if (faltando.length > 0 || sobrando.length > 0) {
        return responder(res, 422, { codigo: "DADOS_INVALIDOS", mensagem: `Dados inválidos. ${[...faltando.map((n) => `${n}: obrigatório`), ...sobrando.map((n) => `${n}: parâmetro desconhecido`)].join("; ")}`, requisicaoId }, requisicaoId);
      }
      if (rota.operacao.operationId === "consultarDisponibilidade") return responderVisita(res, visitas.disponibilidade(url.searchParams), requisicaoId);
      if (rota.operacao.operationId === "listarVisitas") return responderVisita(res, visitas.listar(url.searchParams), requisicaoId);
      return responder(res, 200, exemplo200(rota.operacao), requisicaoId);
    }

    const chaveIdem = req.headers["idempotency-key"];
    if (typeof chaveIdem !== "string" || !/^[\x21-\x7E]{8,128}$/.test(chaveIdem)) {
      const e = erro(400, requisicaoId);
      return responder(res, e.status, e.corpo, requisicaoId);
    }
    const bruto = await lerCorpo(req, LIMITE_DO_CORPO);
    if (bruto === "grande") {
      const e = erro(413, requisicaoId);
      return responder(res, e.status, e.corpo, requisicaoId);
    }
    let corpo: unknown;
    try {
      corpo = JSON.parse(bruto.toString("utf8"));
    } catch {
      return responder(res, 400, { codigo: "CORPO_INVALIDO", mensagem: "O corpo não é um JSON válido em UTF-8.", requisicaoId }, requisicaoId);
    }
    if (rota.validarCorpo && !rota.validarCorpo(corpo)) {
      const itens = (rota.validarCorpo.errors ?? []).slice(0, 10).map((e) => `${e.instancePath.slice(1).replace(/\//g, ".") || "(corpo)"}: ${e.message}`);
      return responder(res, 422, { codigo: "DADOS_INVALIDOS", mensagem: `Dados inválidos. ${itens.join("; ")}`, requisicaoId }, requisicaoId);
    }

    // Mesmo resumo canônico do código real: a ordem dos campos do corpo não muda o resultado.
    const resumo = resumoDoCorpo({ params, corpo, consulta: Object.fromEntries(url.searchParams) });
    const idem = `${rota.operacao.operationId}|${chaveIdem}`;
    const anterior = guardadas.get(idem);
    if (anterior) {
      if (anterior.resumo !== resumo) {
        return responder(res, 422, { codigo: "CHAVE_IDEMPOTENCIA_REUTILIZADA", mensagem: "Esta Idempotency-Key já foi usada com um corpo diferente. Use uma chave nova para um pedido novo.", requisicaoId }, requisicaoId);
      }
      return responder(res, anterior.status, anterior.corpo, requisicaoId, { "idempotent-replayed": "true" });
    }

    let resposta = exemplo200(rota.operacao) as Record<string, unknown>;
    const daVisita = visitas.executar(rota.operacao.operationId, params, corpo as Record<string, unknown>);
    if (daVisita) {
      // Erro de regra não fica guardado (como na API real): a mesma Idempotency-Key pode ser repetida.
      if ("erro" in daVisita) return responderVisita(res, daVisita, requisicaoId);
      resposta = daVisita.ok;
    }
    if (rota.operacao.operationId === "iniciarEnvioAnexo") {
      const envioId = `sim${randomUUID().replace(/-/g, "").slice(0, 21)}`;
      envios.set(envioId, { enviado: false });
      const origem = `http://${req.headers.host ?? "localhost"}`;
      resposta = { ...resposta, envioId, url: `${origem}/storage/${envioId}`, expiraEm: new Date(Date.now() + 15 * 60_000).toISOString() };
    }
    if (rota.operacao.operationId === "anexarArquivo") {
      const envio = envios.get((corpo as { envioId: string }).envioId);
      if (!envio) return responder(res, 404, { codigo: "NAO_ENCONTRADO", mensagem: "Envio não encontrado.", requisicaoId }, requisicaoId);
      if (!envio.enviado) return responder(res, 422, { codigo: "ENVIO_NAO_CONCLUIDO", mensagem: "O arquivo ainda não chegou ao Storage.", requisicaoId }, requisicaoId);
      resposta = { anexoId: `sim${randomUUID().replace(/-/g, "").slice(0, 21)}` };
    }
    guardadas.set(idem, { resumo, status: 200, corpo: resposta });
    return responder(res, 200, resposta, requisicaoId);
  });
}

// Execução direta: `npm run api:simulada`.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const porta = Number(process.env.PORTA_SIMULADA ?? 4010);
  criarSimulador().listen(porta, () => {
    console.log(`API simulada em http://localhost:${porta}${PREFIXO_DA_API} (chave de teste: ${CHAVE_DE_TESTE})`);
  });
}
