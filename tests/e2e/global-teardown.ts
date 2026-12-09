import { devolverContadorDeCompras, devolverContadorDePropostas, removerUsuarioE2E } from "./banco";

export default async function globalTeardown() {
  try {
    await removerUsuarioE2E();
  } finally {
    // Mesmo se a limpeza falhar, o contador volta ao valor do início da rodada.
    try {
      await devolverContadorDePropostas();
    } finally {
      // As compras de teste já foram apagadas acima: o maior número que existe agora é o das compras reais.
      await devolverContadorDeCompras();
    }
  }
}
