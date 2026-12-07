# API v1 do Pontual (agente de atendimento)

Guia curto. A fonte da verdade do contrato é [`docs/api/openapi.yaml`](api/openapi.yaml) (exemplos, esquemas, tabela de erros e a lista de diferenças em relação ao contrato provisório). O contrato provisório que o agente usou até aqui fica em `docs/api/referencia/openapi.provisorio.yaml`.

## O que é

Uma API REST (`/api/v1`) para o agente de atendimento (Tequinho) gravar no Pontual: cliente e projeto, resumo da conversa, fotos e documentos, e visitas. O agente roda fora do Pontual e **nunca recebe credencial do banco**: só uma chave de API com escopo próprio (`agente-atendimento`), que abre apenas as operações da API.

## Chave de API

- Criada pelo **Dono/Gestão** em Configurações > Integrações; aparece **uma única vez**. Só o hash fica no banco.
- A chave de produção entra no servidor do agente pelo caminho dele (variável `PONTUAL_API_KEY`). **Nunca** vai para chat, para arquivo do repositório ou para log.
- Desligar a chave na mesma tela faz a requisição seguinte receber 401. Chave expirada também.
- Cada chave tem limite de requisições por minuto (padrão 60) e anota o último uso e o último IP.

## Convenções

| Assunto | Regra |
|---|---|
| Autenticação | `Authorization: Bearer <chave>` |
| Escritas (`POST`, `PATCH`) | `Idempotency-Key` obrigatório (8 a 128 caracteres visíveis, sem espaço) |
| Repetição | mesma chave e mesmo corpo → **mesma resposta** (`Idempotent-Replayed: true`); corpo diferente → 422 `CHAVE_IDEMPOTENCIA_REUTILIZADA`; só respostas 2xx ficam guardadas (48 h) |
| Pedido novo | chave nova. Até 3 pedidos por conversa = 3 chaves = 3 projetos (nada sobrescreve o anterior) |
| Corpo | JSON de até 64 KB; campo desconhecido = 422; arquivo nunca vai no corpo |
| Limite | 60 requisições por minuto por chave, em janela fixa de 1 minuto (na virada pode passar de uma rajada de até o dobro); 429 com `Retry-After`. O IP que erra a chave 20 vezes no minuto passa a receber 429 nas tentativas inválidas, mas uma chave válida nunca é barrada pelo IP |
| Fuso | America/Sao_Paulo; datas e horas em ISO 8601 com `-03:00` |
| Identificador | todo retorno traz `X-Request-Id`; os erros trazem o mesmo valor em `requisicaoId` |
| Dado mínimo | nenhuma resposta traz valor, custo, margem, CPF, CNPJ nem endereço completo de cliente existente |

## Erros

Corpo: `{ "codigo": "...", "mensagem": "...", "requisicaoId": "..." }`. **O agente repete em 429 e 5xx e trata os demais como definitivos.** A tabela de códigos está no YAML (seção "Erros").

## Status do projeto e a conduta do agente

A busca por telefone (`GET /clientes`) devolve o status de cada projeto. O agente decide a conduta por ele:

| Status | Conduta |
|---|---|
| `EM_ANDAMENTO`, `INSTALADO`, `GARANTIA` | cliente com obra: **transferir** a uma pessoa |
| `PROPOSTA_ENVIADA` | já há atendimento de uma pessoa: **transferir** |
| `OBRA_CANCELADA` | obra aprovada e depois cancelada (pode haver valor a devolver): **transferir** |
| `LEAD`, `VISITA_AGENDADA` | pedido novo (o pedido em aberto já está registrado) |
| `CONCLUIDO`, `CANCELADO` | pedido novo (`CANCELADO` é o lead que não virou obra) |

> **O agente precisa conhecer `OBRA_CANCELADA` antes de a API ser ligada.** Um valor de status que ele não conhece derruba a busca inteira. Além disso, ele deve tratar qualquer valor desconhecido como "transferir a uma pessoa", nunca rejeitar a resposta.

Como o Pontual chega a cada valor (de `StatusProjeto` do sistema): `NOVO_LEAD` → `LEAD`; `VISITA_AGENDADA` → `VISITA_AGENDADA`; `ELABORANDO_PROPOSTA`, `PROPOSTA_ENVIADA` e `NEGOCIACAO` → `PROPOSTA_ENVIADA`; `APROVADO` e `EM_EXECUCAO` → `EM_ANDAMENTO` (ou `INSTALADO`, quando a etapa que marca o fim da instalação foi concluída); `CONCLUIDO` → `GARANTIA` enquanto a garantia vale (ou quando não há data) e `CONCLUIDO` depois; `PERDIDO` → `CANCELADO`; `CANCELADO` (obra aprovada cancelada) → `OBRA_CANCELADA`.

## Clientes e leads (8-A2)

**`GET /clientes?telefone=`** (só dígitos, 10 a 15): normaliza para E.164 brasileiro (com ou sem 55, com ou sem o 9 do celular, zero de tronco ignorado) e procura as formas com e sem o 9. Devolve o **mínimo**: `id`, **primeiro nome** e, de cada projeto, `id`, `titulo` e `status`. Nunca traz CPF, CNPJ, e-mail, endereço, sobrenome nem valor.
- `titulo`: nos pedidos registrados pelo agente é o produto; nos projetos **cadastrados pela equipe** (texto livre, que pode ter endereço ou valor) é só o **tipo de serviço** ("Janelas", "Box de banheiro") ou "Projeto".
- Até 20 clientes (os mais novos) e 20 projetos por cliente, com os que fazem o agente **transferir** (obra, garantia, proposta) sempre na frente.
- Telefone que não é brasileiro: lista vazia.

**`POST /leads`**: cria o cliente (ou reaproveita) e **um projeto novo** em `LEAD` (origem WhatsApp, ligado à chave), com linha do tempo (WhatsApp), tarefas e notificações. Cada `Idempotency-Key` diferente é um projeto novo; repetir a mesma devolve o mesmo resultado.
- **Mesmo telefone, outra pessoa:** primeiro nome equivalente (sem acento nem maiúsculas) = **mesmo cliente**; nome diferente = **cliente separado** ligado ao mesmo número, com aviso "Telefone compartilhado" na ficha. Nunca mescla por engano e nunca rejeita o lead.
- **Tarefas:** com `medidas` e visita: "Contatar com valor estimado antes da visita"; com `ORCAMENTO_SEM_VISITA`: "Montar proposta com as medidas e o material informados (conferir as medidas se fechar)"; `pedidoEspecial`: tarefa e notificação com o motivo (sem motivo: "não informado"), sem agendar nada.
- **Tolerância:** sábado e domingo em `preferenciaVisita.dias` são aceitos e anotados (nada é agendado). Continuam 422: estrutura inválida, campo desconhecido e telefone que não é brasileiro (`TELEFONE_INVALIDO`).
- **Limites:** `produto` até 160, `prazoDesejadoCliente` até 120, `observacoes` até 2.000 (o pedido inteiro fica nas observações do projeto, até 8.000; a linha do tempo mostra até 3.900 e avisa o corte).
- **Quem recebe:** as tarefas e as notificações vão para os responsáveis escolhidos em Configurações > Integrações (o primeiro é o responsável do projeto). **Lista vazia é configuração incompleta:** a tela não deixa criar a chave. Rede de segurança: se um lead chegar com a lista incompleta, ele **não se perde**: as notificações vão a todos os administradores ativos e o responsável do projeto fica em branco.

## Anexos grandes: envio em dois passos

A Vercel aceita no máximo 4,5 MB de corpo por requisição, e o base64 de um arquivo de 10 MB tem cerca de 13,4 MB. Por isso o arquivo sobe direto ao Storage:

1. `POST /projetos/{id}/anexos/envios` com `{nomeArquivo, mimeType, tamanhoBytes}` → devolve `{envioId, url, metodo: "PUT", cabecalhos, expiraEm}`.
2. O agente faz o `PUT` do arquivo na `url`, com os `cabecalhos` devolvidos.
3. `POST /projetos/{id}/anexos` com `{envioId}` (em até 15 minutos) → devolve `{anexoId}`.

Use uma `Idempotency-Key` diferente em cada passo. O tipo real é conferido pelo conteúdo (JPEG, PNG, WEBP, PDF, DWG; HEIC não é aceito). Até 10 MB por arquivo e 30 anexos do agente por projeto.

Limite de fotos por pedido: **6** (só JPEG, PNG e WEBP da chave do agente; PDF e DWG não contam). Passou: 422 `LIMITE_DE_FOTOS`, **definitivo** (o agente não reenvia, avisa o cliente e segue). Conferido no passo 1 e, de forma definitiva, no passo 3.

## Visitas: reserva pendente e confirmação pelo Marcelo (8-A4)

A visita que o agente cria **nasce `PENDENTE_CONFIRMACAO`**: o horário fica reservado (some da disponibilidade para qualquer outra conversa) até o Marcelo confirmar ou recusar, ou até `expiraEm`. Fluxo do agente:

1. `GET /agenda/disponibilidade` → janelas livres (segunda a sexta, almoço 11h30–13h30, só a partir do dia útil seguinte, com ao menos 2 h de expediente até o início, sem feriado nem bloqueio de agenda como o Carnaval).
2. `POST /visitas` → devolve a visita pendente com `codigoConfirmacao` (5 caracteres) e `expiraEm`.
3. O agente manda o resumo ao Marcelo com o código. Se `lembreteConfirmacaoApos` chegar e ele ainda não respondeu, manda o lembrete e marca com `POST /visitas/{id}/lembrete-confirmacao-enviado`.
4. O Marcelo responde "OK <código>" ou "NAO <código>": o agente chama `POST /visitas/{id}/confirmar` ou `/recusar` com `{codigo, remetenteTelefone}` (telefone do Marcelo, só dígitos, com 55; o número do agente é recusado). Recusar aceita `motivo`: `HORARIO_INDISPONIVEL` (padrão; o projeto não muda; reoferecer horários) ou `NAO_ATENDEMOS` (**encerra o pedido**: o projeto vai para "Perdido" com o motivo "Não atendemos", só se estiver no início do funil, sem proposta e sem outra visita aberta; na visão do agente o projeto passa a `CANCELADO`; não reoferecer horário; a equipe pode reabrir pela tela).
5. O Marcelo também pode confirmar ou recusar pela tela do Pontual. O agente descobre **por consulta**: `GET /visitas?origem=AGENTE_WHATSAPP&atualizadasDesde=<data e hora>` mostra o que mudou (confirmada, recusada, vencida) e o agente avisa o cliente. Não há webhook.

| Estado | Significado |
|---|---|
| `PENDENTE_CONFIRMACAO` | horário reservado, aguardando o Marcelo |
| `CONFIRMADA` | o Marcelo confirmou (ou a equipe marcou à mão) |
| `RECUSADA` | o Marcelo recusou (`motivoRecusa`) |
| `EXPIRADA` | o prazo venceu; calculado na leitura, nunca bloqueia horário |
| `CANCELADA` / `REALIZADA` | como o nome diz |

**O que cada operação faz em cada estado:** `confirmar` numa visita já `CONFIRMADA` (por qualquer via, com código e remetente certos) devolve **200 com a mesma visita**; `confirmar` em visita recusada, cancelada ou realizada é 409 `VISITA_NAO_PENDENTE`, e em visita expirada é 409 `VISITA_EXPIRADA`; `recusar` em visita já confirmada, cancelada ou realizada é 409 `VISITA_NAO_PENDENTE` (e `recusar` de novo uma já recusada devolve a mesma visita, 200, **só se o `motivo` for o da recusa original**; com motivo diferente é 409 `VISITA_NAO_PENDENTE`). Remetente e código errados vêm antes (403 e 422). Atenção: `HORARIO_INDISPONIVEL` aparece em dois lugares diferentes: como **código de erro** 409 do `POST /visitas` (o horário foi ocupado) e como **valor do `motivo`** da recusa (o Marcelo não pode nesse horário).

**Acompanhamento sem webhook:** `GET /visitas?atualizadasDesde=` devolve até 200 visitas em ordem de `statusAtualizadoEm`. Cancelar, realizar, remarcar ou mudar a duração pela agenda, e **excluir** a visita (que aparece como `CANCELADA`), também atualizam `statusAtualizadoEm`. O agente avança a marca d'água até o último `statusAtualizadoEm` recebido e consulta de novo (o filtro é inclusivo: a última visita volta; trate por `id` e `status`).

**Revisão sênior (06/12/2026):** uma só visita aberta por pedido (segunda reserva no mesmo pedido: 409 `VISITA_JA_ABERTA`; a vencida não conta; remarque ou cancele a atual); `inicio` e `fim` sem segundos; `REMARCAR` só para pedido no início do funil (como o `POST`; senão 422); `GET /visitas` com mais de 1.000 candidatas é 422 (restrinja por `data` ou `status`). **O simulador não reproduz** o teto nem a regra de `REMARCAR` por fase do pedido (ele não modela o funil), e a regra de visita já aberta só vale para as visitas que ele mesmo reservou (as de exemplo, semeadas, não contam): não espere esses casos na integração com o simulador.

A reserva dura até o **fim do expediente do dia útil seguinte** ao pedido e **nunca passa do início da visita**. `PATCH /visitas/{id}`: `REMARCAR` volta a visita a pendente com **novo código e novo prazo** (a confirmação anterior deixa de valer), `CANCELAR` libera o horário, `CONFIRMAR_PRESENCA` registra a confirmação de presença **do cliente** (não é a confirmação do Marcelo). Erros novos: `CODIGO_INVALIDO` (422), `VISITA_NAO_PENDENTE` (409), `VISITA_EXPIRADA` (409), `REMETENTE_NAO_AUTORIZADO` (403). Só visitas criadas pela chave do agente (outra visita = 403).

## Simulador (para o teste de integração do agente)

```
npm run api:simulada
```

Sobe `http://localhost:4010/api/v1` com os exemplos do YAML, **sem tocar em banco algum**. Chave de teste: `pnt_simtest2_SSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSS`. Ele aplica as mesmas regras gerais (Bearer, corpo estrito, `Idempotency-Key`, limite de 64 KB, erros no formato do contrato). `X-Simular-Erro: <status>` força o erro correspondente (400, 401, 403, 404, 409, 413, 422, 429, 500, 503). O envio de anexo em dois passos aponta a URL de envio para o próprio simulador. **Visitas:** o simulador guarda as visitas em memória e segue o fluxo pendente → confirmar/recusar/vencer. Responsável fictício autorizado: `5522900000001`; `5522900000002` faz o papel do número do agente (recusado). Visitas semeadas: `cm3x9k2a70005abcd1234efgh` (pendente, código `K7M2P`), `cm3x9k2a70009abcd1234efgh` (pendente, `R4T9W`), `...0010` (confirmada), `...0012` (pendente, `H6B3Q`) e `...0013` (da equipe: 403 para o agente). Rotas só do simulador (com a chave de teste): `POST /simulador/visitas/{id}/expirar` (vence o prazo agora) e `POST /simulador/visitas/{id}/confirmar-pela-tela`. Diferenças assumidas: a reserva vale 24 h corridas e o simulador não aplica feriados, bloqueios, antecedência nem folga no `POST /visitas`.

Um teste (`tests/unit/api-v1-contrato.test.ts`) mantém o YAML, as rotas reais e o simulador sem divergência.

## O que o agente precisa ajustar (resumo)

1. Anexos: trocar a chamada única com `conteudoBase64` pelos três passos acima.
2. Conhecer `OBRA_CANCELADA` (transferir) e tratar valor de status desconhecido como "transferir".
3. Tratar 413 como definitivo, e usar `requisicaoId` nos relatos de erro.
4. Usar uma `Idempotency-Key` nova para cada pedido novo.
5. Opcional: chamar `GET /ping` ao iniciar para conferir chave, URL e relógio.
6. **Visitas (8-A4):** a visita nasce `PENDENTE_CONFIRMACAO` (textos ao cliente: "pré-agendada, aguardando confirmação"); `AGENDADA` não existe mais; `CONFIRMAR` do PATCH virou `CONFIRMAR_PRESENCA`; repassar "OK <código>" e "NAO <código>" do Marcelo para `confirmar` e `recusar`; consultar `GET /visitas?atualizadasDesde=` para avisar o cliente; mandar o lembrete ao Marcelo na hora de `lembreteConfirmacaoApos` e marcar; `recusar` com `NAO_ATENDEMOS` = pedido encerrado (o projeto aparece como `CANCELADO` em `GET /clientes`), não reoferecer horário.
7. **Fotos:** 6 por pedido; `LIMITE_DE_FOTOS` (422) é definitivo.

## Antes de ligar a API ao agente

Ver `docs/PENDENCIAS.md` (seção "Fase 8-A"): escolher na tela de Integrações quem recebe os pedidos do agente (o Marcelo), ajustar o agente ao contrato e criar a chave de produção. O Marcelo já respondeu: antecedência = dia útil seguinte, 6 fotos por pedido, Carnaval bloqueia o agente (decisão 208). O Régis também cadastra, na tela de Integrações, o celular de cada responsável (o número que confirma visita; nunca o do agente). Férias coletivas NÃO bloqueiam visita: só a equipe de instalação para; o Marcelo e o Luan seguem visitando.
