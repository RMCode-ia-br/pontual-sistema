-- Fase 8-A2: clientes e leads da API do agente de atendimento.
-- Aditiva: a origem do registro (a chave de API que o criou) em "Cliente", "Projeto" e "Interacao", com chave estrangeira
-- RESTRICT para "ChaveApi" (uma chave com vínculos nunca é apagada, só desligada), e a lista de quem recebe as tarefas e as
-- notificações dos pedidos do agente em "ConfiguracaoEmpresa". Nenhuma tabela nova, nenhum dado existente muda (as colunas
-- novas nascem vazias; a lista nasce vazia = todos os administradores ativos).

-- AlterTable
ALTER TABLE "ConfiguracaoEmpresa" ADD COLUMN     "agenteResponsaveisIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "Interacao" ADD COLUMN     "chaveApiId" TEXT;

-- AlterTable
ALTER TABLE "Cliente" ADD COLUMN     "chaveApiId" TEXT;

-- AlterTable
ALTER TABLE "Projeto" ADD COLUMN     "chaveApiId" TEXT;

-- AddForeignKey
ALTER TABLE "Interacao" ADD CONSTRAINT "Interacao_chaveApiId_fkey" FOREIGN KEY ("chaveApiId") REFERENCES "ChaveApi"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Cliente" ADD CONSTRAINT "Cliente_chaveApiId_fkey" FOREIGN KEY ("chaveApiId") REFERENCES "ChaveApi"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Projeto" ADD CONSTRAINT "Projeto_chaveApiId_fkey" FOREIGN KEY ("chaveApiId") REFERENCES "ChaveApi"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Segurança (docs/DECISOES.md, item 15): toda tabela com RLS ligado e sem política,
-- e sem privilégios para os papéis públicos do Supabase (anon/authenticated). Idempotente; não há tabela nova.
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
