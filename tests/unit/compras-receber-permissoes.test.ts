import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Revisão sênior das compras de vidro (permissões): o recebimento com conferência por peça pode (a) ABRIR uma reposição, que cria uma
 * compra, e (b) esvaziar o pedido, o que o CANCELA. Os dois exigem o verbo certo (criar e cancelar), não só "editar". O banco explode se
 * for tocado antes da checagem; o serviço é trocado por espiões para ver o que a ação entrega a ele.
 */
const estado = vi.hoisted(() => ({ negados: [] as string[], chamadas: [] as unknown[] }));

vi.mock("@/lib/auth/sessao", () => ({ exigirSessao: async () => ({ id: "u1", nome: "Teste", login: "teste", email: null, papel: "ESCRITORIO", precisaTrocarSenha: false }) }));
vi.mock("@/lib/permissoes", () => ({ can: (_u: unknown, verbo: string, recurso: string) => !estado.negados.includes(`${verbo}:${recurso}`) }));
vi.mock("@/lib/db", () => ({ prisma: { $transaction: async (fn: (tx: unknown) => unknown) => fn({}) } }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/modules/compras/servico", () => ({
  receberCompra: vi.fn(async (_tx: unknown, entrada: unknown) => {
    estado.chamadas.push(entrada);
    return { recebimentoId: "r1", status: "RECEBIDO", valorCentavos: 0, contaPagarId: null, reposicoes: [] };
  }),
  abrirReposicaoDeVidro: vi.fn(),
  atualizarCompra: vi.fn(),
  cancelarCompra: vi.fn(),
  criarCompra: vi.fn(),
  estornarRecebimento: vi.fn(),
  fazerPedido: vi.fn(),
}));

import { receberCompraAcao } from "@/modules/compras/actions";

const entrada = (extra: Record<string, unknown> = {}) => ({
  compraId: "c1",
  data: "2026-11-19",
  observacao: "",
  gerarConta: false,
  contaVencimento: "",
  contaParcelas: "",
  contaCategoriaId: "",
  contaForma: "",
  itens: [{ itemCompraId: "i1", quantidade: "", pecasCertas: "1", pecasComProblema: "1", problemaCobrar: false, problema: "PECA_QUEBRADA", pecasFaltaram: "", esperadoPecas: "2", esperadoRecebidas: "0", ...extra }],
});

beforeEach(() => {
  estado.negados = [];
  estado.chamadas = [];
});

describe("receberCompraAcao: conferência por peça", () => {
  it("abrir a reposição pela conferência exige criar compra: sem esse verbo, é negado e o serviço nem é chamado", async () => {
    estado.negados = ["criar:compra"];
    const r = await receberCompraAcao(entrada({ abrirReposicao: true }));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.erro).toMatch(/Sem permissão para abrir a reposição/);
    expect(estado.chamadas).toHaveLength(0);
  });

  it("sem pedir reposição, quem só pode editar registra a conferência normalmente", async () => {
    estado.negados = ["criar:compra"];
    const r = await receberCompraAcao(entrada());
    expect(r.ok).toBe(true);
    expect(estado.chamadas).toHaveLength(1);
  });

  it("com criar compra, a reposição segue", async () => {
    const r = await receberCompraAcao(entrada({ abrirReposicao: true }));
    expect(r.ok).toBe(true);
    expect(estado.chamadas).toHaveLength(1);
  });

  it("entrega ao serviço se a pessoa pode CANCELAR compras (esvaziar o pedido cancela a compra): sem o verbo, falso", async () => {
    await receberCompraAcao(entrada());
    estado.negados = ["cancelar:compra"];
    await receberCompraAcao(entrada());
    expect((estado.chamadas[0] as { podeCancelar: boolean }).podeCancelar).toBe(true);
    expect((estado.chamadas[1] as { podeCancelar: boolean }).podeCancelar).toBe(false);
  });

  it("sem o direito de editar, nada acontece", async () => {
    estado.negados = ["editar:compra"];
    const r = await receberCompraAcao(entrada());
    expect(r.ok).toBe(false);
    expect(estado.chamadas).toHaveLength(0);
  });
});
