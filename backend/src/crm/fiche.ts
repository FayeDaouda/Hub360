import { DEFAULT_CRM_PROFILE, sheetCompleteness } from '@hub/domain';

// Complétude de la fiche d'un dossier CRM : les champs exigés sont dans le
// profil CRM de la société (packages/domain/src/crm/grey-concrete.ts), une
// seule version pour le back et l'écran (frontend/lib/crm.ts). Un lead peut
// être créé incomplet ; l'offre ne se crée, et le dossier ne se soumet au
// CFO, que sur une fiche complète — elle se verrouille à la soumission,
// incomplète elle le resterait.

export type ChampsFiche = {
  code: string;
  categorie: string | null;
  localiteId: string | null;
  surfaceTerrain: number;
  nbPlanches: number;
  clientId: string;
  standing: string | null;
  gamme: string | null;
  programme: string;
};

export const TOTAL_CHAMPS_FICHE = DEFAULT_CRM_PROFILE.requiredFields.length;

export function champsManquants(d: ChampsFiche): string[] {
  return sheetCompleteness(DEFAULT_CRM_PROFILE, { ...d, localite: d.localiteId, client: d.clientId }).missing;
}

// null = fiche complète ; sinon le message à opposer.
export function motifFicheIncomplete(d: ChampsFiche, pour: string): string | null {
  const manquants = champsManquants(d);
  if (!manquants.length) return null;
  const faits = TOTAL_CHAMPS_FICHE - manquants.length;
  return `Fiche ${faits}/${TOTAL_CHAMPS_FICHE} : il manque ${manquants.join(', ')} — complète-la ${pour}.`;
}
