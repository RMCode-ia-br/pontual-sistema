/**
 * Quem pode confirmar ou recusar uma visita pelo WhatsApp (Fase 8-A4, decisão 208). Função pura.
 *
 * O remetente tem de ser o celular de um dos responsáveis configurados para os pedidos do agente (o do Marcelo, que é DIFERENTE do
 * número do WhatsApp da Pontual/agente). O número do próprio agente ou da empresa e qualquer outro número são RECUSADOS, mesmo que
 * alguém tenha digitado o número da empresa como telefone de um responsável. Os números são comparados normalizados (só dígitos,
 * com 55; celular com e sem o 9).
 */
import { telefoneBrasileiroParaAgente } from "./telefone-agente";

export type ResponsavelComTelefone = { id: string; telefone: string | null };

/** O id do responsável dono do telefone, ou null se o remetente não for autorizado. */
export function responsavelDoRemetente(remetente: string, responsaveis: readonly ResponsavelComTelefone[], numerosDaEmpresa: readonly (string | null | undefined)[]): string | null {
  const quem = telefoneBrasileiroParaAgente(remetente);
  if (!quem) return null;
  const daEmpresa = numerosDaEmpresa.flatMap((t) => (t ? (telefoneBrasileiroParaAgente(t)?.variantes ?? []) : []));
  if (quem.variantes.some((v) => daEmpresa.includes(v))) return null;
  const dono = responsaveis.find((r) => {
    const t = r.telefone ? telefoneBrasileiroParaAgente(r.telefone) : null;
    return !!t && t.variantes.some((v) => quem.variantes.includes(v));
  });
  return dono?.id ?? null;
}
