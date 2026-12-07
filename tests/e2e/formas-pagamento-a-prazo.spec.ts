import { expect, test, type Page } from "@playwright/test";

import { aguardarAvisosSumirem, aguardarHidratado, capturar, entrarEEsperarPainel, semRolagemHorizontal, toast } from "./ajudantes";
import { contasDaProposta, criarPropostaRascunhoDeTeste, prepararUsuarioE2E, type PropostaDeTeste } from "./banco";
import { ipFalso, USUARIO_E2E } from "./dados";
import { normalizarTexto, textoDoPdf } from "./pdf-ajudantes";

/**
 * Fase 3.6c, Bloco 5: a história do quadro "À prazo" pela tela, em desktop e em 390 px. Proposta de teste de R$ 12.800,00 ("E2E "):
 * À vista (principal, 50% + 50%) e três parcelamentos no cartão com a parcela digitada (3x R$ 4.480,00 = R$ 13.440,00; 6x R$ 2.300,00 =
 * R$ 13.800,00; 10x R$ 1.408,00 = R$ 14.080,00). Monta pelo editor, salva, envia, confere o texto do PDF, aprova a linha de 6x e confere
 * a parcela a receber e o Vendido. Não altera a configuração real da empresa. O aceite fica num mês de 7 anos atrás (calculado, sem data
 * fixa de calendário), onde não há dado real: o Vendido desse mês só tem esta proposta.
 */
test.describe.configure({ mode: "serial" });
test.use({ extraHTTPHeaders: { "x-forwarded-for": ipFalso(170) } });

const hoje = new Date();
const ANO = hoje.getFullYear() - 7;
const MES_DO_ANO = String(hoje.getMonth() + 1).padStart(2, "0");
const MES = `${ANO}-${MES_DO_ANO}`;
const ACEITE = `${MES}-15`;

let proposta: PropostaDeTeste;

test.beforeAll(async () => {
  await prepararUsuarioE2E({ senhaDefinitiva: true });
  proposta = await criarPropostaRascunhoDeTeste(`A prazo ${Date.now()}`);
});

test.beforeEach(async ({ page }) => {
  await entrarEEsperarPainel(page, USUARIO_E2E.login, USUARIO_E2E.senhaNova);
});

async function abrirEditor(page: Page) {
  await page.goto(`/propostas/${proposta.propostaId}`);
  await expect(page.getByRole("heading", { name: "Formas de pagamento", exact: true })).toBeVisible();
  await aguardarHidratado(page.getByRole("button", { name: "Adicionar parcelamento" })); // sem isso o clique pode chegar antes de a página hidratar
}

const quadro = (page: Page) => page.getByRole("group", { name: "À prazo", exact: true });

test("monta À vista + À prazo com três linhas pelo editor: o total de cada linha aparece na hora; salva e recarrega", async ({ page }) => {
  await abrirEditor(page);

  // Primeira linha: o sistema sugere 3x; a pessoa digita só o valor da parcela.
  await page.getByRole("button", { name: "Adicionar parcelamento" }).click();
  await expect(page.getByLabel("Nome da forma principal")).toBeVisible(); // com um parcelamento a forma principal ganha nome
  await page.getByLabel("Nome da forma principal").fill("À vista");
  await expect(quadro(page).getByText("Digite o valor da parcela.")).toBeVisible(); // linha sem valor: mensagem simples
  await page.getByLabel("Cartão 3x: valor da parcela").fill("448000"); // o campo de dinheiro põe os dígitos pela direita
  await expect(page.getByLabel("Cartão 3x: valor da parcela")).toHaveValue("4.480,00");
  await expect(quadro(page).getByText(/03x de R\$\s4\.480,00 · Total R\$\s13\.440,00/)).toBeVisible();

  // Segunda e terceira: o sistema sugere 6x e 10x.
  await page.getByRole("button", { name: "Adicionar parcelamento" }).click();
  await page.getByLabel("Cartão 6x: valor da parcela").fill("230000");
  await expect(quadro(page).getByText(/06x de R\$\s2\.300,00 · Total R\$\s13\.800,00/)).toBeVisible();
  await page.getByRole("button", { name: "Adicionar parcelamento" }).click();
  await page.getByLabel("Cartão 10x: valor da parcela").fill("140800");
  await expect(quadro(page).getByText(/10x de R\$\s1\.408,00 · Total R\$\s14\.080,00/)).toBeVisible();
  await expect(quadro(page).getByText(/Acréscimo sobre o valor à vista \(R\$\s12\.800,00\): \+R\$\s1\.280,00 \(\+10%\)/)).toBeVisible();

  // Nunca dois parcelamentos com o mesmo número de parcelas: o número já usado fica indisponível no seletor.
  await expect(page.getByLabel("Cartão 6x: número de parcelas").locator('option[value="3"]')).toBeDisabled();

  await semRolagemHorizontal(page);
  await capturar(page, "a-prazo-editor-claro");
  await page.emulateMedia({ colorScheme: "dark" });
  await capturar(page, "a-prazo-editor-escuro");
  await page.emulateMedia({ colorScheme: "light" });

  await page.getByRole("button", { name: "Salvar proposta" }).click();
  await expect(toast(page, "Proposta salva")).toBeVisible();
  await aguardarAvisosSumirem(page);

  // Recarrega: as três linhas voltam em ordem, sem aviso de conversão (já estão no formato novo).
  await abrirEditor(page);
  await expect(page.getByLabel("Nome da forma principal")).toHaveValue("À vista");
  await expect(page.getByLabel("Cartão 3x: valor da parcela")).toHaveValue("4.480,00");
  await expect(page.getByLabel("Cartão 6x: valor da parcela")).toHaveValue("2.300,00");
  await expect(page.getByLabel("Cartão 10x: valor da parcela")).toHaveValue("1.408,00");
  await expect(page.getByText(/trazidas? para cá/)).toHaveCount(0);
  await expect(page.getByText("Total nesta forma: R$ 12.800,00")).toBeVisible();
});

test("envia e o PDF traz À VISTA com o total no pé e o quadro À PRAZO, uma linha por parcelamento, cada uma com o próprio total", async ({ page }) => {
  await page.goto(`/propostas/${proposta.propostaId}`);
  await page.getByRole("button", { name: "Marcar como enviada" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Marcar como enviada" }).click();
  await expect(toast(page, "marcada como enviada")).toBeVisible();
  await aguardarAvisosSumirem(page);
  await expect(page.getByText("Conteúdo congelado")).toBeVisible();

  const resposta = await page.request.get(`/api/propostas/${proposta.propostaId}/pdf`);
  expect(resposta.status()).toBe(200);
  const corpo = await resposta.body();
  expect(corpo.subarray(0, 5).toString()).toBe("%PDF-");
  // O texto do PDF e o esperado passam pela MESMA normalização (o pdfjs entrega "03 x de" e "CRÉDITO ;" em pedaços).
  const texto = await textoDoPdf(corpo);
  const tem = (trecho: string) => expect(texto).toContain(normalizarTexto(trecho));

  tem("À VISTA");
  tem("VALOR TOTAL R$ 12.800,00");
  tem("À PRAZO");
  tem("03x de R$ 4.480,00 – CARTÃO DE CRÉDITO; Total R$ 13.440,00");
  tem("06x de R$ 2.300,00 – CARTÃO DE CRÉDITO; Total R$ 13.800,00");
  tem("10x de R$ 1.408,00 – CARTÃO DE CRÉDITO; Total R$ 14.080,00");
  expect(texto.match(/À PRAZO/g)).toHaveLength(1); // um quadro só
  expect(texto).not.toContain(normalizarTexto("CARTÃO 3X")); // as linhas não viram quadros separados
  // O prazo de entrega sai com o texto novo, congelado no envio.
  tem("PRAZO DE ENTREGA (APÓS CONFIRMAÇÃO DO PEDIDO):");
  expect(texto).not.toContain(normalizarTexto("APÓS MEDIÇÃO EXATA"));
});

test("o aceite lista as linhas como 'Cartão em 6x de R$ 2.300,00 (total R$ 13.800,00)' e aprova a de 6x", async ({ page }) => {
  await page.goto(`/propostas/${proposta.propostaId}`);
  await aguardarHidratado(page.getByRole("button", { name: "Aprovar", exact: true }));
  await page.getByRole("button", { name: "Aprovar", exact: true }).click();
  const dialogo = page.getByRole("dialog");
  const forma = dialogo.getByLabel("Forma de pagamento escolhida");
  await expect(forma).toHaveValue(""); // nenhuma forma vem escolhida
  await expect(dialogo.getByRole("button", { name: "Aprovar proposta" })).toBeDisabled();
  await expect(forma.getByRole("option", { name: /Cartão em 3x de R\$\s4\.480,00 \(total R\$\s13\.440,00\)/ })).toHaveCount(1);
  await expect(forma.getByRole("option", { name: /Cartão em 10x de R\$\s1\.408,00 \(total R\$\s14\.080,00\)/ })).toHaveCount(1);
  await expect(forma.getByRole("option", { name: /Cartão em 6x de R\$\s2\.300,00 \(total R\$\s13\.800,00\)/ })).toHaveCount(1);

  await forma.selectOption("Cartão 6x"); // o valor da opção é o nome gerado, estável
  const previa = dialogo.getByRole("group", { name: "Prévia da forma de pagamento" });
  await expect(previa.getByText("R$ 13.800,00").first()).toBeVisible();
  await expect(previa.getByText(/06x de R\$\s2\.300,00 – CARTÃO DE CRÉDITO/)).toBeVisible();
  await dialogo.getByLabel("Forma do aceite").selectOption("WHATSAPP");
  await dialogo.getByLabel("Data do aceite").fill(ACEITE);
  await semRolagemHorizontal(page);
  await capturar(page, "a-prazo-aceite");
  await dialogo.getByRole("button", { name: "Aprovar proposta" }).click();
  await expect(toast(page, "aprovada")).toBeVisible();
  await aguardarAvisosSumirem(page);

  // Parcela a receber: UMA conta com o total do parcelamento de 6x (R$ 13.800,00), aberta.
  const contas = await contasDaProposta(proposta.numero);
  expect(contas.map((c) => c.valorCentavos)).toEqual([1_380_000]);
  expect(contas[0].status).toBe("ABERTA");
});

test("o Vendido do mês é o total da linha aprovada e o acréscimo de cartão (R$ 1.000,00) aparece como repasse, fora da margem", async ({ page }) => {
  await page.goto(`/relatorios/vendas?mes=${MES}`);
  const resumo = page.locator('section[aria-label="Resumo das vendas"]');
  await resumo.waitFor();
  await expect(resumo.getByText("R$ 13.800,00").first()).toBeVisible();
  await expect(resumo.getByText("Repasse de taxa de cartão")).toBeVisible();
  await expect(resumo.getByText("R$ 1.000,00")).toBeVisible();
  await expect(page.getByRole("table", { name: "Propostas aprovadas no período" }).getByRole("row").filter({ hasText: proposta.numero })).toHaveCount(1);
  await semRolagemHorizontal(page);

  // Margem da obra: o valor fechado inclui o acréscimo; a receita da margem NÃO (R$ 13.800,00 − R$ 1.000,00 = R$ 12.800,00).
  await page.goto(`/obras/${proposta.projetoId}?aba=custo`);
  await expect(page.getByRole("heading", { name: "Margem da obra" })).toBeVisible();
  const margem = page.locator("dl").filter({ hasText: "Valor fechado" });
  await expect(margem).toContainText("R$ 13.800,00");
  await expect(margem.getByText("(−) Repasse de taxa de cartão, fora da margem")).toBeVisible();
  await expect(margem.getByText("Receita da margem").locator("..")).toContainText("R$ 12.800,00");
});
