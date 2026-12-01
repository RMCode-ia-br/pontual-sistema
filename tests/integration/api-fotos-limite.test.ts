import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { POST as anexar } from "@/app/api/v1/projetos/[projetoId]/anexos/route";
import { POST as iniciarEnvio } from "@/app/api/v1/projetos/[projetoId]/anexos/envios/route";
import { atorDeUsuario } from "@/lib/ator";
import { criarClientePrisma } from "@/lib/db/criar-cliente";
import { gravarObjeto, infoDoObjeto, removerObjeto } from "@/lib/storage";
import { emitirChaveApi } from "@/modules/integracoes/servico";

import { conferirContrato } from "../contrato/conferir";
import { comConexao, configurarResponsaveisDoAgente, criarUsuarioDeTeste } from "./banco-teste";

/**
 * Fase 8-A4, B6: limite de FOTOS por pedido (padrão 6; Configurações > Integrações). Só JPEG, PNG e WEBP contam; PDF e DWG não. Conferido no
 * passo 1 (para o agente não subir arquivo à toa) e, de forma definitiva, no passo 2, sob o mesmo bloqueio do projeto. Usa o Storage REAL com
 * arquivos minúsculos gerados aqui; tudo o que sobe é removido ao fim. Só toca "Int Foto" (cliente e projetos), "Int Api Foto " (chave) e o
 * usuário "int-foto-dest". O limite é lido do banco (nenhum teste altera a configuração do dono).
 */
const PREFIXO = "Int Foto";
const PREFIXO_CHAVE = "Int Api Foto ";
const LOGIN_DESTINO = "int-foto-dest";
const IP = "198.51.100.155";
const prisma = criarClientePrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL);
const dono = atorDeUsuario({ id: `int-foto-${randomUUID()}`, nome: "Int Foto Dono" });

let chave = "";
let chaveId = "";
let clienteId = "";
let limite = 6;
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
    await c.query(`DELETE FROM "EnvioAnexoApi" WHERE "projetoId" IN (${projetos})`);
    await c.query(`DELETE FROM "LogAuditoria" WHERE entidade IN ('Anexo','EnvioAnexoApi') AND "chaveApiId" IN (SELECT id FROM "ChaveApi" WHERE nome LIKE $1)`, [`${PREFIXO_CHAVE}%`]);
    await c.query(`DELETE FROM "Anexo" WHERE "entidadeTipo" = 'Projeto' AND "entidadeId" IN (${projetos})`);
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
const codigoDeProjeto = () => `P-9999-${base * 100 + sequencia++}`;
const novoProjeto = async (titulo: string) => (await prisma.projeto.create({ data: { codigo: codigoDeProjeto(), titulo: `${PREFIXO} ${titulo}`, clienteId }, select: { id: true } })).id;

beforeAll(async () => {
  await limpar();
  await criarUsuarioDeTeste(LOGIN_DESTINO, "Senha-Int-Foto-1");
  const destinoId = await comConexao(async (c) => (await c.query<{ id: string }>(`SELECT id FROM "Usuario" WHERE login = $1`, [LOGIN_DESTINO])).rows[0]!.id);
  restaurarResponsaveis = (await configurarResponsaveisDoAgente([destinoId])).restaurar;
  const criada = await prisma.$transaction((tx) => emitirChaveApi(tx, dono, { nome: `${PREFIXO_CHAVE}agente`, limitePorMinuto: 1000 }, null));
  chave = criada.chave;
  chaveId = criada.id;
  clienteId = (await prisma.cliente.create({ data: { nome: `${PREFIXO} Cliente`, origemDetalhe: PREFIXO }, select: { id: true } })).id;
  limite = (await prisma.configuracaoEmpresa.findUniqueOrThrow({ where: { id: "singleton" }, select: { limiteFotosPedido: true } })).limiteFotosPedido;
});

afterAll(async () => {
  await limpar();
  await restaurarResponsaveis();
  await prisma.$disconnect();
});

// ---------------------------------------------------------------------------------------------------------------------
type Handler = (req: NextRequest, extra: { params: Promise<{ projetoId: string }> }) => Promise<Response>;
function chamar(handler: Handler, projetoId: string, corpo: unknown, idem = `fto-${randomUUID()}`) {
  const req = new NextRequest(`http://localhost/api/v1/projetos/${projetoId}/x`, {
    method: "POST",
    headers: { authorization: `Bearer ${chave}`, "x-forwarded-for": IP, "idempotency-key": idem, "content-type": "application/json" },
    body: JSON.stringify(corpo),
  });
  return handler(req, { params: Promise.resolve({ projetoId }) });
}
type Envio = { envioId: string; url: string; cabecalhos: Record<string, string> };
const pedirEnvio = (projetoId: string, nome: string, mime: string, tamanho: number, idem?: string) => chamar(iniciarEnvio as Handler, projetoId, { nomeArquivo: nome, mimeType: mime, tamanhoBytes: tamanho }, idem);
const confirmar = (projetoId: string, envioId: string) => chamar(anexar as Handler, projetoId, { envioId });

const foto = (cor: number) => sharp({ create: { width: 24, height: 24, channels: 3, background: { r: cor % 255, g: 80, b: 120 } } }).jpeg().toBuffer();
const pdf = () => Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");
const dwg = () => Buffer.concat([Buffer.from("AC1032"), Buffer.alloc(5), Buffer.from([0x01, 0x1d, 0x00]), Buffer.alloc(200, 7)]);

/** Pede o envio de uma foto e sobe os bytes de verdade (PUT na URL assinada). */
async function enviarFoto(projetoId: string, indice: number): Promise<Envio> {
  const bytes = await foto(indice * 17);
  const r = await pedirEnvio(projetoId, `foto-${indice}.jpg`, "image/jpeg", bytes.length);
  expect(r.status, await r.clone().text()).toBe(200);
  const envio = (await r.json()) as Envio;
  const put = await fetch(envio.url, { method: "PUT", headers: envio.cabecalhos, body: new Uint8Array(bytes) });
  expect(put.status).toBeLessThan(300);
  return envio;
}
const fotosVivas = (projetoId: string) => prisma.anexo.count({ where: { entidadeTipo: "Projeto", entidadeId: projetoId, categoria: "agente-whatsapp", deletadoEm: null, mime: { in: ["image/jpeg", "image/png", "image/webp"] } } });

// ---------------------------------------------------------------------------------------------------------------------
describe("limite de fotos por pedido", () => {
  it("a última foto do limite passa nos DOIS passos e a seguinte recebe 422 LIMITE_DE_FOTOS (definitivo, no formato do contrato)", async () => {
    const projeto = await novoProjeto("limite");
    for (let i = 1; i <= limite; i++) {
      const envio = await enviarFoto(projeto, i);
      const r = await confirmar(projeto, envio.envioId);
      expect(r.status, `foto ${i}: ${await r.clone().text()}`).toBe(200);
    }
    expect(await fotosVivas(projeto)).toBe(limite);

    // Passo 1: a foto seguinte já é recusada, antes de subir arquivo nenhum.
    const bytes = await foto(999);
    const recusada = await pedirEnvio(projeto, "extra.jpg", "image/jpeg", bytes.length);
    const corpo = await recusada.json();
    expect([recusada.status, corpo.codigo]).toEqual([422, "LIMITE_DE_FOTOS"]);
    expect(corpo.mensagem).toContain(String(limite));
    expect(conferirContrato("iniciarEnvioAnexo", recusada.status, corpo)).toEqual([]);
    expect(await prisma.envioAnexoApi.count({ where: { projetoId: projeto } })).toBe(limite); // nada novo foi criado
  });

  it("PDF e DWG NÃO contam nos 6: passam mesmo com o limite de fotos cheio", async () => {
    const projeto = await novoProjeto("pdf e dwg");
    for (let i = 1; i <= limite; i++) expect((await confirmar(projeto, (await enviarFoto(projeto, i)).envioId)).status).toBe(200);
    for (const [nome, mime, bytes] of [
      ["planta.pdf", "application/pdf", pdf()],
      ["projeto.dwg", "image/vnd.dwg", dwg()],
    ] as const) {
      const r = await pedirEnvio(projeto, nome, mime, bytes.length);
      expect(r.status, nome).toBe(200);
      const envio = (await r.json()) as Envio;
      expect((await fetch(envio.url, { method: "PUT", headers: envio.cabecalhos, body: new Uint8Array(bytes) })).status).toBeLessThan(300);
      const c = await confirmar(projeto, envio.envioId);
      expect(c.status, `${nome}: ${await c.clone().text()}`).toBe(200);
    }
    expect(await fotosVivas(projeto)).toBe(limite);
  });

  it("repetir o MESMO pedido de envio (mesma Idempotency-Key) não consome uma segunda vaga", async () => {
    const projeto = await novoProjeto("repeticao");
    for (let i = 1; i < limite; i++) expect((await confirmar(projeto, (await enviarFoto(projeto, i)).envioId)).status).toBe(200);
    // Falta UMA vaga: o pedido repetido com a mesma chave devolve o mesmo envio e continua sobrando exatamente essa vaga.
    const bytes = await foto(777);
    const idem = `fto-${randomUUID()}`;
    const a = await pedirEnvio(projeto, "repetida.jpg", "image/jpeg", bytes.length, idem);
    const b = await pedirEnvio(projeto, "repetida.jpg", "image/jpeg", bytes.length, idem);
    expect(a.status).toBe(200);
    const envio = (await a.json()) as Envio;
    expect(await b.json()).toEqual(envio);
    expect(b.headers.get("idempotent-replayed")).toBe("true");
    expect(await prisma.envioAnexoApi.count({ where: { projetoId: projeto, confirmadoEm: null } })).toBe(1);
    await fetch(envio.url, { method: "PUT", headers: envio.cabecalhos, body: new Uint8Array(bytes) });
    expect((await confirmar(projeto, envio.envioId)).status).toBe(200);
    expect(await fotosVivas(projeto)).toBe(limite);
  });

  it("pedidos de envio simultâneos nunca passam do limite (os que sobram recebem 422 LIMITE_DE_FOTOS)", async () => {
    const projeto = await novoProjeto("pedidos simultaneos");
    const bytes = await foto(555);
    const total = limite + 3;
    const respostas = await Promise.all(Array.from({ length: total }, (_, i) => pedirEnvio(projeto, `s${i}.jpg`, "image/jpeg", bytes.length)));
    const codigos = await Promise.all(respostas.map(async (r) => (r.status === 200 ? "ok" : (await r.json()).codigo)));
    expect(codigos.filter((c) => c === "ok")).toHaveLength(limite);
    expect(codigos.filter((c) => c === "LIMITE_DE_FOTOS")).toHaveLength(3);
    expect(await prisma.envioAnexoApi.count({ where: { projetoId: projeto } })).toBe(limite);
  });

  it("a barreira do passo 2 é definitiva: um envio de foto que escapou do passo 1 é recusado na confirmação, o arquivo é apagado e a vaga não estoura", async () => {
    const projeto = await novoProjeto("barreira");
    for (let i = 1; i <= limite; i++) expect((await confirmar(projeto, (await enviarFoto(projeto, i)).envioId)).status).toBe(200);
    // Simula o que o passo 1 impediria (ex.: o limite foi baixado depois do pedido): cria o envio pelo banco e sobe o arquivo de verdade.
    const bytes = await foto(333);
    const caminho = `Projeto/${projeto}/${randomUUID()}.jpg`;
    await gravarObjeto(caminho, bytes, "image/jpeg");
    const envio = await prisma.envioAnexoApi.create({ data: { chaveApiId: chaveId, projetoId: projeto, caminho, nomeArquivo: "escapou.jpg", mimeDeclarado: "image/jpeg", tamanhoDeclarado: bytes.length, expiraEm: new Date(Date.now() + 10 * 60_000) }, select: { id: true } });
    const r = await confirmar(projeto, envio.id);
    const corpo = await r.json();
    expect([r.status, corpo.codigo]).toEqual([422, "LIMITE_DE_FOTOS"]);
    expect(conferirContrato("anexarArquivo", r.status, corpo)).toEqual([]);
    expect(await infoDoObjeto(caminho)).toBeNull(); // nada recusado fica guardado
    expect(await fotosVivas(projeto)).toBe(limite);
  });

  it("confirmações simultâneas de fotos além do limite: no máximo o limite é anexado", async () => {
    const projeto = await novoProjeto("confirmacoes simultaneas");
    const total = limite + 2;
    const envios: string[] = [];
    for (let i = 0; i < total; i++) {
      const bytes = await foto(i * 29 + 5);
      const caminho = `Projeto/${projeto}/${randomUUID()}.jpg`;
      await gravarObjeto(caminho, bytes, "image/jpeg");
      envios.push((await prisma.envioAnexoApi.create({ data: { chaveApiId: chaveId, projetoId: projeto, caminho, nomeArquivo: `c${i}.jpg`, mimeDeclarado: "image/jpeg", tamanhoDeclarado: bytes.length, expiraEm: new Date(Date.now() + 10 * 60_000) }, select: { id: true } })).id);
    }
    const respostas = await Promise.all(envios.map((id) => confirmar(projeto, id)));
    const status = respostas.map((r) => r.status).sort();
    expect(status.filter((s) => s === 200)).toHaveLength(limite);
    expect(status.filter((s) => s === 422)).toHaveLength(2);
    expect(await fotosVivas(projeto)).toBe(limite);
  });
});
