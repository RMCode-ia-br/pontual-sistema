-- Fase 8-A1: chaves de API com escopo, idempotência e limite de requisições da API v1 (agente de atendimento).
-- Aditiva: um enum, três tabelas novas, uma coluna em "LogAuditoria" (chave que fez a ação) e uma em
-- "ConfiguracaoEmpresa" (validade da Idempotency-Key, 48 h). Nenhum dado existente muda.

-- CreateEnum
CREATE TYPE "EscopoChaveApi" AS ENUM ('AGENTE_ATENDIMENTO');

-- AlterTable
ALTER TABLE "ConfiguracaoEmpresa" ADD COLUMN     "apiIdempotenciaHoras" INTEGER NOT NULL DEFAULT 48;

-- AlterTable
ALTER TABLE "LogAuditoria" ADD COLUMN     "chaveApiId" TEXT;

-- CreateTable
CREATE TABLE "ChaveApi" (
    "id" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "prefixo" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "escopo" "EscopoChaveApi" NOT NULL,
    "limitePorMinuto" INTEGER NOT NULL DEFAULT 60,
    "expiraEm" TIMESTAMP(3),
    "revogadaEm" TIMESTAMP(3),
    "revogadaPorId" TEXT,
    "ultimoUsoEm" TIMESTAMP(3),
    "ultimoIp" TEXT,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizadoEm" TIMESTAMP(3) NOT NULL,
    "criadoPorId" TEXT,
    "atualizadoPorId" TEXT,
    "deletadoEm" TIMESTAMP(3),

    CONSTRAINT "ChaveApi_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RequisicaoIdempotente" (
    "id" TEXT NOT NULL,
    "chaveApiId" TEXT NOT NULL,
    "operacao" TEXT NOT NULL,
    "chave" TEXT NOT NULL,
    "hashCorpo" TEXT NOT NULL,
    "status" INTEGER NOT NULL,
    "corpo" JSONB NOT NULL,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiraEm" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RequisicaoIdempotente_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LimiteRequisicao" (
    "alvo" TEXT NOT NULL,
    "janela" TIMESTAMP(3) NOT NULL,
    "total" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "LimiteRequisicao_pkey" PRIMARY KEY ("alvo","janela")
);

-- CreateIndex
CREATE UNIQUE INDEX "ChaveApi_prefixo_key" ON "ChaveApi"("prefixo");

-- CreateIndex
CREATE UNIQUE INDEX "ChaveApi_hash_key" ON "ChaveApi"("hash");

-- CreateIndex
CREATE INDEX "RequisicaoIdempotente_expiraEm_idx" ON "RequisicaoIdempotente"("expiraEm");

-- CreateIndex
CREATE UNIQUE INDEX "RequisicaoIdempotente_chaveApiId_operacao_chave_key" ON "RequisicaoIdempotente"("chaveApiId", "operacao", "chave");

-- CreateIndex
CREATE INDEX "LimiteRequisicao_janela_idx" ON "LimiteRequisicao"("janela");

-- CreateIndex
CREATE INDEX "LogAuditoria_chaveApiId_criadoEm_idx" ON "LogAuditoria"("chaveApiId", "criadoEm");

-- AddForeignKey
ALTER TABLE "RequisicaoIdempotente" ADD CONSTRAINT "RequisicaoIdempotente_chaveApiId_fkey" FOREIGN KEY ("chaveApiId") REFERENCES "ChaveApi"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Segurança (docs/DECISOES.md, item 15): toda tabela com RLS ligado e sem política,
-- e sem privilégios para os papéis públicos do Supabase (anon/authenticated). Idempotente.
DO $$
DECLARE
  tabela record;
  papel text;
BEGIN
  FOR tabela IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tabela.tablename);
  END LOOP;
  FOREACH papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = papel) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', papel);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', papel);
    END IF;
  END LOOP;
END
$$;
