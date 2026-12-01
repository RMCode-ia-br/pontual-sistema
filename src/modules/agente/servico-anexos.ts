import "server-only";

import { randomUUID } from "node:crypto";

import type { Prisma } from "@/generated/prisma/client";
import { ErroNegocio } from "@/lib/acoes";
import { ErroApi } from "@/lib/api-v1/erros";
import { chaveApiIdDoAtor, type Ator } from "@/lib/ator";
import { registrarAuditoria } from "@/lib/auditoria";
import {
  CATEGORIA_ANEXO_DO_AGENTE,
  EXTENSAO_DO_MIME,
  LIMITE_DE_FOTOS_PADRAO,
  MIMES_DE_FOTO,
  TAMANHO_MAXIMO_DO_ANEXO_BYTES,
  type MimeDoAgente,
  ehMimeDeFoto,
  nomeFinalDoAnexo,
  prazoDoEnvio,
  vagasDeFoto,
  vagasNaCota,
} from "@/lib/dominio/anexos-agente";
import { processarFotoDoAgente, type FormatoDeFoto } from "@/lib/imagem/foto-agente";
import { baixarObjeto, criarUrlDeUpload, gravarObjeto, infoDoObjeto, lerPrimeirosBytes, removerObjeto } from "@/lib/storage";
import { sanitizarNomeArquivo } from "@/lib/storage/regras";
import { MIME_DO_TIPO_REAL, tipoRealDoArquivo } from "@/lib/storage/tipo-real";

import type { NovoEnvioAnexo } from "./schemas";

type Tx = Prisma.TransactionClient;
type Contexto = { ip: string | null; agora: Date };

export type EnvioAutorizado = { envioId: string; url: string; metodo: "PUT"; cabecalhos: Record<string, string>; expiraEm: string };

/** Fotos por pedido que o agente pode enviar (Configurações > Integrações; padrão 6). PDF e DWG não contam. */
async function limiteDeFotos(tx: Tx): Promise<number> {
  const config = await tx.configuracaoEmpresa.findUnique({ where: { id: "singleton" }, select: { limiteFotosPedido: true } });
  return config?.limiteFotosPedido ?? LIMITE_DE_FOTOS_PADRAO;
}

function mensagemDoLimiteDeFotos(limite: number): string {
  return `Este pedido já tem o máximo de ${limite} fotos. Não envie mais fotos: avise o cliente e siga o atendimento (PDF e DWG não contam).`;
}

/** Fotos do agente já anexadas e vivas no projeto (só JPEG, PNG e WEBP). */
function fotosVivasDoProjeto(tx: Tx, projetoId: string): Promise<number> {
  return tx.anexo.count({ where: { entidadeTipo: "Projeto", entidadeId: projetoId, categoria: CATEGORIA_ANEXO_DO_AGENTE, deletadoEm: null, mime: { in: [...MIMES_DE_FOTO] } } });
}

async function exigirProjeto(tx: Tx, projetoId: string) {
  const projeto = await tx.projeto.findFirst({ where: { id: projetoId, deletadoEm: null }, select: { id: true } });
  if (!projeto) throw new ErroApi("NAO_ENCONTRADO", "Projeto não encontrado.");
  return projeto;
}

/**
 * Passo 1 do envio de foto ou documento: confere o projeto, o tipo declarado, o tamanho (até 10 MB) e a cota de 30 anexos do agente
 * por projeto (os já anexados mais os envios pendentes), cria o pedido de envio e a URL de envio de uso único, direto no Storage.
 * Sob lock do projeto: pedidos simultâneos nunca passam do limite.
 */
export async function iniciarEnvio(tx: Tx, ator: Ator, projetoId: string, dados: NovoEnvioAnexo, ctx: Contexto): Promise<EnvioAutorizado> {
  const chaveApiId = chaveApiIdDoAtor(ator);
  if (!chaveApiId) throw new Error("O envio de anexo da API só vale para uma chave de API.");
  await exigirProjeto(tx, projetoId);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`anexo-agente:${projetoId}`}))`;

  // Limite de FOTOS por pedido (6): só JPEG, PNG e WEBP contam. É conferido aqui (para o agente não subir arquivo à toa) e, de forma
  // definitiva, na confirmação, sob o mesmo bloqueio do projeto. O teto geral de 30 anexos continua abaixo, como segurança.
  if (ehMimeDeFoto(dados.mimeType)) {
    const limite = await limiteDeFotos(tx);
    const [fotos, fotosPendentes] = await Promise.all([
      fotosVivasDoProjeto(tx, projetoId),
      tx.envioAnexoApi.count({ where: { projetoId, confirmadoEm: null, removidoEm: null, expiraEm: { gt: ctx.agora }, mimeDeclarado: { in: [...MIMES_DE_FOTO] } } }),
    ]);
    if (vagasDeFoto(fotos, fotosPendentes, limite) < 1) throw new ErroApi("LIMITE_DE_FOTOS", mensagemDoLimiteDeFotos(limite));
  }

  const [vivos, pendentes] = await Promise.all([
    tx.anexo.count({ where: { entidadeTipo: "Projeto", entidadeId: projetoId, categoria: CATEGORIA_ANEXO_DO_AGENTE, deletadoEm: null } }),
    tx.envioAnexoApi.count({ where: { projetoId, confirmadoEm: null, removidoEm: null, expiraEm: { gt: ctx.agora } } }),
  ]);
  if (vagasNaCota(vivos, pendentes) < 1) {
    throw new ErroApi("LIMITE_DE_ANEXOS", "Este projeto já tem o máximo de 30 anexos do agente (contando os envios em andamento).");
  }

  const caminho = `Projeto/${projetoId}/${randomUUID()}.${EXTENSAO_DO_MIME[dados.mimeType]}`;
  const expiraEm = prazoDoEnvio(ctx.agora);
  const envio = await tx.envioAnexoApi.create({
    data: { chaveApiId, projetoId, caminho, nomeArquivo: sanitizarNomeArquivo(dados.nomeArquivo), mimeDeclarado: dados.mimeType, tamanhoDeclarado: dados.tamanhoBytes, expiraEm },
    select: { id: true },
  });
  const { url } = await criarUrlDeUpload(caminho);
  await registrarAuditoria(tx, {
    usuario: null,
    ator,
    entidade: "EnvioAnexoApi",
    entidadeId: envio.id,
    acao: "CRIAR",
    depois: { projetoId, mimeDeclarado: dados.mimeType, tamanhoDeclarado: dados.tamanhoBytes },
    ip: ctx.ip,
  });
  return { envioId: envio.id, url, metodo: "PUT", cabecalhos: { "content-type": dados.mimeType, "x-upsert": "false" }, expiraEm: expiraEm.toISOString() };
}

/** Recusa o arquivo enviado: apaga o objeto do Storage (nada recusado fica guardado) e responde 422. */
async function recusar(caminho: string, codigo: "TIPO_NAO_ACEITO" | "DADOS_INVALIDOS" | "LIMITE_DE_FOTOS", mensagem: string): Promise<never> {
  await removerObjeto(caminho);
  throw new ErroApi(codigo, mensagem);
}

/**
 * Passo 2: confirma o arquivo que o agente subiu direto ao Storage e o anexa ao projeto. O servidor NÃO confia no que foi declarado:
 * confere o tamanho real e o TIPO REAL pela assinatura dos bytes (JPEG, PNG, WEBP, PDF e DWG; HEIC e o resto são recusados). Foto é
 * reduzida a 1600 px e regravada SEM metadados (o GPS do cliente não fica guardado); PDF e DWG ficam como chegaram, sem interpretar.
 * Idempotente: confirmar de novo o mesmo envio devolve o mesmo anexo.
 */
export async function confirmarEnvio(tx: Tx, ator: Ator, projetoId: string, envioId: string, ctx: Contexto): Promise<{ anexoId: string }> {
  const chaveApiId = chaveApiIdDoAtor(ator);
  if (!chaveApiId) throw new Error("O envio de anexo da API só vale para uma chave de API.");
  await exigirProjeto(tx, projetoId);
  // Duas confirmações do mesmo envio ao mesmo tempo (chaves de idempotência diferentes) esperam uma pela outra.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`envio-anexo:${envioId}`}))`;

  const envio = await tx.envioAnexoApi.findFirst({ where: { id: envioId, projetoId, chaveApiId } });
  if (!envio) throw new ErroApi("NAO_ENCONTRADO", "Envio não encontrado neste projeto.");
  if (envio.confirmadoEm && envio.anexoId) return { anexoId: envio.anexoId };

  if (envio.expiraEm.getTime() <= ctx.agora.getTime()) {
    await removerObjeto(envio.caminho);
    throw new ErroApi("ENVIO_NAO_CONCLUIDO", "O prazo deste envio acabou (15 minutos). Peça um novo envio.");
  }
  const info = await infoDoObjeto(envio.caminho);
  if (!info) throw new ErroApi("ENVIO_NAO_CONCLUIDO", "O arquivo ainda não chegou ao Storage. Faça o PUT na URL do envio e confirme de novo.");
  if (info.tamanhoBytes !== envio.tamanhoDeclarado || info.tamanhoBytes > TAMANHO_MAXIMO_DO_ANEXO_BYTES) {
    return recusar(envio.caminho, "DADOS_INVALIDOS", "O tamanho do arquivo enviado não bate com o declarado (ou passa de 10 MB).");
  }

  const real = tipoRealDoArquivo(await lerPrimeirosBytes(envio.caminho, 16));
  if (real === "HEIC") {
    return recusar(envio.caminho, "TIPO_NAO_ACEITO", "HEIC (foto do iPhone) não é aceito. Envie a foto em JPEG, PNG ou WEBP, ou encaminhe à equipe.");
  }
  if (real === "DESCONHECIDO") return recusar(envio.caminho, "TIPO_NAO_ACEITO", "O conteúdo do arquivo não é de um tipo aceito (JPEG, PNG, WEBP, PDF ou DWG).");
  const mimeReal = MIME_DO_TIPO_REAL[real];
  if (mimeReal !== envio.mimeDeclarado) {
    return recusar(envio.caminho, "TIPO_NAO_ACEITO", "O conteúdo do arquivo não é do tipo declarado.");
  }

  // PDF e DWG: o objeto enviado É o anexo (sem interpretar) e fica com o Content-Type que o PUT trouxe; se divergir do declarado, o
  // Storage serviria o arquivo com o tipo errado. Foto é regravada, então o tipo do PUT não importa.
  const ehFoto = real === "JPEG" || real === "PNG" || real === "WEBP";
  if (!ehFoto && info.mime.split(";")[0]!.trim().toLowerCase() !== envio.mimeDeclarado) {
    return recusar(envio.caminho, "DADOS_INVALIDOS", "O Content-Type do PUT não é o declarado no pedido de envio. O arquivo foi apagado: peça um novo envio e faça o PUT com o mesmo Content-Type.");
  }

  // Barreira DEFINITIVA do limite de fotos: sob o mesmo bloqueio do projeto do passo 1, confirmações simultâneas nunca passam do limite.
  // (O bloqueio do envio vem antes e o do projeto depois; o passo 1 só toma o do projeto: não há ciclo.)
  if (ehFoto) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`anexo-agente:${projetoId}`}))`;
    const limite = await limiteDeFotos(tx);
    if ((await fotosVivasDoProjeto(tx, projetoId)) >= limite) return recusar(envio.caminho, "LIMITE_DE_FOTOS", mensagemDoLimiteDeFotos(limite));
  }

  // Foto: reduz, tira os metadados e grava um objeto novo.
  let caminhoFinal = envio.caminho;
  let tamanhoFinal = info.tamanhoBytes;
  let extras: { sha256?: string; larguraPx?: number; alturaPx?: number } = {};
  let objetoNovo = false;
  if (ehFoto) {
    const formato: FormatoDeFoto = real === "JPEG" ? "jpeg" : real === "PNG" ? "png" : "webp";
    // O download fica FORA do catch: falha do Storage é transitória (503 para o agente repetir), não "imagem danificada".
    const original = await baixarObjeto(envio.caminho);
    let foto;
    try {
      foto = await processarFotoDoAgente(original, formato);
    } catch (erro) {
      // A mensagem de `processarFotoDoAgente` já é para o agente (imagem grande demais, animada, danificada...).
      return recusar(envio.caminho, "TIPO_NAO_ACEITO", erro instanceof ErroNegocio ? erro.message : "Não consegui ler a imagem: o arquivo parece incompleto ou danificado.");
    }
    caminhoFinal = `Projeto/${projetoId}/${randomUUID()}.${foto.extensao}`;
    await gravarObjeto(caminhoFinal, foto.bytes, foto.mime);
    objetoNovo = true;
    tamanhoFinal = foto.bytes.length;
    extras = { sha256: foto.sha256, larguraPx: foto.larguraPx, alturaPx: foto.alturaPx };
  }

  try {
    const anexo = await tx.anexo.create({
      data: {
        entidadeTipo: "Projeto",
        entidadeId: projetoId,
        categoria: CATEGORIA_ANEXO_DO_AGENTE,
        nome: nomeFinalDoAnexo(envio.nomeArquivo, EXTENSAO_DO_MIME[mimeReal as MimeDoAgente]),
        caminho: caminhoFinal,
        mime: mimeReal,
        tamanhoBytes: tamanhoFinal,
        usarNoPortfolio: false,
        chaveApiId,
        ...extras,
      },
      select: { id: true },
    });
    await tx.envioAnexoApi.update({ where: { id: envio.id }, data: { confirmadoEm: ctx.agora, anexoId: anexo.id } });
    await registrarAuditoria(tx, {
      usuario: null,
      ator,
      entidade: "Anexo",
      entidadeId: anexo.id,
      acao: "CRIAR",
      depois: { projetoId, categoria: CATEGORIA_ANEXO_DO_AGENTE, mime: mimeReal, tamanhoBytes: tamanhoFinal },
      ip: ctx.ip,
    });
    // O original (com EXIF e GPS) NÃO é apagado aqui: se o commit (ou a gravação da idempotência) falhar depois deste ponto, o anexo
    // é desfeito e o agente reconfirma o mesmo envio, que precisa do original. A limpeza diária do cron (`removerEnviosVencidosDeAnexo`)
    // remove o original de todo envio confirmado cujo anexo aponta para outro objeto, e só marca `removidoEm` se a remoção der certo.
    return { anexoId: anexo.id };
  } catch (erro) {
    // Nada foi confirmado (a transação desfaz): o objeto novo não pode ficar órfão no Storage.
    if (objetoNovo) await removerObjeto(caminhoFinal);
    throw erro;
  }
}
