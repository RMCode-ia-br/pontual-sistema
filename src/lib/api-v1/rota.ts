import { randomUUID } from "node:crypto";

import { NextResponse, type NextRequest } from "next/server";
import type { ZodType } from "zod";

import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { atorDeChaveApi, type Ator } from "@/lib/ator";
import { prisma } from "@/lib/db";
import { ehDeadlock } from "@/lib/db/deadlock";

import { autenticarChave, registrarUso, type ChaveAutenticada } from "./autenticacao";
import { resumoDoCorpo } from "./canonico";
import { LIMITE_DO_CORPO_BYTES, lerCorpoJson } from "./corpo";
import { CODIGOS_DE_ERRO, ErroApi, corpoDeErro } from "./erros";
import { escopoAbre, type Operacao } from "./escopos";
import { executarIdempotente, lerChaveDeIdempotencia } from "./idempotencia";
import { ipDaRequisicao } from "./ip";
import { LIMITE_FALHAS_POR_IP, avaliarLimite, contarRequisicao, lerContagem } from "./limite";

type Db = PrismaClient | Prisma.TransactionClient;

export type OpcoesRotaV1<C, Q> = {
  /** `operationId` do openapi.yaml; precisa estar no escopo da chave (`ESCOPOS`). */
  operacao: Operacao;
  /** Escrita idempotente: exige `Idempotency-Key` e roda o manipulador dentro da transação da idempotência. */
  idempotente?: boolean;
  /** Corpo JSON. Use `z.strictObject`: campo desconhecido vira 422. */
  corpo?: ZodType<C>;
  /** Parâmetros da URL (`?a=b`). Use `z.strictObject`. */
  consulta?: ZodType<Q>;
  limiteCorpoBytes?: number;
};

export type ContextoV1<C, Q> = {
  requisicaoId: string;
  /** Quem agiu: a chave de API (nunca um usuário). Passe-o aos serviços e à auditoria. */
  ator: Ator;
  chave: ChaveAutenticada;
  ip: string;
  corpo: C;
  consulta: Q;
  params: Record<string, string>;
  /** Cliente do banco: a transação da idempotência nas escritas, o cliente comum nas leituras. */
  db: Db;
  agora: Date;
};

/**
 * Sucesso do manipulador: 200 ou 201 e um OBJETO JSON. Erro de regra NUNCA é devolvido: lança `ErroApi`, para a transação
 * desfazer o que já escreveu (devolver um status de erro confirmaria a escrita sem guardar a Idempotency-Key).
 */
export type RespostaV1 = { status?: 200 | 201; corpo: Record<string, unknown> };
export type ManipuladorV1<C, Q> = (contexto: ContextoV1<C, Q>) => Promise<RespostaV1>;

type ExtraDaRota = { params?: Promise<Record<string, string>> };

/** Texto de validação SEM repetir o valor recebido: só o caminho do campo e o que está errado. */
function mensagemDeValidacao(erro: { issues: readonly { path: readonly PropertyKey[]; message: string }[] }): string {
  const itens = erro.issues.slice(0, 10).map((i) => `${i.path.map(String).join(".") || "(corpo)"}: ${i.message}`);
  return `Dados inválidos. ${itens.join("; ")}`;
}

/** P2024: fila do pool; P2028: transação interativa estourou o tempo (inclusive esperando o lock da idempotência). */
const CODIGOS_DE_BANCO_FORA_DO_AR = new Set(["P1001", "P1002", "P1008", "P1017", "P2024", "P2028"]);

/**
 * Confere a resposta do manipulador ANTES de a idempotência a guardar. Fora do contrato (status que não é 200/201, ou corpo que não é
 * objeto) é defeito de programação: lança um erro comum, a transação desfaz tudo e o agente recebe 500 (nada fica gravado pela metade).
 * O corpo passa por JSON.stringify/parse: o que se guarda é exatamente o que o agente recebe (Date vira ISO etc.).
 */
export function respostaGuardavel(r: RespostaV1): { status: 200 | 201; corpo: Record<string, unknown> } {
  const status = r.status ?? 200;
  if (status !== 200 && status !== 201) throw new Error("rotaV1: o manipulador só devolve 200 ou 201; erro de regra lança ErroApi");
  if (r.corpo === null || typeof r.corpo !== "object" || Array.isArray(r.corpo)) throw new Error("rotaV1: o corpo da resposta precisa ser um objeto JSON");
  return { status, corpo: JSON.parse(JSON.stringify(r.corpo)) as Record<string, unknown> };
}

export function paraErroApi(erro: unknown): ErroApi {
  if (erro instanceof ErroApi) return erro;
  if (ehDeadlock(erro)) return new ErroApi("INDISPONIVEL", "Sistema ocupado. Tente de novo em instantes.", { "Retry-After": "1" });
  if (erro instanceof Prisma.PrismaClientInitializationError) return new ErroApi("INDISPONIVEL", "Sistema indisponível. Tente de novo em instantes.", { "Retry-After": "5" });
  if (erro instanceof Prisma.PrismaClientKnownRequestError && CODIGOS_DE_BANCO_FORA_DO_AR.has(erro.code)) {
    return new ErroApi("INDISPONIVEL", "Sistema indisponível. Tente de novo em instantes.", { "Retry-After": "5" });
  }
  return new ErroApi("ERRO_INTERNO", "Erro interno. Tente de novo; se persistir, informe o identificador da requisição.");
}

function limiteExcedido(retryAfterSegundos: number): ErroApi {
  return new ErroApi("LIMITE_EXCEDIDO", "Muitas requisições. Aguarde e tente de novo.", { "Retry-After": String(retryAfterSegundos) });
}

/**
 * Embrulho ÚNICO de toda rota de `/api/v1`. Ordem: identificador da requisição → IP que estourou tentativas sem chave →
 * Bearer → escopo → limite por chave → Idempotency-Key → consulta e corpo (tamanho e Zod estrito) → manipulador.
 *
 * Log: só identificador, operação, código, status e prefixo da chave. Telefone, nome e texto do cliente NUNCA vão para o log.
 * A API não aceita sessão: a identidade é a chave, conferida pelo escopo (exceção documentada da 7C, fora de `can()`).
 */
export function rotaV1<C = undefined, Q = undefined>(opcoes: OpcoesRotaV1<C, Q>, manipulador: ManipuladorV1<C, Q>) {
  return async function tratar(requisicao: NextRequest, extra?: ExtraDaRota): Promise<Response> {
    const requisicaoId = randomUUID();
    const agora = new Date();
    let prefixo: string | null = null;

    const responder = (status: number, corpo: unknown, cabecalhos: Record<string, string> = {}, codigo?: string): Response => {
      console.log(JSON.stringify({ evento: "api.v1", requisicaoId, operacao: opcoes.operacao, status, ...(codigo ? { codigo } : {}), chave: prefixo }));
      return NextResponse.json(corpo, { status, headers: { "X-Request-Id": requisicaoId, "Cache-Control": "no-store", ...cabecalhos } });
    };

    try {
      const ipOuNulo = ipDaRequisicao(requisicao.headers);
      const ip = ipOuNulo ?? "desconhecido";

      // A chave é conferida PRIMEIRO: o IP (que fora da Vercel o cliente pode forjar) nunca barra uma chave válida. Só a tentativa
      // com chave inválida conta no IP; passando de 20 por minuto, recebe 429 e deixa de gravar (sem inflar a tabela). Sem IP
      // confiável, nada é contado (não existe balde comum "desconhecido" para um chamador ruim derrubar todo mundo).
      let chave: ChaveAutenticada;
      try {
        chave = await autenticarChave(prisma, requisicao.headers.get("authorization"), agora);
      } catch (erro) {
        if (erro instanceof ErroApi && erro.codigo === "NAO_AUTENTICADO" && ipOuNulo) {
          const alvoIp = `ip:${ipOuNulo}`;
          if ((await lerContagem(prisma, alvoIp, agora)) >= LIMITE_FALHAS_POR_IP) {
            throw limiteExcedido(avaliarLimite(LIMITE_FALHAS_POR_IP + 1, LIMITE_FALHAS_POR_IP, agora).retryAfterSegundos);
          }
          await contarRequisicao(prisma, alvoIp, agora);
        }
        throw erro;
      }
      prefixo = chave.prefixo;

      if (!escopoAbre(chave.escopo, opcoes.operacao)) throw new ErroApi("SEM_ESCOPO", "Esta chave não abre esta operação.");

      const veredito = avaliarLimite(await contarRequisicao(prisma, `chave:${chave.id}`, agora), chave.limitePorMinuto, agora);
      if (!veredito.permitido) throw limiteExcedido(veredito.retryAfterSegundos);
      await registrarUso(prisma, chave.id, ipOuNulo, agora);

      const chaveDeIdempotencia = opcoes.idempotente ? lerChaveDeIdempotencia(requisicao.headers.get("idempotency-key")) : null;

      let consulta = undefined as Q;
      if (opcoes.consulta) {
        const lida = opcoes.consulta.safeParse(Object.fromEntries(requisicao.nextUrl.searchParams));
        if (!lida.success) throw new ErroApi("DADOS_INVALIDOS", mensagemDeValidacao(lida.error));
        consulta = lida.data;
      }

      let corpoBruto: unknown = undefined;
      let corpo = undefined as C;
      if (opcoes.corpo) {
        corpoBruto = await lerCorpoJson(requisicao, opcoes.limiteCorpoBytes ?? LIMITE_DO_CORPO_BYTES);
        const lido = opcoes.corpo.safeParse(corpoBruto);
        if (!lido.success) throw new ErroApi("DADOS_INVALIDOS", mensagemDeValidacao(lido.error));
        corpo = lido.data;
      }

      const params = (await extra?.params) ?? {};
      const montar = (db: Db): ContextoV1<C, Q> => ({ requisicaoId, ator: atorDeChaveApi(chave), chave, ip, corpo, consulta, params, db, agora });

      if (chaveDeIdempotencia) {
        const feito = await executarIdempotente({
          prisma,
          chaveApiId: chave.id,
          operacao: opcoes.operacao,
          chave: chaveDeIdempotencia,
          resumo: resumoDoCorpo({ params, corpo: corpoBruto, consulta: Object.fromEntries(requisicao.nextUrl.searchParams) }),
          agora,
          executar: async (tx) => respostaGuardavel(await manipulador(montar(tx))),
        });
        return responder(feito.status, feito.corpo, feito.repetida ? { "Idempotent-Replayed": "true" } : {});
      }

      const r = respostaGuardavel(await manipulador(montar(prisma)));
      return responder(r.status, r.corpo);
    } catch (erro) {
      const apiErro = paraErroApi(erro);
      // Erro inesperado: só o TIPO vai para o log (nunca mensagem nem stack, que podem trazer dado do cliente).
      if (apiErro.codigo === "ERRO_INTERNO") {
        console.error(JSON.stringify({ evento: "api.v1.erro", requisicaoId, operacao: opcoes.operacao, tipo: erro instanceof Error ? erro.name : "Erro" }));
      }
      return responder(apiErro.status, corpoDeErro(apiErro, requisicaoId), apiErro.cabecalhos, apiErro.codigo);
    }
  };
}

/** Códigos HTTP que a API v1 pode devolver (para a tabela de erros do contrato e os testes). */
export const STATUS_DE_ERRO_DA_API = [...new Set(Object.values(CODIGOS_DE_ERRO))].sort((a, b) => a - b);
