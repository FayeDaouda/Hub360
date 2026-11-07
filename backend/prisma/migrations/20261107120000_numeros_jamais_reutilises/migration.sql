-- Numéros légaux jamais réattribués (audit du 07/11/2026, décision du user) :
--  · la suppression définitive d'un dossier reste sans limite, mais le
--    dernier numéro attribué par société, préfixe et année est mémorisé ;
--    le prochain numéro part du plus grand des deux (factures, marque) ;
--  · la suppression garde une copie complète de ce qu'elle efface.

CREATE TABLE "sequences_factures" (
    "id" TEXT NOT NULL,
    "societe_id" TEXT NOT NULL,
    "ref_prefixe" TEXT NOT NULL,
    "ref_annee" INTEGER NOT NULL,
    "derniere_sequence" INTEGER NOT NULL,

    CONSTRAINT "sequences_factures_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "sequences_factures_societe_id_ref_prefixe_ref_annee_key" ON "sequences_factures"("societe_id", "ref_prefixe", "ref_annee");

ALTER TABLE "sequences_factures" ADD CONSTRAINT "sequences_factures_societe_id_fkey" FOREIGN KEY ("societe_id") REFERENCES "societes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Marques de départ : le plus grand numéro déjà émis.
INSERT INTO "sequences_factures" ("id", "societe_id", "ref_prefixe", "ref_annee", "derniere_sequence")
SELECT gen_random_uuid()::text, "societe_id", "ref_prefixe", "ref_annee", MAX("ref_sequence")
FROM "factures"
WHERE "ref_prefixe" IS NOT NULL AND "ref_annee" IS NOT NULL AND "ref_sequence" IS NOT NULL
GROUP BY "societe_id", "ref_prefixe", "ref_annee";

ALTER TABLE "interventions_hub" ADD COLUMN "archive" JSONB;
