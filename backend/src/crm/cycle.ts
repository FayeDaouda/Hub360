import { Prisma, StatutCrm } from '@prisma/client';
import {
  CRM_ACTIONS,
  DEFAULT_CRM_PROFILE,
  isSheetEditable,
  type CrmAction,
  type CrmActionRule,
  type CrmStatus,
} from '@hub/domain';

// Cycle commercial d'un dossier CRM : les règles (statuts de départ et
// d'arrivée, droit exigé, commentaire obligatoire) sont dans le profil CRM
// de la société, une seule version pour le back et l'écran
// (packages/domain/src/crm/grey-concrete.ts, schéma du cycle compris). Ce
// fichier les relie au noyau : CrmService, DTO, notifications, pilotage.

// Les statuts du profil et l'énumération Prisma doivent rester identiques :
// la compilation casse ici si l'un change sans l'autre.
type Egal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const STATUTS_ALIGNES: Egal<CrmStatus, StatutCrm> = true;
void STATUTS_ALIGNES;

export const ACTIONS_CRM = CRM_ACTIONS;
export type ActionCrm = CrmAction;
export type RegleAction = CrmActionRule;

export const REGLES_ACTIONS: Readonly<Record<ActionCrm, RegleAction>> = DEFAULT_CRM_PROFILE.actions;

// Contenu de la fiche modifiable seulement tant qu'elle n'a pas été soumise.
export function ficheModifiable(statut: StatutCrm): boolean {
  return isSheetEditable(DEFAULT_CRM_PROFILE, statut);
}

// Motif posé automatiquement quand le client refuse l'offre (cf. DevisService).
export const MOTIF_REFUS_CLIENT = 'Offre refusée par le client.';

// Rôle dont les titulaires peuvent être propriétaires d'un dossier.
export const ROLE_PROPRIETAIRE_DOSSIER = DEFAULT_CRM_PROFILE.ownerRole;

// Lignes d'historique où le dossier a VRAIMENT changé d'étape. Les traces
// d'une fiche modifiée (fiche apporteur, fiche figée) gardent le même statut
// avant et après : elles ne datent ni une soumission, ni une signature, ni un
// renvoi (commissions, synthèse, délai du CFO…). Ligne de création : de = null.
// « de ≠ vers » ne s'écrit pas entre deux colonnes en Prisma : un cas par statut.
export function lignesDuCycle(...statuts: StatutCrm[]): Prisma.DossierCrmTransitionWhereInput {
  const liste = statuts.length ? statuts : (Object.values(StatutCrm) as StatutCrm[]);
  return { OR: liste.map((s) => ({ vers: s, OR: [{ de: null }, { de: { not: s } }] })) };
}
