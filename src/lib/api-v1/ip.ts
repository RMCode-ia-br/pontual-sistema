/**
 * IP de quem chama, para o limite de falhas de chave e para "último IP" da chave. Só vale o que a plataforma garante:
 * na Vercel, `x-vercel-forwarded-for` e `x-real-ip` são escritos por ela e o cliente não os controla. Fora dela (desenvolvimento,
 * outro proxy) cai no primeiro item de `x-forwarded-for`, que o cliente pode forjar: por isso o IP NUNCA decide o acesso de uma
 * chave válida (só limita tentativas com chave inválida). Sem nenhum cabeçalho: `null` (nada é contado em um balde comum).
 */
export function ipDaRequisicao(cabecalhos: { get(nome: string): string | null }): string | null {
  const primeiro = (valor: string | null) => valor?.split(",")[0]?.trim() || null;
  const ip = primeiro(cabecalhos.get("x-vercel-forwarded-for")) ?? primeiro(cabecalhos.get("x-real-ip")) ?? primeiro(cabecalhos.get("x-forwarded-for"));
  return ip ? ip.slice(0, 64) : null;
}
