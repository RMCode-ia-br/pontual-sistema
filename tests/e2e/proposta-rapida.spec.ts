import { expect, test, type Page } from "@playwright/test";

import { aguardarAvisosSumirem, capturar, entrarEEsperarPainel, semRolagemHorizontal, toast } from "./ajudantes";
import { criarTipologiaDeTeste, prepararUsuarioE2E } from "./banco";
import { ipFalso, USUARIO_E2E } from "./dados";
import { normalizarTexto, textoDoPdf } from "./pdf-ajudantes";

test.describe.configure({ mode: "serial" });
test.use({ extraHTTPHeaders: { "x-forwarded-for": ipFalso(190) } });

// Tudo que o teste cria começa com "E2E " (a limpeza geral remove cliente, projeto e proposta). Todo nome "E2E X" tem o mesmo primeiro
// nome ("E2E"), então a pergunta de "já existe cliente com esse nome" pode aparecer em qualquer criação sem telefone: o ajudante a responde.
const TIPOLOGIA = "E2E Rapida Janela";
const SOLO = "E2E Rapida Solo";

test.beforeAll(async () => {
  await prepararUsuarioE2E({ senhaDefinitiva: true });
  await criarTipologiaDeTeste(TIPOLOGIA);
});

test.beforeEach(async ({ page }) => {
  await entrarEEsperarPainel(page, USUARIO_E2E.login, USUARIO_E2E.senhaNova);
});

const TITULO_DO_EDITOR = (page: Page) => page.getByRole("heading", { name: /^Proposta \d{4}-\d{2}$/ });

/** Clica em "Criar proposta" e, se a pergunta do nome repetido aparecer, escolhe "criar um novo mesmo assim". Espera o editor abrir. */
async function criarPropostaRapida(page: Page) {
  await page.getByRole("button", { name: "Criar proposta" }).click();
  const pergunta = page.getByRole("alertdialog", { name: /Já existe um cliente/ });
  await expect(pergunta.or(TITULO_DO_EDITOR(page))).toBeVisible({ timeout: 20_000 });
  if ((await pergunta.count()) > 0) await pergunta.getByRole("button", { name: "Criar um novo mesmo assim" }).click();
  await expect(TITULO_DO_EDITOR(page)).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(/\/propostas\/[a-z0-9]+$/);
}

let idProposta = "";

test("só o nome: cria cliente, projeto e proposta e abre o editor com o cabeçalho", async ({ page }) => {
  await page.goto("/propostas");
  await page.getByRole("link", { name: "Proposta rápida" }).click();
  await expect(page.getByRole("heading", { name: "Proposta rápida" })).toBeVisible();
  await semRolagemHorizontal(page);
  await page.getByLabel("Nome do cliente").fill(SOLO);
  await expect(page.getByText(/Sem telefone não dá para evitar cliente repetido/)).toBeVisible();
  await capturar(page, "rapida-formulario");
  await criarPropostaRapida(page);
  idProposta = page.url().split("/").pop() ?? "";

  await expect(page.getByLabel("Cliente", { exact: true })).toHaveValue(SOLO);
  // Sem telefone nem endereço: campos vazios, e sem botão de WhatsApp (não há número).
  await expect(page.getByLabel("Telefone", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Endereço da obra")).toHaveValue("");
  await expect(page.getByRole("link", { name: "WhatsApp" })).toHaveCount(0);
  await semRolagemHorizontal(page);
});

test("o cabeçalho do rascunho é editável e o WhatsApp usa o telefone do cabeçalho", async ({ page }) => {
  await page.goto(`/propostas/${idProposta}`);
  await expect(TITULO_DO_EDITOR(page)).toBeVisible();
  await page.getByLabel("Telefone", { exact: true }).fill("(22) 98002-0201");
  await page.getByLabel("Endereço da obra").fill("Rua E2E Rapida 10 — Macaé");
  await page.getByRole("button", { name: "Salvar proposta" }).click();
  await expect(toast(page, "Proposta salva")).toBeVisible();
  await aguardarAvisosSumirem(page);

  await page.reload();
  await expect(page.getByLabel("Telefone", { exact: true })).toHaveValue(/98002-0201/);
  await expect(page.getByLabel("Endereço da obra")).toHaveValue("Rua E2E Rapida 10 — Macaé");
  const whatsapp = page.getByRole("link", { name: "WhatsApp" });
  await expect(whatsapp).toBeVisible();
  await expect(whatsapp).toHaveAttribute("href", /wa\.me\/5522980020201/);
});

test("adiciona um item e gera o PDF com o nome do cliente", async ({ page }) => {
  await page.goto(`/propostas/${idProposta}`);
  await page.getByRole("button", { name: "Adicionar item" }).click();
  const dialogo = page.getByRole("dialog");
  await dialogo.getByLabel("Tipologia", { exact: true }).selectOption({ label: TIPOLOGIA });
  await dialogo.getByLabel("Largura da medida 1").fill("2000");
  await dialogo.getByLabel("Altura da medida 1").fill("1200");
  await dialogo.getByLabel("Valor do item").fill("4.130,00");
  await expect(dialogo.getByText(/Preço:/)).toBeVisible();
  await dialogo.getByRole("button", { name: "Adicionar item" }).click();
  await expect(toast(page, "Item adicionado")).toBeVisible();
  await aguardarAvisosSumirem(page);

  const resposta = await page.request.get(`/api/propostas/${idProposta}/pdf`);
  expect(resposta.status()).toBe(200);
  expect(resposta.headers()["content-type"]).toContain("application/pdf");
  const corpo = await resposta.body();
  expect(corpo.subarray(0, 4).toString()).toBe("%PDF");
  expect(normalizarTexto(await textoDoPdf(corpo))).toContain(normalizarTexto(SOLO));
});

test("escolher um cliente já cadastrado: sugere enquanto digita e cria só projeto e proposta", async ({ page }) => {
  await page.goto("/propostas/rapida");
  await page.getByLabel("Nome do cliente").fill(SOLO);
  const sugestoes = page.getByRole("group", { name: "Clientes já cadastrados que combinam" });
  await expect(sugestoes).toBeVisible();
  await expect(sugestoes).toHaveAttribute("aria-live", "polite"); // o leitor de tela percebe que a lista surgiu
  await capturar(page, "rapida-sugestoes");
  await sugestoes.getByRole("button", { name: new RegExp(SOLO) }).first().click();
  await expect(page.getByText(/Cliente já cadastrado/)).toBeVisible();
  await semRolagemHorizontal(page);
  await page.getByRole("button", { name: "Criar proposta" }).click();
  await expect(TITULO_DO_EDITOR(page)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByLabel("Cliente", { exact: true })).toHaveValue(SOLO);
});

test("sem telefone e sem escolha: pergunta uma vez se já existe cliente com esse nome (não bloqueia)", async ({ page }) => {
  await page.goto("/propostas/rapida");
  await page.getByLabel("Nome do cliente").fill("E2E Rapida Pergunta");
  await page.getByRole("button", { name: "Criar proposta" }).click();
  const pergunta = page.getByRole("alertdialog", { name: /Já existe um cliente/ });
  await expect(pergunta).toBeVisible({ timeout: 20_000 });
  await expect(pergunta).toContainText("Usar este cliente ou criar um novo mesmo assim?");
  await expect(pergunta).toHaveAttribute("aria-describedby", "rapida-pergunta-texto");
  await capturar(page, "rapida-pergunta");
  await semRolagemHorizontal(page);
  await pergunta.getByRole("button", { name: "Criar um novo mesmo assim" }).click();
  await expect(TITULO_DO_EDITOR(page)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByLabel("Cliente", { exact: true })).toHaveValue("E2E Rapida Pergunta");
});

test("com telefone, endereço e produto: cabeçalho completo e projeto com o nome do produto", async ({ page }) => {
  await page.goto("/propostas/rapida");
  await page.getByLabel("Nome do cliente").fill("E2E Rapida Completa");
  await page.getByLabel("Telefone (WhatsApp)").fill("22980020202");
  await expect(page.getByLabel("Telefone (WhatsApp)")).toHaveValue("(22) 98002-0202");
  await page.getByLabel("Endereço da obra").fill("Rua E2E Completa 20");
  await page.getByLabel("Cidade da obra").fill("Macaé");
  await page.getByLabel("Produto ou serviço").fill("E2E Box de banheiro");
  await criarPropostaRapida(page);
  // O cabeçalho copia o telefone do cadastro como ele é guardado (+55…), igual ao fluxo normal (anotado em PENDENCIAS).
  await expect(page.getByLabel("Telefone", { exact: true })).toHaveValue("+5522980020202");
  await expect(page.getByLabel("Endereço da obra")).toHaveValue(/Rua E2E Completa 20.*Macaé/);
  await expect(page.getByRole("link", { name: "WhatsApp" })).toHaveAttribute("href", /wa\.me\/5522980020202/);
  await page.goto("/projetos?busca=E2E%20Box%20de%20banheiro");
  await expect(page.getByText("E2E Box de banheiro").locator("visible=true").first()).toBeVisible();
});

test("mesmo telefone e mesmo nome: reaproveita o cadastro e AVISA (sem cliente repetido)", async ({ page }) => {
  for (const rodada of [1, 2]) {
    await page.goto("/propostas/rapida");
    await page.getByLabel("Nome do cliente").fill("E2E Rapida Reuso");
    await page.getByLabel("Telefone (WhatsApp)").fill("22980020401");
    await criarPropostaRapida(page);
    if (rodada === 2) await expect(toast(page, /usamos o cadastro existente/)).toBeVisible();
  }
  await page.goto("/clientes?busca=E2E%20Rapida%20Reuso");
  await expect(page.getByText("E2E Rapida Reuso").locator("visible=true")).toHaveCount(1);
});

test("telefone inválido é recusado na própria tela, sem criar nada", async ({ page }) => {
  await page.goto("/propostas/rapida");
  await page.getByLabel("Nome do cliente").fill("E2E Rapida Invalida");
  await page.getByLabel("Telefone (WhatsApp)").fill("123");
  await page.getByRole("button", { name: "Criar proposta" }).click();
  await expect(page.getByText(/Telefone: informe DDD e número/)).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(/\/propostas\/rapida$/);
});

test("cadastro incompleto: lembrete ao aprovar, selo nas fichas, e some quando o telefone é completado", async ({ page }) => {
  await page.goto("/propostas/rapida");
  await page.getByLabel("Nome do cliente").fill("E2E Rapida Selo");
  await criarPropostaRapida(page);
  const urlDaProposta = page.url();

  // Lembrete ao aprovar: amigável, com atalhos, sem obrigar nada.
  await page.getByRole("button", { name: "Aprovar", exact: true }).click();
  const dialogo = page.getByRole("dialog");
  await expect(dialogo.getByText(/Cadastro incompleto:/)).toBeVisible();
  await expect(dialogo.getByText(/faltam telefone do cliente e endereço da obra/)).toBeVisible();
  await expect(dialogo.getByRole("link", { name: "Completar o cliente" })).toBeVisible();
  await expect(dialogo.getByRole("link", { name: "Completar o projeto" })).toBeVisible();
  await expect(dialogo.getByRole("button", { name: "Aprovar proposta" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await capturar(page, "rapida-lembrete");

  // Ficha do projeto: selo (falta o endereço da obra).
  await page.locator('a[href^="/projetos/"]').first().click();
  await expect(page).toHaveURL(/\/projetos\/[a-z0-9]+/);
  const idDoProjeto = page.url().split("/projetos/")[1]!.split("?")[0];
  await page.goto(`/projetos/${idDoProjeto}`);
  await expect(page.getByText("Cadastro incompleto").first()).toBeVisible();

  // Ficha do cliente: selo (falta o telefone). Completa o telefone e o selo some.
  await page.locator('a[href^="/clientes/"]:visible').first().click();
  await expect(page).toHaveURL(/\/clientes\/[a-z0-9]+$/);
  await expect(page.getByText("Cadastro incompleto").first()).toBeVisible();
  await page.getByLabel("Telefone", { exact: true }).fill("22980020301");
  await page.getByRole("button", { name: "Salvar alterações" }).click();
  await expect(toast(page, /Cliente atualizado|salvo|atualizado/i)).toBeVisible();
  await aguardarAvisosSumirem(page);
  await page.reload();
  await expect(page.getByText("Cadastro incompleto")).toHaveCount(0);

  // O lembrete da proposta passa a pedir só o que ainda falta.
  await page.goto(urlDaProposta);
  await page.getByRole("button", { name: "Aprovar", exact: true }).click();
  await expect(page.getByRole("dialog").getByText(/falta endereço da obra/)).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("link", { name: "Completar o cliente" })).toHaveCount(0);
});
