// Profil CRM d'une société : ce qu'une société apporte au CRM commun (le
// « noyau » : clients, dossiers, offres, journal des transitions, droits).
// Lot 0 du CRM modulaire (10/12/2026) : un seul profil existe, celui de
// Grey Concrete (./grey-concrete.ts), seule société dotée d'un CRM. Le noyau
// le lit à travers ses adaptateurs (backend/src/crm/cycle.ts et fiche.ts,
// frontend/lib/cycle-crm.ts et crm.ts) ; le serveur reste seul juge, l'écran
// s'en sert pour n'afficher que ce qui est possible.
//
// HORS PROFIL, encore propre à Grey Concrete (lots suivants, voir
// docs/adr/0004-paquet-partage-domain.md, complément du 10/12/2026) :
//  - les statuts eux-mêmes et les listes du dossier (type de bien, standing,
//    gamme, catégorie, nature, type de client) : énumérations Prisma ;
//  - les champs propres au dossier (surface du terrain, planches, standing,
//    gamme, catégorie de conception) : colonnes de DossierCrm ;
//  - la Fiche Programme (backend/src/crm/fiche-programme.ts et son miroir) ;
//  - les familles du catalogue (CO, PC, IM, SU, EX, TS) lues par l'offre et
//    la facturation, les parts F1/F2/F3 ;
//  - les CGV (frontend/lib/cgv.ts) et les annexes de contrat.

// Statuts du cycle commercial — identiques à l'énumération Prisma StatutCrm
// (le back le vérifie à la compilation, backend/src/crm/cycle.ts).
export const CRM_STATUSES = ['nouveau_projet', 'en_validation', 'offre_envoyee', 'onboard', 'perdu'] as const;
export type CrmStatus = (typeof CRM_STATUSES)[number];

export const CRM_ACTIONS = ['soumettre', 'valider', 'renvoyer', 'onboarder', 'refaire', 'perdre'] as const;
export type CrmAction = (typeof CRM_ACTIONS)[number];

// Niveau exigé sur un module de la matrice (NiveauPermission sans « aucun »).
export type CrmActionLevel = 'lecture' | 'ecriture' | 'validation';

export type CrmActionRule = {
  from: readonly CrmStatus[];
  to: CrmStatus;
  // Module (ou étape) de la matrice des droits.
  module: string;
  level: CrmActionLevel;
  // Texte exigé avec l'action (motif, commentaire).
  commentRequired: boolean;
};

// Ce que la complétude de la fiche examine. Les références (localité,
// client) comptent si elles sont renseignées : un identifiant au back, un
// objet à l'écran.
export type CrmSheetFields = {
  code: string;
  categorie: string | null;
  localite: unknown;
  surfaceTerrain: number;
  nbPlanches: number;
  client: unknown;
  standing: string | null;
  gamme: string | null;
  programme: string;
};

export type CrmRequiredField = {
  // Libellé du rappel « il manque … ».
  label: string;
  isFilled: (fields: CrmSheetFields) => boolean;
};

export type CrmClientForCode = { nom: string; type: string; sigle?: string | null };

export type CrmProfile = {
  // Slug de la société (table Societe).
  societySlug: string;
  actions: Readonly<Record<CrmAction, CrmActionRule>>;
  // Statuts où le contenu de la fiche reste modifiable.
  editableSheetStatuses: readonly CrmStatus[];
  // Rôle dont les titulaires peuvent être propriétaires d'un dossier.
  ownerRole: string;
  // Champs à remplir avant de créer l'offre et de soumettre le dossier.
  requiredFields: readonly CrmRequiredField[];
  // Code d'un dossier : chaîne vide si une information manque.
  dossierCode: (client: CrmClientForCode, localityCode: string, date?: Date) => string;
};

export type SheetCompleteness = { done: number; total: number; missing: string[] };

export function sheetCompleteness(profile: CrmProfile, fields: CrmSheetFields): SheetCompleteness {
  const missing = profile.requiredFields.filter((f) => !f.isFilled(fields)).map((f) => f.label);
  const total = profile.requiredFields.length;
  return { done: total - missing.length, total, missing };
}

export function isSheetEditable(profile: CrmProfile, status: CrmStatus): boolean {
  return profile.editableSheetStatuses.includes(status);
}
