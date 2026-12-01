-- Fase 8-A4: visitas do agente de atendimento (reserva pendente, confirmação pelo Marcelo, bloqueios de agenda, limite de fotos).
-- Aditiva: só colunas novas (todas anuláveis ou com padrão), quatro tipos novos (CREATE TYPE: nenhum ALTER TYPE ... ADD VALUE, então
-- o problema de usar o valor na mesma transação em que nasce não existe) e índices. Nenhuma tabela nova (RLS e privilégios já cobrem
-- as existentes). Nenhum dado existente muda de significado:
--   * "EventoAgenda": todo evento existente vira origem MANUAL, sem confirmação (a visita da equipe nasce firme).
--   * "Feriado": a marca "bloqueia visita marcada pelo agente" liga em todo feriado e no Carnaval (decisões 208 e 210); férias coletivas
--     de fornecedores seguem desligadas (decisão 193). Entram 4 linhas de Carnaval (2027 a 2030), com a marca ligada.
--   * "ConfiguracaoEmpresa": almoço 11:30 às 13:30 (decisão do Marcelo de 27/11/2026), só onde estiver vazio.
--   * "MotivoPerda": a linha "Não atendemos" (decisão 213), sem apagar nem renomear nenhum motivo atual.
-- Índice único parcial e CHECK existem só no SQL (o Prisma não os expressa; `prisma migrate diff` não os mostra).

-- CreateEnum
CREATE TYPE "OrigemEventoAgenda" AS ENUM ('MANUAL', 'AGENTE_WHATSAPP');

-- CreateEnum
CREATE TYPE "SituacaoConfirmacaoVisita" AS ENUM ('PENDENTE', 'CONFIRMADA', 'RECUSADA', 'EXPIRADA');

-- CreateEnum
CREATE TYPE "ViaConfirmacaoVisita" AS ENUM ('AGENTE_WHATSAPP', 'TELA');

-- CreateEnum
CREATE TYPE "MotivoRecusaVisita" AS ENUM ('HORARIO_INDISPONIVEL', 'NAO_ATENDEMOS');

-- AlterTable
ALTER TABLE "ConfiguracaoEmpresa" ADD COLUMN     "almocoFim" TEXT,
ADD COLUMN     "almocoInicio" TEXT,
ADD COLUMN     "limiteFotosPedido" INTEGER NOT NULL DEFAULT 6,
ADD COLUMN     "visitaAntecedenciaMin" INTEGER,
ADD COLUMN     "visitaFolgaMinimaMin" INTEGER NOT NULL DEFAULT 120,
ADD COLUMN     "visitaPassoMin" INTEGER NOT NULL DEFAULT 60;

-- AlterTable
ALTER TABLE "EventoAgenda" ADD COLUMN     "chaveApiId" TEXT,
ADD COLUMN     "codigoConfirmacao" TEXT,
ADD COLUMN     "confirmacao" "SituacaoConfirmacaoVisita",
ADD COLUMN     "confirmadaEm" TIMESTAMP(3),
ADD COLUMN     "confirmadaVia" "ViaConfirmacaoVisita",
ADD COLUMN     "decididaPorId" TEXT,
ADD COLUMN     "decididaTelefone" TEXT,
ADD COLUMN     "eventoExternoId" TEXT,
ADD COLUMN     "eventoExternoSincronizadoEm" TIMESTAMP(3),
ADD COLUMN     "expiraEm" TIMESTAMP(3),
ADD COLUMN     "lembreteConfirmacaoApos" TIMESTAMP(3),
ADD COLUMN     "lembreteConfirmacaoEnviadoEm" TIMESTAMP(3),
ADD COLUMN     "motivoRecusa" "MotivoRecusaVisita",
ADD COLUMN     "origem" "OrigemEventoAgenda" NOT NULL DEFAULT 'MANUAL',
ADD COLUMN     "presencaConfirmadaEm" TIMESTAMP(3),
ADD COLUMN     "statusAtualizadoEm" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Feriado" ADD COLUMN     "bloqueiaVisitaAgente" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Usuario" ADD COLUMN     "telefone" TEXT;

-- CreateIndex
CREATE INDEX "EventoAgenda_origem_inicio_idx" ON "EventoAgenda"("origem", "inicio");

-- CreateIndex
CREATE INDEX "EventoAgenda_confirmacao_expiraEm_idx" ON "EventoAgenda"("confirmacao", "expiraEm");

-- CreateIndex
CREATE INDEX "EventoAgenda_statusAtualizadoEm_idx" ON "EventoAgenda"("statusAtualizadoEm");

-- AddForeignKey
ALTER TABLE "EventoAgenda" ADD CONSTRAINT "EventoAgenda_chaveApiId_fkey" FOREIGN KEY ("chaveApiId") REFERENCES "ChaveApi"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventoAgenda" ADD CONSTRAINT "EventoAgenda_decididaPorId_fkey" FOREIGN KEY ("decididaPorId") REFERENCES "Usuario"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Só no SQL: o código de confirmação é único entre as visitas PENDENTES vivas (depois de confirmada, recusada, expirada ou excluída o
-- código pode voltar a ser sorteado). Guardado em maiúsculas, de 4 a 8 caracteres, sem 0, O, 1, I, L.
CREATE UNIQUE INDEX "EventoAgenda_codigoConfirmacao_pendente_key" ON "EventoAgenda"("codigoConfirmacao") WHERE "confirmacao" = 'PENDENTE' AND "deletadoEm" IS NULL;

-- Só no SQL: coerência das colunas da confirmação (defesa em profundidade; o código da aplicação já respeita).
ALTER TABLE "EventoAgenda" ADD CONSTRAINT "EventoAgenda_confirmacao_so_do_agente_ck" CHECK ("confirmacao" IS NULL OR "origem" = 'AGENTE_WHATSAPP');
ALTER TABLE "EventoAgenda" ADD CONSTRAINT "EventoAgenda_pendente_tem_codigo_e_prazo_ck" CHECK ("confirmacao" IS DISTINCT FROM 'PENDENTE' OR ("codigoConfirmacao" IS NOT NULL AND "expiraEm" IS NOT NULL));
ALTER TABLE "EventoAgenda" ADD CONSTRAINT "EventoAgenda_codigo_formato_ck" CHECK ("codigoConfirmacao" IS NULL OR "codigoConfirmacao" ~ '^[A-HJ-KM-NP-Z2-9]{4,8}$');
ALTER TABLE "EventoAgenda" ADD CONSTRAINT "EventoAgenda_motivo_recusa_ck" CHECK ("motivoRecusa" IS NULL OR "confirmacao" = 'RECUSADA');

-- Só no SQL: faixas das configurações novas.
ALTER TABLE "ConfiguracaoEmpresa" ADD CONSTRAINT "ConfiguracaoEmpresa_limite_fotos_ck" CHECK ("limiteFotosPedido" BETWEEN 1 AND 30);
ALTER TABLE "ConfiguracaoEmpresa" ADD CONSTRAINT "ConfiguracaoEmpresa_folga_visita_ck" CHECK ("visitaFolgaMinimaMin" BETWEEN 0 AND 1440);
ALTER TABLE "ConfiguracaoEmpresa" ADD CONSTRAINT "ConfiguracaoEmpresa_passo_visita_ck" CHECK ("visitaPassoMin" BETWEEN 15 AND 480);
ALTER TABLE "ConfiguracaoEmpresa" ADD CONSTRAINT "ConfiguracaoEmpresa_antecedencia_visita_ck" CHECK ("visitaAntecedenciaMin" IS NULL OR "visitaAntecedenciaMin" >= 0);

-- Dados: almoço do Marcelo (27/11/2026), só onde ainda estiver vazio.
UPDATE "ConfiguracaoEmpresa" SET "almocoInicio" = '11:30', "almocoFim" = '13:30' WHERE "id" = 'singleton' AND "almocoInicio" IS NULL AND "almocoFim" IS NULL;

-- Dados: feriados e Carnaval bloqueiam o AGENTE (o Marcelo ainda não respondeu sobre os feriados: é só desligar a marca na tela).
UPDATE "Feriado" SET "bloqueiaVisitaAgente" = true WHERE "tipo" = 'FERIADO';
UPDATE "Feriado" SET "bloqueiaVisitaAgente" = true WHERE "nome" ILIKE 'Carnaval%';

-- Dados: Carnaval de sábado a quarta-feira de cinzas (volta na quinta). Sábado = Páscoa - 50 dias; quarta de cinzas = Páscoa - 46.
-- 2027 foi dito pelo Marcelo (06/02 a 10/02); 2028 a 2030 foram CALCULADOS e ficam para ele conferir (editáveis na tela).
INSERT INTO "Feriado" ("id", "data", "nome", "tipo", "dataFim", "ativo", "bloqueiaVisitaAgente", "atualizadoEm") VALUES
  (gen_random_uuid()::text, DATE '2027-02-06', 'Carnaval (sábado a quarta-feira de cinzas)', 'OUTRO', DATE '2027-02-10', true, true, now()),
  (gen_random_uuid()::text, DATE '2028-02-26', 'Carnaval (sábado a quarta-feira de cinzas)', 'OUTRO', DATE '2028-03-01', true, true, now()),
  (gen_random_uuid()::text, DATE '2029-02-10', 'Carnaval (sábado a quarta-feira de cinzas)', 'OUTRO', DATE '2029-02-14', true, true, now()),
  (gen_random_uuid()::text, DATE '2030-03-02', 'Carnaval (sábado a quarta-feira de cinzas)', 'OUTRO', DATE '2030-03-06', true, true, now())
ON CONFLICT ("data", "nome") DO NOTHING;

-- Dados: o motivo de perda "Não atendemos" (NAO_ATENDEMOS encerra o pedido; decisão 213). É uma linha do catálogo (não um enum),
-- sem apagar nem renomear os atuais. Vai para o fim da lista.
INSERT INTO "MotivoPerda" ("id", "nome", "ativo", "ordem", "atualizadoEm")
SELECT gen_random_uuid()::text, 'Não atendemos', true, COALESCE(MAX("ordem"), 0) + 1, now() FROM "MotivoPerda"
ON CONFLICT ("nome") DO NOTHING;
