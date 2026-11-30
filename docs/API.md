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

## Anexos grandes: envio em dois passos

A Vercel aceita no máximo 4,5 MB de corpo por requisição, e o base64 de um arquivo de 10 MB tem cerca de 13,4 MB. Por isso o arquivo sobe direto ao Storage:

1. `POST /projetos/{id}/anexos/envios` com `{nomeArquivo, mimeType, tamanhoBytes}` → devolve `{envioId, url, metodo: "PUT", cabecalhos, expiraEm}`.
2. O agente faz o `PUT` do arquivo na `url`, com os `cabecalhos` devolvidos.
3. `POST /projetos/{id}/anexos` com `{envioId}` (em até 15 minutos) → devolve `{anexoId}`.

Use uma `Idempotency-Key` diferente em cada passo. O tipo real é conferido pelo conteúdo (JPEG, PNG, WEBP, PDF, DWG; HEIC não é aceito). Até 10 MB por arquivo e 30 anexos do agente por projeto.

## Simulador (para o teste de integração do agente)

```
npm run api:simulada
```

Sobe `http://localhost:4010/api/v1` com os exemplos do YAML, **sem tocar em banco algum**. Chave de teste: `pnt_simtest2_SSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSS`. Ele aplica as mesmas regras gerais (Bearer, corpo estrito, `Idempotency-Key`, limite de 64 KB, erros no formato do contrato). `X-Simular-Erro: <status>` força o erro correspondente (400, 401, 403, 404, 409, 413, 422, 429, 500, 503). O envio de anexo em dois passos aponta a URL de envio para o próprio simulador.

Um teste (`tests/unit/api-v1-contrato.test.ts`) mantém o YAML, as rotas reais e o simulador sem divergência.

## O que o agente precisa ajustar (resumo)

1. Anexos: trocar a chamada única com `conteudoBase64` pelos três passos acima.
2. Conhecer `OBRA_CANCELADA` (transferir) e tratar valor de status desconhecido como "transferir".
3. Tratar 413 como definitivo, e usar `requisicaoId` nos relatos de erro.
4. Usar uma `Idempotency-Key` nova para cada pedido novo.
5. Opcional: chamar `GET /ping` ao iniciar para conferir chave, URL e relógio.

## Antes de ligar a API ao agente

Ver `docs/PENDENCIAS.md` (seção "Fase 8-A"): ajustar o agente ao contrato e criar a chave de produção. A antecedência mínima da visita, o limite de anexos por pedido e o Carnaval são perguntas abertas ao Marcelo (a API funciona sem a resposta, com um padrão seguro). Férias coletivas NÃO bloqueiam visita: só a equipe de instalação para; o Marcelo e o Luan seguem visitando.
