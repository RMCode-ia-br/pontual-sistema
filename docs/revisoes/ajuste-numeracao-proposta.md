# Ajuste: numeração de propostas, "próximo número livre" (07/12/2026, decisão 222)

## O que mudou
- `primeiroNumeroLivre(candidato, usados)` (função pura, `src/lib/dominio/numeracao-proposta.ts`): avança o candidato enquanto ocupado; passou de `NUMERO_MAXIMO` lança "A numeração de propostas chegou ao limite.".
- `reservarNumeroDeProposta` (`src/modules/propostas/servico.ts`): em vez de `max(numeroSequencial) + 1`, faz UMA consulta dos sequenciais usados a partir do candidato (todas as propostas, inclusive excluídas e todas as revisões; com reinício por ano, só o ano atual) e usa o primeiro livre. Contador gravado = usado + 1. `FOR UPDATE`, mesma transação e limite mantidos.
- Texto de ajuda do campo em Configurações acrescido de: "Se esse número já foi usado por uma proposta, o sistema usa o próximo livre.". Sem campo novo, migração, schema, seed ou PDF.

## Testes
- Unitário: tabela de `primeiroNumeroLivre` (livre, ocupado, faixa consecutiva, abaixo dos ocupados, lista vazia, desordenada/repetida, limite livre e ocupado, reinício por ano ligado e desligado). Suíte unitária inteira: 2.445 verdes; typecheck verde.
- Integração (`propostas-numeracao-livre.test.ts`, novo): contador abaixo dos emitidos devolve o número livre pedido; contador em número ocupado pula para o livre (ambos em transação desfeita); 6 reservas simultâneas gravadas, a partir do contador real, sem repetir nem pegar emitido; `afterAll` restaura exatamente o contador lido. Teste A3 de `propostas-ciclo` ajustado à regra nova. Integração da área (`propostas`, `propostas-ciclo`, novo): 47 verdes.
- Lint: os arquivos alterados passam; o `npm run lint` geral acusa 25 erros em `.scratch-pdf/` (pasta ignorada pelo git, anterior a este ajuste).

## Diff
```diff
diff --git a/src/lib/dominio/numeracao-proposta.ts b/src/lib/dominio/numeracao-proposta.ts
index 8e66c0f..81a0061 100644
--- a/src/lib/dominio/numeracao-proposta.ts
+++ b/src/lib/dominio/numeracao-proposta.ts
@@ -19,6 +19,18 @@ export function formatarRevisao(revisao: number): string {
   return revisao > 0 ? `Rev. ${revisao}` : "";
 }
 
+/**
+ * Primeiro sequencial livre a partir do candidato. `usados` pode vir fora de ordem e repetido (revisões do mesmo
+ * número). O banco só exige unicidade de (numero, revisao): um número menor que os emitidos, mas livre, é seguro.
+ */
+export function primeiroNumeroLivre(candidato: number, usados: readonly number[]): number {
+  const ocupados = new Set(usados);
+  let n = candidato;
+  while (ocupados.has(n)) n += 1;
+  if (n > NUMERO_MAXIMO) throw new Error("A numeração de propostas chegou ao limite.");
+  return n;
+}
+
 /**
  * Decide o número a usar e o próximo contador. Com reinício por ano, a primeira proposta de um ano novo volta a 1
  * (e nunca reinicia sem a opção ligada). `anoDoContador` é o ano em que o contador foi usado pela última vez.
diff --git a/src/modules/propostas/servico.ts b/src/modules/propostas/servico.ts
index c88d3f4..f8432e3 100644
--- a/src/modules/propostas/servico.ts
+++ b/src/modules/propostas/servico.ts
@@ -3,7 +3,7 @@ import "server-only";
 import type { Prisma } from "@/generated/prisma/client";
 import { ErroNegocio } from "@/lib/acoes";
 import { custoDaComposicao, escolherLinhaDaTabela, type LinhaTabelaPreco } from "@/lib/dominio/composicao";
-import { proximoNumero, formatarNumeroProposta } from "@/lib/dominio/numeracao-proposta";
+import { proximoNumero, primeiroNumeroLivre, formatarNumeroProposta } from "@/lib/dominio/numeracao-proposta";
 import {
   MAXIMO_CENTAVOS,
   precoPorCobranca,
@@ -29,16 +29,14 @@ export async function reservarNumeroDeProposta(tx: Db, agora: Date = new Date())
   if (linhas.length === 0) throw new ErroNegocio("As configurações da empresa não foram encontradas. Rode o seed.");
   const ano = anoEmSaoPaulo(agora);
   let { sequencial, novoProximo } = proximoNumero({ proximo: linhas[0].proximo, anoDoContador: linhas[0].ano, anoAtual: ano, reiniciaPorAno: linhas[0].reinicia });
-  // Proteção: o contador (editável em Configurações) nunca pode voltar para um número que já foi emitido (inclusive
-  // de proposta excluída: a unicidade do banco vale para elas também). Com reinício por ano, só conta o ano.
-  const emitido = linhas[0].reinicia
-    ? await tx.$queryRaw<{ maior: number | null }[]>`SELECT max("numeroSequencial") AS maior FROM "Proposta" WHERE "ano" = ${ano}`
-    : await tx.$queryRaw<{ maior: number | null }[]>`SELECT max("numeroSequencial") AS maior FROM "Proposta"`;
-  const maior = emitido[0]?.maior ?? 0;
-  if (maior >= sequencial) {
-    sequencial = maior + 1;
-    novoProximo = sequencial + 1;
-  }
+  // Proteção (decisão 222): o contador (editável em Configurações) pode voltar, mas nunca para um número já emitido
+  // (inclusive de proposta excluída e de qualquer revisão: a unicidade do banco vale para elas também). Usa o primeiro
+  // número livre a partir do contador. Com reinício por ano, só conta o ano.
+  const usados = linhas[0].reinicia
+    ? await tx.$queryRaw<{ n: number }[]>`SELECT DISTINCT "numeroSequencial" AS n FROM "Proposta" WHERE "numeroSequencial" >= ${sequencial} AND "ano" = ${ano} ORDER BY 1`
+    : await tx.$queryRaw<{ n: number }[]>`SELECT DISTINCT "numeroSequencial" AS n FROM "Proposta" WHERE "numeroSequencial" >= ${sequencial} ORDER BY 1`;
+  sequencial = primeiroNumeroLivre(sequencial, usados.map((u) => u.n));
+  novoProximo = sequencial + 1;
   await tx.$executeRaw`UPDATE "ConfiguracaoEmpresa" SET "proximoNumeroProposta" = ${novoProximo}, "anoNumeracaoProposta" = ${ano} WHERE "id" = 'singleton'`;
   return { numero: formatarNumeroProposta(sequencial, ano), sequencial, ano };
 }
```

## Não provado
- E2E e suíte completa não foram rodados (fora do escopo). A limpeza do E2E (`tests/e2e/banco.ts`) só devolve o contador quando ele está acima do maior emitido: com o contador na casa dos 1.200, cada rodada de E2E consome números reais da sequência do Marcelo. Pendência em `docs/PENDENCIAS.md`, com prazo "antes de qualquer E2E, inclusive a suíte da 3.6c".
- Verificar (CI) e Vercel não conferidos por esta sessão (sem `gh` nem CLI da Vercel): ficam com o Régis.
- Tela: o texto de ajuda não foi visto no navegador.
