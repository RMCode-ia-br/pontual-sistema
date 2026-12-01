/**
 * Registro da causa quando a imagem do desenho não carrega ao gerar o PDF (pendência (a) da rodada de 30/11/2026).
 * Antes, todo erro virava o mesmo 503 sem dizer por quê. Agora cada falha deixa UMA linha de log com o MOTIVO, o TIPO do erro
 * e o status HTTP (quando há). Nunca entram na linha: URL assinada, caminho do arquivo, hash, nome ou dado do cliente.
 */
export type MotivoDaFalhaDoDesenho =
  | "url_assinada" // não foi possível gerar os links de download no Storage
  | "arquivo_sumiu" // o Storage não devolveu link para o arquivo
  | "http" // o Storage respondeu com status de erro
  | "timeout" // a espera máxima da imagem acabou
  | "rede" // falha de rede ou de leitura do corpo
  | "formato" // o arquivo baixado não é PNG nem JPG
  | "sha"; // o arquivo baixado não é o que o snapshot congelou

export type FalhaDoDesenho = { motivo: MotivoDaFalhaDoDesenho; tipo?: string; status?: number; numeroDoItem?: number; tentativa?: number };

/** Só o NOME da classe do erro: a mensagem pode carregar a URL assinada. */
export function tipoDoErro(erro: unknown): string {
  if (erro instanceof Error || (typeof erro === "object" && erro !== null && "name" in erro)) return String((erro as { name: unknown }).name).slice(0, 60);
  return typeof erro;
}

/** `fetch` com `AbortSignal.timeout` lança `TimeoutError`; qualquer outra falha de transporte é "rede". */
export function motivoDaFalhaDeTransporte(erro: unknown): "timeout" | "rede" {
  const nome = tipoDoErro(erro);
  return nome === "TimeoutError" || nome === "AbortError" ? "timeout" : "rede";
}

export function linhaDeLogDaFalha(f: FalhaDoDesenho): Record<string, unknown> {
  return {
    evento: "pdf.desenho_indisponivel",
    motivo: f.motivo,
    ...(f.tipo ? { tipo: f.tipo } : {}),
    ...(f.status !== undefined ? { status: f.status } : {}),
    ...(f.numeroDoItem !== undefined ? { item: f.numeroDoItem } : {}),
    ...(f.tentativa !== undefined ? { tentativa: f.tentativa } : {}),
  };
}

export function registrarFalhaDoDesenho(f: FalhaDoDesenho): void {
  console.error(JSON.stringify(linhaDeLogDaFalha(f)));
}
