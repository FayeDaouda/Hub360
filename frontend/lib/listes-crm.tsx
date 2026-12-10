'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { apiSociete } from './client-api';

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

// Chargées une fois par page ; null tant qu'elles arrivent (ou si la
// lecture du CRM n'est pas permise : rien à afficher alors).
export function ListesCrmProvider({ slug, children }: { slug: string; children: ReactNode }) {
  const [listes, setListes] = useState<ListesCrm | null>(null);
  useEffect(() => {
    let actif = true;
    getListesCrm(slug)
      .then((l) => actif && setListes(l))
      .catch(() => undefined);
    return () => {
      actif = false;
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
// archivée que le dossier porte encore (elle reste sélectionnée). Listes pas
// encore arrivées : la valeur actuelle seule, pour que le champ l'affiche.
export function valeursProposees(listes: ListesCrm | null, liste: ListeCrm, actuelle: string | null): ValeurListe[] {
  if (!listes) return actuelle ? [{ cle: actuelle, libelle: actuelle, ordre: 0, archivee: false }] : [];
  return listes[liste].filter((v) => !v.archivee || v.cle === actuelle);
}
