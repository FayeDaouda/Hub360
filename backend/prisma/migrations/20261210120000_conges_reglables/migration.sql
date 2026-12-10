-- Congés réglables (10/12/2026) : règles de congés payés versionnées avec une
-- date d'effet, mode de décompte figé sur chaque demande, notification RH/CEO.

-- CreateEnum
CREATE TYPE "ModeDecompteConges" AS ENUM ('ouvrables', 'ouvres');

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'reglage_conges_modifie';

-- AlterTable
ALTER TABLE "demandes_absence" ADD COLUMN     "decompte" "ModeDecompteConges" NOT NULL DEFAULT 'ouvrables';

-- AlterTable
ALTER TABLE "journal_reglages" ADD COLUMN     "effet_le" TEXT;

-- CreateTable
CREATE TABLE "versions_reglage" (
    "id" TEXT NOT NULL,
    "societe_id" TEXT NOT NULL,
    "cle" TEXT NOT NULL,
    "valeur" JSONB NOT NULL,
    "effet_le" TEXT,
    "motif" TEXT NOT NULL,
    "cree_par_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "annule_le" TIMESTAMP(3),
    "annule_par_id" TEXT,

    CONSTRAINT "versions_reglage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "versions_reglage_societe_id_cle_idx" ON "versions_reglage"("societe_id", "cle");

-- AddForeignKey
ALTER TABLE "versions_reglage" ADD CONSTRAINT "versions_reglage_societe_id_fkey" FOREIGN KEY ("societe_id") REFERENCES "societes"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Une seule version active par réglage et par date d'effet (« depuis
-- l'origine » comprise) ; une version annulée libère sa date.
CREATE UNIQUE INDEX "versions_reglage_active_unique" ON "versions_reglage"("societe_id", "cle", COALESCE("effet_le", '')) WHERE "annule_le" IS NULL;

-- Le plafond de report déjà réglé devient une version « depuis l'origine » :
-- même valeur, même auteur, aucun solde ne change.
INSERT INTO "versions_reglage" ("id", "societe_id", "cle", "valeur", "effet_le", "motif", "cree_par_id", "created_at")
SELECT gen_random_uuid()::text, "societe_id", "cle", "valeur", NULL, 'Reprise de la valeur en service (règles de congés versionnées)', "maj_par_id", "updated_at"
FROM "reglages_societe"
WHERE "cle" = 'plafond_report_conges';

DELETE FROM "reglages_societe" WHERE "cle" = 'plafond_report_conges';
