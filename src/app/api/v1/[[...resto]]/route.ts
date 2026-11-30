import { naoEncontrada } from "@/lib/api-v1/nao-encontrada";

export const dynamic = "force-dynamic";

/** Qualquer caminho de `/api/v1` que não existe: erro no formato do contrato (404 `NAO_ENCONTRADO`), sem chave e sem dado. */
export const GET = naoEncontrada;
export const POST = naoEncontrada;
export const PUT = naoEncontrada;
export const PATCH = naoEncontrada;
export const DELETE = naoEncontrada;
