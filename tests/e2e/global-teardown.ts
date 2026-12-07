import { devolverContadorDePropostas, removerUsuarioE2E } from "./banco";

export default async function globalTeardown() {
  try {
    await removerUsuarioE2E();
  } finally {
    // Mesmo se a limpeza falhar, o contador volta ao valor do início da rodada.
    await devolverContadorDePropostas();
  }
}
