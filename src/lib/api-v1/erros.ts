/**
 * Erros da API v1. O corpo de erro é sempre `{ codigo, mensagem, requisicaoId }`. O agente repete em 429 e 5xx e trata os
 * demais como definitivos. A mensagem nunca repete dado do cliente (telefone, nome, texto): só diz o que há de errado.
 */
export const CODIGOS_DE_ERRO = {
  CORPO_INVALIDO: 400,
  CHAVE_IDEMPOTENCIA_INVALIDA: 400,
  NAO_AUTENTICADO: 401,
  SEM_ESCOPO: 403,
  VISITA_DE_OUTRA_ORIGEM: 403,
  REMETENTE_NAO_AUTORIZADO: 403,
  NAO_ENCONTRADO: 404,
  HORARIO_INDISPONIVEL: 409,
  VISITA_ENCERRADA: 409,
  VISITA_NAO_PENDENTE: 409,
  VISITA_JA_ABERTA: 409,
  VISITA_EXPIRADA: 409,
  CORPO_GRANDE: 413,
  DADOS_INVALIDOS: 422,
  CHAVE_IDEMPOTENCIA_REUTILIZADA: 422,
  TELEFONE_INVALIDO: 422,
  DIA_SEM_VISITA: 422,
  TIPO_NAO_ACEITO: 422,
  LIMITE_DE_ANEXOS: 422,
  LIMITE_DE_FOTOS: 422,
  CODIGO_INVALIDO: 422,
  ENVIO_NAO_CONCLUIDO: 422,
  LIMITE_EXCEDIDO: 429,
  ERRO_INTERNO: 500,
  INDISPONIVEL: 503,
} as const;

export type CodigoDeErro = keyof typeof CODIGOS_DE_ERRO;

export class ErroApi extends Error {
  readonly status: number;
  constructor(
    readonly codigo: CodigoDeErro,
    mensagem: string,
    readonly cabecalhos: Record<string, string> = {},
  ) {
    super(mensagem);
    this.name = "ErroApi";
    this.status = CODIGOS_DE_ERRO[codigo];
  }
}

export type CorpoDeErro = { codigo: CodigoDeErro; mensagem: string; requisicaoId: string };

export function corpoDeErro(erro: ErroApi, requisicaoId: string): CorpoDeErro {
  return { codigo: erro.codigo, mensagem: erro.message, requisicaoId };
}

/** Erros que valem uma nova tentativa do agente (429 e 5xx). */
export function ehErroRepetivel(status: number): boolean {
  return status === 429 || status >= 500;
}
