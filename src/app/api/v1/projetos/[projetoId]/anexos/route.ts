import { naoEncontrada } from "@/lib/api-v1/nao-encontrada";
import { rotaV1 } from "@/lib/api-v1/rota";
import { confirmacaoAnexoSchema } from "@/modules/agente/schemas";
import { confirmarEnvio } from "@/modules/agente/servico-anexos";

export const dynamic = "force-dynamic";
// A confirmação baixa, processa (sharp) e regrava a foto: dá folga à função em vez de depender do limite padrão da Vercel.
export const maxDuration = 60;

/**
 * `anexarArquivo`, passo 2: confirma o arquivo que o agente subiu ao Storage e o anexa ao projeto. Confere o tamanho e o TIPO REAL pela
 * assinatura dos bytes (JPEG, PNG, WEBP, PDF e DWG; HEIC e o resto são recusados). Foto é reduzida e regravada sem metadados.
 */
export const POST = rotaV1({ operacao: "anexarArquivo", idempotente: true, corpo: confirmacaoAnexoSchema }, async ({ db, ator, corpo, params, ip, agora }) => ({
  corpo: await confirmarEnvio(db as Parameters<typeof confirmarEnvio>[0], ator, params.projetoId!, corpo.envioId, { ip, agora }),
}));

export const GET = naoEncontrada;
export const PUT = naoEncontrada;
export const PATCH = naoEncontrada;
export const DELETE = naoEncontrada;
