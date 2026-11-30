import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import Ajv, { type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";
import { parse } from "yaml";

/**
 * Conferência de contrato: as respostas REAIS (e as do simulador) são validadas contra os schemas de `docs/api/openapi.yaml`.
 * Só para teste. `conferirContrato` devolve a lista de problemas (vazia = a resposta segue o contrato).
 */
export type Contrato = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export type OperacaoDoContrato = { operationId: string; metodo: string; caminho: string; operacao: Contrato };

let cache: { contrato: Contrato; ajv: Ajv } | null = null;

function carregar() {
  if (!cache) {
    const contrato = parse(readFileSync(resolve(process.cwd(), "docs/api/openapi.yaml"), "utf8")) as Contrato;
    const ajv = new Ajv({ strict: false, allErrors: true });
    addFormats(ajv);
    ajv.addSchema(contrato, "openapi");
    cache = { contrato, ajv };
  }
  return cache;
}

export function contrato(): Contrato {
  return carregar().contrato;
}

/** Segue um `$ref: '#/...'` dentro do próprio contrato. */
export function resolverRef<T extends Contrato>(no: T): Contrato {
  const { contrato: doc } = carregar();
  let atual: Contrato = no;
  while (atual && typeof atual.$ref === "string") {
    atual = atual.$ref
      .slice(2)
      .split("/")
      .reduce((acc: Contrato, parte: string) => acc[parte], doc);
  }
  return atual;
}

export function validadorDoSchema(esquema: Contrato): ValidateFunction {
  const { ajv } = carregar();
  if (typeof esquema.$ref === "string") {
    const v = ajv.getSchema(`openapi${esquema.$ref}`);
    if (!v) throw new Error(`schema não encontrado: ${esquema.$ref}`);
    return v;
  }
  return ajv.compile(esquema);
}

export function operacoesDoContrato(): OperacaoDoContrato[] {
  const doc = contrato();
  const lista: OperacaoDoContrato[] = [];
  for (const [caminho, metodos] of Object.entries<Contrato>(doc.paths)) {
    for (const [metodo, operacao] of Object.entries<Contrato>(metodos)) {
      lista.push({ operationId: operacao.operationId, metodo: metodo.toUpperCase(), caminho, operacao });
    }
  }
  return lista;
}

/** Exemplos de uma mídia (`example` ou `examples`). */
export function exemplosDaMidia(midia: Contrato | undefined): { nome: string; valor: unknown }[] {
  if (!midia) return [];
  if (midia.examples) return Object.entries<Contrato>(midia.examples).map(([nome, e]) => ({ nome, valor: e.value }));
  if (midia.example !== undefined) return [{ nome: "example", valor: midia.example }];
  return [];
}

export function conferirContrato(operationId: string, status: number, corpo: unknown): string[] {
  const operacao = operacoesDoContrato().find((o) => o.operationId === operationId);
  if (!operacao) return [`operação desconhecida: ${operationId}`];
  const documentada = operacao.operacao.responses[String(status)] ?? operacao.operacao.responses.default;
  if (!documentada) return [`status ${status} não documentado em ${operationId}`];
  const resposta = resolverRef(documentada);
  const esquema = resposta.content?.["application/json"]?.schema;
  if (!esquema) return [];
  const valida = validadorDoSchema(esquema);
  if (valida(corpo)) return [];
  return (valida.errors ?? []).map((e) => `${operationId} ${status}: ${e.instancePath || "(corpo)"} ${e.message}`);
}
