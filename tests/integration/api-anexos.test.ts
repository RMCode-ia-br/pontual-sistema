import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { POST as anexar } from "@/app/api/v1/projetos/[projetoId]/anexos/route";
import { POST as iniciarEnvio } from "@/app/api/v1/projetos/[projetoId]/anexos/envios/route";
import { POST as registrarResumo } from "@/app/api/v1/projetos/[projetoId]/timeline/route";
import { atorDeUsuario } from "@/lib/ator";
import { criarClientePrisma } from "@/lib/db/criar-cliente";
import { baixarObjeto, infoDoObjeto, removerObjeto } from "@/lib/storage";
import { listarInteracoesDoVinculo } from "@/modules/clientes/queries";
import { removerEnviosVencidosDeAnexo } from "@/modules/agente/limpeza";
import { emitirChaveApi } from "@/modules/integracoes/servico";

import { conferirContrato } from "../contrato/conferir";
import { achadosDeDadoSensivel } from "../contrato/dado-minimo";
import { comConexao, configurarResponsaveisDoAgente, criarUsuarioDeTeste } from "./banco-teste";

/**
 * Fase 8-A3: anexos em dois passos (URL de envio direto ao Storage) e linha do tempo da API do agente. Usa o Storage REAL com arquivos
 * pequenos gerados aqui; tudo o que sobe é removido ao fim. Só toca "Int Anexo" (cliente e projetos), "Int Api Anexo " (chave) e o
 * usuário "int-anexo-dest". A lista real de responsáveis do agente é guardada e devolvida.
 */
const PREFIXO = "Int Anexo";
const PREFIXO_CHAVE = "Int Api Anexo ";
const LOGIN_DESTINO = "int-anexo-dest";
const IP = "198.51.100.152";
const prisma = criarClientePrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL);
const dono = atorDeUsuario({ id: `int-anexo-${randomUUID()}`, nome: "Int Anexo Dono" });

let chave = "";
let chaveId = "";
let destinoId = "";
let projetoA = "";
let projetoB = "";
let clienteId = "";
let restaurarResponsaveis: () => Promise<void>;

async function limpar() {
  const caminhos = await comConexao(async (c) => {
    const projetos = `SELECT id FROM "Projeto" WHERE "clienteId" IN (SELECT id FROM "Cliente" WHERE nome LIKE '${PREFIXO} %')`;
    const rows = await c.query<{ caminho: string }>(
      `SELECT caminho FROM "EnvioAnexoApi" WHERE "projetoId" IN (${projetos}) UNION SELECT caminho FROM "Anexo" WHERE "entidadeTipo" = 'Projeto' AND "entidadeId" IN (${projetos}) AND caminho LIKE 'Projeto/%'`,
    );
    return rows.rows.map((r) => r.caminho);
  });
  for (const caminho of caminhos) await removerObjeto(caminho);
  await comConexao(async (c) => {
    const clientes = `SELECT id FROM "Cliente" WHERE nome LIKE '${PREFIXO} %'`;
    const projetos = `SELECT id FROM "Projeto" WHERE "clienteId" IN (${clientes})`;
    for (const { id } of (await c.query<{ id: string }>(`SELECT id FROM "Interacao" WHERE "projetoId" IN (${projetos})`)).rows) {
      await c.query(`DELETE FROM "Notificacao" WHERE "chaveUnica" LIKE $1`, [`agente:resumo:${id}:%`]);
    }
    await c.query(`DELETE FROM "EnvioAnexoApi" WHERE "projetoId" IN (${projetos})`);
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade IN ('Anexo','EnvioAnexoApi') AND "chaveApiId" IN (SELECT id FROM "ChaveApi" WHERE nome LIKE $1)`, [`${PREFIXO_CHAVE}%`]);
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'EnvioAnexoApi' AND "entidadeId" NOT IN (SELECT id FROM "EnvioAnexoApi")`).catch(() => undefined);
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'Projeto' AND "entidadeId" IN (${projetos})`);
    await c.query(`DELETE FROM "Anexo" WHERE "entidadeTipo" = 'Projeto' AND "entidadeId" IN (${projetos})`);
    await c.query(`DELETE FROM "Interacao" WHERE "projetoId" IN (${projetos})`);
    await c.query(`DELETE FROM "Projeto" WHERE "clienteId" IN (${clientes})`);
    await c.query(`DELETE FROM "Cliente" WHERE nome LIKE '${PREFIXO} %'`);
    const minhas = `SELECT id FROM "ChaveApi" WHERE nome LIKE $1`;
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade = 'ChaveApi' AND "entidadeId" IN (${minhas})`, [`${PREFIXO_CHAVE}%`]);
    await c.query(`DELETE FROM "RequisicaoIdempotente" WHERE "chaveApiId" IN (${minhas})`, [`${PREFIXO_CHAVE}%`]);
    await c.query(`DELETE FROM "LimiteRequisicao" WHERE alvo LIKE 'chave:%' AND substring(alvo from 7) IN (${minhas})`, [`${PREFIXO_CHAVE}%`]);
    await c.query(`DELETE FROM "LimiteRequisicao" WHERE alvo LIKE $1`, [`ip:${IP}%`]);
    await c.query(`DELETE FROM "ChaveApi" WHERE nome LIKE $1`, [`${PREFIXO_CHAVE}%`]);
    await c.query(`DELETE FROM "Usuario" WHERE login = $1`, [LOGIN_DESTINO]);
  });
}

let sequencia = 0;
const base = Date.now() % 1_000_000;
const codigo = () => `P-9999-${base * 100 + sequencia++}`;
/** Projeto novo só deste teste (o limite de 6 fotos por pedido vale por projeto, então testes que mandam foto recusada não dividem o projeto A). */
const novoProjetoDeTeste = async (titulo: string) => (await prisma.projeto.create({ data: { codigo: codigo(), titulo: `${PREFIXO} ${titulo}`, clienteId }, select: { id: true } })).id;

beforeAll(async () => {
  await limpar();
  await criarUsuarioDeTeste(LOGIN_DESTINO, "Senha-Int-Anexo-1");
  destinoId = await comConexao(async (c) => (await c.query<{ id: string }>(`SELECT id FROM "Usuario" WHERE login = $1`, [LOGIN_DESTINO])).rows[0]!.id);
  restaurarResponsaveis = (await configurarResponsaveisDoAgente([destinoId])).restaurar;
  const criada = await prisma.$transaction((tx) => emitirChaveApi(tx, dono, { nome: `${PREFIXO_CHAVE}agente`, limitePorMinuto: 600 }, null));
  chave = criada.chave;
  chaveId = criada.id;
  clienteId = (await prisma.cliente.create({ data: { nome: `${PREFIXO} Cliente`, origemDetalhe: PREFIXO }, select: { id: true } })).id;
  projetoA = (await prisma.projeto.create({ data: { codigo: codigo(), titulo: `${PREFIXO} projeto A`, clienteId }, select: { id: true } })).id;
  projetoB = (await prisma.projeto.create({ data: { codigo: codigo(), titulo: `${PREFIXO} projeto B`, clienteId }, select: { id: true } })).id;
});

afterAll(async () => {
  await limpar();
  await restaurarResponsaveis();
  await prisma.$disconnect();
});

// ---------------------------------------------------------------------------------------------------------------------
// Ajudantes
// ---------------------------------------------------------------------------------------------------------------------
type Handler = (req: NextRequest, extra: { params: Promise<{ projetoId: string }> }) => Promise<Response>;
function chamar(handler: Handler, projetoId: string, corpo: unknown, idempotencia = `anx-${randomUUID()}`, bruto?: string) {
  const req = new NextRequest(`http://localhost/api/v1/projetos/${projetoId}/x`, {
    method: "POST",
    headers: { authorization: `Bearer ${chave}`, "x-forwarded-for": IP, "idempotency-key": idempotencia, "content-type": "application/json" },
    body: bruto ?? JSON.stringify(corpo),
  });
  return handler(req, { params: Promise.resolve({ projetoId }) });
}
const iniciar = (projetoId: string, corpo: unknown, idem?: string) => chamar(iniciarEnvio as Handler, projetoId, corpo, idem);
const confirmar = (projetoId: string, envioId: string, idem?: string) => chamar(anexar as Handler, projetoId, { envioId }, idem);
const resumir = (projetoId: string, corpo: unknown, idem?: string) => chamar(registrarResumo as Handler, projetoId, corpo, idem);

type Envio = { envioId: string; url: string; metodo: string; cabecalhos: Record<string, string>; expiraEm: string };

async function pedirEnvio(projetoId: string, nomeArquivo: string, mimeType: string, tamanhoBytes: number): Promise<Envio> {
  const r = await iniciar(projetoId, { nomeArquivo, mimeType, tamanhoBytes });
  expect(r.status, await r.clone().text()).toBe(200);
  return r.json();
}
async function subir(envio: Envio, bytes: Uint8Array | Buffer): Promise<Response> {
  return fetch(envio.url, { method: "PUT", headers: envio.cabecalhos, body: bytes as BodyInit });
}
/** Pede o envio, sobe os bytes de verdade (PUT na URL assinada) e devolve o envio. */
async function enviar(projetoId: string, nome: string, mime: string, bytes: Uint8Array | Buffer, declarar = bytes.length): Promise<Envio> {
  const envio = await pedirEnvio(projetoId, nome, mime, declarar);
  const put = await subir(envio, bytes);
  expect(put.status, `PUT ${nome}: ${await put.clone().text()}`).toBeLessThan(300);
  return envio;
}
const caminhoDoEnvio = async (envioId: string) => (await prisma.envioAnexoApi.findUniqueOrThrow({ where: { id: envioId } })).caminho;

const jpegGrande = () => sharp({ create: { width: 3000, height: 2000, channels: 3, background: { r: 30, g: 90, b: 160 } } }).withExif({ IFD0: { Copyright: "SEGREDO-GPS-DO-CLIENTE" } }).jpeg().toBuffer();
const pdf = () => Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");
const dwg = (versao: string) => Buffer.concat([Buffer.from(versao), Buffer.alloc(5), Buffer.from([0x01, 0x1d, 0x00]), Buffer.alloc(200, 7)]);

// ---------------------------------------------------------------------------------------------------------------------
describe("envio em dois passos: foto, PDF e DWG", () => {
  it("foto JPEG grande com EXIF: sobe direto ao Storage, é reduzida a 1600 px, regravada SEM metadados, e o original some", async () => {
    const original = await jpegGrande();
    expect((await sharp(original).metadata()).exif).toBeDefined();
    const envio = await enviar(projetoA, "sacada.jpg", "image/jpeg", original);
    expect(envio.metodo).toBe("PUT");
    expect(envio.cabecalhos).toEqual({ "content-type": "image/jpeg", "x-upsert": "false" });
    const caminhoOriginal = await caminhoDoEnvio(envio.envioId);
    expect(caminhoOriginal).toMatch(new RegExp(`^Projeto/${projetoA}/[0-9a-f-]{36}\\.jpg$`));
    expect((await infoDoObjeto(caminhoOriginal))?.tamanhoBytes).toBe(original.length);

    const r = await confirmar(projetoA, envio.envioId);
    expect(r.status, await r.clone().text()).toBe(200);
    const corpo = await r.json();
    expect(conferirContrato("anexarArquivo", 200, corpo)).toEqual([]);
    expect(achadosDeDadoSensivel(corpo)).toEqual([]);
    expect(Object.keys(corpo)).toEqual(["anexoId"]);

    const anexo = await prisma.anexo.findUniqueOrThrow({ where: { id: corpo.anexoId } });
    expect([anexo.entidadeTipo, anexo.entidadeId, anexo.categoria, anexo.mime, anexo.nome, anexo.chaveApiId, anexo.criadoPorId, anexo.usarNoPortfolio]).toEqual(["Projeto", projetoA, "agente-whatsapp", "image/jpeg", "sacada.jpg", chaveId, null, false]);
    expect([anexo.larguraPx, anexo.alturaPx]).toEqual([1600, 1067]);
    expect(anexo.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(anexo.caminho).not.toBe(caminhoOriginal);
    // O arquivo final no Storage: sem EXIF e sem o texto que estava nos metadados.
    const final = await baixarObjeto(anexo.caminho);
    expect(final.length).toBe(anexo.tamanhoBytes);
    expect((await sharp(final).metadata()).exif).toBeUndefined();
    expect(Buffer.from(final).includes(Buffer.from("SEGREDO-GPS-DO-CLIENTE"))).toBe(false);
    // O original (com EXIF/GPS) fica até a limpeza diária (assim uma confirmação desfeita pode ser repetida) e a limpeza o remove.
    expect(await infoDoObjeto(caminhoOriginal)).not.toBeNull();
    const registro = await prisma.envioAnexoApi.findUniqueOrThrow({ where: { id: envio.envioId } });
    expect([registro.anexoId, registro.confirmadoEm !== null, registro.removidoEm]).toEqual([anexo.id, true, null]);
    await removerEnviosVencidosDeAnexo(prisma, new Date());
    expect(await infoDoObjeto(caminhoOriginal)).toBeNull();
    expect((await prisma.envioAnexoApi.findUniqueOrThrow({ where: { id: envio.envioId } })).removidoEm).not.toBeNull();
    expect(await infoDoObjeto(anexo.caminho)).not.toBeNull(); // o anexo final nunca é tocado
    // Auditoria com a chave.
    expect(await prisma.logAuditoria.count({ where: { entidade: "Anexo", entidadeId: anexo.id, acao: "CRIAR", chaveApiId: chaveId, usuarioId: null } })).toBe(1);
    expect(await prisma.logAuditoria.count({ where: { entidade: "EnvioAnexoApi", entidadeId: envio.envioId, acao: "CRIAR", chaveApiId: chaveId } })).toBe(1);
  });

  it("o passo 1 responde conforme o contrato e sem dado proibido", async () => {
    const r = await iniciar(projetoA, { nomeArquivo: "x.png", mimeType: "image/png", tamanhoBytes: 10 });
    const corpo = await r.json();
    expect(r.status).toBe(200);
    expect(conferirContrato("iniciarEnvioAnexo", 200, corpo)).toEqual([]);
    expect(achadosDeDadoSensivel(corpo)).toEqual([]);
    expect(Object.keys(corpo).sort()).toEqual(["cabecalhos", "envioId", "expiraEm", "metodo", "url"]);
    const minutos = (new Date(corpo.expiraEm).getTime() - Date.now()) / 60_000;
    expect(minutos).toBeGreaterThan(13);
    expect(minutos).toBeLessThanOrEqual(15);
  });

  it("PNG e WEBP também são processados e mantêm o formato", async () => {
    const png = await sharp({ create: { width: 2400, height: 1200, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } } }).png().toBuffer();
    const webp = await sharp({ create: { width: 1000, height: 500, channels: 3, background: { r: 0, g: 255, b: 0 } } }).webp().toBuffer();
    for (const [nome, mime, bytes, larguraEsperada] of [["a.png", "image/png", png, 1600], ["b.webp", "image/webp", webp, 1000]] as const) {
      const envio = await enviar(projetoA, nome, mime, bytes);
      const corpo = await (await confirmar(projetoA, envio.envioId)).json();
      const anexo = await prisma.anexo.findUniqueOrThrow({ where: { id: corpo.anexoId } });
      expect([anexo.mime, anexo.larguraPx], nome).toEqual([mime, larguraEsperada]);
      expect((await sharp(await baixarObjeto(anexo.caminho)).metadata()).format, nome).toBe(mime.split("/")[1]);
    }
  });

  it("PDF fica como chegou (mesmo objeto, sem interpretar); o anexo aponta para o objeto enviado", async () => {
    const bytes = pdf();
    const envio = await enviar(projetoA, "planta.pdf", "application/pdf", bytes);
    const corpo = await (await confirmar(projetoA, envio.envioId)).json();
    const anexo = await prisma.anexo.findUniqueOrThrow({ where: { id: corpo.anexoId } });
    expect([anexo.mime, anexo.tamanhoBytes, anexo.sha256, anexo.larguraPx]).toEqual(["application/pdf", bytes.length, null, null]);
    expect(anexo.caminho).toBe(await caminhoDoEnvio(envio.envioId));
    expect(Buffer.from(await baixarObjeto(anexo.caminho)).equals(bytes)).toBe(true);
    const registro = await prisma.envioAnexoApi.findUniqueOrThrow({ where: { id: envio.envioId } });
    expect(registro.removidoEm).toBeNull(); // o objeto enviado É o anexo: não é removido
  });

  it("DWG recente (cabeçalho AC1032) e antigo (AC1015) são aceitos e ficam como chegaram (e o bucket aceita image/vnd.dwg)", async () => {
    for (const versao of ["AC1032", "AC1015"]) {
      const bytes = dwg(versao);
      const envio = await enviar(projetoA, `desenho-${versao}.dwg`, "image/vnd.dwg", bytes);
      const r = await confirmar(projetoA, envio.envioId);
      expect(r.status, `${versao}: ${await r.clone().text()}`).toBe(200);
      const anexo = await prisma.anexo.findUniqueOrThrow({ where: { id: (await r.json()).anexoId } });
      expect([anexo.mime, anexo.tamanhoBytes, anexo.categoria], versao).toEqual(["image/vnd.dwg", bytes.length, "agente-whatsapp"]);
      expect(Buffer.from(await baixarObjeto(anexo.caminho)).subarray(0, 6).toString("latin1"), versao).toBe(versao);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe("arquivo recusado: tipo falso, HEIC, tamanho", () => {
  const recusado = async (envio: Envio, status: number, codigo: string, projetoId = projetoA) => {
    const r = await confirmar(projetoId, envio.envioId);
    const corpo = await r.json();
    expect([r.status, corpo.codigo], JSON.stringify(corpo)).toEqual([status, codigo]);
    expect(conferirContrato("anexarArquivo", status, corpo)).toEqual([]);
    return corpo;
  };

  it("extensão de imagem com conteúdo de OUTRO tipo é recusada e o objeto é apagado do Storage", async () => {
    const envio = await enviar(projetoA, "foto.jpg", "image/jpeg", pdf());
    const caminho = await caminhoDoEnvio(envio.envioId);
    expect(await infoDoObjeto(caminho)).not.toBeNull();
    await recusado(envio, 422, "TIPO_NAO_ACEITO");
    expect(await infoDoObjeto(caminho)).toBeNull();
    expect(await prisma.anexo.count({ where: { caminho } })).toBe(0);
    expect((await prisma.envioAnexoApi.findUniqueOrThrow({ where: { id: envio.envioId } })).confirmadoEm).toBeNull();
  });

  it("PNG declarado com bytes de JPEG, e executável como PDF, também", async () => {
    const jpeg = await sharp({ create: { width: 50, height: 50, channels: 3, background: "#123456" } }).jpeg().toBuffer();
    await recusado(await enviar(projetoA, "a.png", "image/png", jpeg), 422, "TIPO_NAO_ACEITO");
    await recusado(await enviar(projetoA, "b.pdf", "application/pdf", Buffer.concat([Buffer.from("MZ"), Buffer.alloc(100)])), 422, "TIPO_NAO_ACEITO");
  });

  it("texto que só COMEÇA como DWG ('AC1032 ...') é recusado", async () => {
    await recusado(await enviar(projetoA, "falso.dwg", "image/vnd.dwg", Buffer.from("AC1032 isto é um texto qualquer, não um desenho")), 422, "TIPO_NAO_ACEITO");
  });

  it("HEIC (foto do iPhone) é recusado com mensagem clara, mesmo declarado como JPEG; declarar image/heic já é 422 na entrada", async () => {
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypheic"), Buffer.alloc(40)]);
    // Projeto próprio: com o limite de 6 fotos por pedido (8-A4), as fotos dos testes anteriores esgotariam o projeto A.
    const projeto = await novoProjetoDeTeste("HEIC");
    const corpo = await recusado(await enviar(projeto, "iphone.jpg", "image/jpeg", heic), 422, "TIPO_NAO_ACEITO", projeto);
    expect(corpo.mensagem).toContain("HEIC");
    const r = await iniciar(projeto, { nomeArquivo: "iphone.heic", mimeType: "image/heic", tamanhoBytes: 1000 });
    expect([r.status, (await r.json()).codigo]).toEqual([422, "DADOS_INVALIDOS"]);
  });

  it("imagem truncada (assinatura certa, corpo quebrado) é recusada", async () => {
    const inteira = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#abcdef" } }).jpeg().toBuffer();
    const projeto = await novoProjetoDeTeste("truncada");
    await recusado(await enviar(projeto, "quebrada.jpg", "image/jpeg", inteira.subarray(0, 150)), 422, "TIPO_NAO_ACEITO", projeto);
  });

  it("tamanho acima de 10 MB é recusado na entrada (422); arquivo MAIOR que o declarado é recusado na confirmação e apagado; o bucket também barra 10,5 MB", async () => {
    const acima = await iniciar(projetoA, { nomeArquivo: "enorme.pdf", mimeType: "application/pdf", tamanhoBytes: 10 * 1024 * 1024 + 1 });
    const corpo = await acima.json();
    expect([acima.status, corpo.codigo]).toEqual([422, "DADOS_INVALIDOS"]);
    expect(conferirContrato("iniciarEnvioAnexo", 422, corpo)).toEqual([]);
    const zero = await iniciar(projetoA, { nomeArquivo: "vazio.pdf", mimeType: "application/pdf", tamanhoBytes: 0 });
    expect(zero.status).toBe(422);

    // Declarou 100 bytes e subiu 2.000: a confirmação confere o tamanho REAL.
    const envio = await enviar(projetoA, "mentiu.pdf", "application/pdf", Buffer.concat([pdf(), Buffer.alloc(2000)]), 100);
    const caminho = await caminhoDoEnvio(envio.envioId);
    await recusado(envio, 422, "DADOS_INVALIDOS");
    expect(await infoDoObjeto(caminho)).toBeNull();

    // O próprio bucket recusa arquivo acima de 10 MB (defesa além do servidor).
    const grande = await pedirEnvio(projetoA, "grande.pdf", "application/pdf", 1000);
    const put = await subir(grande, Buffer.concat([pdf(), Buffer.alloc(10.5 * 1024 * 1024)]));
    expect(put.status).toBeGreaterThanOrEqual(400);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe("idempotência, prazo e vínculo do envio", () => {
  it("repetir a MESMA chave devolve o mesmo envio e a mesma URL; confirmar duas vezes (chaves diferentes) devolve o MESMO anexo, sem duplicar", async () => {
    const k = `anx-${randomUUID()}`;
    const corpoPedido = { nomeArquivo: "repete.pdf", mimeType: "application/pdf", tamanhoBytes: pdf().length };
    const a = await (await iniciar(projetoA, corpoPedido, k)).json();
    const repetida = await iniciar(projetoA, corpoPedido, k);
    expect(repetida.headers.get("idempotent-replayed")).toBe("true");
    expect(await repetida.json()).toEqual(a);
    expect(await prisma.envioAnexoApi.count({ where: { id: a.envioId } })).toBe(1);

    expect((await subir(a, pdf())).status).toBeLessThan(300);
    const kc = `anx-${randomUUID()}`;
    const c1 = await (await confirmar(projetoA, a.envioId, kc)).json();
    const replay = await confirmar(projetoA, a.envioId, kc);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(await replay.json()).toEqual(c1);
    const c2 = await (await confirmar(projetoA, a.envioId, `anx-${randomUUID()}`)).json(); // outra chave, mesmo envio
    expect(c2.anexoId).toBe(c1.anexoId);
    expect(await prisma.anexo.count({ where: { caminho: await caminhoDoEnvio(a.envioId) } })).toBe(1);
  });

  it("confirmações simultâneas do mesmo envio criam UM anexo", async () => {
    const envio = await enviar(projetoA, "simultaneo.pdf", "application/pdf", pdf());
    const respostas = await Promise.all(Array.from({ length: 4 }, () => confirmar(projetoA, envio.envioId, `anx-${randomUUID()}`).then((r) => r.json())));
    expect(new Set(respostas.map((r) => r.anexoId)).size).toBe(1);
    expect(await prisma.anexo.count({ where: { caminho: await caminhoDoEnvio(envio.envioId) } })).toBe(1);
  });

  it("confirmar antes de o arquivo chegar é 422 ENVIO_NAO_CONCLUIDO (e dá para confirmar depois de subir)", async () => {
    const envio = await pedirEnvio(projetoA, "cedo.pdf", "application/pdf", pdf().length);
    const cedo = await confirmar(projetoA, envio.envioId);
    expect([cedo.status, (await cedo.json()).codigo]).toEqual([422, "ENVIO_NAO_CONCLUIDO"]);
    expect((await subir(envio, pdf())).status).toBeLessThan(300);
    expect((await confirmar(projetoA, envio.envioId)).status).toBe(200);
  });

  it("depois de 15 minutos a confirmação é recusada e o objeto sai do Storage", async () => {
    const envio = await enviar(projetoA, "vencido.pdf", "application/pdf", pdf());
    await prisma.envioAnexoApi.update({ where: { id: envio.envioId }, data: { expiraEm: new Date(Date.now() - 1000) } });
    const r = await confirmar(projetoA, envio.envioId);
    expect([r.status, (await r.json()).codigo]).toEqual([422, "ENVIO_NAO_CONCLUIDO"]);
    expect(await infoDoObjeto(await caminhoDoEnvio(envio.envioId))).toBeNull();
  });

  it("envio de OUTRO projeto, envio inexistente e projeto inexistente: 404", async () => {
    const doB = await pedirEnvio(projetoB, "b.pdf", "application/pdf", 10);
    for (const r of [await confirmar(projetoA, doB.envioId), await confirmar(projetoA, "nao-existe")]) {
      expect([r.status, (await r.json()).codigo]).toEqual([404, "NAO_ENCONTRADO"]);
    }
    const semProjeto = await iniciar("projeto-que-nao-existe", { nomeArquivo: "x.pdf", mimeType: "application/pdf", tamanhoBytes: 10 });
    expect([semProjeto.status, (await semProjeto.json()).codigo]).toEqual([404, "NAO_ENCONTRADO"]);
    // Projeto excluído (exclusão lógica) também é 404.
    const excluido = (await prisma.projeto.create({ data: { codigo: codigo(), titulo: `${PREFIXO} excluído`, clienteId, deletadoEm: new Date() }, select: { id: true } })).id;
    expect((await iniciar(excluido, { nomeArquivo: "x.pdf", mimeType: "application/pdf", tamanhoBytes: 10 })).status).toBe(404);
  });

  it("campo desconhecido no corpo é 422", async () => {
    const r = await iniciar(projetoA, { nomeArquivo: "x.pdf", mimeType: "application/pdf", tamanhoBytes: 10, intruso: 1 });
    expect([r.status, (await r.json()).codigo]).toEqual([422, "DADOS_INVALIDOS"]);
    const c = await confirmar(projetoA, "x");
    expect(c.status).toBe(404);
    const c2 = await chamar(anexar as Handler, projetoA, { envioId: "x", base64: "AAAA" });
    expect(c2.status).toBe(422); // o contrato antigo (base64) não é mais aceito
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe("cota de 30 anexos do agente por projeto", () => {
  const anexosFalsos = (projetoId: string, quantos: number, categoria = "agente-whatsapp") =>
    prisma.anexo.createMany({ data: Array.from({ length: quantos }, (_, i) => ({ entidadeTipo: "Projeto", entidadeId: projetoId, categoria, nome: `f${i}.jpg`, caminho: `Int Anexo/${randomUUID()}-${i}.jpg`, mime: "image/jpeg", tamanhoBytes: 10, chaveApiId: chaveId })) });
  const pedir = (projetoId: string) => iniciar(projetoId, { nomeArquivo: "c.pdf", mimeType: "application/pdf", tamanhoBytes: 10 });

  it("com 28 anexos cabem mais 2 envios; o 3º é 422 LIMITE_DE_ANEXOS (envios pendentes contam)", async () => {
    const p = (await prisma.projeto.create({ data: { codigo: codigo(), titulo: `${PREFIXO} cota 28`, clienteId }, select: { id: true } })).id;
    await anexosFalsos(p, 28);
    expect((await pedir(p)).status).toBe(200);
    expect((await pedir(p)).status).toBe(200);
    const terceiro = await pedir(p);
    const corpo = await terceiro.json();
    expect([terceiro.status, corpo.codigo]).toEqual([422, "LIMITE_DE_ANEXOS"]);
    expect(conferirContrato("iniciarEnvioAnexo", 422, corpo)).toEqual([]);
  });

  it("com 30 anexos já anexados, nenhum envio novo; anexo excluído (exclusão lógica) libera uma vaga; envio expirado não conta; outras categorias não contam", async () => {
    const p = (await prisma.projeto.create({ data: { codigo: codigo(), titulo: `${PREFIXO} cota`, clienteId }, select: { id: true } })).id;
    await anexosFalsos(p, 30);
    await anexosFalsos(p, 40, "foto-obra"); // do sistema, não do agente
    expect((await pedir(p)).status).toBe(422);
    const um = await prisma.anexo.findFirstOrThrow({ where: { entidadeId: p, categoria: "agente-whatsapp" } });
    await prisma.anexo.update({ where: { id: um.id }, data: { deletadoEm: new Date() } });
    const liberada = await pedir(p);
    expect(liberada.status).toBe(200);
    expect((await pedir(p)).status).toBe(422); // a vaga foi ocupada pelo envio pendente
    await prisma.envioAnexoApi.updateMany({ where: { projetoId: p }, data: { expiraEm: new Date(Date.now() - 1000) } });
    expect((await pedir(p)).status).toBe(200); // o pendente expirou: a vaga voltou
  });

  it("pedidos SIMULTÂNEOS não passam do limite: com 29 anexos, de 6 pedidos exatamente 1 vale", async () => {
    const p = (await prisma.projeto.create({ data: { codigo: codigo(), titulo: `${PREFIXO} cota paralela`, clienteId }, select: { id: true } })).id;
    await anexosFalsos(p, 29);
    const respostas = await Promise.all(Array.from({ length: 6 }, () => pedir(p)));
    const codigos = await Promise.all(respostas.map(async (r) => (r.status === 200 ? "ok" : (await r.json()).codigo)));
    expect(codigos.filter((c) => c === "ok")).toHaveLength(1);
    expect(codigos.filter((c) => c === "LIMITE_DE_ANEXOS")).toHaveLength(5);
    expect(await prisma.envioAnexoApi.count({ where: { projetoId: p } })).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe("limpeza diária (cron) dos envios vencidos", () => {
  it("remove do Storage o objeto que subiu e nunca foi confirmado, marca como removido, é idempotente e nunca toca no que foi confirmado", async () => {
    const solto = await enviar(projetoA, "esquecido.pdf", "application/pdf", pdf());
    const confirmado = await enviar(projetoA, "confirmado.pdf", "application/pdf", pdf());
    expect((await confirmar(projetoA, confirmado.envioId)).status).toBe(200);
    const caminhoSolto = await caminhoDoEnvio(solto.envioId);
    const caminhoConfirmado = await caminhoDoEnvio(confirmado.envioId);
    await prisma.envioAnexoApi.updateMany({ where: { id: { in: [solto.envioId, confirmado.envioId] } }, data: { expiraEm: new Date(Date.now() - 60_000) } });

    const primeira = await removerEnviosVencidosDeAnexo(prisma, new Date());
    expect(primeira.enviosRemovidos).toBeGreaterThanOrEqual(1);
    expect(await infoDoObjeto(caminhoSolto)).toBeNull();
    expect((await prisma.envioAnexoApi.findUniqueOrThrow({ where: { id: solto.envioId } })).removidoEm).not.toBeNull();
    // O confirmado continua: objeto, anexo e linha intactos.
    expect(await infoDoObjeto(caminhoConfirmado)).not.toBeNull();
    expect((await prisma.envioAnexoApi.findUniqueOrThrow({ where: { id: confirmado.envioId } })).removidoEm).toBeNull();

    const marca = (await prisma.envioAnexoApi.findUniqueOrThrow({ where: { id: solto.envioId } })).removidoEm;
    await removerEnviosVencidosDeAnexo(prisma, new Date());
    expect((await prisma.envioAnexoApi.findUniqueOrThrow({ where: { id: solto.envioId } })).removidoEm).toEqual(marca); // segunda rodada: nada muda
  });

  it("a rota do cron chama a limpeza dos envios, isolada das recorrências do financeiro", async () => {
    const { readFileSync } = await import("node:fs");
    const rota = readFileSync("src/app/api/cron/diario/route.ts", "utf8");
    expect(rota).toContain("removerEnviosVencidosDeAnexo(");
    expect(rota.indexOf("removerEnviosVencidosDeAnexo(")).toBeLessThan(rota.indexOf("estenderRecorrencias(tx"));
    expect(rota).toContain("cron.diario.limpeza-anexos-api");
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe("POST /projetos/{id}/timeline", () => {
  it("registra o resumo na linha do tempo (WhatsApp, ligado à chave), atualiza o resumo do projeto e avisa o responsável", async () => {
    const texto = "Cliente quer guarda-corpo na sacada (3,2 m). Prefere visita na terça. Mandou 3 fotos.";
    const r = await resumir(projetoA, { tipo: "RESUMO_AGENTE", texto });
    expect(r.status, await r.clone().text()).toBe(200);
    const corpo = await r.json();
    expect(conferirContrato("registrarNaLinhaDoTempo", 200, corpo)).toEqual([]);
    expect(achadosDeDadoSensivel(corpo)).toEqual([]);
    expect(Object.keys(corpo)).toEqual(["registroId"]);

    const interacao = await prisma.interacao.findUniqueOrThrow({ where: { id: corpo.registroId } });
    expect([interacao.tipo, interacao.texto, interacao.projetoId, interacao.clienteId, interacao.chaveApiId, interacao.criadoPorId]).toEqual(["WHATSAPP", texto, projetoA, clienteId, chaveId, null]);
    expect((await prisma.projeto.findUniqueOrThrow({ where: { id: projetoA } })).resumoAtendimento).toBe(texto);
    const notificacoes = await prisma.notificacao.findMany({ where: { chaveUnica: { startsWith: `agente:resumo:${corpo.registroId}:` } } });
    expect(notificacoes.map((n) => [n.usuarioId, n.tipo, n.link])).toEqual([[destinoId, "RESUMO_AGENTE", `/projetos/${projetoA}`]]);
    expect(await prisma.logAuditoria.count({ where: { entidade: "Projeto", entidadeId: projetoA, acao: "RESUMO_AGENTE", chaveApiId: chaveId } })).toBe(1);

    // Na tela do projeto, o autor é "Agente de atendimento".
    const itens = await listarInteracoesDoVinculo({ projetoId: projetoA });
    expect(itens.find((i) => i.id === corpo.registroId)?.autor).toBe("Agente de atendimento");
  });

  it("repetir a MESMA chave não duplica; o texto é guardado como dado (HTML não é interpretado)", async () => {
    const k = `tl-${randomUUID()}`;
    const corpo = { tipo: "RESUMO_AGENTE", texto: "<script>alert(1)</script> <b>negrito</b> & \"aspas\"" };
    const a = await (await resumir(projetoA, corpo, k)).json();
    const repetida = await resumir(projetoA, corpo, k);
    expect(repetida.headers.get("idempotent-replayed")).toBe("true");
    expect(await repetida.json()).toEqual(a);
    expect(await prisma.interacao.count({ where: { projetoId: projetoA, texto: corpo.texto } })).toBe(1);
    expect((await prisma.interacao.findUniqueOrThrow({ where: { id: a.registroId } })).texto).toBe(corpo.texto);
  });

  it("até 4.000 caracteres vale; 4.001, vazio, tipo errado e campo desconhecido são 422 (nunca cortado em silêncio); projeto inexistente é 404", async () => {
    const limite = await resumir(projetoA, { tipo: "RESUMO_AGENTE", texto: "x".repeat(4000) });
    expect(limite.status).toBe(200);
    const id = (await limite.json()).registroId;
    expect((await prisma.interacao.findUniqueOrThrow({ where: { id } })).texto).toHaveLength(4000);

    for (const ruim of [{ tipo: "RESUMO_AGENTE", texto: "x".repeat(4001) }, { tipo: "RESUMO_AGENTE", texto: "   " }, { tipo: "OUTRO", texto: "oi" }, { tipo: "RESUMO_AGENTE", texto: "oi", extra: 1 }]) {
      const r = await resumir(projetoA, ruim);
      expect([r.status, (await r.json()).codigo], JSON.stringify(ruim).slice(0, 60)).toEqual([422, "DADOS_INVALIDOS"]);
    }
    const sem = await resumir("nao-existe", { tipo: "RESUMO_AGENTE", texto: "oi" });
    expect([sem.status, (await sem.json()).codigo]).toEqual([404, "NAO_ENCONTRADO"]);
  });

  it("não deixa dado do cliente no log (o texto do resumo nunca vai para o log aberto)", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const erro = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const segredo = "SEGREDO-5522999991234-do-cliente";
    await resumir(projetoA, { tipo: "RESUMO_AGENTE", texto: segredo });
    await enviar(projetoA, "log.pdf", "application/pdf", pdf());
    expect(JSON.stringify([...log.mock.calls, ...erro.mock.calls])).not.toContain(segredo);
    vi.restoreAllMocks();
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe("revisão com pistas (8-A3)", () => {
  it("o envio de uma chave não é confirmado por OUTRA chave (404), nem de outro projeto", async () => {
    const outra = await prisma.$transaction((tx) => emitirChaveApi(tx, dono, { nome: `${PREFIXO_CHAVE}outra`, limitePorMinuto: 600 }, null));
    const envio = await enviar(projetoA, "da-primeira.pdf", "application/pdf", pdf());
    const req = new NextRequest(`http://localhost/api/v1/projetos/${projetoA}/anexos`, {
      method: "POST",
      headers: { authorization: `Bearer ${outra.chave}`, "x-forwarded-for": IP, "idempotency-key": `anx-${randomUUID()}`, "content-type": "application/json" },
      body: JSON.stringify({ envioId: envio.envioId }),
    });
    const r = await (anexar as Handler)(req, { params: Promise.resolve({ projetoId: projetoA }) });
    expect([r.status, (await r.json()).codigo]).toEqual([404, "NAO_ENCONTRADO"]);
    // e a dona do envio ainda confirma normalmente (o objeto não foi tocado)
    expect((await confirmar(projetoA, envio.envioId)).status).toBe(200);
  });

  it("a URL de envio é de uso único: um segundo PUT no mesmo caminho é recusado (antes e depois da confirmação)", async () => {
    const envio = await enviar(projetoA, "uma-vez.pdf", "application/pdf", pdf());
    const antes = await subir(envio, Buffer.concat([pdf(), Buffer.from("trocado")]));
    expect(antes.status, "segundo PUT antes da confirmação").toBeGreaterThanOrEqual(400);
    expect((await confirmar(projetoA, envio.envioId)).status).toBe(200);
    const depois = await subir(envio, Buffer.from("conteúdo qualquer que não é PDF"));
    expect(depois.status, "segundo PUT depois da confirmação").toBeGreaterThanOrEqual(400);
    const anexo = await prisma.anexo.findFirstOrThrow({ where: { caminho: await caminhoDoEnvio(envio.envioId) } });
    expect(Buffer.from(await baixarObjeto(anexo.caminho)).equals(pdf())).toBe(true);
  });

  it("PDF enviado com Content-Type diferente do declarado é recusado e apagado", async () => {
    const envio = await pedirEnvio(projetoA, "tipo.pdf", "application/pdf", pdf().length);
    const put = await fetch(envio.url, { method: "PUT", headers: { ...envio.cabecalhos, "content-type": "text/plain" }, body: pdf() as BodyInit });
    expect(put.status).toBeLessThan(300);
    const r = await confirmar(projetoA, envio.envioId);
    const corpo = await r.json();
    expect([r.status, corpo.codigo], JSON.stringify(corpo)).toEqual([422, "DADOS_INVALIDOS"]);
    expect(await infoDoObjeto(await caminhoDoEnvio(envio.envioId))).toBeNull();
  });

  it("o nome guardado tem a extensão do tipo real, sem caminho nem caracteres de direção", async () => {
    const envio = await enviar(projetoA, "..\\..\\relatorio‮fdp.html", "application/pdf", pdf());
    const corpo = await (await confirmar(projetoA, envio.envioId)).json();
    const anexo = await prisma.anexo.findUniqueOrThrow({ where: { id: corpo.anexoId } });
    expect(anexo.nome).toBe("relatoriofdp.pdf");
  });

  it("caractere NUL no texto ou no nome é 422 (nunca 500 em laço)", async () => {
    const a = await resumir(projetoA, { tipo: "RESUMO_AGENTE", texto: "oi\u0000tchau" });
    expect([a.status, (await a.json()).codigo]).toEqual([422, "DADOS_INVALIDOS"]);
    const b = await iniciar(projetoA, { nomeArquivo: "a\u0000b.pdf", mimeType: "application/pdf", tamanhoBytes: 10 });
    expect([b.status, (await b.json()).codigo]).toEqual([422, "DADOS_INVALIDOS"]);
  });

  it("imagem acima de 40 megapixels é recusada com mensagem clara e o objeto sai do Storage", async () => {
    const enorme = await sharp({ create: { width: 7000, height: 7000, channels: 3, background: "#fff" } }).png().toBuffer();
    const projeto = await novoProjetoDeTeste("40 megapixels");
    const envio = await enviar(projeto, "enorme.png", "image/png", enorme);
    const r = await confirmar(projeto, envio.envioId);
    const corpo = await r.json();
    expect([r.status, corpo.codigo]).toEqual([422, "TIPO_NAO_ACEITO"]);
    expect(corpo.mensagem).toMatch(/megapixels/);
    expect(await infoDoObjeto(await caminhoDoEnvio(envio.envioId))).toBeNull();
  });
});
