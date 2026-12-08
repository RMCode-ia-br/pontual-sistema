import "server-only";

import type { PrismaClient } from "@/generated/prisma/client";
import type { OrigemContato } from "@/generated/prisma/enums";
import { ErroNegocio } from "@/lib/acoes";
import { registrarAuditoria } from "@/lib/auditoria";
import { tentarDeNovoEmDeadlock } from "@/lib/db/deadlock";
import { tituloDoProjetoRapido } from "@/lib/dominio/proposta-rapida";
import { telefoneBrasileiroParaAgente } from "@/lib/dominio/telefone-agente";
import { acharOuCriarClientePorTelefone, acharOuCriarEnderecoDeObra } from "@/modules/clientes/servico-por-telefone";
import { registrarInteracao } from "@/modules/interacoes/registrar";
import { criarProjetoNaTransacao } from "@/modules/projetos/servico";

import type { EntradaPropostaRapida } from "./schemas-rapida";
import { criarRascunhoDeProposta } from "./servico-rascunho";

type Db = Pick<PrismaClient, "$transaction">;

export const ORIGEM_PROPOSTA_RAPIDA = "PROPOSTA_RAPIDA";
const SEM_PERMISSAO_DE_USAR_CLIENTE = "Você não tem permissão para usar cadastros de clientes (Clientes). Peça acesso a quem administra o sistema.";
/** Janela em que repetir o mesmo envio devolve a mesma proposta (a tela gera um envio novo a cada abertura). */
const HORAS_DO_ENVIO = 24;

export type PropostaRapidaCriada = {
  propostaId: string;
  numero: string;
  projetoId: string;
  clienteId: string;
  /** O cliente já existia (escolhido na tela ou achado pelo telefone + primeiro nome equivalente). */
  clienteReaproveitado: boolean;
  /** Criou um cliente novo num telefone que já era de OUTRA pessoa (a ficha avisa "Telefone compartilhado"). */
  telefoneDeOutroNome: boolean;
  /** Esta chamada repetiu um envio já feito: nada foi criado de novo. */
  repetida: boolean;
};

/**
 * PROPOSTA RÁPIDA: cria, numa transação só, o cliente (se novo), o endereço da obra (se informado), o projeto e a proposta em
 * rascunho. Qualquer falha desfaz tudo (nem cliente, nem projeto, nem número ficam pela metade). O número da proposta é reservado
 * AQUI, na mesma transação (`reservarNumeroDeProposta`, decisão 222); se a transação falhar o contador não anda.
 *
 * Regras (decisões do dono): só o nome é obrigatório; cliente escolhido = só projeto e proposta novos; sem escolha, com telefone, vale
 * "mesmo telefone + primeiro nome equivalente = mesmo cliente, nome diferente = cliente separado"; sem telefone SEMPRE cliente novo
 * (nunca se mescla pelo nome). A permissão de criar cliente e de gravar endereço em cliente existente é conferida aqui, dentro da
 * transação, quando a escrita de fato vai acontecer.
 */
export async function criarPropostaRapida(
  db: Db,
  entrada: {
    usuario: { id: string; nome: string };
    dados: EntradaPropostaRapida;
    ip: string | null;
    podeCriarCliente: boolean;
    /** Usar um cliente já cadastrado (escolhido na tela ou achado pelo telefone) exige poder VER clientes. */
    podeVerCliente: boolean;
    podeGravarEnderecoEmClienteExistente: boolean;
    agora?: Date;
  },
): Promise<PropostaRapidaCriada> {
  const { usuario, dados, ip } = entrada;
  const agora = entrada.agora ?? new Date();
  const nomeDigitado = dados.nome.replace(/\s+/g, " ").trim();

  return tentarDeNovoEmDeadlock(() =>
    db.$transaction(
      async (tx) => {
        // 0. Repetição do mesmo envio (clique duplo, rede lenta, duas abas): o servidor serializa pelo envio e devolve a mesma proposta.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`proposta-rapida:${usuario.id}|${dados.envioId}`}))`;
        const desde = new Date(agora.getTime() - HORAS_DO_ENVIO * 60 * 60 * 1000);
        const anterior = await tx.logAuditoria.findFirst({
          where: {
            usuarioId: usuario.id,
            entidade: "Proposta",
            acao: "CRIAR",
            criadoEm: { gte: desde },
            depois: { path: ["envioRapidoId"], equals: dados.envioId },
          },
          select: { entidadeId: true },
        });
        if (anterior) {
          const p = await tx.proposta.findUnique({ where: { id: anterior.entidadeId }, select: { id: true, numero: true, projetoId: true, deletadoEm: true, projeto: { select: { clienteId: true } } } });
          // Repetir um envio cuja proposta já foi excluída não devolve a proposta 404: pede para recomeçar.
          if (p?.deletadoEm) throw new ErroNegocio("Esta proposta rápida já foi criada e depois excluída. Recarregue a página para começar outra.");
          if (p) {
            return { propostaId: p.id, numero: p.numero, projetoId: p.projetoId, clienteId: p.projeto.clienteId, clienteReaproveitado: false, telefoneDeOutroNome: false, repetida: true };
          }
        }

        const extra = { origemOperacao: ORIGEM_PROPOSTA_RAPIDA };
        const auditoria = { usuario, ip, extra };

        // 1. Cliente.
        let clienteId: string;
        let nomeDoCliente: string;
        let origemDoCliente: OrigemContato | null = null;
        let reaproveitado = false;
        let telefoneDeOutroNome = false;

        if (dados.clienteId) {
          if (!entrada.podeVerCliente) throw new ErroNegocio(SEM_PERMISSAO_DE_USAR_CLIENTE);
          const escolhido = await tx.cliente.findFirst({ where: { id: dados.clienteId, deletadoEm: null, ativo: true }, select: { id: true, nome: true, origem: true } });
          if (!escolhido) throw new ErroNegocio("O cliente escolhido não foi encontrado. Escolha outro ou crie um novo.");
          clienteId = escolhido.id;
          nomeDoCliente = escolhido.nome;
          origemDoCliente = escolhido.origem;
          reaproveitado = true;
        } else {
          const telefone = dados.telefone ? telefoneBrasileiroParaAgente(dados.telefone) : null;
          if (dados.telefone && !telefone) throw new ErroNegocio("Telefone: informe DDD e número (ex.: (22) 99999-9999).");
          const criacao = { origem: null, origemDetalhe: null, chaveApiId: null, criadoPorId: usuario.id };
          let criado: boolean;
          if (telefone) {
            // Só cliente ATIVO conta como "o mesmo": um cadastro arquivado não recebe proposta nova sem ninguém ver (o inativo some das listas).
            const r = await acharOuCriarClientePorTelefone(tx, { telefone, nome: nomeDigitado, criacao, auditoria, somenteAtivos: true });
            clienteId = r.clienteId;
            criado = r.criado;
            // Quem não vê Clientes não recebe o aviso (ele revelaria que o telefone já está cadastrado em nome de outra pessoa).
            telefoneDeOutroNome = r.criado && r.telefoneDeOutroNome && entrada.podeVerCliente;
          } else {
            // Sem telefone não há como saber se é a mesma pessoa: sempre cliente novo (nunca se mescla pelo nome).
            if (!entrada.podeCriarCliente) throw new ErroNegocio("Você não tem permissão para cadastrar cliente novo. Escolha um cliente já cadastrado.");
            const novo = await tx.cliente.create({
              data: { tipoPessoa: "PF", nome: nomeDigitado, criadoPorId: usuario.id, atualizadoPorId: usuario.id },
              select: { id: true, nome: true, telefone: true, whatsapp: true, origem: true },
            });
            await registrarAuditoria(tx, { usuario, entidade: "Cliente", entidadeId: novo.id, acao: "CRIAR", depois: { ...novo, ...extra }, ip });
            clienteId = novo.id;
            criado = true;
          }
          if (criado && !entrada.podeCriarCliente) throw new ErroNegocio("Você não tem permissão para cadastrar cliente novo. Escolha um cliente já cadastrado.");
          reaproveitado = !criado;
          if (reaproveitado && !entrada.podeVerCliente) throw new ErroNegocio(SEM_PERMISSAO_DE_USAR_CLIENTE);
          const lido = await tx.cliente.findUniqueOrThrow({ where: { id: clienteId }, select: { nome: true, origem: true } });
          nomeDoCliente = lido.nome;
          origemDoCliente = lido.origem;
          if (criado) {
            await registrarInteracao(tx, { tipo: "SISTEMA", texto: "Cliente cadastrado pela proposta rápida.", clienteId, usuarioId: usuario.id });
          }
        }

        // 2. Endereço da obra (só se a pessoa informou rua ou cidade; nunca se inventa UF).
        let enderecoObraId: string | null = null;
        if (dados.endereco || dados.cidade) {
          if (reaproveitado && !entrada.podeGravarEnderecoEmClienteExistente) {
            throw new ErroNegocio("Você não tem permissão para gravar endereço em cliente já cadastrado. Deixe endereço e cidade em branco e complete depois.");
          }
          enderecoObraId = await acharOuCriarEnderecoDeObra(tx, {
            clienteId,
            cidade: dados.cidade ?? null,
            logradouro: dados.endereco ?? null,
            criadoPorId: usuario.id,
            auditoria,
          });
        }

        // 3. Projeto (NOVO_LEAD; origem herdada do cliente quando ele tem; sem tarefa, notificação nem visita) e 4. rascunho da proposta.
        const projeto = await criarProjetoNaTransacao(tx, {
          usuario,
          ip,
          agora,
          origemDaOperacao: ORIGEM_PROPOSTA_RAPIDA,
          dados: { titulo: tituloDoProjetoRapido(dados.produto, nomeDoCliente), clienteId, enderecoObraId, responsavelId: usuario.id, origem: origemDoCliente },
        });
        const proposta = await criarRascunhoDeProposta(tx, {
          usuario,
          projetoId: projeto.id,
          ip,
          extraDaAuditoria: { ...extra, envioRapidoId: dados.envioId },
          complementoDaInteracao: " pela proposta rápida",
        });
        return { propostaId: proposta.id, numero: proposta.numero, projetoId: projeto.id, clienteId, clienteReaproveitado: reaproveitado, telefoneDeOutroNome, repetida: false };
      },
      { timeout: 30_000, maxWait: 10_000 },
    ),
  );
}
