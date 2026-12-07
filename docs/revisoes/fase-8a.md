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

### M2 `20261130000000_api_leads` (aplicada em 30/11/2026 com o OK do Régis; commit `f840f68`)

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

### O que foi entregue (blocos e commits)

| Bloco | Commit | Conteúdo |
|---|---|---|
| M2 | `f840f68` | Migração aplicada com o OK do Régis (SQL e validação acima) |
| Regras puras | `cdc6b1a` | Telefone brasileiro (E.164 canônico e variantes com e sem o 9), nome equivalente, status do agente, responsáveis, texto do pedido |
| Responsáveis | `3c31325` | Tela de Integrações: escolher quem recebe os pedidos; lista vazia é configuração incompleta e bloqueia criar chave (tela e servidor) |
| Clientes e leads | `2d3dbe3` | `GET /clientes`, `POST /leads`, aviso "Telefone compartilhado" na ficha do cliente, `criarNotificacoes` (primeiro criador de notificações do sistema) |
| Correções | `6704606`, `346e2f0` | Achados das três passadas da revisão sênior (abaixo) |

Decisões 194 a 198 em `docs/DECISOES.md`; pendências em `docs/PENDENCIAS.md` (seção "Fase 8-A"); guia em `docs/API.md` (seção "Clientes e leads").

### Regras do dono implementadas

- **Lista de responsáveis vazia = configuração INCOMPLETA** (decisão 194): a tela mostra o aviso e não deixa criar chave; o servidor recusa também. Rede de segurança no `POST /leads`: o lead não se perde (notificações aos administradores ativos, aviso no log sem dado do cliente, responsável em branco). Testes para os dois casos (`api-responsaveis`, `api-leads`, E2E `integracoes`).
- **Mesmo telefone, outra pessoa** (decisão 196): mesmo primeiro nome equivalente = mesmo cliente; nome diferente = cliente separado com aviso derivado na ficha; sob lock do telefone; sem restrição de unicidade no banco.
- **Obra aprovada cancelada = `OBRA_CANCELADA`; lead perdido = `CANCELADO`** (tabela em `status-agente.ts`, uma linha de teste por correspondência). Esta subfase **não tem outra migração** além da M2.

### Diferenças em relação ao plano

1. **As Server Actions `criarCliente` e `criarProjeto` não foram refatoradas** para um serviço com ator: o formulário do site (spec 9.1) nunca foi construído, então `registrarLead` é o caminho único de criação de lead (e o futuro formulário deve chamá-lo). Refatorar código estável sem ganho imediato seria risco; registrado como dívida técnica.
2. **`Projeto.observacoes` passou de 4.000 para 8.000** (schema e formulário) para o pedido mais longo que a API aceita caber inteiro na edição do projeto; `produto` ficou em 160 e `prazoDesejadoCliente` em 120 (limites do formulário). Mudou o contrato (YAML).
3. **O título dos projetos cadastrados pela equipe não vai ao agente** (só o tipo de serviço): texto livre pode ter endereço ou valor. Mudou o texto do contrato.
4. **Sem lista "para todos":** a lista vazia nunca significa todos (decisão do Régis); a rede de segurança é só para não perder o lead.

### Revisão sênior (cópia congelada `2d3dbe3`)

Três passadas independentes, somente leitura: às cegas, com pistas e final sobre as correções. Nenhuma achou defeito crítico ou alto.

| Achado | Gravidade | Resolução |
|---|---|---|
| `titulo` de projeto cadastrado pela equipe saía cru (pode ter endereço e valor) | médio | Só o título do projeto do agente; nos demais, o tipo de serviço; YAML e teste com endereço e valor |
| `GET` truncava em silêncio (10 clientes antigos, 20 projetos recentes) e podia esconder a obra que decide a conduta | médio | 20 clientes mais novos; projetos que transferem na frente do corte; testes de 24 leads mais 1 obra e de 21 clientes |
| Pedido aceito pela API não cabia no formulário de edição do projeto | médio | Limites alinhados e observações em 8.000; teste do pior pedido |
| Limpeza do teste de leads por faixa de telefone (podia apagar cadastro real) | médio | Limpeza por marcador (`origemDetalhe` e `chaveApiId`) |
| Lista real de responsáveis não sobrevivia a rodada interrompida; a cópia em arquivo podia restaurar por cima de edição do dono; E2E podia gravar `[]` | médio (3 passadas) | Cópia em arquivo, restauração só se a lista do banco ainda é "de teste", `afterAll` nunca grava valor não lido; teste unitário com pasta temporária |
| Nome sem letras latinas nunca equivalente; "Sobrenome, Nome" vazava | baixo | Qualquer alfabeto, texto inteiro quando não há letra, ordem invertida tratada |
| Telefone com zero de tronco era recusado | baixo | Zero inicial ignorado |
| Cliente inativo preferido por engano; endereço de cobrança virava local da obra; endereço novo sem auditoria | baixo | Ativo primeiro e id desempata; só endereço de OBRA; auditoria do endereço |
| Testes: contador de código no fuso do banco, transação com prazo curto, regex fraca, sorteio de código que colide | baixo | Corrigidos |

Aceitos e documentados: telefone na URL do GET (logs da plataforma), primeiro nome igual no mesmo número vira o mesmo cliente (regra do dono), obra concluída sem etapa-marco fica GARANTIA (lado seguro), corte sem sinalização acima de 20 (PENDENCIAS).

### Como a prova é feita

- **Unitários (2.279 verdes):** `agente-dominio` (telefone em todos os formatos, nome, status por linha da tabela, responsáveis, texto), `responsaveis-original`, contrato e guardas da 7C.
- **Integração da área (70 verdes, banco compartilhado, só registros de teste):** `api-leads` (cliente e projeto completos, formatos do telefone, mesmo telefone e nome diferente, simultaneidade, idempotência e três chaves, 422 e 413, tolerâncias, lista de responsáveis vazia e só com inativo, fuso às 22h30, 23h59 e 00h00 da virada do ano, `GET` com os nove status, dado mínimo e título da equipe), `api-responsaveis`, `api-chaves`, `api-v1-nucleo`, `api-v1-conformidade`.
- **E2E (16 verdes, desktop e celular):** `integracoes` (configuração incompleta → botão bloqueado → escolher responsável → criar chave), `api-chave-escopo`, `telefone-compartilhado`.
- Nenhuma sobra no banco depois das rodadas (clientes 9, projetos 6, interações 102, tarefas 17, notificações 0, a chave `teste` do Régis e a lista de responsáveis como estavam).

### Estado atual

**8-A2 CONCLUÍDA e revisada.** Código, M2 aplicada, revisão em três passadas, correções, documentação, tudo commitado e enviado. **A suíte completa NÃO foi rodada** (o Marcelo e o Luan estão no sistema; aguarda o aviso do Régis). **Parada aqui**, como combinado: a 8-A3 (anexos em dois passos e linha do tempo) tem migração (M3, e DWG no bucket do Storage) e só começa com o OK do Régis.

## 8-A3: anexos e linha do tempo

### M3 `20261130120000_api_anexos` e bucket do Storage (APLICADAS em 30/11/2026 com o OK do Régis; commits `2e82d57` e `23930ad`)

> Antes de aplicar o bucket foi impressa a configuração (privado, 10 MB, 9 tipos, 13 arquivos); depois do `storage:setup` a ÚNICA diferença foi `image/vnd.dwg` a mais (10 tipos, privado, 10 MB), os 13 arquivos continuaram listados e as 13 URLs assinadas abriram. O texto abaixo é o da preparação.

**M3, aditiva:** a tabela nova `EnvioAnexoApi` (o pedido de envio em dois passos: chave de API, projeto, caminho único no Storage, nome, tipo e tamanho declarados, prazo de 15 minutos, confirmação, anexo criado, remoção do objeto) e `Anexo.chaveApiId` (a chave que anexou o arquivo). Quatro chaves estrangeiras `RESTRICT` (uma chave, um projeto ou um anexo com vínculos nunca é apagado), dois índices únicos (`caminho`: uma URL de envio, um arquivo; `anexoId`: um envio, um anexo) e dois comuns (`projetoId + confirmadoEm` para a cota por projeto, `expiraEm` para a limpeza do cron). Nenhum dado existente muda; RLS e privilégios pelo bloco padrão.

#### SQL de volta

```sql
BEGIN;
DROP TABLE "EnvioAnexoApi";
ALTER TABLE "Anexo" DROP CONSTRAINT "Anexo_chaveApiId_fkey";
ALTER TABLE "Anexo" DROP COLUMN "chaveApiId";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261130120000_api_anexos';
COMMIT;
```

O `DELETE` final só vale se a migração tiver sido aplicada por `db:deploy`.

#### Validação BEGIN/ROLLBACK no banco compartilhado (30/11/2026)

- Aplicou sem erro (270 ms). RLS ligado em TODAS as tabelas do schema public (zero com RLS desligado); `anon` e `authenticated` sem nenhum privilégio em nenhuma tabela (sete privilégios) e, em particular, na tabela nova e em `Anexo`.
- `EnvioAnexoApi`: 12 colunas (as obrigatórias sem padrão, `criadoEm` com `CURRENT_TIMESTAMP`; `confirmadoEm`, `anexoId` e `removidoEm` anuláveis); `Anexo.chaveApiId` `text` anulável sem padrão. As quatro chaves estrangeiras são `ON DELETE RESTRICT`. A M3 cria exatamente cinco índices: a chave primária, dois únicos e dois comuns.
- Dados existentes (Anexo 11, 7 vivos; Projeto 6; Cliente 9; ChaveApi 1): contagens iguais antes e depois; nenhum anexo existente com `chaveApiId`; `EnvioAnexoApi` nasce vazia.
- Unicidade e integridade, testadas dentro da transação: caminho repetido e dois envios para o mesmo anexo são recusados (23505); envio com chave, projeto ou anexo inexistente e anexo com chave inexistente são recusados (23503); apagar chave, projeto ou anexo com envio ligado é recusado (23503); envio sem confirmação, segundo envio no mesmo projeto, anexo com e sem chave e envio confirmado ligado a um anexo são aceitos.
- Depois do ROLLBACK: tabela, coluna e chaves não existem, contagens iguais às de antes e nenhuma sobra de teste. Aplicar e desfazer com o SQL de volta deixa colunas, índices e restrições idênticos aos de antes.
- `prisma migrate diff` somente leitura: banco × schema antigo = migração vazia; banco × schema novo = exatamente as instruções da migração, sem `DROP` e sem `CHECK`.

#### Bucket do Storage: configuração ATUAL e a mudança

Bucket `anexos` (o único do projeto), criado em 11/11/2026, **privado**, limite de **10 MB (10.485.760 bytes)**, tipos permitidos (9): `image/jpeg`, `image/png`, `image/webp`, `application/pdf`, `text/plain`, `text/csv`, `application/vnd.ms-excel`, `application/xml`, `text/xml`. Hoje guarda 13 arquivos: 7 PNG, 4 JPEG e 2 PDF (ItemProposta 4, Projeto 3, MedidaRascunho 2, EventoAgenda 2, ConfiguracaoEmpresa 1, Proposta 1).

**Mudança exata:** acrescentar UM tipo, `image/vnd.dwg` (o tipo que o contrato da API aceita para DWG), ficando 10 tipos; privado e 10 MB não mudam. No código (ainda não aplicada, só na máquina): `TIPOS_EXTRAS_DO_BUCKET = ["image/vnd.dwg"]` em `src/lib/storage/regras.ts` (fora de `TIPOS_PERMITIDOS`, então o app, os formulários e `validarArquivo` continuam NÃO aceitando DWG) e `allowedMimeTypes: [...Object.keys(TIPOS_PERMITIDOS), ...TIPOS_EXTRAS_DO_BUCKET]` em `scripts/storage-setup.ts`. Aplicar = `npm run storage:setup` (idempotente; reaplica privado, 10 MB e os 10 tipos).

**Como desfazer:** tirar a constante (`TIPOS_EXTRAS_DO_BUCKET = []`) e rodar `npm run storage:setup` de novo, que reaplica os 9 tipos originais; ou direto, `updateBucket("anexos", { public: false, fileSizeLimit: 10485760, allowedMimeTypes: [os 9 tipos acima] })`.

**Efeito em arquivos existentes e em outros usos:** nenhum. A lista de tipos só vale para o envio de arquivos NOVOS: os 13 arquivos que já estão no bucket (PNG, JPEG e PDF) não são tocados nem revalidados, e as fotos de obra, os desenhos da proposta (item e tipologia), as medidas da visita e os anexos dos cadastros usam só JPEG, PNG, WEBP e PDF, que continuam permitidos. A única abertura nova é de superfície: uma URL de envio assinada passaria a aceitar um arquivo declarado como `image/vnd.dwg`. Isso não vira brecha: toda ação do app que cria URL de envio valida o tipo declarado antes (`validarArquivo`, que recusa DWG) e, ao concluir, confere o tipo e o tamanho que o Storage registrou e a assinatura dos primeiros bytes, e apaga o objeto se não bater; no fluxo do agente a confirmação confere a assinatura real (JPEG, PNG, WEBP, PDF e `AC10xx` do DWG).

### O que foi entregue (commit `8796c28`)

- `POST /projetos/{id}/anexos/envios` (`iniciarEnvioAnexo`): confere projeto vivo, tipo (JPEG, PNG, WEBP, PDF, DWG; HEIC é 422), tamanho de 1 byte a 10 MB e a **cota de 30 anexos do agente por projeto** (anexos vivos de categoria `agente-whatsapp` + envios pendentes não vencidos, contados sob trava do projeto). Devolve URL assinada de envio direto ao Storage (`PUT`, cabeçalhos prontos, 15 minutos).
- `POST /projetos/{id}/anexos` (`anexarArquivo`, corpo `{envioId}`): confere o tamanho real e o **tipo real pelos bytes** (`src/lib/storage/tipo-real.ts`; DWG só vale com `AC10xx` seguido de cinco bytes zero ou `CR LF 1A`, então texto que começa com "AC1032" é recusado), reduz foto a 1600 px e a regrava sem metadados (EXIF/GPS), guarda PDF e DWG como chegaram, cria o `Anexo` com a chave, apaga o original e é idempotente (reconfirmar devolve o mesmo `anexoId`). Recusa apaga o objeto do Storage.
- `POST /projetos/{id}/timeline` (`registrarNaLinhaDoTempo`): interação WhatsApp ligada à chave, atualiza `resumoAtendimento`, notifica os responsáveis do agente; texto de 1 a 4.000 (acima, 422), guardado como dado. A tela do projeto mostra o autor "Agente de atendimento".
- Cron diário: remove do Storage o envio que subiu e nunca foi confirmado (isolado e idempotente).
- Testes: `tests/unit/anexos-agente.test.ts` (13: DWG AC1032 e AC1015, falsos positivos, HEIC, cota, foto) e `tests/integration/api-anexos.test.ts` (26, no Storage real: tipo falso, HEIC, tamanho, repetição, confirmações simultâneas, prazo vencido, 404, cota de 30 inclusive pedidos simultâneos, cron, resumo, log sem dado do cliente). Suíte unitária inteira 2.295 verde; testes de integração da área 34 verdes.

### Estado atual

**8-A3 CONCLUÍDA e revisada** (três passadas: às cegas, com pistas e final; decisões 200–207). Código, M3 e bucket aplicados com o OK do Régis, tudo commitado e enviado (CI e Vercel verdes até `5444d6d`). **A suíte completa (8-A2 + 8-A3) foi rodada em 30/11/2026 sobre `5444d6d`** (19:47 a 21:58, Marcelo e Luan fora do sistema). A 8-A4 (agenda e visitas, migração M4b) não foi iniciada.

#### Suíte completa da 8-A2 + 8-A3 (rodada registrada de forma aberta)

| Camada | Aprovados | Falhas | Ignorados | Não rodados |
|---|---|---|---|---|
| Build | ok | — | — | — |
| Unitários | 2.302 (114 arquivos) | 0 | 0 | 0 |
| Integração | 704 | 1 | 0 | 0 |
| E2E | 786 | 1 | 19 | 4 |

**As duas falhas, as duas na área do desenho da proposta (3.6b), que a 8-A2 e a 8-A3 não tocam:**
- Integração: `propostas-desenho-pdf.test.ts`, "depois de enviar, mudar o tamanho do item NÃO muda o PDF da enviada": `ErroDesenhoIndisponivel` (imagem do desenho não carregou ao gerar o PDF).
- E2E (desktop): `propostas-desenho-ciclo.spec.ts:119`, "enviar: o PDF da enviada e a folha de produção…": a rota de produção respondeu 503 (mesma causa).
- Os 4 "não rodados" são as linhas 308–311 do log, as quatro seguintes do mesmo spec serial (revisão, comparação, comparação sem mudança, "a mexida na revisão…"); não rodaram por causa da falha anterior.

**Reexecução, sem editar nada (conexão conferida antes):** integração `propostas-desenho-pdf.test.ts` 13 de 13; E2E `propostas-desenho-ciclo.spec.ts` inteiro, desktop e celular, 12 de 12, **inclusive os 4 que não tinham rodado**. Totais finais, somando as reexecuções às falhas: unitários 2.302 de 2.302, integração 705 de 705, E2E 791 de 791 (mais 19 ignorados de propósito).

**Causa: não determinada: o código descarta o erro.** `carregarImagensDoDesenho` (`src/modules/propostas/pdf/gerar.tsx`) tenta duas vezes (10 s cada) e engole qualquer erro no `catch`; tempo esgotado, 404, 403, SHA diferente e falha ao gerar a URL assinada viram o mesmo 503. Indício: o E2E falhou em 13,1 s (o teste passa em 12 a 16 s), então **não foi tempo esgotado** (duas tentativas assim passariam de 20 s); foi falha rápida. Hipótese, **não provada**: queda curta de rede na máquina de teste (a suíte inteira levou 2 h 10 min). A mudança da 8-A3 no bucket foi só acréscimo (DWG em `TIPOS_EXTRAS_DO_BUCKET` e `removerObjetoOuFalhar`) e não recusa PNG nem JPG; a reexecução passou, o que torna um defeito determinístico improvável, mas não descarta causa intermitente. Pendências (a) e (b) abertas em `docs/PENDENCIAS.md`; o registro do tipo de erro entra na 8-A4 como commit próprio, com teste.

## 8-A4: agenda, visitas, confirmação pelo Marcelo e limite de fotos

### M4b `20261201000000_api_visitas` (APLICADA em 01/12/2026 com o OK do Régis; `migrate diff` vazio depois)

**Aditiva.** 24 colunas novas (anuláveis ou com padrão; só 5 são `NOT NULL`, todas com padrão), 4 tipos novos por `CREATE TYPE` (nenhum `ALTER TYPE ... ADD VALUE`: o `MotivoPerda` é uma TABELA de catálogo, não um enum, e o estado da confirmação é uma coluna própria, então o problema de usar o valor na mesma transação em que nasce não existe), 3 índices comuns, 2 chaves estrangeiras `RESTRICT`, 1 índice único PARCIAL e 8 `CHECK` (esses dois últimos só existem no SQL; o `prisma migrate diff` não os mostra). Nenhuma tabela nova (RLS e privilégios já cobrem as existentes).

- `EventoAgenda`: `origem` (padrão MANUAL), `chaveApiId`, `confirmacao`, `codigoConfirmacao`, `expiraEm`, `lembreteConfirmacaoApos`, `lembreteConfirmacaoEnviadoEm`, `confirmadaEm`, `confirmadaVia`, `decididaPorId` (quem confirmou ou recusou: o usuário da tela, ou o dono do telefone informado pelo agente), `decididaTelefone`, `motivoRecusa`, `statusAtualizadoEm`, `presencaConfirmadaEm` e a preparação do Google (`eventoExternoId`, `eventoExternoSincronizadoEm`). Único parcial: `codigoConfirmacao` entre as `PENDENTE` vivas. `CHECK`: confirmação só em evento do agente; pendente exige código e prazo; código com 4 a 8 caracteres de `[A-HJ-KM-NP-Z2-9]` (sem 0, O, 1, I, L, maiúsculas); motivo de recusa só em visita recusada.
- `Feriado.bloqueiaVisitaAgente` (padrão false): a migração liga em todo `FERIADO` (75 linhas) e no Carnaval, deixa as férias de fornecedores desligadas (decisão 193) e insere 4 linhas de Carnaval (sábado a quarta de cinzas): 2027 06/02 a 10/02 (dito pelo Marcelo); 2028 26/02 a 01/03, 2029 10/02 a 14/02 e 2030 02/03 a 06/03 (calculados: sábado = Páscoa − 50 dias, quarta de cinzas = Páscoa − 46; para o Marcelo conferir).
- `Usuario.telefone` (celular do responsável; hoje não existe campo de telefone de usuário).
- `ConfiguracaoEmpresa`: `almocoInicio`/`almocoFim` (UPDATE para 11:30 e 13:30 só onde vazio), `visitaPassoMin` 60, `visitaAntecedenciaMin` (vazio = dia útil seguinte), `visitaFolgaMinimaMin` 120, `limiteFotosPedido` 6; `CHECK` de faixa (fotos 1 a 30, folga 0 a 1440, passo 15 a 480, antecedência ≥ 0).
- `MotivoPerda`: `INSERT ... ON CONFLICT (nome) DO NOTHING` de "Não atendemos" (ativo, no fim da lista); nenhum motivo atual é apagado nem renomeado.

#### SQL de volta

Arquivo `m4b-volta.sql` (cópia abaixo). Só desfaz a estrutura e as linhas que a migração criou; os dados que o sistema gravar depois nas colunas novas (visitas pendentes, telefones, configurações) se perdem. O "Não atendemos" só sai se nenhum projeto ou proposta o usou. O último `DELETE` só vale se a migração tiver sido aplicada por `db:deploy`.

```sql
BEGIN;
DELETE FROM "Feriado" WHERE "nome" = 'Carnaval (sábado a quarta-feira de cinzas)' AND "tipo" = 'OUTRO' AND "data" IN (DATE '2027-02-06', DATE '2028-02-26', DATE '2029-02-10', DATE '2030-03-02');
DELETE FROM "MotivoPerda" m WHERE m."nome" = 'Não atendemos'
  AND NOT EXISTS (SELECT 1 FROM "Projeto" p WHERE p."motivoPerdaId" = m."id")
  AND NOT EXISTS (SELECT 1 FROM "Proposta" q WHERE q."motivoPerdaId" = m."id");
ALTER TABLE "ConfiguracaoEmpresa" DROP CONSTRAINT "ConfiguracaoEmpresa_antecedencia_visita_ck";
ALTER TABLE "ConfiguracaoEmpresa" DROP CONSTRAINT "ConfiguracaoEmpresa_passo_visita_ck";
ALTER TABLE "ConfiguracaoEmpresa" DROP CONSTRAINT "ConfiguracaoEmpresa_folga_visita_ck";
ALTER TABLE "ConfiguracaoEmpresa" DROP CONSTRAINT "ConfiguracaoEmpresa_limite_fotos_ck";
ALTER TABLE "EventoAgenda" DROP CONSTRAINT "EventoAgenda_motivo_recusa_ck";
ALTER TABLE "EventoAgenda" DROP CONSTRAINT "EventoAgenda_codigo_formato_ck";
ALTER TABLE "EventoAgenda" DROP CONSTRAINT "EventoAgenda_pendente_tem_codigo_e_prazo_ck";
ALTER TABLE "EventoAgenda" DROP CONSTRAINT "EventoAgenda_confirmacao_so_do_agente_ck";
DROP INDEX "EventoAgenda_codigoConfirmacao_pendente_key";
ALTER TABLE "EventoAgenda" DROP CONSTRAINT "EventoAgenda_decididaPorId_fkey";
ALTER TABLE "EventoAgenda" DROP CONSTRAINT "EventoAgenda_chaveApiId_fkey";
DROP INDEX "EventoAgenda_statusAtualizadoEm_idx";
DROP INDEX "EventoAgenda_confirmacao_expiraEm_idx";
DROP INDEX "EventoAgenda_origem_inicio_idx";
ALTER TABLE "Usuario" DROP COLUMN "telefone";
ALTER TABLE "Feriado" DROP COLUMN "bloqueiaVisitaAgente";
ALTER TABLE "EventoAgenda"
  DROP COLUMN "statusAtualizadoEm", DROP COLUMN "presencaConfirmadaEm", DROP COLUMN "origem", DROP COLUMN "motivoRecusa",
  DROP COLUMN "lembreteConfirmacaoEnviadoEm", DROP COLUMN "lembreteConfirmacaoApos", DROP COLUMN "expiraEm",
  DROP COLUMN "eventoExternoSincronizadoEm", DROP COLUMN "eventoExternoId", DROP COLUMN "decididaTelefone",
  DROP COLUMN "decididaPorId", DROP COLUMN "confirmadaVia", DROP COLUMN "confirmadaEm", DROP COLUMN "confirmacao",
  DROP COLUMN "codigoConfirmacao", DROP COLUMN "chaveApiId";
ALTER TABLE "ConfiguracaoEmpresa"
  DROP COLUMN "visitaPassoMin", DROP COLUMN "visitaFolgaMinimaMin", DROP COLUMN "visitaAntecedenciaMin",
  DROP COLUMN "limiteFotosPedido", DROP COLUMN "almocoInicio", DROP COLUMN "almocoFim";
DROP TYPE "MotivoRecusaVisita";
DROP TYPE "ViaConfirmacaoVisita";
DROP TYPE "SituacaoConfirmacaoVisita";
DROP TYPE "OrigemEventoAgenda";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261201000000_api_visitas';
COMMIT;
```

#### Validação BEGIN/ROLLBACK no banco compartilhado (01/12/2026)

- `prisma migrate diff` somente leitura: banco × schema ANTIGO = migração vazia; banco × schema NOVO = só `CREATE TYPE`, `ADD COLUMN`, `CREATE INDEX` e `ADD CONSTRAINT` (33 instruções, nenhum `DROP`, nenhum dado tocado); o SQL da migração é esse mais as regras só do SQL e os dados.
- Aplicou sem erro (32 a 150 ms). 24 colunas novas; só 5 `NOT NULL`, todas com padrão. Os 4 eventos existentes viram MANUAL, sem confirmação nem chave; contagens iguais. 75 feriados `FERIADO` bloqueiam o agente, férias de fornecedores não; 4 linhas de Carnaval entraram (sábado a quarta, conferido por dia da semana); o motivo "Não atendemos" existe uma vez e nenhum motivo atual mudou; a configuração ficou com almoço 11:30–13:30, passo 60, antecedência vazia, folga 120 e 6 fotos.
- Regras testadas dentro da transação (cada uma com `SAVEPOINT`): pendente do agente com código e prazo aceita; confirmação em evento MANUAL, pendente sem código ou sem prazo e motivo de recusa em pendente recusados (23514); códigos com 0, O, 1, I, L, minúscula, curto demais ou longo demais recusados (23514); segundo pendente com o mesmo código recusado (23505), mas o mesmo código em visita confirmada, em pendente excluída ou outro código aceitos; chave de API e usuário inexistentes recusados (23503); as duas chaves estrangeiras novas são `RESTRICT`; limites de fotos (0 e 31), folga (−1), passo (5) e antecedência (−5) recusados (23514).
- RLS ligado em todas as tabelas (zero sem RLS); `anon` e `authenticated` sem privilégio em nenhuma tabela.
- Aplicar e desfazer com o SQL de volta deixa colunas, índices, restrições, tipos e contagens IDÊNTICOS aos de antes; depois do ROLLBACK o banco está exatamente como estava e sem sobras de teste.

#### Aplicação

`npm run db:deploy` aplicou a migração; `prisma migrate diff` banco × schema ficou vazio. Conferência no banco: 75 `FERIADO` e 14 `OUTRO` (os 10 Carnavais de segunda e terça que já existiam mais os 4 novos) com a marca ligada, motivo "Não atendemos" ativo (ordem 9), almoço 11:30–13:30, passo 60, folga 120, 6 fotos, os 4 eventos existentes como MANUAL. Consumidores de feriado conferidos antes: só o tipo `FERIADO` desconta dia útil (`datasDeFeriado`, `ehDiaUtil`, `horariosLivresDoDia`, `anosSemCalendario`); o Carnaval como `OUTRO` só gera um aviso de texto na agenda interna (`avisosDoAgendamento`), então nenhum prazo de obra, dia útil ou instalação mudou.

### Estado atual da 8-A4 (para a retomada; atualizado em 02/12/2026)

**(Histórico de 02/12: construída, sem revisão sênior; a revisão foi feita em 06/12, ver "Fechamento da 8-A4" no fim.)** O Régis está em 84% do limite semanal: a revisão em três passes, a suíte completa e o relatório final ficam para depois do reinício (**domingo 06/12/2026, 5h**). O `verificar` e a Vercel de cada commit são conferidos pelo Régis.

#### O que está feito (commits em `main`, do mais antigo ao mais novo)

| Bloco | Commit | O que entregou |
|---|---|---|
| Contrato e simulador | `09c3c7a`, `b2bffca`, `79a7fe1` | YAML (diferenças 12 a 22), `docs/API.md`, simulador com visitas em memória, regra de confirmar/recusar por estado, marca d'água do `atualizadasDesde`; decisões 208 a 214 |
| B1, catch do PDF | `56ccbe1` | o 503 do PDF do desenho registra motivo, tipo do erro e status HTTP (pendência (a) da 8-A3) |
| M4b | `55a5adb` | migração `20261201000000_api_visitas` APLICADA (24 colunas, 4 tipos, índice único parcial do código, 8 CHECK; feriados e Carnaval 2027 a 2030 com a marca de bloqueio; motivo de perda "Não atendemos"); SQL de volta e validação na seção M4b acima |
| B2, domínio puro | `339b3f5` | `janelas-visita.ts`, `reserva-visita.ts`: janelas (almoço, dia útil seguinte, folga de 2 h, bloqueios, ano sem calendário), prazo e lembrete da reserva, código, estado visto pelo agente |
| B3, serviços | `fe6cfce` | `servico-visitas.ts` (disponibilidade, reservar sob bloqueio, listar, alterar, lembrete) e `confirmacao-visita.ts` (confirmar e recusar, comum à API e à tela; `NAO_ATENDEMOS` encerra o pedido nas condições da decisão 213/214) |
| B4, rotas | `e0f236d` | as 7 rotas de `/api/v1`, varredura de dado mínimo, teste de integração `api-visitas.test.ts`; decisão 215 |
| B6, fotos | `5bb5a58` | `LIMITE_DE_FOTOS` (6, configurável) nos dois passos; PENDENCIAS: uma visita aberta por projeto |
| B7, expiração | `c87642f` | `/api/cron/visitas` + `.github/workflows/visitas-pendentes.yml` (de hora em hora, seg a sex, 07:07 a 19:07 de Brasília) + rede de segurança no cron diário; bloco `src/lib/cron` |
| B5, telas | `7d029a3` | ficha da visita (código, prazo, Confirmar visita, Horário indisponível, Não vamos atender; só Dono e Escritório), "Vencida" na hora, `.ics` provisório, Integrações (celular do responsável, agenda e fotos do agente), Feriados e bloqueios de agenda; decisão 216 |
| Ajuste de consumo | `780271f` | exclusão lógica da visita do agente e edição de horário pelo formulário comum atualizam `statusAtualizadoEm`; a excluída aparece como CANCELADA em `atualizadasDesde`; decisão 219 |

**Verificações já rodadas (sem a suíte completa):** unitários 2.423 de 2.423 (122 arquivos), typecheck e lint limpos, build de produção, integração da área da API e das visitas (`api-visitas` 23, `api-fotos-limite` 6, `visitas-expiracao` 5, `visitas-tela-e-config` 7, `visitas-edicao-exclusao` 5, `api-anexos` 32, `api-v1-conformidade` e `api-v1-nucleo` verdes) e E2E das telas tocadas (`integracoes`, `agenda`, feriados, `visita-confirmacao`: 8 de 8). Todos limpam o banco depois e devolvem a configuração do dono (conferido: nenhuma sobra "Int Vis", "E2E Vis" nem chave de teste; responsáveis do agente intactos).

#### O que FALTA (nesta ordem, depois do reinício)

1. **Revisão sênior em três passes** (padrão da RM Code: cópia congelada, passada às cegas, passada com pistas, passada final sobre as correções), sobre os commits `09c3c7a` a este. Pontos para pôr nas pistas: (a) **uma visita aberta por projeto** (PENDENCIAS: duas reservas pendentes do mesmo projeto não são bloqueadas); (b) a **edição de horário pelo formulário comum não reabre a confirmação** nem renova o prazo (PENDENCIAS); (c) o **fuso e a virada do dia** na folga de expediente e no prazo da reserva; (d) **concorrência**: ordem das travas (`agenda-visitas` depois a visita; confirmar só a visita; foto: envio depois projeto), confirmar x expirar, `atualizadasDesde` com mais de 200 e empates na marca d'água; (e) `NAO_ATENDEMOS` (condições, tarefas do agente canceladas, motivo reativado) e o reflexo nos indicadores do funil (não foram tocados: o lead encerrado conta como perdido); (f) dado mínimo (`telefone` só em visita do agente, nada de valor, documento ou endereço) e o log sem dado de cliente; (g) a regra de papel `DECISOES_SEM_CAMPO` e a matriz de ações; (h) o workflow do GitHub e os segredos.
2. **Suíte completa** (build, unitários, integração, E2E), **só quando o Régis avisar** que o Marcelo e o Luan estão fora do sistema, sobre o commit já revisado; registrar o resultado de forma aberta (como na 8-A2 + 8-A3), inclusive falhas transitórias do desenho da proposta e da rede da máquina de teste.
3. **Relatório final da 8-A4** nesta seção: diferenças em relação ao plano aprovado, a revisão (achados e correções por passada, cada defeito com teste que falha sem a correção), a suíte e as pendências que sobrarem; conferir que `docs/DECISOES.md`, `docs/PENDENCIAS.md`, `docs/APRENDIZADOS.md` (seção da 8-A: Vitest só pelo PowerShell, mock de `next/cache` com `unstable_cache`, E2E: `alertdialog`, índice único parcial e códigos únicos nos testes) e o CLAUDE.md estão em dia.

#### O que depende do Régis ou do Marcelo (não bloqueia a revisão)

- **Segredos do GitHub** (nunca por chat nem em arquivo): `PONTUAL_URL` (endereço público do Pontual, sem barra no fim) e `CRON_SECRET` (o MESMO valor da Vercel). Sem eles o workflow só avisa e sai; o sistema continua correto (a reserva vencida nunca bloqueia horário).
- **Celular do Marcelo** em Configurações > Integrações (o número do WhatsApp do agente é recusado); o agente só consegue confirmar por WhatsApp depois disso.
- Ao Marcelo: feriados bloqueiam o agente por padrão; conferir o Carnaval de 2028 a 2030; a folga de 2 h de expediente.
- O agente precisa se ajustar ao contrato (lista em PENDENCIAS, "Agente"): estados novos, `CONFIRMAR_PRESENCA`, confirmar e recusar com o código, `atualizadasDesde`, lembrete, `LIMITE_DE_FOTOS`.

### Fechamento da 8-A4 (06/12/2026)

**Entregue:** agenda e visitas da API v1 (disponibilidade, reserva pendente com código e prazo, confirmar e recusar por WhatsApp e pela tela, expiração calculada na leitura e job, `atualizadasDesde`, fotos com limite, telas, Integrações, feriados e bloqueios), blocos B1 a B7, decisões 208 a 219; migração M4b aplicada.

**Revisão sênior em três passes** (subagentes de contexto limpo, cópia congelada fora do repositório e sem `.env`, apagada ao fim): passada 1 às cegas, passada 2 com as pistas do Régis, passada 3 só sobre o diff das correções. Achados e correções (decisão 220), em quatro commits `2cc30af`, `897ac25`, `436e3d7`, `6b8c66c`:
- **Alto:** ações manuais da agenda (editar, mudar situação, excluir) mexiam na visita do agente sem a trava e sem regra (projeto, cliente, tipo, horário e situação de reserva pendente). Corrigido (`motivoDeBloqueioDaAcaoManual`, teste unitário que falha sem ela).
- **Alto/médio:** confirmar e recusar pela tela moviam o funil sem permissão sobre o projeto e a mensagem "pedido encerrado" lia o projeto depois (errada se já estava perdido); corrida de fase virava 500 na API; remarcar pelo agente valia para projeto adiantado; código da visita aparecia a quem não decide. Corrigidos.
- **Médio/baixo:** reserva dupla por pedido (409 `VISITA_JA_ABERTA`, no contrato), horário com segundos, teto da lista, relógio do banco, bloqueio de agenda longo derrubando a consulta, `curl` do workflow, "vencida" divergente em duas leituras. Corrigidos.
- **Passada 3:** nenhum crítico nem alto; um médio (edição de horário sem a trava da agenda de visitas, corrigido em `6b8c66c`) e baixos aceitos em PENDENCIAS ("Aceitos da revisão sênior da 8-A4").

**Verificado nesta rodada:** typecheck e lint limpos e **suíte UNITÁRIA inteira: 2.435 de 2.435** (124 arquivos) antes de cada push.

**NÃO foi provado:** os testes de integração novos (POST: segundos, visita única, visita da equipe, corrida) foram escritos e **não executados**; **não foram rodadas** a suíte de integração nem a E2E nem a suíte completa (só com o aval do Régis); sem teste de integração das ações manuais em visita do agente, da tela sem permissão de projeto e de `moverFaseSegura`. Nada disto foi conferido no `verificar` do GitHub nem na Vercel (sem `gh` nem CLI): a conferência fica com o Régis. Um teste novo que "falha sem a correção" só está provado onde é unitário.

**Consumo:** não leio o limite daqui; o Régis informa pelo `/usage`.

**Falta:** suíte completa, com o aviso do Régis de que Marcelo e Luan estão fora; segredos do GitHub e celular do responsável (lista acima).

### Aceite da 8-A4 com quatro pendências (06/12/2026, depois do fechamento acima)

O Régis aceitou a 8-A4 pedindo quatro coisas antes da suíte completa. Resultado:

**1. Testes de integração que faltavam** (novo `tests/integration/visitas-revisao-8a4.test.ts`, 10 testes; mais um em `api-visitas.test.ts`). **Prova de que falham sem a correção** (reverti localmente a linha, rodei, restaurei a partir de cópia e conferi `git status` limpo em `src`):
- (a) regra das ações manuais (tirar os dois `if (bloqueio) throw` de `eventos.ts`): FALHAM os dois testes de editar e de mudar situação; (a) trava (tirar os `travarVisita`): FALHA o teste de espera do bloqueio; só a trava da agenda (`travarAgendaDeVisitas` da edição): FALHA o mesmo teste. Excluir só prova a TRAVA, não uma recusa: excluir reserva pendente é permitido de propósito (decisão 219).
- (b) sem passar `podeAlterarProjeto` em `confirmacao.ts`: FALHAM confirmar e recusar pela tela. **Interpretação, para o Régis conferir:** sem a permissão de editar projeto a visita É confirmada ou recusada (decisão 220), só não se move o funil nem se encerra o pedido, e a mensagem diz isso; não é recusa da ação. Se a intenção era recusar a ação inteira, é uma linha.
- (c) sem `moverFaseSegura`: FALHA o teste de INDISPONIVEL (503) e de transação desfeita. (d) sem a checagem de fase no REMARCAR: FALHA "PATCH REMARCAR segue o POST". (e) sem o teto: FALHA o teste do 422. (f) sem `reservaNaoVencida`: FALHAM as duas leituras (próxima visita e painel).

**2. Integração só da área** (agenda, api-visitas, visitas, visitas-edicao-exclusao, visitas-expiracao, visitas-tela-e-config, mais o arquivo novo): **7 arquivos, 68 testes verdes**, sem sobra de registro "Int" e com a configuração real intacta. A primeira rodada achou **4 falhas que não eram dos testes novos**: (1) o Luan mudou a duração da visita de 60 para 90 min em 02/12 (Configurações) e três testes de `api-visitas` supunham 60 (decisão 121: teste nunca depende de registro editável pelo dono). Agora o teste LÊ a duração e usa dias próprios (a visita de 90 min sobrepõe janelas vizinhas); (2) um cenário de `visitas-edicao-exclusao` tinha visita CANCELADA ainda "pendente" (estado que o sistema nunca grava; cancelar zera a confirmação). O teste novo de remarcar tinha ocupado o mesmo dia da lista: movido.

**3. Passada final** (subagente de contexto limpo, cópia congelada fora do repositório, sem `.env`, apagada), sobre `436e3d7^..306cdcd` (inclui a troca do `NOT` e o `6b8c66c`): **nenhum crítico, alto ou médio**; trava correta, ordem de bloqueio sem inversão (agenda antes da visita só onde há as duas; nenhum caminho pega a visita e depois a agenda), `reservaNaoVencida` cobre `confirmacao` nula e não colide com outro `AND`/`OR`. Baixos: **corrigido** pendente com `expiraEm` nulo no filtro; **corrigido** nota do simulador em `docs/API.md`; **aceitos:** editar compromisso comum para visita técnica não toma o bloqueio da agenda (a checagem de conflito já roda fora da transação, é anterior), painel comercial com mais de 20 visitas reais amanhã pode falhar o teste por `take: 20`, e `comTravaSegurada` usa espera fixa de 1,5 s (um falso positivo exigiria a ação demorar mais que isso antes do bloqueio; a prova por reversão acima mostra que ele falha sem a correção).

**4. Contrato desde o `7e95647`:** ver o resumo no relatório da resposta; último commit que mudou o contrato (`docs/api/openapi.yaml`, `docs/API.md`, simulador): `5c1f791`.

**Verificações:** typecheck limpo, lint sem a pasta local `.scratch-pdf` (exit 0) e suíte UNITÁRIA inteira, 2.435 de 2.435, antes do push. **Não rodei** E2E nem a suíte completa. **Lint geral:** não existe `npm run check`; o CI roda `npm run lint`, `typecheck`, `npm test` e `build`. `npm run lint` (= `eslint`) falha LOCALMENTE só por `.scratch-pdf` (25 erros e 4 avisos, pasta ignorada pelo git em `.git/info/exclude`, que o ESLint não respeita; no CI ela não existe); a forma que passa aqui é `npx eslint --ignore-pattern ".scratch-pdf/**"`.


### Suíte completa da 8-A4 (07/12/2026, código congelado em `ceec7ff`): NÃO está toda verde

Nenhum arquivo do repositório foi editado durante a rodada. Conexão com o banco conferida antes de cada etapa; contador de propostas (2016), contagens de Proposta, Projeto, Cliente e EventoAgenda e a configuração real (duração 90, almoço 11:30–13:30, passo 60, folga 120, fotos 6, 1 responsável do agente) iguais ao início; sem sobras "Int"/"E2E".

| Etapa | Início–fim | Passaram | Falharam | Ignorados | Não rodados |
|---|---|---|---|---|---|
| Unitários (124 arquivos) | 23:02–23:04 | 2.435 | 0 | 0 | 0 |
| Integração (59 arquivos) | 23:04–23:29 | 729 | 11 | 0 | 24 |
| E2E (build antes: 23:31–23:33) | 23:33–01:01 | 775 | 6 | 23 | 14 |

**Reexecução isolada, sem editar:** integração dos 5 arquivos (23:29–23:31) e E2E dos 3 specs (01:01–01:08, 30 passaram, 6 falharam, 4 ignorados, 14 não rodados): **as mesmas falhas, reprodutíveis**; logo não são instabilidade de tempo ou rede.

**Classificação: todas são TESTE DESATUALIZADO; nenhuma é defeito do produto da 8-A4.**
- **Modelo de etapas** (integração `obras-execucao` 6, `obras-lista` 4; `obras-chamados` e `obras-relatorios` com 24 testes não rodados porque o `beforeAll` falhou; E2E `propostas` ciclo e `modelo-etapas`): em 02/12/2026 o dono trocou o modelo padrão (9 etapas) por um de 5; os testes procuram etapas que não existem mais.
- **Data fixa** (integração `financeiro-pagar`, recorrência com início no passado): o teste fixa "hoje é 20/11/2026" e espera o primeiro mês de outubro; a recorrência de hoje começa em novembro.
- **Configuração real** (E2E `configuracoes`, desktop e celular): o teste espera um telefone da empresa que o dono alterou.
- Mesma causa-raiz das quebras de duração da visita (60 para 90): teste dependente de dado editável (decisão 121; APRENDIZADOS).

**Conciliação com a base da 8-A3 (2.302 / 705 / 791):** unitários +133 (2.435); integração 729 passaram (+24 sobre 705, líquido das 11 falhas e dos 24 não rodados); E2E 775 passaram, 16 a menos que 791 porque 6 falharam e 14 não rodaram em cascata (specs em modo serial) e os 19 ignorados de propósito seguem ignorados.

**Os 24 de integração e os 14 de E2E "não rodados" NÃO contam como aprovados**; continuam não provados porque dependem do modelo de etapas/configuração antigos. **Não foi provado:** esses 38 testes, e a 8-A4 em si não tem falha própria em nenhum dos 1.230+ testes que rodaram em suas áreas (visitas, agenda, API v1).

**Decisão do Régis necessária:** autorizar a correção dos testes (ler o modelo de etapas e a configuração em vez de assumi-los) e uma nova rodada dos arquivos afetados. Pedido pelo Régis: parar sem corrigir. Registrados: decisão 221, pendência do pedido aberto e aprendizado.

### Rodada final da 8-A4 (07/12/2026): testes desatualizados corrigidos, zero falha e zero não rodado nos afetados

O Régis autorizou corrigir os testes (só `tests/`; nada em `src`, `prisma` nem nos documentos de contrato; configuração real e dado real intocados). **Diff:** 9 arquivos alterados e 1 novo, tudo em `tests/`.

**O que mudou, e como sem tocar a configuração real**
- **obras-execucao, obras-lista, obras-chamados, obras-relatorios (integração):** novo `tests/integration/modelo-etapas-teste.ts`. Cada arquivo cria o SEU modelo de etapas (nome com prefixo, mesmo formato da seed, 9 etapas, `padrao = false`) e `comModeloDeTeste(tx, id)` redireciona só `modeloEtapas.findFirst` dentro da transação do teste. **Escolhi criar o modelo próprio e não ler o ativo** porque só pode haver UM modelo padrão (índice único parcial): para o teste ser o padrão seria preciso mexer no real; e derivar o esperado do modelo ativo obrigaria a reescrever dezenas de asserções (o de 5 etapas nem tem entrega nem os dois gatilhos de pagamento). Nenhuma linha do modelo real é lida ou escrita. A `limpar` de cada arquivo apaga o modelo próprio por prefixo.
- **financeiro-pagar (integração):** a recorrência com início no passado deixou de fixar "20/11/2026"; o esperado sai do relógio real (mês anterior ao de hoje) até o horizonte calculado do relógio do teste com `mesesRecorrenciaAFrente` lido da configuração na hora. **Achado em `src/` (NÃO alterado, por ordem):** `criarContasAPagar` chama `gerarOcorrenciasDaRecorrencia` sem passar o "hoje" do contexto (usa o relógio real), enquanto o horizonte usa `ctx.agora`; em produção os dois são o mesmo relógio, então só aparece em teste. Registrado em PENDENCIAS.
- **E2E `configuracoes` (desktop e celular):** lê o telefone da configuração no `beforeAll` e confere que segue igual depois de salvar; nenhum número de telefone em arquivo, teste, documento ou log.
- **E2E `propostas` (ciclo) e `modelo-etapas` (renomear):** o esperado sai do modelo ativo lido na hora (`etapasDoModeloAtivo`, só leitura, em `tests/e2e/banco.ts`): quantidade e nome da primeira etapa, e a etapa que libera a parcela de entrega; o teste de renomear troca o nome da ÚLTIMA etapa do modelo atual e o `restaurarModeloDeEtapas` (que já existia) devolve o modelo. (Primeira tentativa falhou por uma barra invertida que faltou na regex; corrigida e reexecutada.)

**Resultados desta rodada (código de `src/` inalterado desde o `ceec7ff`)**

| Etapa | Início–fim | Passaram | Falharam | Ignorados | Não rodados |
|---|---|---|---|---|---|
| Unitários (124 arquivos) | 08:31–08:33 | 2.435 | 0 | 0 | 0 |
| Integração: 6 arquivos `obras-*` + `financeiro-pagar` (7 arquivos, inclui os 24 que não rodaram) | 08:34–08:36 | 109 | 0 | 0 | 0 |
| E2E: `configuracoes`, `modelo-etapas`, `propostas`, desktop e celular (inclui os 14 que não rodaram) | 08:47–08:54 | 50 | 0 | 4 | 0 |

Typecheck e lint de `tests/` limpos. Contador de propostas (2016), contagens e configuração real iguais ao início; sem sobras "Int" nem "E2E".

**Totais conciliados da 8-A4 (rodada completa em `ceec7ff` + esta rodada dos arquivos afetados)**
- **Unitários:** 2.435 de 2.435.
- **Integração:** na rodada completa, 729 passaram, 11 falharam e 24 não rodaram (764). Os 7 arquivos afetados (59 testes dos 5 que falharam mais os demais `obras-*` e `financeiro-pagar`) agora passam inteiros: 109 de 109, o que cobre os 11 falhos e os 24 não rodados. Os outros 52 arquivos passaram na rodada completa. **Total: 764 de 764 passam (729 + 35 recuperados); zero falha, zero não rodado.**
- **E2E:** na rodada completa, 775 passaram, 6 falharam, 23 ignorados, 14 não rodados (818). Nesta rodada, os 3 specs afetados dão 50 passaram e 4 ignorados, 0 falha e 0 não rodado: os 6 falhos e os 14 não rodados viraram passou. **Total: 795 passaram (775 + 20), 0 falharam, 0 não rodados, 23 ignorados.**
- **Comparação com a base da 8-A3 (2.302 / 705 / 791):** unitários +133 (testes novos da 8-A4); integração +59 (764 contra 705); E2E +4 (795 contra 791).

**Os 23 ignorados do E2E (a base tinha 19):** os 4 a mais NÃO são testes novos da 8-A4. São `test.skip` do próprio `modelo-etapas.spec.ts`, em 2 testes × 2 perfis (desktop e celular), que se ignoram sozinhos "se o dono personalizou o modelo de etapas" (`modeloDeEtapasEhOPadraoDaSeed`): desde 02/12 o dono tem um modelo de 5 etapas, então esses 4 passaram a ser ignorados por desenho. Os 19 de antes seguem os mesmos. (Esses 2 testes conferem a tela do modelo padrão da seed e continuam sem cobertura enquanto o modelo do dono for outro; ver PENDENCIAS.)

**Não provado:** os 4 ignorados acima; o horário de visita com a duração padrão de 60 min (a configuração real é 90, os testes leem o valor).
