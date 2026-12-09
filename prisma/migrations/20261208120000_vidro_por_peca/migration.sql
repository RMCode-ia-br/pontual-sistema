-- Compras de vidro sob medida por peça (peças, m² cobrado, película) e reposição de peça.
-- MIGRAÇÃO ADITIVA: só colunas opcionais, um tipo novo, dois índices e CHECKs. Nada é apagado nem reescrito;
-- as linhas existentes ficam com as colunas novas nulas (linha de material e linha de vidro antiga seguem como estavam).
-- Nenhuma tabela nova, portanto nenhuma RLS nova.

-- CreateEnum
CREATE TYPE "MotivoReposicaoVidro" AS ENUM ('PECA_QUEBRADA', 'MEDIDA_ERRADA', 'MEDIDA_CORRIGIDA', 'DEFEITO_FORNECEDOR', 'OUTRO');

-- AlterTable
ALTER TABLE "ItemCompra" ADD COLUMN     "m2CobradoPeca" DECIMAL(12,3),
ADD COLUMN     "motivoReposicao" "MotivoReposicaoVidro",
ADD COLUMN     "motivoReposicaoObs" TEXT,
ADD COLUMN     "pecas" INTEGER,
ADD COLUMN     "peliculaCentavos" INTEGER,
ADD COLUMN     "reposicaoDeId" TEXT;

-- CreateIndex
CREATE INDEX "ItemCompra_itemPropostaMedidaId_idx" ON "ItemCompra"("itemPropostaMedidaId");

-- CreateIndex
CREATE INDEX "ItemCompra_reposicaoDeId_idx" ON "ItemCompra"("reposicaoDeId");

-- AddForeignKey
ALTER TABLE "ItemCompra" ADD CONSTRAINT "ItemCompra_reposicaoDeId_fkey" FOREIGN KEY ("reposicaoDeId") REFERENCES "ItemCompra"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Regras que o banco garante mesmo se o código falhar (só valem para linha que usa as colunas novas).
ALTER TABLE "ItemCompra" ADD CONSTRAINT "ItemCompra_pecas_positivas" CHECK ("pecas" IS NULL OR "pecas" > 0);
ALTER TABLE "ItemCompra" ADD CONSTRAINT "ItemCompra_m2_cobrado_positivo" CHECK ("m2CobradoPeca" IS NULL OR "m2CobradoPeca" > 0);
ALTER TABLE "ItemCompra" ADD CONSTRAINT "ItemCompra_pecas_e_m2_juntos" CHECK (("pecas" IS NULL) = ("m2CobradoPeca" IS NULL));
ALTER TABLE "ItemCompra" ADD CONSTRAINT "ItemCompra_pelicula_nao_negativa" CHECK ("peliculaCentavos" IS NULL OR "peliculaCentavos" >= 0);
ALTER TABLE "ItemCompra" ADD CONSTRAINT "ItemCompra_reposicao_exige_motivo" CHECK (("reposicaoDeId" IS NULL) = ("motivoReposicao" IS NULL));
