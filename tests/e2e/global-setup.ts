import { guardarContadorDePropostas, prepararUsuarioE2E } from "./banco";

export default async function globalSetup() {
  // Antes de tudo: o valor do contador de propostas como a rodada o encontrou (devolvido no fim, nunca abaixo de um número já emitido).
  await guardarContadorDePropostas();
  await prepararUsuarioE2E();
}
