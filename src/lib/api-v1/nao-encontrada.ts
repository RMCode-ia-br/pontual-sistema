import { randomUUID } from "node:crypto";

import { NextResponse } from "next/server";

import { ErroApi, corpoDeErro } from "./erros";

/**
 * Resposta para rota ou método que não existe em `/api/v1`: o mesmo formato de erro do contrato (`{codigo, mensagem,
 * requisicaoId}`), em vez do 404/405 em HTML do Next. Não exige chave e não revela nada do sistema (a resposta é a mesma
 * para qualquer caminho). Usada pelo catch-all `[...resto]` e pelos métodos não implementados de cada rota.
 */
export function naoEncontrada(): Response {
  const requisicaoId = randomUUID();
  const erro = new ErroApi("NAO_ENCONTRADO", "Operação inexistente nesta API.");
  console.log(JSON.stringify({ evento: "api.v1", requisicaoId, operacao: null, status: erro.status, codigo: erro.codigo, chave: null }));
  return NextResponse.json(corpoDeErro(erro, requisicaoId), { status: erro.status, headers: { "X-Request-Id": requisicaoId, "Cache-Control": "no-store" } });
}
