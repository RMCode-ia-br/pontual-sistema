# Compras de vidro temperado sob medida (09/12/2026)

Pedido do Luan e do Marcelo (respostas de 07 e 08/12/2026): a Pontual só trabalha com vidro **temperado e sob medida**. Em vez de cadastrar um produto por medida, cadastra-se o **tipo** (incolor 3 mm...) e, na compra, o sistema pede as **peças**. Decisões 235 a 245; **uma migração aditiva** (aplicada com o OK do dono, SQL de ida e de volta abaixo); blocos B1 a B5. Espelhos por chapa, estoque comum, numeração e contador de propostas, Medição exata e o enum de etapas **não mudaram**.

**Suíte completa rodada em 09/12/2026 sobre `ac6375b`, com a equipe fora (seção "Suíte completa" abaixo): sem defeito da fase; 3 falhas de tempo em telas de propostas, que passaram na reexecução isolada.** Contador de compras reiniciado (146 para 50) depois da suíte.

## O que mudou

- **B1, catálogo na compra.** Tipo e espessura de vidro vêm do catálogo editável (`/configuracoes/catalogos`; 3 mm já entra, sem mudar schema). O servidor confere só o valor novo ou alterado (linha já salva continua editável se o dono inativar o valor depois). Link "cadastre em Catálogos" só para quem tem permissão.
- **B2, linha por peça.** Peças, largura e altura **reais**, m² cobrado **por peça** (digitado), preço do m² e película (digitados). Área real ao lado do campo e aviso discreto se o digitado for menor (sem calcular nem sugerir arredondamento). Regra do centavo num único arquivo puro (`src/lib/dominio/vidro-compra.ts`, BigInt): total da linha arredondado uma vez, meio centavo para cima, mais a película; a entrega que completa a linha leva o resto. Edição travada por estado (decisão 239). PDF e WhatsApp do pedido com peças, medida, m² cobrado, película e total da linha. CSV da lista com "Peças de vidro" e "Película (R$)".
- **B3, trava e reposição.** Trava de duplicidade no servidor (obra + fornecedor + peça, com `pg_advisory_xact_lock` por obra; PENDENCIAS:232 resolvida). "Repor peça" abre compra nova em rascunho ligada à original, com motivo; uma reposição em aberto por peça; custo pelo recebimento dela com a origem "reposição da peça de C-xxxx (motivo)"; aba da obra lista todas as compras da medida.
- **B4, conferência do recebimento.** Certas / com problema (cobra ou não, **perguntado**, nada pré-escolhido) / faltaram; peça não cobrada sai do pedido; reposição pode ser aberta ali; a última peça pendente tira a linha por exclusão lógica; a compra só é cancelada se não resta linha viva **e** nada foi recebido (senão o status é recalculado); fechamento de centavos quando a retirada completa a linha.
- **B5, fechamento.** Contador de compras protegido no E2E; mutação do B1; revisão sênior em 3 passes e correções; documentação.
- **B6, cancelar peças pendentes** (decisão do dono depois do B5, decisão 246; sem migração). Em compra PEDIDO ou RECEBIDO_PARCIAL, o botão "Cancelar peças pendentes" tira do pedido de 1 até as peças que faltam chegar (padrão: todas), **sem custo**, com **motivo obrigatório** (não vem mais, o pedido mudou, o fornecedor não fabricou, outro com texto). Reaproveita o "sai do pedido sem cobrança" da conferência: peças, m² e película proporcional saem da linha; fechamento de centavos; status recalculado pela **mesma função** da conferência, **nunca CANCELADO se algo foi recebido** (só se não resta linha viva e nada chegou, e aí exige poder cancelar compras; a tela avisa); permissão `editar compra`; trava contra duplo clique (a ação leva o estado visto); registro na observação da compra e auditoria `CANCELAR_PECAS`.

## O que NÃO mudou (verificado)

- **Compras de material comum e a C-0050** (MATERIAL, ESTOQUE, RECEBIDO, 5 linhas: 4 em M e 1 em KG, sem conta a pagar): o revisor de regressão comparou antes e depois em criar, editar, pedir, cancelar, receber, estornar, formulário, diálogo de recebimento, detalhe, lista, PDF, texto do pedido, CSV, aba da obra e custo da obra: **nenhuma diferença de comportamento**. Únicas diferenças visíveis, ambas de propósito: duas colunas novas no fim do CSV (0 e 0,00 para material) e a aba da obra listar todas as compras da medida (só vale para vidro). O texto do pedido de material (inclusive material em M2) não muda um caractere (corrigido no passe 3).
- Banco: a migração só **acrescenta** colunas opcionais; as 5 linhas da C-0050 ficaram com o conteúdo antigo e as colunas novas nulas (conferido por hash antes e depois).
- Numeração e contador de propostas (2016, 18 propostas: 13 ativas e 5 excluídas), estoque, espelhos por chapa, Medição exata.

## Bloco 0 (diagnóstico, resumido)

Já existia o "pedido de vidro" por obra (decisões 112 a 114): compra VIDRO, destino OBRA, linha por medida em UN, preço por peça, recebimento parcial por quantidade, custo pelo `ItemRecebimento` congelado. **Não existia** trava contra pedir a mesma medida duas vezes (só a tela escondia o botão), m² cobrado, película, reposição nem conferência por peça. Catálogos `TipoVidro` e `EspessuraVidro` já tinham tela de edição (a compra não usava o de espessuras). Permissões: recurso `compra` (ESTOQUE) e `catalogo` (CADASTROS). A compra de vidro não depende de etapa (provado em obra de 5 e de 9 etapas).

## Migração `20261208120000_vidro_por_peca` (aplicada em 09/12/2026 com o OK do dono)

**Ida** (`prisma/migrations/20261208120000_vidro_por_peca/migration.sql`): enum `MotivoReposicaoVidro`; seis colunas opcionais em `ItemCompra` (`pecas`, `m2CobradoPeca` DECIMAL(12,3), `peliculaCentavos`, `reposicaoDeId` com FK `RESTRICT`, `motivoReposicao`, `motivoReposicaoObs`); índices em `itemPropostaMedidaId` e `reposicaoDeId`; cinco CHECKs (peças > 0; m² > 0; peças e m² juntos; película ≥ 0; reposição e motivo juntos). Nenhuma tabela nova, portanto nenhuma RLS nova.

**Volta** (o `DROP COLUMN` apaga o conteúdo das colunas; só use se nada as usar):

```sql
ALTER TABLE "ItemCompra" DROP CONSTRAINT "ItemCompra_reposicao_exige_motivo";
ALTER TABLE "ItemCompra" DROP CONSTRAINT "ItemCompra_pelicula_nao_negativa";
ALTER TABLE "ItemCompra" DROP CONSTRAINT "ItemCompra_pecas_e_m2_juntos";
ALTER TABLE "ItemCompra" DROP CONSTRAINT "ItemCompra_m2_cobrado_positivo";
ALTER TABLE "ItemCompra" DROP CONSTRAINT "ItemCompra_pecas_positivas";
ALTER TABLE "ItemCompra" DROP CONSTRAINT "ItemCompra_reposicaoDeId_fkey";
DROP INDEX "ItemCompra_reposicaoDeId_idx";
DROP INDEX "ItemCompra_itemPropostaMedidaId_idx";
ALTER TABLE "ItemCompra" DROP COLUMN "reposicaoDeId", DROP COLUMN "motivoReposicaoObs", DROP COLUMN "motivoReposicao", DROP COLUMN "peliculaCentavos", DROP COLUMN "m2CobradoPeca", DROP COLUMN "pecas";
DROP TYPE "MotivoReposicaoVidro";
```

Validação antes de aplicar (transação com ROLLBACK no banco compartilhado): a ida aplicou sem erro; cada CHECK recusou o que devia e aceitou o válido; a FK e o `RESTRICT` funcionaram; **ida e volta** deixaram colunas, constraints, índices e tipo idênticos aos de antes; o hash das 5 linhas existentes foi igual antes e depois. Depois do `migrate deploy`: `Database schema is up to date` e as 6 constraints existem. A última peça não cobrada **não exigiu relaxar CHECK**: a linha é excluída logicamente (ordem negativa), como já se faz ao remover item.

## Revisão sênior (3 passes, subagentes de contexto limpo, clone congelado sem `.env`)

Clone em `C:\RevisaoPontual\compras-vidro` (commit `3b5cd45`) e `compras-vidro-passe3` (`4dcfeac`), só com `.env.example`; somente leitura, sem rodar nada. **Passe 1** (às cegas) e **passe 2** (cinco ataques que o dono pediu: dinheiro em centavos, corridas, permissões, material e C-0050, textos do pedido e CSV) em paralelo; **passe 3** só no diff das correções. Cada achado foi verificado no código antes de aceitar. **Nenhum crítico em nenhum passe.**

| # | Achado | Gravidade | Passes | Decisão |
|---|---|---|---|---|
| 1 | Linha por peça aceitava `valorTotalCentavos` e peça fracionada, pulando a regra do vidro | Alto | 2A | Corrigido |
| 2 | Fechamento de centavos mexia em entrega de recebimento anterior com conta a pagar ativa | Médio | 1, 2A | Corrigido (não mexe; registra `fechamentoSemAjuste`) |
| 3 | Reposição não travava a compra da peça (cancelar ou retirar a peça no meio) | Médio | 2B | Corrigido (compra, depois obra) |
| 4 | Duplo clique ou aba velha retirava/recebia peça duas vezes | Médio | 2B | Corrigido (a conferência leva o estado visto) |
| 5 | Conferência esvaziava e **cancelava** a compra com só `editar` | Médio | 2C | Corrigido (exige `cancelar`; auditoria com `antes`) |
| 6 | Reposição pelo recebimento sem `criar compra` | Baixo | 1, 2C | Corrigido |
| 7 | Deadlock improvável (recebimento com reposição × reposição avulsa) | Baixo | 2B | Corrigido (obra travada antes da retirada) |
| 8 | Conferência em rascunho virava PEDIDO | Baixo | 1 | Corrigido (recusada) |
| 9 | Linha de vidro antiga virava por peça numa edição | Baixo | 1 | Corrigido |
| 10 | Texto do pedido: "m2", sem total da linha, película ambígua e sem preço | Médio | 2E | Corrigido; "m²" só na linha por peça (passe 3) |
| 11 | Película do CSV somava linha sem preço; aba da obra mostrava R$ 0,00 para recebido sem preço; película no detalhe sem preço | Baixo | 1, 2A, 3 | Corrigido |
| 12 | Erros por campo do diálogo no índice errado; erro geral da reposição oculto | Baixo | 1 | Corrigido |
| 13 | Botão "Receber" visível em rascunho de vidro por peça | Baixo | 3 | Corrigido (some) |
| 14 | Película proporcional depende do caminho (centavos) | Médio | 2A | **Sem correção**, PENDENCIAS (pede coluna) |
| 15 | Ações de compra não exigem "ver valores" (só as páginas) | Baixo | 2C | **Sem correção**, anterior à fase, PENDENCIAS |
| 16 | Edição concorrente sem versão; link do WhatsApp sem limite; `reais()` negativo; PDF com linha maior que a página | Baixo | 1, 2B, 2E | **Sem correção**, anteriores, PENDENCIAS |
| 17 | Espessuras de teste 92 a 98 mm apagadas por valor | Baixo | 1 | **Sem correção**, PENDENCIAS (valor impossível para vidro real) |
| 18 | CSV ganhou duas colunas no fim | Baixo | 2D | De propósito (pedido do plano) |

**Falso alarme:** o revisor de permissões disse que "faltaram" também esvazia e cancela a compra. No código, só "com problema não cobrada" tira peça do pedido; "faltaram" mantém a peça pendente.

**Cada correção tem teste que falha sem ela, provado por mutação:** desliguei as dez correções de uma vez (cada uma com `if (false ...)`) e os **12 testes** correspondentes (9 de integração, o do `compras.test.ts` e 2 unitários) caíram; restaurei os arquivos e o `git diff` confirmou. Mutações anteriores: o lock por obra (os 2 testes de corrida falham sem ele), a conferência de catálogo do B1 (3 testes de recusa falham) e o fechamento de centavos (o teste e3 falha). Nas correções só de tela (botão em rascunho; película no detalhe) não há teste automático próprio além do E2E do botão.

## Testes (rodadas da área, bloco a bloco)

| Etapa | Antes (proposta rápida) | Área, no fim da fase |
|---|---|---|
| Unitários | 2.595 | 2.663 verdes (135 arquivos), mais typecheck e lint |
| Integração (`compras`, `compras-vidro`, `obra-materiais`, `custo-obra`) | 815 (suíte toda) | 94 nos 4 arquivos, todos verdes (8 novos do Bloco 6) |
| E2E (`compras.spec` e `obra-materiais.spec`, desktop e 390 px) | 827 (suíte toda) | `compras.spec` 14 de 14 (7 testes × desktop e celular); `obra-materiais.spec` 6 de 6 |

Antes de cada rodada longa: `npm run banco:latencia` (mediana de conexão nova entre 103 e 149 ms, abaixo do limite de 300 ms).

## Suíte completa (09/12/2026, equipe fora, código congelado em `ac6375b`, árvore limpa)

Latência antes: `npm run banco:latencia` com veredito **SEGUIR** (conexão nova na 5432, mediana 103 ms). Três etapas em sequência (compartilham o banco): unitários, integração, build + E2E (desktop e celular, 1,3 h).

| Etapa | Linha de base (proposta rápida) | Esta suíte | Diferença |
|---|---|---|---|
| Unitários | 2.595 | **2.663** verdes (135 arquivos), 0 falhas | +68 |
| Integração | 815 | **879** verdes (63 arquivos), 0 falhas, 28 min | +64 |
| E2E | 827 verdes e 23 ignorados | **825 verdes**, **3 falhas**, **23 ignorados** (os mesmos 23) | ver abaixo |

**Falhas do E2E, classificadas (nada foi corrigido):**

| # | Teste | O que falhou | Classificação |
|---|---|---|---|
| 1 | `perfis.spec.ts` (desktop) "Escritório ponta a ponta: envia e aprova a proposta, recebe, estorna e cancela a obra" | passou do limite de 30 s do teste (32,2 s) | **Instabilidade de tempo** |
| 2 | `aprovacao-desfazer.spec.ts` (celular) "preparação: proposta enviada e uma revisão em rascunho" | o aviso "marcada como enviada" não apareceu em 5 s | **Instabilidade de tempo** |
| 3 | `formas-pagamento-editor.spec.ts` (celular) "envia com formas extras..." | o aviso "aprovada" não apareceu em 5 s | **Instabilidade de tempo** |

Por que não são defeito da fase: (a) os três arquivos, rodados isolados no mesmo código, **passaram** (perfis no desktop 8 de 8, aprovação-desfazer no celular 7 de 7, formas-de-pagamento no celular 6 de 6); (b) a fase **não tocou** propostas, aprovação, perfis, formas de pagamento nem os ajudantes do E2E (conferido em `git diff --name-only 67306e5..ac6375b`: só compras e vidro, a aba e o custo da obra, o texto do pedido e o harness do contador); (c) os três são esperas de tempo (limite de 30 s do teste e de 5 s do aviso) no fim de uma rodada de 1,3 h. **Ressalva honesta:** não consegui reproduzir a falha nem no código atual, então **não a provei no commit-base** (não rodei a base); a instabilidade de tempo em telas de proposta já está registrada em fases anteriores (3.6c: "1 instabilidade de tempo reexecutada isolada"; 8-A: duas falhas transitórias do desenho da proposta reexecutadas e verdes).

**Contas dos totais.** O E2E da fase ganhou 3 testes em `compras.spec` (de 4 para 7), em dois projetos: 827 + 6 = 833 esperados verdes. O Playwright relatou 825 verdes + 3 falhas + 23 ignorados = 851 (a linha de base tinha 850 com os mesmos 23). Os **5 que faltam** são, por inferência, testes que "não rodaram" por dependerem em série de um teste que falhou (`aprovacao-desfazer` e `formas-pagamento-editor` são seriais); o meu filtro de saída não capturou essa linha do resumo, então o número exato de "não rodaram" não foi lido. Os 21 testes da reexecução isolada dos três arquivos (que incluem as 3 falhas e esses dependentes) passaram: 825 + 3 + 5 = **833 verdes na prática**, igual ao esperado.

**Defeito real da fase: nenhum.** Anterior à fase: nenhum encontrado. Instabilidade de tempo: 3.

## Bloco 6: cancelar peças pendentes (09/12/2026)

Decisões do dono depois do Bloco 5: (1) construir "cancelar peça pendente"; (2) "ver valores" nas ações de compra fica para a **Fase 8**; (3) o contador de compras fica para **depois da suíte, com a equipe fora**.

- **O que faz:** em compra PEDIDO ou RECEBIDO_PARCIAL, por linha de vidro por peça com peça pendente: de 1 até as pendentes (padrão: todas) saem do pedido, **sem custo**, com motivo obrigatório. Mesmo mecanismo da conferência (`retirarPecasDoPedido`, `fecharLinhaAposRetirada` e agora `recalcularStatusDaCompra`, extraída do recebimento para as duas operações usarem a mesma regra). **Sem migração.**
- **Status:** nunca CANCELADO se algo foi recebido; esvaziar o pedido sem nada recebido cancela a compra e exige `cancelar` (a tela avisa).
- **Duplo clique:** a ação leva o estado visto; o servidor recusa se mudou.
- **Testes (8 de integração + 3 unitários da ação + 4 do domínio + E2E):** cancelar 1 de 3 (película proporcional, sem custo, sem recebimento, observação e auditoria); padrão "todas" com peça recebida (linha completa, RECEBIDO, última entrega absorve o centavo); com conta a pagar ativa (não mexe, `fechamentoSemAjuste`); última peça sem nada recebido (cancela só com permissão); **nunca cancela se algo foi recebido** (outra linha recebida e peça da própria linha recebida); duplo clique; motivo e limites; só pedido feito e não recebido por inteiro, só linha por peça.
- **Mutação:** desliguei 7 regras do Bloco 6 e 7 testes caíram; a guarda de permissão de cancelar foi desligada à parte e os 2 testes dela caíram; arquivo restaurado e conferido (`git diff`).
- **O E2E achou um defeito de tela** (a 1ª rodada falhou): o campo "Peças a cancelar" abria com 3 em vez de 2 pendentes, porque o botão já estava montado quando a página recebeu peças e o estado inicial ficou velho. Corrigido: os campos recomeçam do que está pendente a cada abertura.
- **"Ver valores" (leitura, sem mudar nada):** nenhum perfil pronto tem acesso a compras sem a chave. Dono (Estoque alterar e destrutivo) e Escritório (alterar, sem destrutivo) têm `verValores` ligado; o Campo não tem acesso ao Estoque. Só um **ajuste por usuário** (Estoque liberado e `verValores: false`) abriria a brecha. No banco hoje: 4 Dono ativos (um com ajuste só em Relatórios, nenhum com `verValores: false`) e 1 Campo inativo sem ajuste: **ninguém é afetado hoje**. Registrado em PENDENCIAS para a Fase 8.

## Contador de compras: REINICIADO em 09/12/2026, depois da suíte (decisão do dono)

Aplicado **depois** da suíte completa, com a equipe fora, **sem falha real e com o banco limpo** (varredura de 19 tabelas sem nenhuma sobra de teste, nenhuma linha por peça ou reposição, contador e numeração de propostas intactos).
- **Valor anterior: 146. Valor atual: 50** (igual ao número da C-0050, a única compra do banco). **Nenhuma compra foi criada**; a próxima será a **C-0051**.
- Feito numa transação que só confirmava se o valor ficasse igual a `max(Compra.numero)` e se houvesse exatamente 1 compra com maior número 50: `UPDATE "ContadorSequencia" SET valor = (SELECT max(numero) FROM "Compra"), "atualizadoEm" = now() WHERE chave = 'compra'`. Conferência final lida do banco: contador 50, 1 compra, maior número 50.
- **Reversão** (só se for preciso voltar ao valor anterior; não há motivo funcional): `UPDATE "ContadorSequencia" SET valor = 146 WHERE chave = 'compra';`
- Por que é seguro: `Compra.numero` é `UNIQUE` (inclusive entre excluídas); os números 51 a 146 foram de registros de teste já apagados (nunca houve compra, PDF ou mensagem real com eles); o E2E agora guarda e devolve o contador, então ele não volta a andar por testes.

## Estado do banco (fim da fase, depois da suíte completa e do reinício do contador)

- **Contador de compras: 50** (era 146; reiniciado depois da suíte, ver seção acima); 1 compra (C-0050), maior número 50.
- **Contador de numeração de propostas: 2016**; **18 propostas** (13 ativas, 5 excluídas; números de 2000 a 2015), iguais ao início da fase; `projeto:2026` = 10 (é o contador do código dos projetos, não o das propostas).
- **Sobras de teste:** nenhuma com "Int ", "Int-", "E2E " ou "e2e-"/"int-" em 19 tabelas (clientes, projetos, fornecedores, produtos, tipologias, tipos de vidro, linhas, acabamentos, categorias, contas, motivos, equipes, funcionários, feriados, tarefas, modelos de texto, usuários); nenhuma espessura de teste (>= 90 mm); nenhuma linha por peça nem reposição; pasta `.e2e-estado` vazia.

## O que o Régis precisa conferir

- **CI e Vercel de cada push** desta fase: `1e1a6c5` (B1), `ecc5e74` (B2, com a migração já aplicada antes do push), `e283966` (B3), `c16a90f` (B4), `e242d72` (contador no E2E), `3b5cd45` (CSV), `4dcfeac` (correções da revisão, passes 1 e 2), `ba3ca9c` e `cfed201` (passe 3 e documentação) e os commits do Bloco 6 (cancelar peças pendentes, documentação).
- **Decisões do dono:** (1) "peça que faltou e nunca virá": **resolvida no Bloco 6**; (2) "ver valores" nas ações de compra: **Fase 8**; (3) contador de compras: **reiniciado (146 para 50)**; (4) suíte completa: **rodada** (acima). Pode **liberar a equipe**.
- **Para o Luan e o Marcelo testarem:** criar um pedido de vidro com 2 ou 3 peças e película; receber uma peça certa, uma quebrada (não cobrada) e uma que falta; abrir a reposição pela conferência; conferir o custo da obra, o PDF e a mensagem do WhatsApp.
