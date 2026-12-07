import { guardarContadorDePropostas, prepararUsuarioE2E } from "./banco";

export default async function globalSetup() {
  // Antes de tudo: o valor do contador de propostas como a rodada o encontrou (devolvido no fim, sem condição).
  await guardarContadorDePropostas();
  await prepararUsuarioE2E();
}
