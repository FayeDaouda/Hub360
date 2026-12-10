'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { ApiError, apiSociete } from './client-api';

// Listes du dossier CRM réglables par société (lot 1 du CRM modulaire,
// 10/12/2026) : standing et gamme. Le dossier enregistre la CLÉ ; le libellé
// et l'ordre viennent de la société (GET /api/societes/:slug/dossiers/listes,
// backend/src/crm/listes-crm.service.ts). Une valeur archivée n'est plus
// proposée, mais reste affichée sur le dossier qui la porte.

export type ListeCrm = 'standing' | 'gamme';
export type ValeurListe = { cle: string; libelle: string; ordre: number; archivee: boolean };
export type ListesCrm = Record<ListeCrm, ValeurListe[]>;

export function getListesCrm(slug: string): Promise<ListesCrm> {
  return apiSociete<ListesCrm>(slug, '/dossiers/listes');
}

const Contexte = createContext<ListesCrm | null>(null);

// Chargées une fois par page ; null tant qu'elles arrivent. Lecture du CRM
// non permise (403) : rien à afficher, on n'insiste pas. Autre échec (réseau,
// serveur) : un second essai, puis l'erreur se signale dans la console — les
// clés restent affichées à la place des libellés.
const NOUVEL_ESSAI_MS = 3000;

export function ListesCrmProvider({ slug, children }: { slug: string; children: ReactNode }) {
  const [listes, setListes] = useState<ListesCrm | null>(null);
  useEffect(() => {
    let actif = true;
    let minuteur: ReturnType<typeof setTimeout> | undefined;
    const charger = (essai: number) =>
      getListesCrm(slug)
        .then((l) => actif && setListes(l))
        .catch((e: unknown) => {
          if (!actif || (e instanceof ApiError && e.status === 403)) return;
          if (essai === 0) minuteur = setTimeout(() => charger(1), NOUVEL_ESSAI_MS);
          else console.error('Listes du CRM (standing, gamme) non chargées', e);
        });
    charger(0);
    return () => {
      actif = false;
      clearTimeout(minuteur);
    };
  }, [slug]);
  return <Contexte.Provider value={listes}>{children}</Contexte.Provider>;
}

// Pour les tests et les écrans qui ont déjà les listes en main.
export const ListesCrmFournies = Contexte.Provider;

export function useListesCrm(): ListesCrm | null {
  return useContext(Contexte);
}

// Libellé d'une clé ; la clé elle-même tant que les listes manquent.
export function libelleListe(listes: ListesCrm | null, liste: ListeCrm, cle: string): string {
  return listes?.[liste].find((v) => v.cle === cle)?.libelle ?? cle;
}

// Valeurs à proposer dans la liste déroulante : les actives, plus la valeur
// archivée que le dossier porte encore (elle reste sélectionnée). Valeur
// actuelle absente des listes (pas encore arrivées, ou inconnue) : ajoutée
// telle quelle, pour que le champ affiche ce que le dossier porte.
export function valeursProposees(listes: ListesCrm | null, liste: ListeCrm, actuelle: string | null): ValeurListe[] {
  const proposees = (listes?.[liste] ?? []).filter((v) => !v.archivee || v.cle === actuelle);
  if (actuelle && !proposees.some((v) => v.cle === actuelle)) {
    proposees.push({ cle: actuelle, libelle: actuelle, ordre: Number.MAX_SAFE_INTEGER, archivee: false });
  }
  return proposees;
}

// --- Réglages › Administration (CIO et Administrateur HUB) -----------------
//   GET /api/societes/:slug/listes-crm
//   PUT /api/societes/:slug/listes-crm/:liste   { motif, valeurs }
// `valeurs` : la liste entière dans l'ordre voulu ; sans `cle`, une nouvelle
// valeur (clé tirée du libellé par le serveur). Une valeur ne se supprime
// pas, elle s'archive. `attendu` : la liste telle que l'écran l'a chargée ;
// si elle a changé depuis, le serveur refuse (409).
export type ValeurListeSaisie = { cle?: string; libelle: string; archivee: boolean };
export type ValeurListeAttendue = { cle: string; libelle: string; archivee: boolean };

export function getListesCrmReglages(slug: string): Promise<ListesCrm> {
  return apiSociete<ListesCrm>(slug, '/listes-crm');
}

export function majListeCrm(
  slug: string,
  liste: ListeCrm,
  corps: { motif: string; attendu: ValeurListeAttendue[]; valeurs: ValeurListeSaisie[] },
): Promise<ListesCrm> {
  return apiSociete<ListesCrm>(slug, `/listes-crm/${liste}`, { method: 'PUT', body: corps });
}
