import { guardarContadorDeCompras, guardarContadorDePropostas, prepararUsuarioE2E } from "./banco";

export default async function globalSetup() {
  // Antes de tudo: o valor do contador de propostas como a rodada o encontrou (devolvido no fim, nunca abaixo de um número já emitido).
  await guardarContadorDePropostas();
  // O mesmo para o contador de compras: o E2E cria compras de teste e não pode consumir números reais.
  await guardarContadorDeCompras();
  await prepararUsuarioE2E();
}
