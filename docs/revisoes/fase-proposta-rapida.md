# Proposta rápida: relatório da fase (08/12/2026)

Pedido recorrente do Luan e do Marcelo: começar pela proposta e o sistema criar o cliente e o projeto com dados básicos; **só o nome é obrigatório**; completam o cadastro quando (e se) a proposta for aprovada. Decisões 228 a 234 (`docs/DECISOES.md`). **Sem migração.** Fluxo normal (cliente e projeto antes) intacto.

## O que mudou
- **Tela `/propostas/rapida`** (uma coluna, campos grandes, teclado de telefone, 390 px sem rolagem horizontal): nome (obrigatório), telefone, endereço e cidade da obra, produto/serviço. Botão "Proposta rápida" na lista de propostas e item no "+ Novo" (só para quem altera o Comercial com valores). Os botões "Nova proposta" da lista passaram a conferir `can`.
- **Uma transação** cria cliente (se novo), endereço da obra (se informado), projeto e rascunho da proposta, e abre o editor. Falha em qualquer ponto desfaz tudo, inclusive o número. **Quando o número é reservado:** na criação do rascunho, na mesma transação (decisão 222, contador intocado); transação que falha não gasta número; rascunho abandonado continua consumindo o seu (PENDENCIAS).
- **Caminhos únicos de criação** (nada de segundo caminho): `acharOuCriarClientePorTelefone` e `acharOuCriarEnderecoDeObra` (também usadas por `registrarLead`), `criarProjetoNaTransacao`, `criarRascunhoDeProposta`. Terceiro caso na rede de proteção da decisão 199.
- **Cliente repetido:** escolher sugestão = só projeto e proposta; com telefone vale "mesmo telefone + primeiro nome equivalente = mesmo cliente, nome diferente = cliente separado com aviso"; sem telefone sempre cliente novo, com UMA pergunta na tela (ajuste do dono). Só cliente ativo conta como o mesmo. Nunca mescla pelo nome.
- **Repetição de envio:** `envioId` + lock + auditoria; mesmo envio devolve a mesma proposta.
- **Selo "Cadastro incompleto"** derivado (sem coluna) **só nas fichas** do cliente e do projeto, e **lembrete amigável ao aprovar** com atalhos (nunca bloqueia). **Decisão do dono: nada nas listas por enquanto** (contagem real de 08/12/2026: 8 de 10 clientes e 4 de 6 projetos).
- **Auditoria** com `origemOperacao: "PROPOSTA_RAPIDA"` em cliente, endereço, projeto e proposta.

## O que NÃO mudou
Numeração e contador de propostas; regras de aprovação, parcelas, margem e relatórios; PDF e folha de produção (campos vazios já somem, goldens intactos); comportamento do lead do agente, do formulário de projeto e de "Nova proposta" (extração mecânica, provada pelos testes de lead, de paridade e de propostas); nenhum relatório, painel, tarefa, notificação ou follow-up muda (o projeto nasce sem tarefa; o follow-up só nasce ao enviar).

## Verificações pedidas no Bloco 0 e nos ajustes
- **Cabeçalho (ajuste 3):** numa proposta criada só com o nome, nome, telefone e endereço do cabeçalho são editáveis no rascunho e persistem; o WhatsApp só aparece com telefone e usa o telefone do cabeçalho (E2E). Achado anterior à fase: o telefone sai como o cadastro o guarda (`+55…`), igual ao fluxo normal.
- **Origem vazia, fase e relatórios:** origem vazia é caso suportado; fase "Elaborando proposta" já era o resultado de criar proposta num projeto sem visita. **Efeito conhecido, agora mais relevante (ajuste 4):** o funil conta "chegou à visita" por fase posterior, então a proposta rápida (que pula a visita por desenho) infla a conversão da visita (PENDENCIAS).
- **Permissões:** `criar/proposta` e `criar/projeto` na ação; `criar/cliente`, `ver/cliente` e `criar/endereco` conferidos dentro da transação quando a escrita ou leitura acontece. Campo nunca usa.

## Revisão sênior (3 passes, subagentes de contexto limpo, clone congelado sem `.env`)
Nenhum achado crítico ou alto em nenhum passe. Corrigidos (cada um com teste que falha sem a correção; provado rodando os testes contra o `src` anterior): cliente inativo reaproveitado pelo telefone; replay devolvendo proposta excluída; endereço travado enviado; usar cliente sem poder ver Clientes; nome revalidado com cliente escolhido; rótulo do campo apontando para `span`; aviso de telefone compartilhado ignorando cadastro arquivado; aviso e mensagem vazando a existência do telefone para quem não vê Clientes; selo do projeto em projeto encerrado; aviso ao reaproveitar cadastro; `aria-live` e `aria-describedby`. Defeito próprio pego pelo teste antes da revisão: busca do nome equivalente falhava com hífen e "Sobrenome, Nome". Falsos alarmes: extração do `registrarLead` idêntica; contador devolvido "sem condição" nos testes de integração é o padrão documentado. Detalhe na decisão 234.

## Suíte completa (08/12/2026, uma vez, no código congelado 27e9f33, equipe fora do sistema)
Antes: `npm run banco:latencia` = **SEGUIR** (conexão nova na 5432, mediana 123 ms, p95 131 ms; a 6543, 117 ms). Rodada de 17:02 às 18:44, em sequência.

| Etapa | Resultado | Base da 3.6c (07/12/2026) |
|---|---|---|
| Typecheck, lint e build | limpos | limpos |
| Unitários | **2.595 verdes** (131 arquivos) | 2.572 (+23) |
| Integração | **815 verdes** (62 arquivos) | 783 (+32: 31 do `proposta-rapida.test.ts` e 1 do terceiro caso da paridade) |
| E2E | **827 verdes, 2 falhas, 23 ignorados de propósito** | 811 verdes, 23 ignorados (+18 do spec novo: 9 testes × 2 projetos; 829 esperados, 827 + 2 falhas) |

**As 2 falhas (nada corrigido): `visita-confirmacao.spec.ts:167`, "o Escritório vê os botões; o Campo vê o painel mas NÃO os botões", desktop e celular. Classificação: instabilidade de tempo do TESTE, anterior à fase e já registrada** (PENDENCIAS, "visita-confirmacao instável por tempo"). Erro: `locator.fill` esperou 30 s por "Usuário" na tela de login: depois do `clearCookies`, o `/login` redireciona ao painel porque o Escritório ainda está logado (o print mostra o painel). Reexecução isolada: desktop passou; celular falhou 2 de 2. Como no commit-base (`419b9cd`) o teste passou nas duas, **não bastou chamar de instabilidade: investiguei.** Causa: toda resposta autenticada devolve `Set-Cookie` da sessão e os prefetches de rotas (`/agenda`, `/relatorios/vendas`, `/financeiro`…) ainda em voo recolocam o cookie DEPOIS do `clearCookies`. Experimento (6 ciclos "entrar, abrir a agenda, limpar cookies, abrir /login" com um usuário comum): no código desta fase, desktop 2 e celular 3 de 6 caíram em `/`; **no commit-base, desktop 2 e celular 5 de 6**, ou seja, a corrida já existia e não piorou. **Corrigida depois, só em código de teste (08/12/2026, `0e6270e`):** `entrarComo` (`tests/e2e/ajudantes.ts`) agora sai para `about:blank` e limpa os cookies antes de abrir o `/login` quando a página já esteve em outro lugar. Prova com o mesmo ciclo (entrar, abrir a agenda, limpar cookies, entrar de novo na mesma página; um teste por tentativa): antes 2 falhas em 12 (6 desktop + 6 celular), depois **0 em 12** e 0 em outras 24; os 4 specs que trocam de usuário (`visita-confirmacao`, `perfis`, `usuarios`, `integracoes`) passaram por completo, 48 de 48.

Capturas de 390 px e de desktop examinadas nos blocos 2 e 3.

## Estado do banco (08/12/2026, depois da última rodada)
Conferido de novo DEPOIS da suíte completa e das reexecuções: contador de propostas **2016** (ano 2026), **18 propostas**, **zero** clientes, projetos, usuários, propostas, tipologias e produtos de teste ("Int ", "Int-", "E2E ", "INT-", "E2E-") sobrando.

## O que o Régis precisa conferir
1. **CI no GitHub Actions e Vercel** de cada push: `991cd33` (Bloco 1), `223126e` (Bloco 2), `671050f` (Bloco 3), `024cfe8` (correções dos passes 1 e 2) e o commit de fechamento (passe 3, documentação e remoção do prompt).
2. A suíte completa já rodou (acima); a corrida de cookie do `visita-confirmacao` foi corrigida no `entrarComo` (`0e6270e`).
3. Decidir, depois do mês de testes, o selo ou filtro nas listas e o endereço digitável no projeto (PENDENCIAS).
