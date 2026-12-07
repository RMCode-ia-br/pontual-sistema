import { expect, test } from "@playwright/test";

import { aguardarAvisosSumirem, aguardarHidratado, capturar, entrarEEsperarPainel, semRolagemHorizontal, toast } from "./ajudantes";
import { contasDaProposta, criarPropostaRascunhoDeTeste, prepararUsuarioE2E, type PropostaDeTeste } from "./banco";
import { ipFalso, USUARIO_E2E } from "./dados";

// Fase 3.6a, Bloco 2: editor das formas de pagamento. A proposta de teste vale R$ 12.800,00 (um valor só, sem nota).
// Fase 3.6c: o cartão em vezes passou a ser montado no quadro "À prazo" (parcelas + valor da parcela); "Outras formas de pagamento"
// ficam com o que não é cartão em uma parcela de 100% (aqui, o Pix com desconto em %), numeradas a partir de "Forma 2".
test.describe.configure({ mode: "serial" });
test.use({ extraHTTPHeaders: { "x-forwarded-for": ipFalso(94) } });

let proposta: PropostaDeTeste;

test.beforeAll(async () => {
  await prepararUsuarioE2E({ senhaDefinitiva: true });
  proposta = await criarPropostaRascunhoDeTeste("Formas de pagamento");
});

test.beforeEach(async ({ page }) => {
  await entrarEEsperarPainel(page, USUARIO_E2E.login, USUARIO_E2E.senhaNova);
});

async function abrirEditor(page: import("@playwright/test").Page) {
  await page.goto(`/propostas/${proposta.propostaId}`);
  // Espera algo positivo antes de afirmar qualquer coisa (a página chega por streaming).
  await expect(page.getByRole("heading", { name: "Formas de pagamento", exact: true })).toBeVisible();
  await aguardarHidratado(page.getByRole("button", { name: "Adicionar forma de pagamento" })); // sem isso o clique pode chegar antes de a página hidratar
}

test("sem formas extras o editor é o de sempre: só a forma principal, sem campo de nome", async ({ page }) => {
  await abrirEditor(page);
  await expect(page.getByLabel("Descrição da parcela 1")).toBeVisible();
  await expect(page.getByLabel("Nome da forma principal")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Adicionar forma de pagamento" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Adicionar parcelamento" })).toBeVisible(); // o quadro "À prazo" já existe, sem nenhuma linha
});

test("adiciona cartão em 10x (parcela digitada, no quadro À prazo) e Pix com desconto: totais ao vivo, salva e recarrega", async ({ page }) => {
  await abrirEditor(page);

  // Quadro "À prazo": o sistema sugere 3x; trocamos para 10x e digitamos só o valor da parcela (10 × R$ 1.408,00 = R$ 14.080,00, +10%).
  await page.getByRole("button", { name: "Adicionar parcelamento" }).click();
  await expect(page.getByLabel("Nome da forma principal")).toBeVisible();
  await page.getByLabel("Nome da forma principal").fill("À vista");
  const aPrazo = page.getByRole("group", { name: "À prazo", exact: true });
  await expect(aPrazo.getByText("Digite o valor da parcela.")).toBeVisible();
  await page.getByLabel("Cartão 3x: número de parcelas").selectOption("10");
  await page.getByLabel("Cartão 10x: valor da parcela").fill("140800"); // o campo de dinheiro põe os dígitos pela direita, como maquininha
  await expect(page.getByLabel("Cartão 10x: valor da parcela")).toHaveValue("1.408,00");
  await expect(aPrazo.getByText(/10x de R\$\s1\.408,00 · Total R\$\s14\.080,00/)).toBeVisible();
  await expect(aPrazo.getByText(/Acréscimo sobre o valor à vista \(R\$\s12\.800,00\): \+R\$\s1\.280,00 \(\+10%\)/)).toBeVisible();

  // Forma 2 (Outras formas): Pix com 5% de desconto em %, 50% de sinal + 50% na instalação.
  await page.getByRole("button", { name: "Adicionar forma de pagamento" }).click();
  await page.getByLabel("Forma 2: nome").fill("Pix com desconto");
  const f2 = page.getByRole("group", { name: /^Forma 2:/ });
  await f2.getByRole("button", { name: "Parcela", exact: true }).click();
  await page.getByLabel("Forma 2 — Descrição da parcela 1").fill("Sinal");
  await page.getByLabel("Forma 2 — Percentual da parcela 1").fill("50");
  await f2.getByRole("button", { name: "Parcela", exact: true }).click();
  await page.getByLabel("Forma 2 — Descrição da parcela 2").fill("Instalação");
  await page.getByLabel("Forma 2 — Percentual da parcela 2").fill("50");
  await page.getByLabel("Forma 2 — Gatilho da parcela 2").selectOption("ENTREGA_E_INSTALACAO");
  await page.getByLabel("Forma 2 — Ajuste em porcentagem").fill("-5");
  await expect(f2.getByText("Total desta forma: R$ 12.160,00")).toBeVisible();
  await expect(f2.getByText(/Sinal: R\$\s6\.080,00/)).toBeVisible();
  await expect(f2.getByText(/Desconto: reduz o Vendido e a margem/)).toBeVisible();

  await page.getByRole("button", { name: "Salvar proposta" }).click();
  await expect(toast(page, "Proposta salva")).toBeVisible();
  await aguardarAvisosSumirem(page);

  await abrirEditor(page);
  await expect(page.getByLabel("Nome da forma principal")).toHaveValue("À vista");
  await expect(page.getByLabel("Cartão 10x: valor da parcela")).toHaveValue("1.408,00"); // a linha do "À prazo" já está no formato novo
  await expect(page.getByText(/trazidas? para cá/)).toHaveCount(0);
  await expect(page.getByLabel("Forma 2: nome")).toHaveValue("Pix com desconto");
  await expect(page.getByLabel("Forma 2 — Ajuste em porcentagem")).toHaveValue("-5");
  // A forma principal continua com o cronograma que a proposta já tinha (50% + 50%).
  await expect(page.getByLabel("Descrição da parcela 2", { exact: true })).toHaveValue("Entrega e instalação");
  await expect(page.getByText("Total nesta forma: R$ 12.800,00")).toBeVisible();
});

test("recusa ajuste fora de -50% a +50%, total a mais de 50% e nomes repetidos, com mensagem simples", async ({ page }) => {
  await abrirEditor(page);
  await expect(page.getByLabel("Forma 2: nome")).toBeVisible();

  await page.getByLabel("Forma 2 — Ajuste em porcentagem").fill("60");
  await page.getByRole("button", { name: "Salvar proposta" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "-50% a +50%" })).toBeVisible();

  await page.getByLabel("Forma 2 — Ajuste em porcentagem").fill("0");
  await page.getByLabel("Cartão 10x: valor da parcela").fill("200000"); // 10 × R$ 2.000,00 = R$ 20.000,00
  await expect(page.getByText("difere mais de 50%").first()).toBeVisible();
  await page.getByRole("button", { name: "Salvar proposta" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "difere mais de 50%" }).first()).toBeVisible();

  // Parcela vazia: a mensagem simples aparece e o salvar não segue.
  await page.getByLabel("Cartão 10x: valor da parcela").fill("");
  await expect(page.getByText("Digite o valor da parcela.").first()).toBeVisible();
  await page.getByRole("button", { name: "Salvar proposta" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Cartão 10x: digite o valor da parcela" }).first()).toBeVisible();

  await page.getByLabel("Cartão 10x: valor da parcela").fill("140800");
  await page.getByLabel("Forma 2: nome").fill("CARTÃO 10X"); // o nome gerado do parcelamento é "Cartão 10x" (sem diferenciar maiúsculas)
  await page.getByRole("button", { name: "Salvar proposta" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "duas formas" }).first()).toBeVisible();
});

test("ajuste zero vale; duplicar, subir e remover funcionam; o limite é de 5 formas", async ({ page }) => {
  await abrirEditor(page);
  await page.getByLabel("Forma 2 — Ajuste em porcentagem").fill("0");
  await expect(page.getByRole("group", { name: /^Forma 2:/ }).getByText("Total desta forma: R$ 12.800,00")).toBeVisible();

  await page.getByRole("button", { name: "Duplicar a forma 2" }).click();
  await expect(page.getByLabel("Forma 3: nome")).toHaveValue("Pix com desconto (cópia)");
  await page.getByRole("button", { name: "Subir a forma 3" }).click();
  await expect(page.getByLabel("Forma 2: nome")).toHaveValue("Pix com desconto (cópia)");
  await page.getByRole("button", { name: "Adicionar forma de pagamento" }).click();
  await expect(page.getByLabel("Forma 4: nome")).toBeVisible();
  // O limite de 5 formas conta a principal, a linha do "À prazo" (1) e as outras (3): nenhum dos dois botões de adicionar sobra.
  await expect(page.getByRole("button", { name: "Adicionar forma de pagamento" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Adicionar parcelamento" })).toBeDisabled();
  await expect(page.getByText("No máximo 5 formas por proposta.")).toBeVisible();
  await expect(page.getByText("Cada parcelamento do «À prazo» conta como uma forma.")).toBeVisible();

  await page.getByRole("button", { name: "Remover a forma 4" }).click();
  await page.getByRole("button", { name: "Remover a forma 3" }).click();
  await expect(page.getByLabel("Forma 3: nome")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Adicionar forma de pagamento" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Adicionar parcelamento" })).toBeEnabled();
});

test("o editor com formas extras cabe na tela (390 px sem rolagem lateral), claro e escuro", async ({ page }) => {
  await abrirEditor(page);
  await page.getByLabel("Forma 2 — Ajuste em porcentagem").fill("-6");
  await page.getByRole("button", { name: "Salvar proposta" }).click();
  await expect(toast(page, "Proposta salva")).toBeVisible();
  await aguardarAvisosSumirem(page);
  await expect(page.getByLabel("Forma 2 — Ajuste em porcentagem")).toHaveValue("-6");
  await expect(page.getByLabel("Cartão 10x: valor da parcela")).toBeVisible();
  await semRolagemHorizontal(page);
  await capturar(page, "formas-pagamento-editor-claro");
  await page.emulateMedia({ colorScheme: "dark" });
  await capturar(page, "formas-pagamento-editor-escuro");
  await semRolagemHorizontal(page);
});

test("envia com formas extras: o PDF sai, a revisão copia tudo e a comparação não vê diferença; o aceite pede a forma escolhida e gera as parcelas dela", async ({ page }) => {
  await abrirEditor(page);
  await page.getByRole("button", { name: "Marcar como enviada" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Marcar como enviada" }).click();
  await expect(toast(page, "marcada como enviada")).toBeVisible();
  await aguardarAvisosSumirem(page);
  await expect(page.getByText("Conteúdo congelado")).toBeVisible();

  const pdf = await page.request.get(`/api/propostas/${proposta.propostaId}/pdf`);
  expect(pdf.status()).toBe(200);
  expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");

  // Nova revisão: as formas vêm copiadas e a comparação não aponta diferença.
  await page.getByRole("button", { name: "Nova revisão" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Criar revisão" }).click();
  await expect(page.getByText("Rev. 1").first()).toBeVisible();
  await expect(page.getByLabel("Nome da forma principal")).toHaveValue("À vista");
  await expect(page.getByLabel("Cartão 10x: valor da parcela")).toHaveValue("1.408,00"); // a linha do "À prazo" veio copiada
  await expect(page.getByLabel("Forma 2: nome")).toHaveValue("Pix com desconto");
  await page.getByRole("link", { name: "Comparar com a revisão anterior" }).click();
  await expect(page.getByText("Nenhuma diferença nos itens, nos totais, nas formas de pagamento nem na nota fiscal.")).toBeVisible();

  // Aceite da original: a forma de pagamento é obrigatória, vem em branco e mostra o total e as parcelas antes de aprovar.
  await page.goto(`/propostas/${proposta.propostaId}`);
  await page.getByRole("button", { name: "Aprovar", exact: true }).click();
  const dialogo = page.getByRole("dialog");
  await expect(dialogo.getByLabel("Forma de pagamento escolhida")).toHaveValue("");
  await expect(dialogo.getByRole("button", { name: "Aprovar proposta" })).toBeDisabled();
  await expect(dialogo.getByText("Para mudar a forma de pagamento depois de aprovada, desfaça a aprovação e aprove de novo (só se ainda não houve recebimento).")).toBeVisible();
  // A linha do "À prazo" aparece com o rótulo da tela de aceite: parcela e total.
  await expect(dialogo.getByLabel("Forma de pagamento escolhida").getByRole("option", { name: /Cartão em 10x de R\$\s1\.408,00 \(total R\$\s14\.080,00\)/ })).toHaveCount(1);
  await dialogo.getByLabel("Forma de pagamento escolhida").selectOption("Pix com desconto");
  const previa = dialogo.getByRole("group", { name: "Prévia da forma de pagamento" });
  await expect(previa.getByText("R$ 12.032,00")).toBeVisible(); // 12.800,00 com 6% de desconto
  await expect(dialogo.getByRole("button", { name: "Aprovar proposta" })).toBeEnabled();
  await capturar(page, "aceite-com-formas");
  await dialogo.getByRole("button", { name: "Aprovar proposta" }).click();
  await expect(toast(page, "aprovada")).toBeVisible();
  await aguardarAvisosSumirem(page);

  // As parcelas a receber saem da forma escolhida (50% + 50% do total com desconto), não do cronograma da forma principal.
  const contas = await contasDaProposta(proposta.numero);
  expect(contas.reduce((soma, c) => soma + c.valorCentavos, 0)).toBe(1_203_200);
  expect(contas.map((c) => c.valorCentavos)).toEqual([601_600, 601_600]); // sinal e instalação do "Pix com desconto"
});
