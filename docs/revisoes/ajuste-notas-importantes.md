# Ajuste de layout: "NOTAS IMPORTANTES" indivisível no PDF da proposta

Pedido do Marcelo (01/12/2026): o bloco não pode começar no pé da página 1 e continuar na 2. Se não couber inteiro, vai inteiro para a página seguinte (o pé da anterior fica em branco).

## O que mudou
- `src/modules/propostas/pdf/proposta-pdf.tsx`: o `View` das notas (título + todos os itens) ganhou `wrap={!notasIndivisiveis(c.notas)}`. É irmão direto dos blocos da página (sem `wrap={false}` acima ou abaixo), então não há aninhamento (lição da 3.6a).
- `src/modules/propostas/pdf/notas.ts` (novo): `alturaEstimadaDasNotas` e `notasIndivisiveis`.
- Nenhuma mudança em texto das notas, valores, termos, assinatura, folha de produção, banco ou regra de negócio.

## Limite (texto longo nunca é cortado)
O react-pdf, para um bloco `wrap={false}` mais alto que a página inteira, o mantém na página e **corta** o excesso. Por isso o bloco só é indivisível quando a altura estimada (conservadora: 100 caracteres por linha contra ~125 medidos nas imagens, 11 pt por linha, 3 pt entre notas, 32 pt de título) é de até **80% da área útil da página** (597 de 746 pt); como a estimativa já passa do real em pelo menos ~20%, o bloco real fica abaixo de ~480 pt quando indivisível. Acima disso quebra como antes. As 12 notas de duas linhas das imagens são indivisíveis; 40 notas longas passam do limite e quebram sem perder texto (caso e).

## Casos (imagens em `docs/revisoes/img-ajuste-notas/`)
- (a) Marcelo, 2 páginas (1 item, cabeçalho alto, à vista 50%+50% e 3 cartões): notas inteiras na pág. 2, junto de Termos, prazo, validade e assinatura; pág. 1 com espaço no pé.
- (b) curta: notas cabem na pág. 1, nada muda.
- (c) longa, 3 opções e formas: 5 páginas, notas inteiras na pág. 4; Termos na 5, assinatura junto da validade.
- (d) rascunho com aviso: igual a (a), aviso presente.
- (e) 40 notas longas: quebram entre páginas, todo o texto presente.
Em todas: nada com altura zero, cortado ou sobreposto.

## Testes
- Novo `tests/unit/pdf-notas-importantes.test.ts`: título e as 12 notas na mesma página varrendo a altura do cabeçalho (inclui o caso do salto); Termos nunca sozinho no pé e assinatura na página da validade; proposta curta e rascunho; notas muito longas sem perder texto; limite do helper.
- Golden regravado: só `tests/unit/golden/duas-opcoes-com-nota-e-desconto.txt`. A diferença é só a posição da quebra: antes as notas 1–2 ficavam no fim da pág. 1 e a 3 na pág. 2; agora as três vêm juntas na pág. 2 (o rodapé da pág. 1 passa a vir antes do título). Texto idêntico. Os outros três golden passam sem alteração.
- Sem integração, E2E nem banco.
