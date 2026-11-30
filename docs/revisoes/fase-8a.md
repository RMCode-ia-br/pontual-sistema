# Fase 8-A: API do agente de atendimento (relatório)

Um arquivo, uma seção por subfase. Plano aprovado em 29/11/2026. Decisões a partir da 187.

## 8-A1: contrato, simulador e chaves de API

### M1 `20261129000000_api_chaves_idempotencia`

Aditiva: o enum `EscopoChaveApi`, as tabelas `ChaveApi`, `RequisicaoIdempotente` e `LimiteRequisicao`, a coluna
`LogAuditoria.chaveApiId` (sem chave estrangeira, para preservar o histórico) e `ConfiguracaoEmpresa.apiIdempotenciaHoras`
(padrão 48). Só o hash da chave é guardado (`ChaveApi.hash`, SHA-256); `prefixo` é um identificador aleatório separado do
segredo. `RequisicaoIdempotente.chave` é a `Idempotency-Key` escolhida pelo agente, não a chave de API.

#### SQL de volta

Ordem das chaves estrangeiras: `RequisicaoIdempotente` (aponta para `ChaveApi`) cai antes de `ChaveApi`; o enum só cai
depois da tabela que o usa. Se a migração tiver sido aplicada por `db:deploy`, apagar também a linha de
`_prisma_migrations` (última instrução).

```sql
BEGIN;
DROP TABLE "RequisicaoIdempotente";
DROP TABLE "LimiteRequisicao";
DROP TABLE "ChaveApi";
DROP TYPE "EscopoChaveApi";
DROP INDEX "LogAuditoria_chaveApiId_criadoEm_idx";
ALTER TABLE "LogAuditoria" DROP COLUMN "chaveApiId";
ALTER TABLE "ConfiguracaoEmpresa" DROP COLUMN "apiIdempotenciaHoras";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261129000000_api_chaves_idempotencia';
COMMIT;
```

#### Validação BEGIN/ROLLBACK no banco compartilhado (29/11/2026)

- Aplicou sem erro (425 ms). Três tabelas com `relrowsecurity = true`; `anon` e `authenticated` sem nenhum privilégio
  (`has_table_privilege` falso para SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES e TRIGGER).
- Os índices únicos recusam duplicata (23505): `ChaveApi_prefixo_key`, `ChaveApi_hash_key` e
  `RequisicaoIdempotente_chaveApiId_operacao_chave_key`; mesma chave com outra operação ou outra chave de API é aceita.
  A chave estrangeira recusa apagar chave com requisição e requisição de chave inexistente (23503).
- `apiIdempotenciaHoras`: `integer NOT NULL DEFAULT 48`; a linha existente recebeu 48.
- `LogAuditoria` (297) e `ConfiguracaoEmpresa` (1): contagens iguais antes e depois.
- Depois do ROLLBACK: tabelas, enum, colunas e índice não existem. Aplicar e desfazer com o SQL de volta deixa colunas e
  índices idênticos aos de antes.
- `prisma migrate diff` somente leitura: banco × schema antigo = migração vazia (sem desvio prévio); banco × schema novo =
  exatamente o SQL da migração, sem nenhum `DROP` e sem desvio nos índices parciais e `CHECK` que existem só no SQL.

### O que foi entregue (blocos e commits)

| Bloco | Commit | Conteúdo |
|---|---|---|
| M1 | `4791eb9` | Migração aditiva (aplicada no banco de São Paulo com OK do dono): `ChaveApi`, `RequisicaoIdempotente`, `LimiteRequisicao`, `LogAuditoria.chaveApiId`, `ConfiguracaoEmpresa.apiIdempotenciaHoras` |
| 2 | `0a7d6dd` | Ator (pessoa ou chave), auditoria com a chave, gerador de chave (`pnt_<8>_<43>`, só o hash), serviço de emitir e revogar, recurso `chave_api` só do Dono, tela Configurações > Integrações, limpeza do cron |
| 3 | `27860c8` | Núcleo `rotaV1`: Bearer, escopo, limite, corpo, Zod estrito, idempotência, erros e log limpo; `GET /ping` |
| 4 | `f72683b` | `docs/api/openapi.yaml`, `docs/API.md`, `npm run api:simulada`, teste de contrato |
| 5 | `7ff1424` | Guardas da 7C para `/api/v1`, isolamento da chave, E2E de escopo e da tela de Integrações |
| Correções | `b0adb05`, `b204532` | Achados das três passadas da revisão sênior (abaixo) |

Decisões 187 a 192 em `docs/DECISOES.md`. Pendências em `docs/PENDENCIAS.md` (seção "Fase 8-A").

### Diferenças em relação ao plano aprovado

1. **Só respostas 2xx ficam guardadas na idempotência** (o plano dizia 2xx e 409/422): guardar erro exigiria gravar dentro da transação que falhou. O erro refaz a regra na nova tentativa.
2. **Operação nova `GET /ping`** (`verificarConexao`), opcional para o agente; permitiu testar o núcleo de ponta a ponta já na 8-A1.
3. **Catch-all `[[...resto]]` e métodos extras** respondem 404 `NAO_ENCONTRADO` no formato do contrato (a revisão achou o 404/405 em HTML do Next).
4. **Limite por IP:** a chave é conferida primeiro e o IP só limita tentativas com chave INVÁLIDA (20 por minuto, depois 429 sem gravar mais); nunca barra chave válida e, sem IP confiável, nada é contado (o plano previa bloquear o IP antes de olhar a chave).
5. **`CHAVE_IDEMPOTENCIA_AUSENTE` virou `CHAVE_IDEMPOTENCIA_INVALIDA`** (cobre ausente e mal formada) e o contrato ganhou os códigos `VISITA_DE_OUTRA_ORIGEM`, `VISITA_ENCERRADA`, `TELEFONE_INVALIDO`, `DIA_SEM_VISITA`, `TIPO_NAO_ACEITO`, `LIMITE_DE_ANEXOS` e `ENVIO_NAO_CONCLUIDO` (já documentados; os handlers chegam nas próximas subfases).
6. **Os guardas da 7C** tratam `/api/v1/**` por regra (todo método exportado é `rotaV1(...)` ou `naoEncontrada`), e não por lista de rotas.

### Deslize de processo (registrado)

Os commits `27860c8` (bloco 3) e `f72683b` (bloco 4) foram enviados com o CI vermelho: eu não rodei a suíte unitária **inteira** antes de comitar, e as guardas `sessao-obrigatoria` e `rotas-matriz` da 7C reagiam à rota nova `/api/v1/ping`. A correção entrou no bloco 5 (`7ff1424`, CI verde). Lição: toda mudança que adiciona rota, ação ou página roda a suíte unitária completa antes do commit (a regra já está no CLAUDE.md).

### Revisão sênior (cópia congelada `7ff1424`)

Três passadas independentes, todas somente leitura: às cegas (só o requisito), com pistas (áreas de risco) e final sobre as correções. Nenhuma achou defeito crítico ou alto.

| Achado | Gravidade | Resolução |
|---|---|---|
| Limite por IP barrava até chave válida; IP forjável; balde comum "desconhecido"; escrita por requisição inválida | médio (duas passadas) | Corrigido (item 4 acima); teste de integração prova que a chave válida passa no IP estourado, que a tabela não cresce depois do limite e que sem IP nada é contado |
| Manipulador devolvendo status de erro sem lançar confirmava a escrita sem guardar a chave; corpo `null` quebrava a idempotência | médio, latente | `respostaGuardavel`: só 200 ou 201 com objeto, senão lança (a transação desfaz); teste de integração (status 409, `null`, `undefined`, lista) |
| Falha da limpeza do cron impedia as recorrências do financeiro | médio / baixo (duas passadas) | Limpeza isolada em try/catch |
| Prova de "dado mínimo" fraca: schemas de resposta abertos | médio | Schemas fechados (`additionalProperties: false`); teste proíbe `allOf/oneOf/anyOf` e CPF/CNPJ nos exemplos |
| Rota ou método inexistente fora do formato do contrato | baixo | Catch-all opcional e métodos extras |
| Simulador sem JSON canônico (ordem dos campos dava 422) | baixo | Usa `resumoDoCorpo` do código real; teste de ordem |
| Timeout de transação (P2028) virava 500 | baixo | 503 com `Retry-After` |
| Guardas por substring (um POST cru passaria) | baixo (duas passadas) | Cada método exportado precisa ser `rotaV1(...)` ou `naoEncontrada`; sem `export { }` nem `export default` |
| Código de erro impreciso para chave de idempotência mal formada | baixo | Renomeado |

Aceitos e documentados (sem mudança): leitura e incremento do contador de IP não são atômicos (só um freio; a chave tem 256 bits); rota inexistente responde 404 sem chave (o contrato é público); janela fixa de 1 minuto permite rajada de até o dobro na virada; conexões do pool seguradas por repetições simultâneas (virá com o I/O externo da 8-A3, em PENDENCIAS); guarda de rota é textual (os pontos cegos restantes, como reexport por `const X; export { X }`, são barrados pela proibição de `export { }`).

### Como a prova é feita

- Unitários: `chave-api`, `ator-auditoria`, `chave-api-permissao` (Escritório e Campo, mesmo com ajuste, nunca emitem nem revogam), `limpeza-api-cron`, `api-v1-nucleo`, `api-v1-correcoes`, `api-v1-contrato` (YAML, rotas, exemplos, compatibilidade com o provisório e simulador), `api-v1-isolamento`.
- Integração (banco compartilhado, só registros "Int Api"): `api-chaves`, `api-v1-nucleo`, `api-v1-conformidade`.
- E2E (servidor de produção): `api-chave-escopo` (com a chave certa nenhuma rota fora de `/api/v1` devolve dado, GET e POST; chave desligada = 401 na hora) e `integracoes` (criar, mostrar uma vez, usar, desligar; Escritório com Configurações em "Pode excluir e desfazer" não vê a aba nem abre a página).

### Suíte completa (autorizada pelo Régis, noite de 29 para 30/11/2026)

Sobre o commit `0068d04` (CI e Vercel verdes), com o banco conectado antes de cada rodada e a árvore limpa:

| Rodada | Resultado | Início |
|---|---|---|
| Unitários | 2.251 verdes (111 arquivos) | 23:24 |
| Integração | 634 verdes (49 arquivos, 22 min) | 23:24 a 23:46 |
| E2E (desktop e celular) | 787 verdes, 19 ignorados de propósito, nenhuma falha (1h18) | 23:48 |

Antes: 2.172 unitários, 599 de integração e 775 E2E (fechamento da 7C). A diferença é a 8-A1: +79 unitários, +35 de integração e +12 E2E. Nenhuma sobra no banco depois da suíte (chaves, idempotência, limites e usuários de teste: zero). Nenhuma falha para classificar.

### Estado atual

**8-A1 CONCLUÍDA**: código, revisão sênior (três passadas), correções, suíte completa verde, relatório, decisões 187 a 192 e pendências. Tudo commitado e enviado. **Parada aqui, como combinado.** A 8-A2 (clientes e leads) tem migração M2 e só começa com o OK do Régis; o plano aprovado continua valendo (tolerâncias do `POST /leads`, regra "mesmo telefone, outra pessoa", `OBRA_CANCELADA`).

## 8-A2: clientes e leads

### M2 `20261130000000_api_leads` (PREPARADA, NÃO aplicada; aguarda o OK do Régis)

Aditiva, sem tabela nova: `Cliente.chaveApiId`, `Projeto.chaveApiId` e `Interacao.chaveApiId` (origem do registro: a chave de API que o criou, com chave estrangeira `RESTRICT` para `ChaveApi`: uma chave com vínculos nunca é apagada, só desligada) e `ConfiguracaoEmpresa.agenteResponsaveisIds` (lista de quem recebe as tarefas e as notificações dos pedidos do agente; vazia = todos os administradores ativos; o primeiro é o responsável do projeto). Nenhum índice novo e nenhuma restrição única nova (o telefone continua sem restrição de unicidade: a regra "mesmo telefone, outra pessoa" é do serviço, sob lock).

#### SQL de volta

```sql
BEGIN;
ALTER TABLE "Projeto" DROP CONSTRAINT "Projeto_chaveApiId_fkey";
ALTER TABLE "Cliente" DROP CONSTRAINT "Cliente_chaveApiId_fkey";
ALTER TABLE "Interacao" DROP CONSTRAINT "Interacao_chaveApiId_fkey";
ALTER TABLE "Projeto" DROP COLUMN "chaveApiId";
ALTER TABLE "Cliente" DROP COLUMN "chaveApiId";
ALTER TABLE "Interacao" DROP COLUMN "chaveApiId";
ALTER TABLE "ConfiguracaoEmpresa" DROP COLUMN "agenteResponsaveisIds";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261130000000_api_leads';
COMMIT;
```

O `DELETE` final só vale se a migração tiver sido aplicada por `db:deploy`.

#### Validação BEGIN/ROLLBACK no banco compartilhado (30/11/2026)

- Aplicou sem erro (157 a 199 ms). RLS ligado em TODAS as tabelas do schema public (zero com RLS desligado) e `anon`/`authenticated` sem nenhum privilégio em nenhuma tabela (`has_table_privilege`, sete privilégios).
- Colunas: `chaveApiId` `text` anulável sem padrão nas três tabelas; `agenteResponsaveisIds` `text[]` com padrão `ARRAY[]::text[]`; as três chaves estrangeiras são `ON DELETE RESTRICT`.
- Dados existentes (Cliente 9, Projeto 6, Interacao 102, ConfiguracaoEmpresa 1, ChaveApi 1, Tarefa 17, Notificacao 0): contagens iguais antes e depois; nenhuma linha existente com `chaveApiId` preenchido; a configuração existente ficou com a lista vazia.
- Integridade: cliente, projeto e interação com chave inexistente são recusados (23503); apagar chave com cliente, projeto e interação ligados é recusado (23503); gravar sem chave (pessoa) e dois clientes com o mesmo telefone continuam aceitos.
- Unicidade que o `POST /leads` usa continua valendo (23505): `Projeto.codigo`, `Tarefa.chaveUnica` e `Notificacao.chaveUnica`. A M2 não cria índice nem restrição única nova (listas vazias, comparadas antes e depois de aplicar).
- Depois do ROLLBACK: colunas e chaves estrangeiras não existem, contagens iguais às de antes e nenhuma sobra de teste. Aplicar e desfazer com o SQL de volta deixa colunas, índices e restrições idênticos aos de antes.
- `prisma migrate diff` somente leitura: banco × schema antigo = migração vazia; banco × schema novo = exatamente as 7 instruções da migração (só a ordem muda), sem `DROP` e sem `CHECK`.
