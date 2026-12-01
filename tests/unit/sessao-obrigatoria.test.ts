import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Guarda estático: TODA Server Action e Route Handler precisa exigir sessão (spec seção 10).
 * Um arquivo "use server" transforma cada função exportada em endpoint público do navegador; esquecer
 * o `exigirSessao()` numa ação nova seria uma falha de segurança que nenhum outro teste pegaria.
 * O teste lê o código e FALHA quando uma ação ou rota nova não tem a checagem.
 */
const RAIZ = path.resolve(__dirname, "../../src");

function arquivos(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? arquivos(p) : /\.(ts|tsx)$/.test(e.name) ? [p] : [];
  });
}

const todos = arquivos(RAIZ);
const relativo = (f: string) => path.relative(RAIZ, f).split(path.sep).join("/");

/** Ações que precisam funcionar SEM sessão (ou que encerram a sessão), por motivo explícito. */
const ACOES_SEM_SESSAO: Record<string, string> = {
  entrar: "tela de login (não há sessão ainda; o bloqueio por tentativas está em autenticar())",
  sair: "encerra a sessão; não expõe dados",
};

/** Rotas públicas por desenho, e como cada uma se protege. */
const ROTAS_PUBLICAS: Record<string, string> = {
  "app/api/auth/[...nextauth]/route.ts": "Auth.js (login)",
  "app/api/health/route.ts": "verificação de saúde, não expõe dados",
  "app/api/cron/diario/route.ts": "protegida por CRON_SECRET (comparação em tempo constante)",
  "app/api/cron/visitas/route.ts": "protegida por CRON_SECRET (comparação em tempo constante), expira as reservas de visita do agente",
  "app/api/public/agenda/[token]/route.ts": "feed .ics assinável: token de 256 bits só com hash no banco, revogável, 404 uniforme, sem dados financeiros",
};

/**
 * Fase 8-A: toda rota de `app/api/v1/` é autenticada por CHAVE DE API dentro de `rotaV1` (Bearer lido do banco a cada requisição,
 * escopo, limite, Zod estrito, idempotência). A chave é uma identidade própria: não é usuário nem perfil e não passa por `can()`
 * de sessão (exceção explicada da 7C). Em vez de listar cada rota, exige-se que TODAS usem `rotaV1(` com a operação do escopo.
 */
const PREFIXO_ROTAS_V1 = "app/api/v1/";

function funcoesExportadas(texto: string): { nome: string; corpo: string }[] {
  const marcador = /^export async function (\w+)\(/gm;
  const achados = [...texto.matchAll(marcador)];
  return achados.map((m, i) => ({
    nome: m[1],
    corpo: texto.slice(m.index, i + 1 < achados.length ? achados[i + 1].index : undefined),
  }));
}

/** Corpo de uma função declarada neste arquivo (exportada ou não), para seguir delegações. */
function corpoDaFuncaoLocal(texto: string, nome: string): string | null {
  const m = new RegExp(`(?:async )?function ${nome}\\(`).exec(texto);
  if (!m) return null;
  const resto = texto.slice(m.index + 1);
  const proximo = resto.search(/\n(?:export )?(?:async )?function \w+\(/);
  return texto.slice(m.index, proximo === -1 ? undefined : m.index + 1 + proximo);
}

function exigeSessao(texto: string, corpo: string): boolean {
  if (/exigirSessao\(|sessaoParaApi\(/.test(corpo)) return true;
  // Delegação: a função chama outra do mesmo arquivo que exige a sessão (ex.: concluirTarefa -> mudarStatus).
  for (const chamada of corpo.matchAll(/\b(\w+)\(/g)) {
    const alvo = corpoDaFuncaoLocal(texto, chamada[1]);
    if (alvo && alvo !== corpo && /exigirSessao\(|sessaoParaApi\(/.test(alvo)) return true;
  }
  return false;
}

/**
 * Ações que não passam por `can()`, por motivo explícito (Fase 7C): só mexem em dados do PRÓPRIO usuário logado ou em
 * quem ainda nem tem sessão. Qualquer outra ação precisa conferir permissão.
 */
const ACOES_SEM_PERMISSAO: Record<string, string> = {
  entrar: "tela de login: ainda não há usuário",
  sair: "encerra a sessão do próprio usuário",
  trocarSenha: "o usuário troca a PRÓPRIA senha",
  listarNotificacoes: "notificações do próprio usuário (e as gerais), sem módulo",
  marcarNotificacoesComoLidas: "marca como lidas as notificações do próprio usuário",
};

/** A função (ou uma que ela chame no mesmo arquivo, até 3 níveis) confere `can(`? */
function conferePermissao(texto: string, corpo: string, nivel = 0, vistos = new Set<string>()): boolean {
  if (/(?<![\w.])can\(/.test(corpo)) return true;
  if (nivel >= 3) return false;
  for (const chamada of corpo.matchAll(/\b(\w+)\(/g)) {
    const nome = chamada[1];
    if (vistos.has(nome)) continue;
    vistos.add(nome);
    const alvo = corpoDaFuncaoLocal(texto, nome);
    if (alvo && alvo !== corpo && conferePermissao(texto, alvo, nivel + 1, vistos)) return true;
  }
  return false;
}

describe("Server Actions conferem permissão (Fase 7C, camada 3)", () => {
  const arquivosDeAcoes = todos.filter((f) => /^\s*["']use server["']/.test(fs.readFileSync(f, "utf8")));

  for (const arquivo of arquivosDeAcoes) {
    it(`${relativo(arquivo)}: toda ação confere can() além da sessão`, () => {
      const texto = fs.readFileSync(arquivo, "utf8");
      const semPermissao = funcoesExportadas(texto)
        .filter((f) => !ACOES_SEM_PERMISSAO[f.nome] && !conferePermissao(texto, f.corpo))
        .map((f) => f.nome);
      expect(semPermissao, `ações sem can() em ${relativo(arquivo)}`).toEqual([]);
    });
  }

  it("as exceções sem permissão existem de verdade (a lista não apodrece)", () => {
    const todasAsFuncoes = arquivosDeAcoes.flatMap((f) => funcoesExportadas(fs.readFileSync(f, "utf8")).map((x) => x.nome));
    for (const nome of Object.keys(ACOES_SEM_PERMISSAO)) expect(todasAsFuncoes, nome).toContain(nome);
  });
});

describe("Server Actions exigem sessão", () => {
  const arquivosDeAcoes = todos.filter((f) => /^\s*["']use server["']/.test(fs.readFileSync(f, "utf8")));

  it("encontra os arquivos de ações (o guarda não é vazio)", () => {
    expect(arquivosDeAcoes.length).toBeGreaterThanOrEqual(8);
  });

  for (const arquivo of arquivosDeAcoes) {
    it(`${relativo(arquivo)}: toda função exportada começa exigindo sessão`, () => {
      const texto = fs.readFileSync(arquivo, "utf8");
      const funcoes = funcoesExportadas(texto);
      expect(funcoes.length, "arquivo 'use server' sem funções exportadas").toBeGreaterThan(0);
      const semSessao = funcoes.filter((f) => !ACOES_SEM_SESSAO[f.nome] && !exigeSessao(texto, f.corpo)).map((f) => f.nome);
      expect(semSessao, `ações sem exigirSessao() em ${relativo(arquivo)}`).toEqual([]);
    });
  }

  it("as exceções sem sessão existem de verdade (a lista não apodrece)", () => {
    const todasAsFuncoes = arquivosDeAcoes.flatMap((f) => funcoesExportadas(fs.readFileSync(f, "utf8")).map((x) => x.nome));
    for (const nome of Object.keys(ACOES_SEM_SESSAO)) expect(todasAsFuncoes, nome).toContain(nome);
  });

  it("arquivos 'use server' só exportam funções assíncronas (o resto vira endpoint ou quebra o build)", () => {
    for (const arquivo of arquivosDeAcoes) {
      const texto = fs.readFileSync(arquivo, "utf8");
      const exportsNaoFuncao = [...texto.matchAll(/^export (const|let|var|class|default)\b.*$/gm)].map((m) => m[0]);
      expect(exportsNaoFuncao, relativo(arquivo)).toEqual([]);
    }
  });
});

describe("Route Handlers exigem sessão ou são públicos por desenho", () => {
  const rotas = todos.filter((f) => /\/route\.tsx?$/.test(f.split(path.sep).join("/")));

  it("encontra as rotas", () => {
    expect(rotas.length).toBeGreaterThanOrEqual(4);
  });

  for (const rota of rotas) {
    const nome = relativo(rota);
    const ehV1 = nome.startsWith(PREFIXO_ROTAS_V1);
    it(`${nome}: ${ehV1 ? "autenticada por chave de API (rotaV1)" : ROTAS_PUBLICAS[nome] ? "pública por desenho (" + ROTAS_PUBLICAS[nome] + ")" : "exige sessão"}`, () => {
      const texto = fs.readFileSync(rota, "utf8");
      if (ehV1) {
        // TODO método HTTP exportado é rotaV1(...) (com a operação do escopo) ou naoEncontrada (404 no formato do contrato):
        // um POST cru ao lado de um GET com rotaV1, ou a palavra num comentário, não passa.
        const semComentarios = texto.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
        const exportados = [...semComentarios.matchAll(/export\s+(?:const|async function|function)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b([^;]*)/g)];
        expect(exportados.length, `${nome} precisa exportar ao menos um método`).toBeGreaterThan(0);
        // Sem reexportar de outro lugar nem export default: o que sai da rota é só o que esta checagem leu.
        expect(semComentarios, `${nome} não pode usar export { ... } nem export default`).not.toMatch(/export\s*\{|export\s+default/);
        for (const m of exportados) {
          expect(m[2], `${nome} ${m[1]} precisa ser rotaV1(...) ou naoEncontrada`).toMatch(/^\s*=\s*(rotaV1\b[\s\S]*\boperacao:|naoEncontrada\s*$)/);
        }
        expect(texto, `${nome} não pode aceitar sessão: a identidade da API é a chave`).not.toMatch(/exigirSessao\(|sessaoParaApi\(|obterUsuarioAtual\(/);
        return;
      }
      if (ROTAS_PUBLICAS[nome]) {
        // A lista de rotas públicas precisa bater com a do proxy, senão a rota nem seria alcançável sem login.
        return;
      }
      expect(/sessaoParaApi\(|exigirSessao\(/.test(texto), `${nome} não chama sessaoParaApi()`).toBe(true);
    });
  }
});
