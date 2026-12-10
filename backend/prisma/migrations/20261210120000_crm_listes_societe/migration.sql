-- Lot 1 du CRM modulaire (10/12/2026) : standing et gamme deviennent des
-- listes réglables par société. Les colonnes passent en texte SANS perte :
-- la conversion garde les clés déjà enregistrées (economique, moyen, grand).

-- CreateEnum
CREATE TYPE "ListeCrm" AS ENUM ('standing', 'gamme');

-- CreateTable
CREATE TABLE "valeurs_liste_crm" (
    "id" TEXT NOT NULL,
    "societe_id" TEXT NOT NULL,
    "liste" "ListeCrm" NOT NULL,
    "cle" TEXT NOT NULL,
    "libelle" TEXT NOT NULL,
    "ordre" INTEGER NOT NULL,
    "archivee_le" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "valeurs_liste_crm_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "valeurs_liste_crm_societe_id_liste_cle_key" ON "valeurs_liste_crm"("societe_id", "liste", "cle");

-- AddForeignKey
ALTER TABLE "valeurs_liste_crm" ADD CONSTRAINT "valeurs_liste_crm_societe_id_fkey" FOREIGN KEY ("societe_id") REFERENCES "societes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable : énumération → texte, valeurs gardées
ALTER TABLE "dossiers_crm"
  ALTER COLUMN "standing" TYPE TEXT USING "standing"::text,
  ALTER COLUMN "gamme" TYPE TEXT USING "gamme"::text;

-- DropEnum
DROP TYPE "Standing";
DROP TYPE "Gamme";

-- Valeurs d'origine (libellés de l'écran au 10/12/2026), pour Grey Concrete
-- et pour toute société qui aurait déjà des dossiers : chaque clé
-- enregistrée garde ainsi son libellé. Une installation neuve les reçoit du
-- socle (prisma/socle.ts), la table des sociétés étant vide ici.
INSERT INTO "valeurs_liste_crm" ("id", "societe_id", "liste", "cle", "libelle", "ordre")
SELECT gen_random_uuid()::text, s."id", v."liste"::"ListeCrm", v."cle", v."libelle", v."ordre"
FROM "societes" s
CROSS JOIN (VALUES
  ('standing', 'economique', 'Économique', 1),
  ('standing', 'moyen', 'Moyen', 2),
  ('standing', 'grand', 'Grand', 3),
  ('gamme', 'economique', 'Économique', 1),
  ('gamme', 'moyen', 'Moyen', 2),
  ('gamme', 'grand', 'Grand', 3)
) AS v("liste", "cle", "libelle", "ordre")
WHERE s."slug" = 'grey-concrete'
   OR EXISTS (SELECT 1 FROM "dossiers_crm" d WHERE d."societe_id" = s."id");
