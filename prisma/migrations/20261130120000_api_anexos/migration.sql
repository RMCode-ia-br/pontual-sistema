-- Fase 8-A3: anexos da API do agente de atendimento, em dois passos (o arquivo sobe direto ao Storage; a Vercel aceita no máximo 4,5 MB de
-- corpo por requisição).
-- Aditiva: a tabela nova "EnvioAnexoApi" (o pedido de envio, a URL de uso único e a confirmação) e a origem do anexo em "Anexo" (a chave de
-- API que o criou), com chaves estrangeiras RESTRICT (uma chave, um projeto ou um anexo com vínculos nunca é apagado). Nenhum dado existente
-- muda: a coluna nova nasce vazia e a tabela nova nasce sem linhas.

-- AlterTable
ALTER TABLE "Anexo" ADD COLUMN     "chaveApiId" TEXT;

-- CreateTable
CREATE TABLE "EnvioAnexoApi" (
    "id" TEXT NOT NULL,
    "chaveApiId" TEXT NOT NULL,
    "projetoId" TEXT NOT NULL,
    "caminho" TEXT NOT NULL,
    "nomeArquivo" TEXT NOT NULL,
    "mimeDeclarado" TEXT NOT NULL,
    "tamanhoDeclarado" INTEGER NOT NULL,
    "expiraEm" TIMESTAMP(3) NOT NULL,
    "confirmadoEm" TIMESTAMP(3),
    "anexoId" TEXT,
    "removidoEm" TIMESTAMP(3),
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EnvioAnexoApi_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EnvioAnexoApi_caminho_key" ON "EnvioAnexoApi"("caminho");

-- CreateIndex
CREATE UNIQUE INDEX "EnvioAnexoApi_anexoId_key" ON "EnvioAnexoApi"("anexoId");

-- CreateIndex
CREATE INDEX "EnvioAnexoApi_projetoId_confirmadoEm_idx" ON "EnvioAnexoApi"("projetoId", "confirmadoEm");

-- CreateIndex
CREATE INDEX "EnvioAnexoApi_expiraEm_idx" ON "EnvioAnexoApi"("expiraEm");

-- AddForeignKey
ALTER TABLE "Anexo" ADD CONSTRAINT "Anexo_chaveApiId_fkey" FOREIGN KEY ("chaveApiId") REFERENCES "ChaveApi"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnvioAnexoApi" ADD CONSTRAINT "EnvioAnexoApi_chaveApiId_fkey" FOREIGN KEY ("chaveApiId") REFERENCES "ChaveApi"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnvioAnexoApi" ADD CONSTRAINT "EnvioAnexoApi_projetoId_fkey" FOREIGN KEY ("projetoId") REFERENCES "Projeto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnvioAnexoApi" ADD CONSTRAINT "EnvioAnexoApi_anexoId_fkey" FOREIGN KEY ("anexoId") REFERENCES "Anexo"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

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
