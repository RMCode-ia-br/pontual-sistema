import { expect, test, type Page } from "@playwright/test";

import { aguardarAvisosSumirem, aguardarHidratado, capturar, entrarEEsperarPainel, semRolagemHorizontal, toast } from "./ajudantes";
import { criarCenarioDeConversaoDeTeste, formasDaProposta, prepararUsuarioE2E, type PropostaDeTeste } from "./banco";
import { ipFalso, USUARIO_E2E } from "./dados";
import { normalizarTexto, textoDoPdf } from "./pdf-ajudantes";

/**
 * Fase 3.6c, revisão sênior: o que o editor faz com RASCUNHO ANTIGO (formas de cartão da 3.6a gravadas direto no banco, sem passar
 * pelo editor). Proposta de teste "E2E " de R$ 12.800,00. Regra: só forma de NOME GENÉRICO ("10x no cartão") é trazida para o quadro
 * "À prazo" ao abrir; forma de NOME PRÓPRIO ("Promo Black Friday 3x") fica em "Outras formas", sem conversão e sem alterar o editor;
 * proposta ENVIADA (somente leitura) não converte nem avisa. Nada vai ao banco sem salvar. Não altera a configuração real da empresa.
 */
test.describe.configure({ mode: "serial" });
test.use({ extraHTTPHeaders: { "x-forwarded-for": ipFalso(171) } });

let comAntigas: PropostaDeTeste;
let enviada: PropostaDeTeste;
let soNomeProprio: PropostaDeTeste;

test.beforeAll(async () => {
  test.setTimeout(120_000); // só este gancho: limpeza, hash da senha e o cenário dependem do banco (conexão nova leva de 0,6 a 1,8 s)
  await prepararUsuarioE2E({ senhaDefinitiva: true });
  // Tudo numa conexão e numa transação só; o que sobrar é apagado pela limpeza geral (início da rodada seguinte e teardown).
  ({ comAntigas, enviada, soNomeProprio } = await criarCenarioDeConversaoDeTeste(Date.now()));
});

test.beforeEach(async ({ page }) => {
  await entrarEEsperarPainel(page, USUARIO_E2E.login, USUARIO_E2E.senhaNova);
});

async function abrirRascunho(page: Page, p: PropostaDeTeste) {
  await page.goto(`/propostas/${p.propostaId}`);
  await expect(page.getByRole("heading", { name: "Formas de pagamento", exact: true })).toBeVisible();
  await aguardarHidratado(page.getByRole("button", { name: "Adicionar parcelamento" }));
}

const salvar = (page: Page) => page.getByRole("button", { name: "Salvar proposta" });
const aviso = (page: Page) => page.getByText(/trazidas? para cá/);
const quadro = (page: Page) => page.getByRole("group", { name: "À prazo", exact: true });

test("rascunho antigo: a forma de nome genérico vem para o À prazo com aviso e o Salvar já habilitado; a de nome próprio fica em Outras formas; nada vai ao banco sem salvar", async ({ page }) => {
  await abrirRascunho(page, comAntigas);

  await expect(page.getByText(/Uma forma de cartão que já estava neste rascunho foi trazida para cá/)).toBeVisible();
  await expect(page.getByLabel("Cartão 10x: valor da parcela")).toHaveValue("1.408,00"); // R$ 12.800,00 + 10% ÷ 10
  await expect(quadro(page).getByText(/10x de R\$\s1\.408,00 · Total R\$\s14\.080,00/)).toBeVisible();
  await expect(salvar(page)).toBeEnabled(); // aberto "alterado": o aviso pede "confira e salve"

  // O nome próprio NÃO foi renomeado nem convertido: continua em "Outras formas", com o nome que a pessoa deu.
  await expect(page.getByLabel("Forma 2: nome")).toHaveValue("Promo Black Friday 3x");
  await expect(page.getByLabel("Cartão 3x: valor da parcela")).toHaveCount(0);

  // Nada foi ao banco: as duas formas seguem como estavam.
  expect(await formasDaProposta(comAntigas.propostaId)).toEqual([
    { nome: "10x no cartão", modo: "PERCENTUAL", baseCentavos: null },
    { nome: "Promo Black Friday 3x", modo: "TOTAL_DIGITADO", baseCentavos: 1_344_000 },
  ]);
  await semRolagemHorizontal(page);
  await capturar(page, "conversao-aviso");
});

test("salvar: o aviso some na hora, a forma vira 'Cartão 10x' em total digitado e o nome próprio fica intacto; recarregar não traz aviso e o Salvar fica desabilitado", async ({ page }) => {
  await abrirRascunho(page, comAntigas);
  await salvar(page).click();
  await expect(toast(page, "Proposta salva")).toBeVisible();
  await aguardarAvisosSumirem(page);
  await expect(aviso(page)).toHaveCount(0); // sem recarregar
  await expect(salvar(page)).toBeDisabled();

  expect(await formasDaProposta(comAntigas.propostaId)).toEqual([
    { nome: "Cartão 10x", modo: "TOTAL_DIGITADO", baseCentavos: 1_408_000 }, // 10 × R$ 1.408,00
    { nome: "Promo Black Friday 3x", modo: "TOTAL_DIGITADO", baseCentavos: 1_344_000 },
  ]);

  await abrirRascunho(page, comAntigas);
  await expect(aviso(page)).toHaveCount(0);
  await expect(page.getByLabel("Cartão 10x: valor da parcela")).toHaveValue("1.408,00");
  await expect(page.getByLabel("Forma 2: nome")).toHaveValue("Promo Black Friday 3x");
  await expect(salvar(page)).toBeDisabled(); // a linha salva volta ao quadro sem ser "conversão"
});

test("nome próprio sozinho: o editor abre SEM alteração pendente e sem aviso de conversão", async ({ page }) => {
  await abrirRascunho(page, soNomeProprio);
  await expect(page.getByLabel("Forma 2: nome")).toHaveValue("Promo Black Friday 3x");
  await expect(aviso(page)).toHaveCount(0);
  await expect(page.getByLabel("Cartão 3x: valor da parcela")).toHaveCount(0);
  await expect(salvar(page)).toBeDisabled();
});

test("proposta enviada: o editor (somente leitura) não converte nem avisa, o banco não muda e o PDF mantém o nome da forma em quadro próprio", async ({ page }) => {
  test.setTimeout(90_000); // só este teste: envia, abre de novo e baixa o PDF, tudo dependente do banco
  // Envia o rascunho antigo SEM abrir o editor de rascunho para converter.
  await page.goto(`/propostas/${enviada.propostaId}`);
  await expect(page.getByRole("heading", { name: "Formas de pagamento", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Marcar como enviada" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Marcar como enviada" }).click();
  await expect(toast(page, "marcada como enviada")).toBeVisible({ timeout: 20_000 }); // o envio depende do banco: folga só no tempo de espera
  await aguardarAvisosSumirem(page);
  await expect(page.getByText("Conteúdo congelado")).toBeVisible({ timeout: 20_000 });

  await page.goto(`/propostas/${enviada.propostaId}`);
  await expect(page.getByRole("heading", { name: "Formas de pagamento", exact: true })).toBeVisible();
  await expect(page.getByLabel("Forma 2: nome")).toHaveValue("10x no cartão"); // como está, sem virar "Cartão 10x"
  await expect(page.getByLabel("Cartão 10x: valor da parcela")).toHaveCount(0);
  await expect(aviso(page)).toHaveCount(0);
  await expect(page.getByText(/foi criada antes do quadro/)).toHaveCount(0); // sem aviso nenhum em somente leitura
  await expect(page.getByRole("button", { name: "Salvar proposta", disabled: false })).toHaveCount(0);
  expect(await formasDaProposta(enviada.propostaId)).toEqual([{ nome: "10x no cartão", modo: "PERCENTUAL", baseCentavos: null }]);

  // O PDF do cliente mantém o nome que a pessoa deu, em quadro próprio, e não monta o quadro "À PRAZO".
  const resposta = await page.request.get(`/api/propostas/${enviada.propostaId}/pdf`);
  expect(resposta.status()).toBe(200);
  const texto = await textoDoPdf(await resposta.body());
  expect(texto).toContain(normalizarTexto("10X NO CARTÃO"));
  expect(texto).toContain(normalizarTexto("10x de R$ 1.408,00 – CARTÃO DE CRÉDITO"));
  expect(texto).not.toContain(normalizarTexto("À PRAZO"));
});
