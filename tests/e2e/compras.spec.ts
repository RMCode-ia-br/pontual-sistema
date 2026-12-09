import { expect, test, type Page } from "@playwright/test";

import { aguardarAvisosSumirem, entrarEEsperarPainel, semRolagemHorizontal, toast } from "./ajudantes";
import { contasPagarDasComprasDeTeste, criarAcabamentoDeTeste, criarCategoriaFinanceiraDeTeste, criarEspessuraDeVidroDeTeste, criarObraDeTeste, criarTipoDeVidroDeTeste, criarPerfilPorKgDeTeste, estoqueDoProdutoDeTeste, lerCustoNoBanco, prepararUsuarioE2E, recebimentosDasComprasDeTeste } from "./banco";
import { ipFalso, USUARIO_E2E } from "./dados";

/**
 * Compras (Fase 6, Bloco 5): fornecedor e produto cadastrados na hora, pedido, recebimento com conversão kg → barras,
 * conta a pagar ligada à compra, último custo do produto e preço do kg. O custo é congelado no recebimento.
 */
test.describe.configure({ mode: "serial" });
test.use({ extraHTTPHeaders: { "x-forwarded-for": ipFalso(107) } });

const FORNECEDOR = "E2E Fornecedor Compras";
const CODIGO_RAPIDO = "E2E-RAPIDO-1";
const CODIGO_PERFIL = "E2E-KGC-1";
// Categoria de despesa do próprio teste (o dono pode renomear ou excluir as do catálogo).
const CATEGORIA_DESPESA = "E2E Despesa Compras";
let compraUrl = "";
let vidroUrl = "";
let espessuraDeTeste = 0;
const TIPO_DE_VIDRO = "E2E Vidro Compras";
const dialogo = (page: Page) => page.getByRole("dialog");
const item = (page: Page, n: number) => page.getByRole("listitem", { name: `Item ${n}`, exact: true });

test.beforeAll(async () => {
  await prepararUsuarioE2E({ senhaDefinitiva: true });
  await criarObraDeTeste("Compras");
  await criarCategoriaFinanceiraDeTeste(CATEGORIA_DESPESA, "DESPESA", "CUSTOS_DIRETOS");
  espessuraDeTeste = await criarEspessuraDeVidroDeTeste();
  await criarTipoDeVidroDeTeste(TIPO_DE_VIDRO);
  const acabamentoId = await criarAcabamentoDeTeste("E2E Acabamento Compras");
  await criarPerfilPorKgDeTeste(CODIGO_PERFIL, "E2E Perfil Compra", acabamentoId, "0.500");
});

test.beforeEach(async ({ page }) => {
  await entrarEEsperarPainel(page, USUARIO_E2E.login, USUARIO_E2E.senhaNova);
});

/** Digita num campo de busca e espera a lista abrir; repete se a digitação veio antes da hidratação (o valor se perde). */
async function digitarAteAparecer(campo: ReturnType<Page["locator"]>, texto: string, opcao: ReturnType<Page["locator"]>) {
  await expect(async () => {
    await campo.fill("");
    await campo.fill(texto);
    await expect(opcao.first()).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
}

test("lança a compra cadastrando fornecedor e produto na hora e faz o pedido", async ({ page }) => {
  await page.goto("/compras/nova");
  await expect(page.getByRole("heading", { name: "Nova compra", level: 1 })).toBeVisible();

  // Fornecedor novo, direto no pedido.
  // O botão fica dentro de uma opção da lista (role=option): é a opção que se acha por papel.
  const cadastrarFornecedor = page.getByRole("option", { name: new RegExp(`Cadastrar “${FORNECEDOR}”`) });
  await digitarAteAparecer(page.locator("#cmp-fornecedor"), FORNECEDOR, cadastrarFornecedor);
  await cadastrarFornecedor.click();
  await expect(dialogo(page).getByRole("heading", { name: "Cadastrar fornecedor" })).toBeVisible();
  await dialogo(page).getByLabel("Telefone (opcional)").fill("22999990000");
  await dialogo(page).getByRole("button", { name: "Cadastrar fornecedor" }).click();
  await expect(toast(page, "Fornecedor cadastrado.")).toBeVisible();
  await aguardarAvisosSumirem(page);
  await expect(page.locator("#cmp-fornecedor")).toContainText(FORNECEDOR);

  // Item 1: produto novo, também na hora (sem custo; o primeiro custo vem desta compra).
  const cadastrarProduto = item(page, 1).getByRole("option", { name: /Cadastrar “E2E Produto rápido”/ });
  await digitarAteAparecer(item(page, 1).getByPlaceholder("Digite parte do código ou da descrição"), "E2E Produto rápido", cadastrarProduto);
  await cadastrarProduto.click();
  await dialogo(page).getByLabel("Código (opcional)").fill(CODIGO_RAPIDO);
  await dialogo(page).getByRole("button", { name: "Cadastrar produto" }).click();
  await expect(toast(page, "Produto cadastrado.")).toBeVisible();
  await aguardarAvisosSumirem(page);
  await item(page, 1).getByLabel("Quantidade").fill("10");
  await item(page, 1).getByLabel(/Preço por unidade/).fill("1250");

  // Item 2: perfil por kg já cadastrado: a unidade de compra vira kg.
  await page.getByRole("button", { name: "Adicionar item" }).click();
  const perfil = item(page, 2).getByRole("option", { name: /E2E-KGC-1/ });
  await digitarAteAparecer(item(page, 2).getByPlaceholder("Digite parte do código ou da descrição"), "E2E Perfil Compra", perfil);
  await perfil.first().click();
  await expect(item(page, 2).getByLabel("Unidade de compra")).toHaveValue("KG");
  await item(page, 2).getByLabel("Quantidade").fill("30");
  await item(page, 2).getByLabel(/Preço por kg/).fill("5200");
  await expect(page.getByText(/Total do pedido:/)).toContainText("1.685,00");
  await semRolagemHorizontal(page);

  await page.getByRole("button", { name: "Salvar e fazer o pedido" }).click();
  await expect(toast(page, "Pedido registrado.")).toBeVisible();
  // Espera a página da compra abrir (a URL "/compras/nova" também casaria com o padrão de id).
  await expect(page.getByRole("heading", { name: /^Compra C-\d{4}/, level: 1 })).toBeVisible();
  await expect(page).toHaveURL(/\/compras\/(?!nova)[\w-]+$/);
  compraUrl = new URL(page.url()).pathname;
  await expect(page.getByText("Pedido feito").first()).toBeVisible();
  await expect(page.getByText(/Total do pedido:/)).toContainText("1.685,00");
});

test("recebe tudo: o perfil em kg pede as barras, o preço do kg e o último custo se atualizam e a conta a pagar nasce ligada à compra", async ({ page }) => {
  await page.goto(compraUrl);
  await page.getByRole("button", { name: "Receber material" }).click();
  const d = dialogo(page);
  await expect(d.getByRole("heading", { name: "Receber material" })).toBeVisible();

  // Em kg, as barras que entraram precisam ser informadas (sugestão pelo peso nominal: 30 kg ÷ (0,5 kg/m × 6 m) = 10 barras).
  await d.getByRole("button", { name: "Registrar recebimento" }).click();
  await expect(d.getByRole("alert").filter({ hasText: /informe quantas barras entraram/ })).toBeVisible();
  await d.getByRole("button", { name: "Usar 10" }).click();
  await expect(d.getByLabel(/Atualizar o preço do kg do acabamento/)).toBeChecked();

  // Conta a pagar em 2 parcelas (categoria de despesa criada pelo teste).
  await d.getByLabel("Gerar a conta a pagar do que foi recebido").check();
  await d.getByLabel("Vencimento (1ª parcela)").fill("2027-02-10");
  await d.getByLabel("Parcelas").selectOption("2");
  await d.getByLabel("Categoria da despesa").selectOption({ label: CATEGORIA_DESPESA });
  await d.getByRole("button", { name: "Registrar recebimento" }).click();
  await expect(toast(page, "compra recebida por inteiro")).toBeVisible();
  await aguardarAvisosSumirem(page);

  await expect(page.getByText("Recebida", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/Contas a pagar desta compra/)).toBeVisible();
  await expect(page.getByText(/nada é contado duas vezes/i)).toBeVisible();

  // Estoque, último custo e valor congelado.
  expect(await estoqueDoProdutoDeTeste(CODIGO_RAPIDO)).toMatchObject({ saldoCache: 10, somaDosMovimentos: 10 });
  expect(await estoqueDoProdutoDeTeste(CODIGO_PERFIL)).toMatchObject({ saldoCache: 10, somaDosMovimentos: 10 });
  expect(await lerCustoNoBanco(CODIGO_RAPIDO)).toBe(1250); // último custo
  expect(await lerCustoNoBanco(CODIGO_PERFIL)).toBe(15_600); // 52,00/kg × 0,5 kg/m × 6 m
  expect(await recebimentosDasComprasDeTeste(FORNECEDOR)).toEqual([
    { valorCentavos: 12_500, quantidadeCompra: "10.000", quantidadeEstoque: "10.000" },
    { valorCentavos: 156_000, quantidadeCompra: "30.000", quantidadeEstoque: "10.000" },
  ]);
  const contas = await contasPagarDasComprasDeTeste(FORNECEDOR);
  expect(contas).toHaveLength(2);
  expect(contas.reduce((s, c) => s + c.valorCentavos, 0)).toBe(168_500);
  expect(contas.every((c) => c.comCompra && c.parcelaTotal === 2)).toBe(true);
});

test("o recebimento não se estorna com conta a pagar ativa; a lista mostra a compra em 'Recebidas' e exporta CSV", async ({ page }) => {
  await page.goto(compraUrl);
  await page.getByRole("button", { name: "Estornar" }).click();
  await dialogo(page).getByLabel("Motivo").fill("Veio errado");
  await dialogo(page).getByRole("button", { name: "Estornar", exact: true }).click();
  await expect(dialogo(page).getByRole("alert")).toContainText(/conta a pagar ativa/);
  await dialogo(page).getByRole("button", { name: "Voltar" }).click();
  expect((await estoqueDoProdutoDeTeste(CODIGO_RAPIDO)).saldoCache).toBe(10); // nada mudou

  // PDF do pedido e link do WhatsApp (o fornecedor tem telefone cadastrado).
  const pdf = await page.request.get(`/api${compraUrl}/pdf`);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()["content-type"]).toContain("application/pdf");
  expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
  expect((await page.request.get("/api/compras/inexistente123/pdf")).status()).toBe(404);
  await expect(page.getByRole("link", { name: "Enviar por WhatsApp" })).toHaveAttribute("href", /^https:\/\/wa\.me\/5522999990000\?text=/);
  await page.getByText("Ver a mensagem do pedido").click();
  await expect(page.getByText(/Segue o pedido C-\d{4}/)).toBeVisible();

  await page.goto("/compras?aba=recebidas&busca=E2E%20Fornecedor");
  await expect(page.getByRole("heading", { name: "Compras", level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: /C-\d{4} · E2E Fornecedor Compras/ })).toBeVisible();
  await semRolagemHorizontal(page);
  const csv = await page.request.get("/api/exportar/compras?aba=todas&busca=E2E%20Fornecedor");
  expect(csv.status()).toBe(200);
  expect(csv.headers()["content-type"]).toContain("text/csv");
  expect(await csv.text()).toContain("E2E Fornecedor Compras");
});

test("vidro sob medida por peça: m² cobrado, área real, aviso, película e total; recebe e o valor fica congelado", async ({ page }) => {
  await page.goto("/compras/nova?tipo=VIDRO");
  const doFornecedor = page.getByRole("option", { name: new RegExp(`^${FORNECEDOR}`) });
  await digitarAteAparecer(page.locator("#cmp-fornecedor"), "E2E Forn", doFornecedor);
  await doFornecedor.first().click();
  await expect(page.getByLabel("Destino")).toHaveValue("OBRA");
  const daObra = page.getByRole("option", { name: /E2E Obra Compras/ });
  await digitarAteAparecer(page.locator("#cmp-obra"), "E2E Obra Compras", daObra);
  await daObra.first().click();

  const linha = item(page, 1);
  await linha.getByLabel(/Largura real/).fill("1515");
  await linha.getByLabel(/Altura real/).fill("1003");
  // A área real aparece ao lado do m² cobrado e o campo nasce com ela, SEM arredondar para o múltiplo do fornecedor.
  await expect(linha.getByText("Área real: 1,520 m²")).toBeVisible();
  await expect(linha.getByLabel(/m² cobrado por peça/)).toHaveValue("1,520");
  // Digitar MENOS que a área real mostra um aviso discreto (não bloqueia); voltar ao valor certo tira o aviso.
  await linha.getByLabel(/m² cobrado por peça/).fill("1,519");
  await expect(linha.getByText(/fornecedor costuma arredondar para cima; confira/)).toBeVisible();
  await linha.getByLabel(/m² cobrado por peça/).fill("1,520");
  await expect(linha.getByText(/fornecedor costuma arredondar para cima; confira/)).toHaveCount(0);

  await linha.getByLabel(/Espessura/).selectOption({ label: `${espessuraDeTeste} mm` });
  await linha.getByLabel(/Tipo de vidro/).selectOption({ label: TIPO_DE_VIDRO });
  await linha.getByLabel(/^Peças/).fill("2");
  await linha.getByLabel(/Preço do m²/).fill("10000");
  await linha.getByLabel(/Película da linha/).fill("5000");
  // 2 peças × 1,520 m² × R$ 100,00 + película R$ 50,00 = R$ 354,00.
  await expect(linha.getByText(/Total da linha:/)).toContainText("354,00");
  await expect(page.getByText(/Total do pedido:/)).toContainText("354,00");

  await page.getByRole("button", { name: "Salvar e fazer o pedido" }).click();
  await expect(toast(page, "Pedido registrado.")).toBeVisible();
  // A página da compra abre depois do toast; na primeira carga a navegação pode passar de 5 s.
  await expect(page.getByRole("listitem").filter({ hasText: /2 peças · 1515 × 1003 mm/ }).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("custo direto da obra").first()).toBeVisible();

  await page.getByRole("button", { name: "Receber material" }).click();
  await dialogo(page).getByRole("button", { name: "Registrar recebimento" }).click();
  await expect(toast(page, "compra recebida por inteiro")).toBeVisible();
  await aguardarAvisosSumirem(page);
  vidroUrl = new URL(page.url()).pathname;
  // Nenhum produto ganhou estoque (o vidro não tem produto) e o valor ficou congelado com a película.
  const recebimentos = await recebimentosDasComprasDeTeste(FORNECEDOR);
  expect(recebimentos.at(-1)).toMatchObject({ valorCentavos: 35_400, quantidadeCompra: "3.040", quantidadeEstoque: "3.040" });
});

test("repor peça: abre a compra nova em rascunho ligada à original, completa o preço e mostra o selo da reposição", async ({ page }) => {
  await page.goto(vidroUrl);
  await page.getByRole("button", { name: "Repor peça do item 1" }).click();
  await expect(dialogo(page).getByRole("heading", { name: /Repor peça do item 1/ })).toBeVisible();
  // "Outro motivo" exige o texto; peça quebrada não.
  await dialogo(page).getByLabel(/^Motivo/).selectOption("OUTRO");
  await dialogo(page).getByRole("button", { name: "Abrir reposição" }).click();
  await expect(dialogo(page).getByText("Descreva o motivo.").first()).toBeVisible();
  await dialogo(page).getByLabel(/^Motivo/).selectOption("PECA_QUEBRADA");
  await dialogo(page).getByLabel(/Peças a repor/).fill("1");
  await dialogo(page).getByLabel(/Observação/).fill("E2E caiu na descarga");
  await dialogo(page).getByRole("button", { name: "Abrir reposição" }).click();
  await expect(toast(page, "Reposição aberta")).toBeVisible();
  await expect(page).toHaveURL(/\/compras\/[^/]+\/editar$/);

  // A compra nova é rascunho, da mesma peça (medidas da original) e sem preço: a pessoa digita o preço novo.
  await expect(item(page, 1).getByLabel(/Largura real/)).toHaveValue("1515");
  await expect(item(page, 1).getByLabel(/Altura real/)).toHaveValue("1003");
  await expect(item(page, 1).getByLabel(/Preço do m²/)).toHaveValue("");
  await item(page, 1).getByLabel(/Preço do m²/).fill("13000");
  await page.getByRole("button", { name: "Salvar alterações" }).click();
  await expect(toast(page, "Compra atualizada.")).toBeVisible();
  await expect(page.getByText("Reposição · Peça quebrada")).toBeVisible();
  // A reposição é rascunho de vidro por peça: ainda não há o que conferir (o servidor recusa), então só aparece "Fazer o pedido".
  await expect(page.getByRole("button", { name: "Fazer o pedido" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Receber material" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /da peça do item 1 da compra C-\d{4}/ })).toBeVisible();

  // Na compra original aparece a reposição, e a peça não pode ser reposta de novo enquanto a primeira está em aberto.
  await page.goto(vidroUrl);
  await expect(page.getByText(/Reposição:/)).toBeVisible();
  await page.getByRole("button", { name: "Repor peça do item 1" }).click();
  await dialogo(page).getByRole("button", { name: "Abrir reposição" }).click();
  await expect(dialogo(page).getByText(/reposição desta peça em aberto/)).toBeVisible();
});

test("conferência peça a peça: certas, com problema não cobrada, falta, e reposição aberta na própria conferência", async ({ page }) => {
  await page.goto("/compras/nova?tipo=VIDRO");
  const doFornecedor = page.getByRole("option", { name: new RegExp(`^${FORNECEDOR}`) });
  await digitarAteAparecer(page.locator("#cmp-fornecedor"), "E2E Forn", doFornecedor);
  await doFornecedor.first().click();
  const daObra = page.getByRole("option", { name: /E2E Obra Compras/ });
  await digitarAteAparecer(page.locator("#cmp-obra"), "E2E Obra Compras", daObra);
  await daObra.first().click();
  const linha = item(page, 1);
  await linha.getByLabel(/Largura real/).fill("1600");
  await linha.getByLabel(/Altura real/).fill("900");
  await expect(linha.getByLabel(/m² cobrado por peça/)).toHaveValue("1,440");
  await linha.getByLabel(/Espessura/).selectOption({ label: `${espessuraDeTeste} mm` });
  await linha.getByLabel(/Tipo de vidro/).selectOption({ label: TIPO_DE_VIDRO });
  await linha.getByLabel(/^Peças/).fill("3");
  await linha.getByLabel(/Preço do m²/).fill("10000");
  await page.getByRole("button", { name: "Salvar e fazer o pedido" }).click();
  await expect(toast(page, "Pedido registrado.")).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: /3 peças · 1600 × 900 mm/ }).first()).toBeVisible({ timeout: 20_000 });
  const urlDaCompra = new URL(page.url()).pathname;

  // Chegaram: 1 certa, 1 com problema (o fornecedor NÃO cobra) e 1 faltou.
  await page.getByRole("button", { name: "Receber material" }).click();
  const d = dialogo(page);
  await d.getByLabel("Chegaram certas").fill("1");
  await d.getByLabel("Chegaram com problema").fill("1");
  await d.getByLabel("Faltaram").fill("1");
  // A pergunta "o fornecedor vai cobrar?" não vem respondida: sem resposta, nada é enviado.
  await d.getByRole("button", { name: "Registrar recebimento" }).click();
  await expect(d.getByText(/diga se o fornecedor vai cobrar/i).first()).toBeVisible();
  await d.getByLabel(/Qual o problema/).selectOption("PECA_QUEBRADA");
  await d.getByLabel(/Não cobra/).check();
  await d.getByLabel(/Abrir reposição destas/).check();
  await d.getByRole("button", { name: "Registrar recebimento" }).click();
  await expect(toast(page, "Reposição aberta como rascunho")).toBeVisible();
  await aguardarAvisosSumirem(page);

  // A linha ficou com 2 peças (a quebrada saiu do pedido), 1 recebida; a que faltou segue pendente e a reposição está ligada à peça.
  await expect(page.getByText("1 de 2 peças recebidas")).toBeVisible();
  await expect(page.getByText(/Reposição:/)).toBeVisible();
  await expect(page.getByText(/não cobrada, saiu do pedido/).first()).toBeVisible();
  const recebimentos = await recebimentosDasComprasDeTeste(FORNECEDOR);
  // 1 peça de 1,440 m² a R$ 100,00 = R$ 144,00 (o total vale só para as 2 peças que ficaram: R$ 288,00).
  expect(recebimentos.at(-1)).toMatchObject({ valorCentavos: 14_400, quantidadeCompra: "1.440" });
  await page.goto(urlDaCompra);
  await expect(page.getByText("1 de 2 peças recebidas")).toBeVisible();
  // A exportação CSV traz as peças de vidro e a película de cada compra.
  const csv = await page.request.get("/api/exportar/compras?aba=todas&busca=E2E%20Fornecedor");
  expect(csv.status()).toBe(200);
  const texto = await csv.text();
  expect(texto).toContain("Peças de vidro");
  expect(texto).toContain("Película (R$)");
});

test("cancelar peças pendentes: motivo obrigatório; a peça que não vem mais sai do pedido, sem custo, e a compra fecha como recebida", async ({ page }) => {
  await page.goto("/compras/nova?tipo=VIDRO");
  const doFornecedor = page.getByRole("option", { name: new RegExp(`^${FORNECEDOR}`) });
  await digitarAteAparecer(page.locator("#cmp-fornecedor"), "E2E Forn", doFornecedor);
  await doFornecedor.first().click();
  const daObra = page.getByRole("option", { name: /E2E Obra Compras/ });
  await digitarAteAparecer(page.locator("#cmp-obra"), "E2E Obra Compras", daObra);
  await daObra.first().click();
  const linha = item(page, 1);
  await linha.getByLabel(/Largura real/).fill("1700");
  await linha.getByLabel(/Altura real/).fill("800");
  await expect(linha.getByLabel(/m² cobrado por peça/)).toHaveValue("1,360");
  await linha.getByLabel(/Espessura/).selectOption({ label: `${espessuraDeTeste} mm` });
  await linha.getByLabel(/Tipo de vidro/).selectOption({ label: TIPO_DE_VIDRO });
  await linha.getByLabel(/^Peças/).fill("3");
  await linha.getByLabel(/Preço do m²/).fill("10000");
  await page.getByRole("button", { name: "Salvar e fazer o pedido" }).click();
  await expect(toast(page, "Pedido registrado.")).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: /3 peças · 1700 × 800 mm/ }).first()).toBeVisible({ timeout: 20_000 });

  // Chegou 1 peça certa (as outras 2 ficam pendentes).
  await page.getByRole("button", { name: "Receber material" }).click();
  const recebimento = dialogo(page);
  await recebimento.getByLabel("Chegaram certas").fill("1");
  await recebimento.getByRole("button", { name: "Registrar recebimento" }).click();
  await expect(toast(page, "Recebimento parcial registrado.")).toBeVisible();
  await aguardarAvisosSumirem(page);
  await expect(page.getByText("1 de 3 peças recebidas")).toBeVisible();

  // As 2 pendentes não vêm mais. "Outro motivo" exige o texto; "Não vem mais" não.
  await page.getByRole("button", { name: "Cancelar peças pendentes do item 1" }).click();
  const d = dialogo(page);
  await expect(d.getByRole("heading", { name: /Cancelar peças pendentes do item 1/ })).toBeVisible();
  await expect(d.getByLabel(/Peças a cancelar/)).toHaveValue("2");
  await d.getByLabel(/^Motivo/).selectOption("OUTRO");
  await d.getByRole("button", { name: "Cancelar peças", exact: true }).click();
  await expect(d.getByText("Descreva o motivo.").first()).toBeVisible();
  await d.getByLabel(/^Motivo/).selectOption("NAO_VEM_MAIS");
  await d.getByRole("button", { name: "Cancelar peças", exact: true }).click();
  await expect(toast(page, "canceladas do pedido, sem custo")).toBeVisible();
  await aguardarAvisosSumirem(page);

  // A linha ficou com 1 peça, toda recebida; o total passa a valer só para ela e nenhum custo novo nasceu.
  await expect(page.getByText("1 de 1 peça recebida")).toBeVisible();
  await expect(page.getByText(/Total da linha:/).first()).toContainText("136,00");
  await expect(page.getByRole("button", { name: "Cancelar peças pendentes do item 1" })).toHaveCount(0);
  const recebimentos = await recebimentosDasComprasDeTeste(FORNECEDOR);
  expect(recebimentos.at(-1)).toMatchObject({ valorCentavos: 13_600, quantidadeCompra: "1.360" });
  // O registro fica na observação da compra (o texto também vai na mensagem do pedido, que está recolhida: confere o campo visível).
  await expect(page.locator("dd", { hasText: /Cancelamento de .*: Item 1: 2 peças canceladas do pedido \(não vem mais\), sem custo\./ })).toBeVisible();
});
