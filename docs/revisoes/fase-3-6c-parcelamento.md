# Fase 3.6c — Parcelamento em quadro único "À prazo", parcela digitada e estética do pagamento

Relatório em construção (um bloco por vez). Plano aprovado em 07/12/2026; sem migração (cada linha do "À prazo" é uma `AlternativaPagamento` em total digitado).

## Bloco 1 — regra pura (commit `29e92e2`)
`src/lib/dominio/alternativas-pagamento.ts`: `totalDoParcelamento` (parcelas × valor, 1 a 12, zero e negativo recusados, limite do sistema), `nomeDoParcelamento` ("Cartão 3x", estável: mesmo número de parcelas, mesmo nome), `vezesDoParcelamento` / `ehParcelamentoDigitado` (reconhece a linha só pelos dados), `converterParaParcelamento` (rascunho antigo). Snapshot ganhou campos OPCIONAIS `parcelamento` e `parcelaCentavos`; snapshot antigo e proposta sem formas extras ficam idênticos. Com nota fiscal a regra da nota não mudou: a parcela digitada é ANTES da nota e a última pode ficar com centavo.

## Bloco 2 — editor "À prazo"
- `src/modules/propostas/parcelamento-editor.ts` (puro): `separarFormas` (converte rascunho antigo ao abrir), `entradaDeParcelamento`, `problemaDoParcelamento`, `alternativasParaSalvar`, `proximoVezesLivre` (sugere 3, 6, 10 e depois os livres), limite de 5 formas contando cada linha.
- `components/quadro-a-prazo.tsx`: linhas com parcelas (01x a 12x) e valor da parcela por opção de produto, total sempre visível, validações em português simples, adicionar, duplicar e remover; ordem crescente automática.
- Conversão de rascunho: só converte forma de uma parcela de 100% no cartão, COM a marca de repasse ligada (ligar a marca à força mudaria a margem), cuja base de TODAS as opções divide certo pelo número de parcelas. O que não converte fica em "Outras formas" com aviso. Linha já salva no formato novo (nome gerado) não gera aviso de conversão. Nada é gravado até salvar.
- Verificado por capturas (desktop e 390 px, claro e escuro; aprovadas pelo Régis). Defeito achado e corrigido nas capturas: no celular o campo de valor ficava espremido.
- Testes: `tests/unit/parcelamento-editor.test.ts` (inclui a leitura pelo schema e por `lerAlternativas` do servidor).

## Lista para o Bloco 5 (E2E) — ajustes já conhecidos
- **`tests/e2e/formas-pagamento-editor.spec.ts` e `tests/e2e/formas-pagamento-fase.spec.ts` PRECISAM de ajuste:** criam uma forma de cartão em total digitado pelo editor de "Outras formas" ("Forma 2: nome" = "10x no cartão", "Total desta forma" = 14.080,00). Ao recarregar a proposta, essa forma agora é convertida para o quadro "À prazo" (nome "Cartão 10x", campo "Valor da parcela"), então os seletores e as expectativas de reabertura deixam de valer. Reescrever para montar o cartão pelo "À prazo" e manter, em "Outras formas", só formas que não convertem (Pix com desconto em %, cronograma 50% + 50%, texto livre). A expectativa "No máximo 5 formas por proposta." continua com o mesmo texto.
- Não foram rodados no Bloco 2 (gastariam números de proposta antes do ajuste do contador, item 4.1 do adendo).
