import { apiSociete } from './client-api';
import { formatDate, formatNumber } from '@hub/domain';

// Réglages du HUB (CIO) — maquette du boss, sept. 2026. API NestJS :
//   GET …/reglages                    gabarits en service, règles, objectifs
//   GET …/reglages/journal            journal des modifications
//   PUT …/reglages/gabarits/:code     { depuis, motif, changements } → nouvelle version
//   PUT …/reglages/regles             { motif, valeurs }
//   PUT …/reglages/objectifs          { motif, valeurs }
//   PUT …/reglages/conges             { motif, effetLe, valeurs } (date d'effet)
//   POST …/reglages/conges/versions/:id/annulation   { motif }
// Miroir de backend/src/reglages/gabarit.ts et definitions.ts.

export type Fenetre = { debut: number; fin: number };
export type Temps =
  | { type: 'heures'; heures: number }
  | { type: 'par_unite'; heures: number; unite: 'pièce' | 'vue' }
  | { type: 'total'; heures: number }
  | { type: 'partage'; libelle: string; heures?: number }
  | { type: 'charge_gc'; charge: 'notice' | 'cachet' | 'timbre' }
  | { type: 'part_carte' } // part égale du temps « au total » de la carte
  | { type: 'sans' };
// visaDplg : la tâche, validée, attend le visa de l'architecte DPLG.
// fichierFacultatif : dépôt possible sans fichier (absent = fichier obligatoire).
export type TacheGabarit = {
  cle: string;
  libelle: string;
  fenetre?: Fenetre;
  temps: Temps;
  visaDplg?: boolean;
  fichierFacultatif?: boolean;
};
export type CarteGabarit = {
  cle: string;
  libelle: string;
  note?: string;
  fenetre?: Fenetre;
  temps?: Temps;
  client?: boolean;
  desactivee?: boolean;
  fichiers?: boolean;
  // « carte.tâche » qui doivent être validées pour ouvrir la carte.
  ouvreApres?: string[];
  taches: TacheGabarit[];
};
export type EtapeGabarit = { numero: number; cle: string; libelle: string; cartes: CarteGabarit[] };
export type GabaritEnService = {
  code: string;
  numero: number;
  libelle: string;
  contenu: { etapes: EtapeGabarit[] };
  creeLe: string;
  projets: number;
};

export type TypeValeur =
  | { type: 'entier'; min: number; max: number; unite?: string }
  | { type: 'decimal'; min: number; max: number; unite?: string }
  | { type: 'parts'; cles: string[] }
  | { type: 'heures'; cles: string[] }
  | { type: 'choix'; options: { valeur: string; libelle: string; enService?: string }[] }
  | { type: 'texte'; max: number }
  | { type: 'dates' }
  | { type: 'pourcentage' }
  | { type: 'zone' };
export type Reglage = {
  cle: string;
  libelle: string;
  valeur: TypeValeur;
  aide: string;
  appliquee: boolean;
  propose: string | null;
  enService: unknown;
};

// Congés payés (10/12/2026) : valeurs versionnées, chacune avec sa date
// d'effet (1er d'un mois). `depuisLe` null = depuis l'origine. `versions` :
// toutes les versions actives (effetLe null = depuis l'origine), pour la
// valeur en vigueur à une date donnée (valeurCongesAu).
export type ValeurProgrammee = { id: string; valeur: unknown; effetLe: string; motif: string };
export type VersionConges = { id: string; valeur: unknown; effetLe: string | null };
export type ReglageConges = {
  cle: string;
  libelle: string;
  valeur: TypeValeur;
  aide: string;
  appliquee: boolean;
  source: string | null;
  alerteSous: { valeur: number; message: string } | null;
  enService: unknown;
  depuisLe: string | null;
  defaut: unknown;
  versions: VersionConges[];
  programmees: ValeurProgrammee[];
};

// Version en vigueur à `date` : la plus récente dont la date d'effet est
// passée ; « depuis l'origine » avant toute version datée. Même règle que
// versionAu côté serveur (backend/src/rh/regles-conges.ts).
export function versionCongesAu(r: Pick<ReglageConges, 'versions'>, date: string): VersionConges | null {
  return (
    [...r.versions]
      .filter((v) => (v.effetLe ?? '') <= date)
      .sort((a, b) => (a.effetLe ?? '').localeCompare(b.effetLe ?? ''))
      .pop() ?? null
  );
}
export const valeurCongesAu = (r: Pick<ReglageConges, 'versions' | 'defaut'>, date: string): unknown => {
  const v = versionCongesAu(r, date);
  return v ? v.valeur : r.defaut;
};

// Sans gabarit (sociétés autres que Grey Concrete) : jours fériés et congés
// payés seulement, communs à toutes les sociétés.
export type Reglages =
  | { disponible: false; regles: Reglage[]; conges: ReglageConges[]; modifications: number }
  | {
      disponible: true;
      gabarits: GabaritEnService[];
      regles: Reglage[];
      objectifs: Reglage[];
      conges: ReglageConges[];
      modifications: number;
    };

// « visa » (tâche) : 1 = visa DPLG exigé, 0 = non.
export type Changement = {
  carte: string;
  tache?: string;
  champ: 'debut' | 'fin' | 'heures' | 'visa' | 'fichier';
  valeur: number;
};
// Ligne (tâche) ajoutée en fin de carte, ou retirée (01/11/2026).
export type AjoutLigne = {
  carte: string;
  libelle: string;
  debut?: number;
  fin?: number;
  heures?: number | null; // absent : sans temps atelier
  visaDplg?: boolean;
  fichierObligatoire?: boolean;
  descriptif?: string;
};
export type RetraitLigne = { carte: string; tache: string };
export type LigneJournal = {
  id: string;
  lot: string;
  section: string;
  libelle: string;
  motif: string;
  par: string | null;
  createdAt: string;
};

export const getReglages = (slug: string) => apiSociete<Reglages>(slug, '/reglages');
export const getJournalReglages = (slug: string) => apiSociete<LigneJournal[]>(slug, '/reglages/journal');
export const enregistrerGabarit = (
  slug: string,
  code: string,
  corps: {
    depuis: number;
    motif: string;
    changements: Changement[];
    ajouts?: AjoutLigne[];
    retraits?: RetraitLigne[];
  },
) => apiSociete<Reglages>(slug, `/reglages/gabarits/${code}`, { method: 'PUT', body: corps });
export const enregistrerValeurs = (
  slug: string,
  section: 'regles' | 'objectifs',
  corps: { motif: string; valeurs: Record<string, unknown> },
) => apiSociete<Reglages>(slug, `/reglages/${section}`, { method: 'PUT', body: corps });

export const enregistrerConges = (
  slug: string,
  corps: { motif: string; effetLe: string; valeurs: Record<string, unknown> },
) => apiSociete<Reglages>(slug, '/reglages/conges', { method: 'PUT', body: corps });
export const annulerConges = (slug: string, id: string, motif: string) =>
  apiSociete<Reglages>(slug, `/reglages/conges/versions/${id}/annulation`, { method: 'POST', body: { motif } });

export const libelleVersion = (numero: number) => `bêta 1.${numero}`;

// Valeur « en service », lisible (même rendu que le journal côté serveur).
export function afficher(r: Pick<Reglage, 'valeur'>, v: unknown): string {
  if (v === null || v === undefined) return 'à fixer';
  const t = r.valeur;
  if (t.type === 'parts') return t.cles.map((k) => (v as Record<string, number>)[k]).join(' / ') + ' %';
  if (t.type === 'heures') return t.cles.map((k) => `${k} ${(v as Record<string, number>)[k]} h`).join(' · ');
  if (t.type === 'choix') {
    const o = t.options.find((x) => x.valeur === v);
    return o ? (o.enService ?? o.libelle.replace(' (défaut)', '')) : String(v);
  }
  if (t.type === 'dates')
    return (v as string[]).length ? (v as string[]).map((jour) => formatDate(jour)).join(', ') : 'aucun';
  if (t.type === 'zone') return `${(v as { de: number }).de} à ${(v as { a: number }).a} %`;
  if (t.type === 'pourcentage') return `${v} %`;
  // Budget atelier : heures et jours ouvrés (8 h), comme la maquette.
  if (t.type === 'entier' && t.unite === 'h') return `${formatNumber(Number(v))} h (${Number(v) / 8} jours ouvrés)`;
  if ((t.type === 'entier' || t.type === 'decimal') && t.unite) return `${formatNumber(Number(v))} ${t.unite}`;
  if (t.type === 'decimal') return formatNumber(Number(v));
  return String(v);
}
