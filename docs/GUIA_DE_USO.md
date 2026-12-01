# Guia de uso: Pontual Gestão

Para Marcelo e Luan. Escrito em linguagem simples, passo a passo. Este guia cresce a cada etapa do sistema; hoje cobre o que já está pronto: **acesso, cadastros básicos, tarefas, arquivos e configurações**.

## 1. Entrar e trocar a senha

1. Abra o endereço do sistema e digite seu **usuário** e sua **senha**.
2. No **primeiro acesso** o sistema pede para você trocar a senha provisória. Escolha uma senha nova com **8 ou mais caracteres**.
3. Depois de trocar, o sistema leva você de volta à tela de entrada: entre com a **senha nova**.

**Esqueceu a senha?** Peça a outra pessoa da gestão: em **Configurações, Usuários, Ações, Redefinir senha**. Ela cria uma senha temporária, que você troca ao entrar.

**Errou a senha várias vezes?** Depois de 5 erros em 15 minutos o acesso trava por 15 minutos. Espere e tente de novo.

Para trocar a senha quando quiser: clique no seu nome (canto de cima, à direita) e em **Trocar senha**.

## 2. Conhecendo a tela

- **Menu à esquerda** (no celular, a barra de baixo e o botão **Mais**): as áreas do sistema. Itens com **“Em breve”** ainda não existem; chegam nas próximas etapas.
- **Buscar** (no topo, ou pelo teclado `Ctrl` + `K`): procura páginas, tarefas e usuários. Não importa se você digita com ou sem acento.
- **+ Novo**: cria algo novo rapidamente (por enquanto, uma tarefa).
- **Sininho**: avisos do sistema.
- **Sol/Lua**: troca entre tema claro e escuro.

## 3. Primeiros passos

Em **Ajuda** (menu) fica a lista “**Primeiros passos**”, com o que falta configurar. Ela mostra quantos passos já foram feitos. Siga a ordem:

1. Trocar a senha do usuário inicial (`admin`).
2. Cadastrar você e o Luan em **Configurações, Usuários**.
3. Conferir os **dados da empresa**.
4. Definir a **alíquota do Simples** e a **margem** (combine a alíquota com o contador).
5. Enviar o **logo**.
6. Cadastrar os **feriados de Macaé** e as **férias coletivas** dos fornecedores.
7. Revisar os **catálogos**.

## 4. Usuários (Configurações, Usuários)

- **Novo usuário:** informe nome, usuário (login) e, se quiser, e-mail. O sistema cria uma **senha temporária e mostra uma única vez**: anote e entregue à pessoa. Ela troca no primeiro acesso.
- **Desativar:** a pessoa para de conseguir entrar e **cai na hora**, mesmo se estiver com o sistema aberto. Dá para ativar de novo depois. Você não consegue desativar o seu próprio usuário.
- Depois que você e o Luan estiverem cadastrados, **desative o usuário `admin`**.

## 5. Empresa (Configurações, Empresa)

Aqui ficam os dados que aparecem nas propostas e os números que o sistema usa:

- **Identidade:** nome, CNPJ, endereço (confira o número), contatos e links (site, Instagram, Google).
- **Link para avaliar no Google:** use o link direto de “escrever avaliação”, que é diferente do link de compartilhar o perfil.
- **Preços e metas:** alíquota do Simples, margem, meta mensal, capacidade da fábrica, garantia, e como contar prazos (dias úteis ou corridos). **O sistema não inventa alíquota nem margem**: enquanto estiverem vazias, aparece um aviso.
- **Horário de atendimento** e duração da visita técnica.
- **Propostas:** próximo número (informe o último usado + 1), nome e cargo na assinatura e dados para pagamento.
- **Logo:** envie uma imagem PNG, JPG ou WebP; ela aparece no menu.

Clique em **Salvar configurações** no fim da página. Se algum campo estiver errado, ele fica destacado com a explicação.

## 6. Catálogos (Configurações, Catálogos)

Listas usadas em todo o sistema: linhas de alumínio, acabamentos, tipos e espessuras de vidro, categorias de produto, motivos de perda e de bloqueio, categorias financeiras.

- **Adicionar:** preencha e clique em **Adicionar**.
- **Subir/descer:** muda a ordem em que aparece nas listas.
- **Desativar:** o item some das escolhas, mas o histórico fica. Nada é apagado.
- **Motivo de bloqueio “justificado”:** marque quando o atraso **não é culpa da Pontual** (chuva, alvenaria, cliente...). Nesses casos, o prazo prometido é estendido.

## 7. Feriados e bloqueios de agenda (Configurações, Feriados e bloqueios de agenda)

O sistema já traz os **feriados nacionais**. Acrescente os **municipais de Macaé**. Três tipos:

- **Feriado:** desconta dias úteis nos prazos.
- **Férias coletivas de fornecedores** (dezembro): aparecem na agenda e avisam ao programar compras e prazos. Não bloqueiam visita.
- **Outro:** só um aviso na agenda. Aceita período (o **Carnaval**, de sábado a quarta-feira de cinzas, entra assim).

Cada item tem a marca **“Bloqueia o agente”**: com ela ligada, o agente de atendimento não oferece nem marca visita naquele dia ou período (vale só para o agente: você e a equipe marcam à mão em qualquer dia). Feriados e Carnaval já vêm com a marca ligada; para liberar um feriado, desligue a marca (botão ao lado do item).

## 7.1. Visitas que o agente reserva (Agenda)

A visita que o agente de atendimento marca **nasce “A confirmar”**: o horário fica reservado e some da oferta para outros clientes. Na ficha da visita (Agenda) aparecem o **código**, o **prazo** e os botões **Confirmar visita**, **Horário indisponível** e **Não vamos atender**. Só o Dono/Gestão e o Escritório confirmam ou recusam. O responsável também pode responder “OK <código>” no WhatsApp do agente, do celular cadastrado em **Configurações, Integrações**.

- **Vencida:** se ninguém decidir até o prazo, a reserva aparece como **Vencida**, o horário volta a ficar livre e o agente avisa o cliente.
- **Horário indisponível:** libera o horário; o pedido continua aberto e o agente oferece outros horários.
- **Não vamos atender:** libera o horário e **encerra o pedido** (perdido, motivo “Não atendemos”) quando ele está no início do funil, sem proposta e sem outra visita aberta; senão só a visita é recusada. Dá para **reabrir** o projeto pela ficha (“Reabrir como…”).
- **Configurações, Integrações:** o celular de quem confirma, o almoço, o passo entre horários, a folga mínima, a antecedência e o limite de fotos por pedido (6) do agente.

## 8. Tarefas

- Para anotar algo: **+ Novo, Nova tarefa**, ou use o formulário no topo de **Tarefas**.
- Marque o círculo para **concluir**. Tarefas com a data vencida ficam em **vermelho**, com o selo “Vencida”.
- Clique no título da tarefa para ver os detalhes, **anexar fotos e arquivos** (até 10 MB cada) e baixar o que foi enviado.
- Use os filtros **Abertas / Concluídas / Todas** e **Só as minhas**.

## 9. Arquivos e fotos

Aceitamos imagens (JPG, PNG, WebP), PDF, texto, CSV e XML. As fotos são **reduzidas automaticamente** antes do envio, para o celular não gastar internet à toa. Os arquivos ficam num local **privado**: o link de download vale por 1 minuto.

## 10. Quem fez o quê (Configurações, Auditoria)

Mostra tudo que foi alterado no sistema, por quem e quando, com o “antes” e o “depois”. **Senhas nunca aparecem.** Dá para filtrar por entidade, ação, pessoa e período, e **exportar para planilha** (CSV).

## 11. Backup e saúde (Configurações, Backup e saúde)

Mostra quanto do espaço gratuito já foi usado (banco e arquivos). Fica **amarelo a partir de 70%** e **vermelho a partir de 90%**: se chegar lá, avise a RM Code. A tela também explica como funciona o backup.

## 12. Usar no celular

- Abra o endereço do sistema no navegador do celular e escolha **“Adicionar à tela inicial”**: ele vira um aplicativo.
- No celular o menu fica na **barra de baixo**; toque em **Mais** para ver tudo.

## 13. Algo deu errado?

Se aparecer “Algo deu errado”, toque em **Tentar de novo**. Se continuar, **anote o código** que aparece na tela e envie à RM Code.

## 14. Clientes e parceiros

- **Clientes → Clientes → Novo cliente.** Só o nome é obrigatório. Ao digitar o CPF/CNPJ ou o telefone de alguém que já existe, o sistema **avisa** e deixa abrir o cadastro que já existe (ou cadastrar assim mesmo).
- Na ficha: **Dados**, **Endereços** (de obra, com dados de condomínio: fachada, horários e síndico), **Contatos**, **Arquivos** e **Linha do tempo** (anote ligações, mensagens e visitas; o sistema registra sozinho o que acontece).
- Botões **Ligar**, **WhatsApp** e **E-mail** na ficha. Quem é **arquiteto ou construtora** aparece também em **Parceiros**.
- Na lista: busque (sem se preocupar com acento ou maiúscula), filtre, ordene, escolha as colunas (**Colunas**), salve combinações em **Meus filtros**, marque vários para inativar ou mandar para a lixeira, e **Exporte CSV**.

## 15. Fornecedores, funcionários, equipes e produtos

- **Fornecedores:** contato, vendedor, o que fornece, prazo e condições. Os 10 principais já vêm cadastrados só com o nome; complete.
- **Funcionários e equipes:** função, datas e custo. Salário e custo por hora são sensíveis (hoje todos os usuários veem). Em **Equipes**, monte as equipes de instalação e escolha o líder.
- **Produtos:** código, unidade, categoria, fornecedor, **custo** (pode ficar vazio) e medidas. Cada mudança de custo fica na aba **Histórico de preço**.
- **Reajuste em lote (Produtos → Reajuste em lote):** escolha o fornecedor (ou categoria), informe + ou − em % ou em R$, **veja a prévia** produto a produto e só então aplique. Se alguém mudar um custo enquanto você olha a prévia, o sistema recusa e pede para ver de novo.

## 16. Importar planilhas

**Configurações → Importação.** 1) escolha o tipo e o arquivo (.csv ou .xlsx; há um **modelo para baixar**); 2) confira quais colunas são cada informação (o sistema sugere); 3) **confira o resultado**: o que será criado, o que é repetido e quais linhas têm erro (e o motivo); 4) confirme. Linhas com erro podem ficar de fora. Em produtos, dá para **atualizar** os que já existem pelo código (célula vazia nunca apaga nada). Toda importação fica em **Importações anteriores** e pode ser **desfeita**.

## 17. Busca e lixeira

- **Ctrl+K** (ou o botão Buscar) acha clientes, fornecedores, produtos, funcionários, tarefas e páginas.
- **Cadastros → Lixeira:** tudo que foi removido fica guardado e pode voltar. Se o código de um produto (ou o CNPJ/CPF) já foi usado por outro cadastro, o sistema explica por que não dá para restaurar.

## 18. Propostas (do orçamento à aprovação)
1. **Antes da primeira proposta:** em **Cadastros → Tipologias e preços** confira as tipologias (janela, porta, box, guarda-corpo…) e, se for usar preço por tabela ou composição, cadastre os preços e os custos. Em **Configurações → Condições de pagamento** estão os modelos (50/25/25, 50/50, à vista, cartão, a combinar). Em **Configurações → Empresa** ficam o markup (80%), o markup do guarda-corpo e do vidro temperado (100%) e o acréscimo da nota fiscal (5%).
2. **Criar:** abra o projeto → aba **Propostas** → **Nova proposta**. Ela já nasce com o cliente, o endereço da obra e os textos padrão, e recebe o próximo número (começa em 2000-26).
3. **Itens:** **Adicionar item** → escolha a tipologia, a linha, o vidro e informe as medidas (largura × altura × quantidade; um item pode ter várias medidas com o mesmo valor). A descrição técnica sai sozinha (e pode ser editada). O preço pode ser **valor manual** (o mais usado), **tabela** ou **composição** (custo × (1 + markup)). Se o projeto teve visita, use **Importar medidas da visita**.
4. **Opções e seções:** use opções para alternativas (ex.: Linha Suprema × Linha Gold; **Duplicar** copia e recalcula) e seções para agrupar (ex.: PARTE SUPERIOR).
5. **Com ou sem nota fiscal:** marque **Esta venda é COM nota fiscal** só quando o cliente pedir. O acréscimo aparece em linha separada. O total é sempre calculado: nunca é digitado.
6. **Pagamento, prazo e validade:** escolha o modelo de pagamento (dá para ajustar as parcelas nesta proposta), o prazo (total ou por etapas) e a validade. **Salvar proposta** sempre.
7. **Enviar:** **Ver / baixar PDF**, mande pelo WhatsApp ou e-mail (anexe o PDF) e depois **Marcar como enviada**. A proposta é congelada; para mudar algo, crie uma **Nova revisão** (mesmo número, Rev. 1…). **Comparar com a revisão anterior** mostra o que mudou.
8. **Decidir:** **Aprovar** (informe como o cliente aceitou) gera as parcelas a receber, leva o projeto para Aprovado e cria as tarefas de medição exata (e do condomínio, se for prédio). **Recusar** pede o motivo.
9. **Para a fábrica:** **Folha de produção** é um PDF só com medidas e desenhos, sem valores.

## 19. Estoque e compras
1. **Nada vem preenchido:** o estoque começa vazio e sem preço. Cadastre os produtos em **Estoque e compras → Produtos** (dá para criar o produto ou o fornecedor na hora, dentro de uma compra ou movimento). Se quiser, faça a **contagem inicial** (botão em **Estoque e compras → Movimentações**); o custo é opcional (vazio = "sem custo").
2. **Alumínio por kg:** em **Estoque e compras → Preço do kg do alumínio** informe o preço do kg de cada acabamento. Em cada perfil informe o peso por metro e o comprimento da barra e marque "custo por kg". O sistema calcula o custo por metro e por barra; enquanto faltar um dado, ele avisa o que falta (nunca inventa).
3. **Movimentações:** registre entrada, saída para obra, devolução, ajuste e perda. Saída maior que o saldo pede confirmação e uma justificativa. Errou? Use **Estornar** (cria o movimento inverso).
4. **Retalhos e sucata:** ao baixar um perfil para a obra cortando uma barra, o sistema decide o destino da sobra pelo **retalho mínimo** de Configurações (maior ou igual: retalho guardado; menor: sucata em kg). Se o mínimo não foi definido, ele pergunta a você. Venda de sucata: informe o peso e o valor.
5. **Compras:** **Estoque e compras → Compras → Nova compra**: fornecedor, destino (estoque ou obra), itens (perfil por kg ou por barra, vidro sob medida). **Fazer pedido** gera o PDF e o texto de WhatsApp para o fornecedor. Ao **receber**, informe o que chegou; o custo do produto passa ao último custo e você pode gerar a conta a pagar na hora.
6. **Na obra:** aba **Materiais e compras** mostra a lista de materiais da proposta aprovada contra o estoque e o pedido de vidro (a medida do vidro você digita depois de conferir as esquadrias). A aba **Custo e margem** mostra o custo real de cada origem; faltando algum custo, a margem aparece como **Incompleta** (nunca como zero).
7. **Painel e relatórios:** a seção **Estoque e compras** do painel leva às listas filtradas. Em **Relatórios** há a **posição do estoque** (valorizada só com o que tem custo), a **margem por obra** e as compras por fornecedor.
