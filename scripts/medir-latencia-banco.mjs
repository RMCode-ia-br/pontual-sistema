// Medição da ida ao banco (SÓ LEITURA: SELECT 1 e uma leitura simples). Uso: npm run banco:latencia
// Não imprime URL nem segredo. Compara com a Fase 7B (17/11/2026, mesma máquina de desenvolvimento -> Supabase de São Paulo):
// a 7B só mediu UMA via (a URL não ficou registrada); a comparação com a 7B vale só para a porta 5432. Não há linha de base da 6543.
import { config } from "dotenv";
import pg from "pg";

config({ path: ".env.local", quiet: true });
config({ quiet: true });
const { Client } = pg;

const AMOSTRAS = { aberta: 60, tabela: 30, nova: 20, aquecimento: 3 };
const ms = (t0) => Number(process.hrtime.bigint() - t0) / 1e6;
const pct = (v, p) => { const s = [...v].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]; };
const estat = (v) => ({ mediana: pct(v, 50), p95: pct(v, 95), pior: Math.max(...v) });
const celula = (e) => (e ? `${e.mediana.toFixed(0)} / ${e.p95.toFixed(0)} / ${e.pior.toFixed(0)}` : "n/d");

function novoCliente(nome) {
  const u = new URL(process.env[nome]);
  u.searchParams.delete("pgbouncer");
  return new Client({ connectionString: u.toString(), ssl: { rejectUnauthorized: false } });
}

async function medir(nome) {
  if (!process.env[nome]) return { erro: "variável não definida" };
  try {
    const c = novoCliente(nome);
    await c.connect();
    const aberta = [];
    for (let i = 0; i < AMOSTRAS.aberta + AMOSTRAS.aquecimento; i++) {
      const t = process.hrtime.bigint();
      await c.query("SELECT 1");
      if (i >= AMOSTRAS.aquecimento) aberta.push(ms(t));
    }
    const tabela = [];
    for (let i = 0; i < AMOSTRAS.tabela; i++) {
      const t = process.hrtime.bigint();
      await c.query(`SELECT id FROM "ConfiguracaoEmpresa" WHERE id = 'singleton'`);
      tabela.push(ms(t));
    }
    await c.end();
    const nova = [];
    for (let i = 0; i < AMOSTRAS.nova; i++) {
      const t = process.hrtime.bigint();
      const n = novoCliente(nome);
      await n.connect();
      await n.query("SELECT 1");
      nova.push(ms(t));
      await n.end();
    }
    return { aberta: estat(aberta), tabela: estat(tabela), nova: estat(nova), porta: new URL(process.env[nome]).port || "5432" };
  } catch (e) {
    return { erro: `falha (${e.code || e.name})` };
  }
}

async function principal() {
  const direta = await medir("DIRECT_URL");
  const pooler = await medir("DATABASE_URL");
  const col = (r, campo) => (r.erro ? r.erro : celula(r[campo]));
  const agora = new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
  console.log(`Ida ao banco, ${agora} (America/Sao_Paulo). Células: mediana / p95 / pior, em ms.`);
  console.log("");
  console.log("| Medida | Fase 7B (17/11/2026, só a 5432) | DIRECT_URL (5432) | DATABASE_URL (6543) |");
  console.log("|---|---|---|---|");
  console.log(`| SELECT 1, conexão aberta (n=${AMOSTRAS.aberta}) | 15 / 21 / n/d | ${col(direta, "aberta")} | ${col(pooler, "aberta")} |`);
  console.log(`| Leitura simples de tabela (n=${AMOSTRAS.tabela}) | n/d | ${col(direta, "tabela")} | ${col(pooler, "tabela")} |`);
  console.log(`| Conexão nova + SELECT 1 (n=${AMOSTRAS.nova}) | 135 / 262 / n/d | ${col(direta, "nova")} | ${col(pooler, "nova")} |`);
  console.log("");
  console.log("Ressalvas: não há linha de base da 6543 (a 7B não registrou qual URL mediu); a comparação com a 7B vale só para a 5432.");
  console.log("Critério para rodar a suíte completa: conexão nova na 5432 com mediana < 300 ms. A 6543 é só INFORMATIVA (sem critério: não há linha de base).");
  if (!direta.nova) console.log("Veredito: sem medida da 5432 (" + (direta.erro || "n/d") + "): não dá para decidir.");
  else console.log(direta.nova.mediana < 300 ? "Veredito: SEGUIR (conexão nova na 5432 com mediana " + direta.nova.mediana.toFixed(0) + " ms, abaixo de 300 ms)." : "Veredito: ESPERAR (conexão nova na 5432 com mediana " + direta.nova.mediana.toFixed(0) + " ms, acima de 300 ms); medir de novo mais tarde.");
}

await principal();
