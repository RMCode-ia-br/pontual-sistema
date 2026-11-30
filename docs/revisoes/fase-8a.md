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
