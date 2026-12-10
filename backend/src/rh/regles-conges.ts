import { addDays, formatDate, formatNumber, toIsoDay } from '@hub/domain';
import { CONGES } from '../reglages/definitions';
// Règles de congés payés. Depuis le 10/12/2026, les valeurs viennent des
// Réglages de la société (bloc « Congés payés »), VERSIONNÉES avec une date
// d'effet : un changement ne réécrit pas les périodes passées. Valeurs par
// défaut et sources : src/reglages/definitions.ts (CONGES).
//  - Acquisition : dès l'entrée, période d'essai comprise (user, 10/12/2026),
//    au taux « jours acquis par mois » en vigueur au dernier jour de chaque
//    mois de service. Décompte CONTINU depuis l'entrée (ou le 01/01/2026) :
//    un mois de service à cheval sur deux années compte pour la seconde.
//  - Calcul en centièmes de jour (entiers), sans arrondi intermédiaire.
//  - Jours comptés : ouvrables (lundi → samedi) ou ouvrés (lundi → vendredi),
//    selon la valeur en vigueur chaque jour ; jours fériés jamais décomptés.
//  - Report des années antérieures : PLAFONNÉ (user, 19/10/2026), au plafond
//    en vigueur le 1er janvier de l'année qui reçoit le report.
//  - Délai de pose : dès l'entrée, après l'essai ou après 12 mois ; seul le
//    congé payé est concerné.

// « Autres dates » présélectionné quand au moins cette part de la cellule
// serait absente en même temps (hypothèse : la moitié).
export const PART_CELLULE_ABSENTE_ALERTE = 0.5;

// Premier exercice suivi dans le HUB : aucun congé saisi avant, donc rien à
// reporter vers lui (on reporterait des jours jamais décomptés).
export const ANNEE_DEBUT_SOLDES = 2026;
const DEBUT_SOLDES = `${ANNEE_DEBUT_SOLDES}-01-01`;

// --- Règles versionnées -------------------------------------------------------

export type ModeDecompte = 'ouvrables' | 'ouvres';
export type DelaiPose = 'des_entree' | 'apres_essai' | 'apres_12_mois';

// Une version : sa valeur s'applique à partir de `effetLe` (null = depuis
// l'origine). Seules les versions non annulées sont passées ici.
export type Version<T> = { effetLe: string | null; valeur: T };
export type Historique<T> = { defaut: T; versions: readonly Version<T>[] };

export type ReglesConges = {
  taux: Historique<number>; // jours acquis par mois (2 décimales au plus)
  decompte: Historique<ModeDecompte>;
  delaiPose: Historique<DelaiPose>;
  plafond: Historique<number>; // jours
};

// Clés des Réglages, dans l'ordre de ReglesConges.
export const CLES_CONGES = {
  taux: 'jours_acquis_par_mois',
  decompte: 'decompte_conges',
  delaiPose: 'delai_pose_conges',
  plafond: 'plafond_report_conges',
} as const satisfies Record<keyof ReglesConges, string>;

function defautDe(cle: string): unknown {
  const def = CONGES.find((d) => d.cle === cle);
  if (!def) throw new Error(`Règle de congés inconnue : ${cle}`);
  return def.defaut;
}

// Règles à partir des versions (non annulées) de la société ; aucune version
// = valeurs par défaut.
export function reglesConges(versions: { cle: string; effetLe: string | null; valeur: unknown }[] = []): ReglesConges {
  const historique = <T>(cle: string): Historique<T> => ({
    defaut: defautDe(cle) as T,
    versions: versions.filter((v) => v.cle === cle).map((v) => ({ effetLe: v.effetLe, valeur: v.valeur as T })),
  });
  return {
    taux: historique<number>(CLES_CONGES.taux),
    decompte: historique<ModeDecompte>(CLES_CONGES.decompte),
    delaiPose: historique<DelaiPose>(CLES_CONGES.delaiPose),
    plafond: historique<number>(CLES_CONGES.plafond),
  };
}

// Règles fixes (une valeur pour toute la durée), les autres par défaut —
// tests, et référence de non-régression.
export function reglesFixes(
  o: Partial<{ taux: number; decompte: ModeDecompte; delaiPose: DelaiPose; plafond: number }> = {},
): ReglesConges {
  const r = reglesConges();
  const fixe = <T>(h: Historique<T>, v: T | undefined): Historique<T> =>
    v === undefined ? h : { defaut: h.defaut, versions: [{ effetLe: null, valeur: v }] };
  return {
    taux: fixe(r.taux, o.taux),
    decompte: fixe(r.decompte, o.decompte),
    delaiPose: fixe(r.delaiPose, o.delaiPose),
    plafond: fixe(r.plafond, o.plafond),
  };
}

// Version en vigueur à une date : date d'effet la plus récente ≤ cette date,
// « depuis l'origine » (null) avant toute autre ; null si aucune. Partagée
// avec les Réglages (valeur en service, correction d'une valeur).
export function versionAu<V extends { effetLe: string | null }>(versions: readonly V[], date: string): V | null {
  let retenue: V | null = null;
  for (const v of versions) {
    if (v.effetLe !== null && v.effetLe > date) continue;
    if (!retenue || (retenue.effetLe ?? '') < (v.effetLe ?? '')) retenue = v;
  }
  return retenue;
}

// Valeur en vigueur à une date, sinon la valeur par défaut.
export function valeurAu<T>(h: Historique<T>, date: string): T {
  const v = versionAu(h.versions, date);
  return v ? v.valeur : h.defaut;
}

// --- Jours comptés --------------------------------------------------------------

// Jours de la semaine comptés (0 = dimanche … 6 = samedi), par mode. Une
// autre semaine (autre pays) s'ajoutera ici, sans toucher aux appelants.
const JOURS_COMPTES: Record<ModeDecompte, ReadonlySet<number>> = {
  ouvrables: new Set([1, 2, 3, 4, 5, 6]),
  ouvres: new Set([1, 2, 3, 4, 5]),
};

// Seule table des libellés des modes (une langue de plus : ici).
export const LIBELLES_DECOMPTE: Record<ModeDecompte, { court: string; long: string }> = {
  ouvrables: { court: 'ouvrables', long: 'jours ouvrables (lundi → samedi)' },
  ouvres: { court: 'ouvrés', long: 'jours ouvrés (lundi → vendredi)' },
};

const jour = (iso: string) => new Date(`${iso}T00:00:00Z`);

// Jours décomptés de `debut` à `fin` inclus, fériés exclus. `mode` : un mode
// pour toute la période, ou le mode en vigueur jour par jour.
export function joursOuvrables(
  debut: string,
  fin: string,
  feries: ReadonlySet<string> = new Set(),
  mode: ModeDecompte | ((jourIso: string) => ModeDecompte) = 'ouvrables',
): number {
  let n = 0;
  for (let d = jour(debut); d <= jour(fin); d.setUTCDate(d.getUTCDate() + 1)) {
    const iso = toIsoDay(d);
    const m = typeof mode === 'function' ? mode(iso) : mode;
    if (JOURS_COMPTES[m].has(d.getUTCDay()) && !feries.has(iso)) n++;
  }
  return n;
}

// Jours d'un congé selon les règles de la société (mode en vigueur chaque jour).
export function joursDecomptes(debut: string, fin: string, feries: ReadonlySet<string>, regles: ReglesConges): number {
  return joursOuvrables(debut, fin, feries, (iso) => valeurAu(regles.decompte, iso));
}

export function veille(date: string): string {
  return addDays(date, -1);
}

export function chevauche(a: { debut: string; fin: string }, b: { debut: string; fin: string }): boolean {
  return a.debut <= b.fin && b.debut <= a.fin;
}

// --- Acquisition ------------------------------------------------------------------

// Mois complets écoulés depuis l'entrée (0 sans date d'entrée). Convention de
// l'ancien calcul, gardée comme référence de moisAccompli (tests).
export function moisComplets(dateEntree: string | null, aujourdhui: string): number {
  if (!dateEntree || dateEntree > aujourdhui) return 0;
  const [a1, m1, j1] = dateEntree.split('-').map(Number);
  const [a2, m2, j2] = aujourdhui.split('-').map(Number);
  return (a2 - a1) * 12 + (m2 - m1) - (j2 < j1 ? 1 : 0);
}

// Premier jour où `k` mois complets sont accomplis depuis `ancre`, avec la
// convention de moisComplets : le quantième de l'ancre dans le k-ième mois,
// ou le 1er du mois suivant si ce mois est trop court (entrée un 29, 30, 31).
export function moisAccompli(ancre: string, k: number): string {
  const [a, m, j] = ancre.split('-').map(Number);
  const index = a * 12 + (m - 1) + k;
  const [annee, mois] = [Math.floor(index / 12), (index % 12) + 1];
  const mm = String(mois).padStart(2, '0');
  const dernier = new Date(Date.UTC(annee, mois, 0)).getUTCDate();
  if (j <= dernier) return `${annee}-${mm}-${String(j).padStart(2, '0')}`;
  return addDays(`${annee}-${mm}-${String(dernier).padStart(2, '0')}`, 1);
}

// Point de départ du décompte : l'entrée, ou le début du suivi des soldes.
function ancreDe(dateEntree: string | null): string | null {
  if (!dateEntree) return null;
  return dateEntree > DEBUT_SOLDES ? dateEntree : DEBUT_SOLDES;
}

// Jours acquis (en centièmes) pendant l'année `annee` : mois de service dont
// le dernier jour tombe dans cette année, accomplis au plus tard `jusqua`.
function acquisAnnee(regles: ReglesConges, ancre: string | null, annee: number, jusqua: string): number {
  if (!ancre) return 0;
  let total = 0;
  for (let k = 1; ; k++) {
    const accompli = moisAccompli(ancre, k);
    if (accompli > jusqua) break;
    const dernierJour = veille(accompli);
    const an = Number(dernierJour.slice(0, 4));
    if (an > annee) break;
    if (an === annee) total += Math.round(valeurAu(regles.taux, dernierJour) * 100);
  }
  return total;
}

// --- Solde ------------------------------------------------------------------------

export type Solde = {
  annee: number;
  report: number;
  plafondReport: number;
  acquis: number;
  pris: number;
  enAttente: number;
  disponible: number;
};

type Conge = { type: string; statut: string; jours: number; dateDebut: string };

const STATUTS_EN_ATTENTE = ['attente_n1', 'autres_dates', 'accord_n1'];
const enJours = (centiemes: number) => centiemes / 100;

// Congés payés d'une année (rattachés à l'année de leur premier jour), en
// centièmes, parmi les statuts donnés.
function congesPayes(conges: Conge[], annee: number, statuts: string[]): number {
  return conges
    .filter((c) => c.type === 'conge_paye' && statuts.includes(c.statut) && c.dateDebut.startsWith(String(annee)))
    .reduce((t, c) => t + c.jours * 100, 0);
}

// Solde de l'année civile en cours, en jours (2 décimales au plus). Seuls les
// congés payés entament le solde ; « en attente » = demandes pas encore
// tranchées (réservées, pour ne pas surcharger le solde).
// Restant (disponible) = report + acquis − pris − en attente.
// `regles` : règles de la société ; un nombre = plafond de report fixe, les
// autres règles à leur valeur par défaut.
export function soldeConges(
  dateEntree: string | null,
  conges: Conge[],
  aujourdhui: string,
  regles: ReglesConges | number = 0,
): Solde {
  const r = typeof regles === 'number' ? reglesFixes({ plafond: regles }) : regles;
  const annee = Number(aujourdhui.slice(0, 4));
  const ancre = ancreDe(dateEntree);
  let report = 0;
  for (let a = ANNEE_DEBUT_SOLDES; a < annee; a++) {
    const restant = report + acquisAnnee(r, ancre, a, `${a + 1}-01-01`) - congesPayes(conges, a, ['validee']);
    report = Math.min(Math.round(valeurAu(r.plafond, `${a + 1}-01-01`) * 100), Math.max(0, restant));
  }
  const acquis = acquisAnnee(r, ancre, annee, aujourdhui);
  const pris = congesPayes(conges, annee, ['validee']);
  const enAttente = congesPayes(conges, annee, STATUTS_EN_ATTENTE);
  return {
    annee,
    report: enJours(report),
    plafondReport: valeurAu(r.plafond, `${annee}-01-01`),
    acquis: enJours(acquis),
    pris: enJours(pris),
    enAttente: enJours(enAttente),
    disponible: enJours(report + acquis - pris - enAttente),
  };
}

// Taux appliqués pendant l'année jusqu'à `jusqua` (légende du solde) : la
// valeur au 1er janvier, puis chaque changement daté DÉJÀ en vigueur — un
// changement programmé plus tard est annoncé à part (prochainTaux).
export function tauxDeLAnnee(
  regles: ReglesConges,
  annee: number,
  jusqua = `${annee}-12-31`,
): { valeur: number; depuis: string | null }[] {
  const debut = `${annee}-01-01`;
  const etapes: { valeur: number; depuis: string | null }[] = [{ valeur: valeurAu(regles.taux, debut), depuis: null }];
  const dates = regles.taux.versions
    .flatMap((v) =>
      v.effetLe && v.effetLe > debut && v.effetLe <= jusqua && v.effetLe.startsWith(String(annee)) ? [v.effetLe] : [],
    )
    .sort();
  for (const d of new Set(dates)) {
    const valeur = valeurAu(regles.taux, d);
    if (valeur !== etapes[etapes.length - 1].valeur) etapes.push({ valeur, depuis: d });
  }
  return etapes;
}

// « 2 j ouvrables par mois de service » ; « 2 puis 2,5 j ouvrables par mois
// de service (depuis le 01/07/2027) ».
export function legendeAcquisition(regles: ReglesConges, aujourdhui: string): string {
  const etapes = tauxDeLAnnee(regles, Number(aujourdhui.slice(0, 4)), aujourdhui);
  const unite = LIBELLES_DECOMPTE[valeurAu(regles.decompte, aujourdhui)].court;
  const taux = etapes.map((e) => formatNumber(e.valeur)).join(' puis ');
  const depuis = etapes.length > 1 ? ` (depuis le ${formatDate(etapes[etapes.length - 1].depuis)})` : '';
  return `${taux} j ${unite} par mois de service${depuis}`;
}

// Prochain changement de taux programmé : « passera à 2,5 j par mois le
// 01/07/2027 » ; null s'il n'y en a pas.
export function prochainTaux(regles: ReglesConges, aujourdhui: string): string | null {
  const actuel = valeurAu(regles.taux, aujourdhui);
  const dates = regles.taux.versions.flatMap((v) => (v.effetLe && v.effetLe > aujourdhui ? [v.effetLe] : [])).sort();
  for (const d of dates) {
    const valeur = valeurAu(regles.taux, d);
    if (valeur !== actuel) return `passera à ${formatNumber(valeur)} j par mois le ${formatDate(d)}`;
  }
  return null;
}

// --- Délai de pose -------------------------------------------------------------------

export type Posable = {
  // Premier jour où un congé payé peut commencer ; null = aucune restriction,
  // ou aucun congé payé possible (raison « sans_entree »).
  aPartirDu: string | null;
  raison: 'essai' | 'douze_mois' | 'sans_entree' | null;
};

// Selon la règle en vigueur le jour de la demande (`aujourdhui`).
export function posable(
  regles: ReglesConges,
  dossier: { dateEntree: string | null; finEssai: string | null },
  aujourdhui: string,
): Posable {
  if (!dossier.dateEntree) return { aPartirDu: null, raison: 'sans_entree' };
  const mode = valeurAu(regles.delaiPose, aujourdhui);
  if (mode === 'apres_essai' && dossier.finEssai) return { aPartirDu: addDays(dossier.finEssai, 1), raison: 'essai' };
  if (mode === 'apres_12_mois') return { aPartirDu: moisAccompli(dossier.dateEntree, 12), raison: 'douze_mois' };
  return { aPartirDu: null, raison: null };
}

// Un congé payé qui commencerait `debut` est-il possible ?
export function congePosable(p: Posable, debut: string): boolean {
  if (p.raison === 'sans_entree') return false;
  return !p.aPartirDu || debut >= p.aPartirDu;
}

// Raison de la date, pour les messages.
function pourquoi(p: Posable, finEssai: string | null): string {
  const date = formatDate(p.aPartirDu);
  return p.raison === 'douze_mois'
    ? `${date}, 12 mois après votre entrée`
    : `${date} (fin de votre période d'essai le ${formatDate(finEssai)})`;
}

const SANS_ENTREE =
  "Votre date d'entrée n'est pas renseignée : vous ne pouvez pas encore poser de congé payé. Voyez avec la RH.";

// Message au salarié qui dépose une demande (vouvoiement, comme les écrans
// de Mon espace). La demande peut être faite à l'avance.
export function messagePose(p: Posable, finEssai: string | null): string {
  if (p.raison === 'sans_entree') return SANS_ENTREE;
  return `Vos congés payés peuvent commencer à partir du ${pourquoi(p, finEssai)}. Vous pouvez déjà en faire la demande pour des dates à partir de celle-ci. Vous acquérez déjà vos jours. Pour une autre absence (maladie, permission exceptionnelle), choisissez le type correspondant.`;
}

// Message au salarié qui accepterait des dates proposées par son N+1.
export function messagePoseAutresDates(p: Posable, finEssai: string | null): string {
  if (p.raison === 'sans_entree') return SANS_ENTREE;
  return `Les dates proposées commencent avant le ${formatDate(p.aPartirDu)} : vous ne pouvez pas les accepter. Vos congés payés peuvent commencer à partir du ${pourquoi(p, finEssai)}. Retirez la demande ou voyez d'autres dates avec votre N+1.`;
}

// Message au N+1 qui propose d'autres dates trop tôt (vouvoiement, comme les
// autres messages au N+1).
export function messagePoseN1(p: Posable, prenom: string): string {
  if (p.raison === 'sans_entree')
    return `La date d'entrée de ${prenom} n'est pas renseignée : aucun congé payé n'est posable. Voyez avec la RH.`;
  return `Ces dates commencent avant le ${formatDate(p.aPartirDu)}, date à partir de laquelle ${prenom} peut poser des congés payés.`;
}

// Période sans aucun jour décompté : la raison selon le mode.
export function messageAucunJour(mode: ModeDecompte): string {
  return mode === 'ouvres'
    ? 'Aucun jour décompté sur cette période (ni samedi, ni dimanche, ni jour férié).'
    : 'Aucun jour décompté sur cette période (ni dimanche, ni jour férié).';
}
