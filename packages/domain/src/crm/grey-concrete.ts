import { ETAPE } from '../rights';
import { ROLE_DIR_GC } from '../roles';
import { generateDossierCode, previewDossierCode } from './dossier-code';
import type { CrmProfile } from './profile';

// Profil CRM de Grey Concrete — une seule version, lue par le back et par
// l'écran (avant le 10/12/2026 : deux copies tenues à la main,
// backend/src/crm/cycle.ts + fiche.ts et frontend/lib/cycle-crm.ts + crm.ts).
//
// Cycle commercial d'un dossier (étapes E et F, validées sept. 2026) :
//
//   nouveau_projet ──soumettre──▶ en_validation ──valider──▶ offre_envoyee ──onboarder──▶ onboard
//         ▲ ▲                          │                          │
//         │ └──────────renvoyer────────┘ (commentaire DAF)         │
//         └────────────────────refaire──────────────────────────────┘ (offre expirée)
//
//   nouveau_projet / en_validation / offre_envoyee ──perdre──▶ perdu  (motif obligatoire)
//   offre refusée par le client (lien public ou saisie) ──▶ perdu, automatiquement
//
// L'offre (étape F, un Devis rattaché au dossier) conditionne trois passages,
// contrôlés par CrmService : soumettre exige un brouillon avec au moins une
// ligne ; valider ENVOIE ce brouillon (numéro, lien, validité 7 j) ;
// onboarder exige une offre acceptée ; refaire exige qu'aucune offre ne soit
// en attente de réponse ou acceptée.
//
// onboard et perdu sont définitifs. Chaque action exige un niveau sur un
// module de la matrice : la DAF (CFO) n'a que la lecture sur le CRM, elle
// valide via `finances_devis: validation` — valider une offre, c'est engager
// un chiffrage (et donner `crm: validation` au CFO lui ouvrirait aussi la
// création de fiches, la matrice étant cumulative).
export const GREY_CONCRETE_CRM: CrmProfile = deepFreeze({
  societySlug: 'grey-concrete',
  actions: {
    // Étape à part (31/10/2026) : le bouton se donne seul.
    soumettre: {
      from: ['nouveau_projet'],
      to: 'en_validation',
      module: ETAPE.crmSoumission,
      level: 'ecriture',
      commentRequired: false,
    },
    valider: {
      from: ['en_validation'],
      to: 'offre_envoyee',
      module: 'finances_devis',
      level: 'validation',
      commentRequired: false,
    },
    renvoyer: {
      from: ['en_validation'],
      to: 'nouveau_projet',
      module: 'finances_devis',
      level: 'validation',
      commentRequired: true,
    },
    onboarder: {
      from: ['offre_envoyee'],
      to: 'onboard',
      module: ETAPE.crmDossiers,
      level: 'ecriture',
      commentRequired: false,
    },
    // Offre expirée sans réponse : on repart pour une nouvelle offre plutôt
    // que de déclarer le dossier perdu (décision F — une absence de réponse
    // n'est pas un refus). Mêmes rôles que soumettre.
    refaire: {
      from: ['offre_envoyee'],
      to: 'nouveau_projet',
      module: ETAPE.crmDossiers,
      level: 'ecriture',
      commentRequired: false,
    },
    perdre: {
      from: ['nouveau_projet', 'en_validation', 'offre_envoyee'],
      to: 'perdu',
      module: ETAPE.crmDossiers,
      level: 'ecriture',
      commentRequired: true,
    },
  },
  // Contenu de la fiche modifiable seulement tant qu'elle n'a pas été
  // soumise (règle validée) — le propriétaire, lui, reste réassignable à
  // toute étape.
  editableSheetStatuses: ['nouveau_projet'],
  // « Le responsable GC » (décision sept. 2026).
  ownerRole: ROLE_DIR_GC,
  // Neuf champs depuis le 09/11/2026 (maquette du boss ; le type de projet a
  // laissé place à la forme bâtie de la Fiche Programme : « programme »
  // n'est rempli que par le résumé d'une Fiche Programme complète). Un lead
  // peut être créé incomplet ; l'offre ne se crée, et le dossier ne se
  // soumet au CFO, que sur une fiche complète.
  requiredFields: [
    { label: 'code projet', isFilled: (f) => !!f.code },
    { label: 'catégorie', isFilled: (f) => !!f.categorie },
    { label: 'localisation', isFilled: (f) => !!f.localite },
    { label: 'surface du terrain', isFilled: (f) => f.surfaceTerrain > 0 },
    { label: 'n° de planches', isFilled: (f) => f.nbPlanches > 0 },
    { label: 'client', isFilled: (f) => !!f.client },
    { label: 'standing', isFilled: (f) => !!f.standing },
    { label: 'gamme', isFilled: (f) => !!f.gamme },
    { label: 'programme', isFilled: (f) => !!f.programme.trim() },
  ],
  // CLIENT_LOC.AA (./dossier-code.ts).
  dossierCode: generateDossierCode,
  dossierCodePreview: previewDossierCode,
});

// Gel en profondeur : règles, listes et champs ne se modifient pas en
// mémoire (le back partage ce profil entre toutes les requêtes).
function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}
