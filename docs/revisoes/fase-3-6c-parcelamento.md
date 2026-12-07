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

## Bloco 3 — snapshot, PDF e comparação
- **PDF** (`pdf/proposta-pdf.tsx`, `texto-proposta.ts`): quadro único "À PRAZO" (uma linha por parcelamento, total do próprio parcelamento logo abaixo, sem total único); total no pé dos demais quadros; bordas 1,5 pt cinza (`COR_PDF.quadro`); títulos sublinhados; "• DADOS PARA PAGAMENTOS:"; linha de cartão "03x de R$ … – CARTÃO DE CRÉDITO" (`textoDoCartao`, com "(última R$ …)" quando há centavo). Com nota fiscal a linha mostra o que o cliente paga por parcela (já com a nota) e o total.
- **Prazo congelado:** `ConteudoProposta.prazo.titulo?` (`TITULO_PRAZO_NOVO` gravado por `construirConteudo`; PDF lê `prazo.titulo ?? TITULO_PRAZO_ANTIGO`). Texto de ajuda do editor: "a partir da confirmação do pedido".
- **Comparação de revisões:** parcela alterada, novo parcelamento e parcelamento removido (`ciclo-proposta.ts` + página de comparar), 4 testes.
- **Golden (diferença exata, aprovada):** os 4 antigos mudam em UMA linha cada ("• DADOS PARA PAGAMENTOS:"); dois novos (`a-vista-a-prazo-marcelo`, `prazo-texto-novo`). Casos 1260 e 1261: "VALOR TOTAL R$ 16.200,00" → "Total R$ 16.200,00" (idem 16.650,00 e 17.350,00; 1261: 10.620,00, 10.890,00 e 11.350,00) e "03X R$ 5.400,00 CARTÃO" → "03x de R$ 5.400,00 – CARTÃO DE CRÉDITO" (idem 06x e 10x); mais um teste do mesmo caso com snapshot antigo.
- **Imagens** (9 variantes, aprovadas pelo Régis): uma e duas páginas, com e sem formas extras, duas opções, nome digitado, prazo novo e antigo, À PRAZO com nota e centavo na última, snapshot antigo reemitido.
- **Defeito achado:** o sufixo "(com nota fiscal)" em negrito perdia o "c" na extração de texto (mesma causa dos dados bancários); nos quadros novos ele sai em peso normal.
- **Instabilidade conhecida:** rodar o Vitest pelo Bash falha com "Cannot read properties of undefined (reading 'config')": só pelo PowerShell.
- **Teste desatualizado corrigido:** `pdf-desenho-imagem` (20 itens com imagem e 5 formas) procurava o "VALOR TOTAL" nas 3 linhas seguintes ao nome da forma; com o total no pé do quadro passou a olhar as 14 seguintes e confere também o quadro À PRAZO (mesma intenção: quadro nunca partido entre páginas).
- **Pendente (Bloco 4):** teste de integração do `prazo.titulo` no envio.
