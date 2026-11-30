/**
 * Varredura de dado mínimo da API do agente: nenhuma resposta traz valor, custo, documento nem endereço de cliente.
 * Devolve a lista de achados (vazia = limpa). Usada pelos testes de integração de cada operação.
 */

/** Nomes de campo que nunca podem aparecer numa resposta da API do agente. */
const CAMPO_PROIBIDO = /valor|preco|preço|custo|margem|centavos|total|cpf|cnpj|documento|endereco|endereço|logradouro|cep|bairro|e-?mail|senha|hash|token/i;
const CPF_OU_CNPJ_FORMATADO = /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b|\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;
/** Valor em dinheiro escrito em texto ("R$ 12.000", "1.234,56 reais"). */
const DINHEIRO = /R\$\s*\d|\b\d{1,3}(?:\.\d{3})*,\d{2}\b|\d\s*reais\b/i;

export function achadosDeDadoSensivel(corpo: unknown, trilha = "$"): string[] {
  if (corpo === null || corpo === undefined) return [];
  if (typeof corpo === "string") {
    return [
      ...(CPF_OU_CNPJ_FORMATADO.test(corpo) ? [`${trilha}: texto com cara de CPF/CNPJ`] : []),
      ...(EMAIL.test(corpo) ? [`${trilha}: texto com cara de e-mail`] : []),
      ...(DINHEIRO.test(corpo) ? [`${trilha}: texto com valor em dinheiro`] : []),
    ];
  }
  if (Array.isArray(corpo)) return corpo.flatMap((v, i) => achadosDeDadoSensivel(v, `${trilha}[${i}]`));
  if (typeof corpo === "object") {
    return Object.entries(corpo).flatMap(([k, v]) => [...(CAMPO_PROIBIDO.test(k) ? [`${trilha}.${k}: campo proibido`] : []), ...achadosDeDadoSensivel(v, `${trilha}.${k}`)]);
  }
  return [];
}
