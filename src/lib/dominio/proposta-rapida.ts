/**
 * Proposta rápida (decisões 228+): regras puras do nome do projeto e do que falta no cadastro. Sem banco, sem Next.
 */
import { primeiroNomeParaExibir } from "./nome-cliente";

/** Limite do título do projeto (o mesmo do formulário de projeto). */
export const LIMITE_TITULO_PROJETO = 160;

/**
 * Nome do projeto criado pela proposta rápida: o produto/serviço, se foi informado (o mesmo critério do lead do agente, que usa o
 * produto como título); senão "Orçamento – {primeiro nome}". Nunca passa do limite do campo.
 */
export function tituloDoProjetoRapido(produto: string | null | undefined, nomeDoCliente: string): string {
  const p = (produto ?? "").replace(/\s+/g, " ").trim();
  const titulo = p !== "" ? p : `Orçamento – ${primeiroNomeParaExibir(nomeDoCliente)}`;
  return Array.from(titulo).slice(0, LIMITE_TITULO_PROJETO).join("");
}

/** O que falta no cadastro do CLIENTE para a equipe falar com ele: um telefone (ou WhatsApp). */
export function faltaNoCliente(c: { telefone: string | null; whatsapp: string | null }): string[] {
  const tem = (v: string | null) => (v ?? "").replace(/\D/g, "").length > 0;
  return tem(c.telefone) || tem(c.whatsapp) ? [] : ["telefone"];
}

/**
 * O que falta no cadastro do PROJETO para medir e instalar: a rua e a cidade da obra. CPF e e-mail ficam de fora de propósito
 * (nenhuma etapa do sistema depende deles).
 */
export function faltaNoProjeto(endereco: { logradouro: string | null; cidade: string | null } | null | undefined): string[] {
  const tem = (v: string | null | undefined) => (v ?? "").trim() !== "";
  if (!endereco) return ["endereço da obra"];
  const falta: string[] = [];
  if (!tem(endereco.logradouro)) falta.push("rua da obra");
  if (!tem(endereco.cidade)) falta.push("cidade da obra");
  return falta;
}

/** Projeto que já terminou (concluído, perdido, cancelado): o selo "Cadastro incompleto" não faz sentido nele. */
export function projetoEncerrado(status: string): boolean {
  return status === "CONCLUIDO" || status === "PERDIDO" || status === "CANCELADO";
}

/**
 * Endereço e cidade que a tela envia: se o perfil não grava endereço em cliente já cadastrado, os campos ficam travados na tela e
 * NÃO podem ir (o texto digitado antes de escolher o cliente faria o servidor recusar sem a pessoa conseguir corrigir).
 */
export function camposDeEndereco(bloqueado: boolean, endereco: string, cidade: string): { endereco: string; cidade: string } {
  return bloqueado ? { endereco: "", cidade: "" } : { endereco, cidade };
}

/** "falta telefone", "faltam rua da obra e cidade da obra": texto curto para o selo e para o lembrete. */
export function textoDoQueFalta(itens: string[]): string {
  if (itens.length === 0) return "";
  const lista = itens.length === 1 ? itens[0]! : `${itens.slice(0, -1).join(", ")} e ${itens[itens.length - 1]}`;
  return `${itens.length === 1 ? "falta" : "faltam"} ${lista}`;
}
