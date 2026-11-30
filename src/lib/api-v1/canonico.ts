import { createHash } from "node:crypto";

/**
 * JSON canônico: chaves de objeto em ordem alfabética, sem espaços. Dois corpos que dizem a mesma coisa (mesmos campos e
 * valores, em qualquer ordem) geram o mesmo texto. `undefined` some, como no JSON.
 */
export function jsonCanonico(valor: unknown): string {
  if (valor === null || typeof valor !== "object") return JSON.stringify(valor) ?? "null";
  if (Array.isArray(valor)) return `[${valor.map((v) => (v === undefined ? "null" : jsonCanonico(v))).join(",")}]`;
  const objeto = valor as Record<string, unknown>;
  const chaves = Object.keys(objeto)
    .filter((k) => objeto[k] !== undefined)
    .sort();
  return `{${chaves.map((k) => `${JSON.stringify(k)}:${jsonCanonico(objeto[k])}`).join(",")}}`;
}

/** SHA-256 (hex) do JSON canônico: o "resumo do corpo" da idempotência. */
export function resumoDoCorpo(valor: unknown): string {
  return createHash("sha256").update(jsonCanonico(valor), "utf8").digest("hex");
}
