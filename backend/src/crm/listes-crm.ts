import { stripAccents } from '@hub/domain';
import type { ListeCrm } from '@prisma/client';

// Édition d'une liste du dossier CRM (lot 1b du CRM modulaire, 10/12/2026),
// fonctions pures : l'écran envoie la liste entière, dans l'ordre voulu ;
// on en déduit les écritures et les lignes du journal des réglages.
//
// Règles :
//  - une valeur ne se supprime pas, elle s'archive (les dossiers gardent
//    leur clé) : toute valeur existante doit figurer dans l'envoi ;
//  - la clé d'une valeur existante est fixe ; celle d'une nouvelle valeur
//    est tirée de son libellé (minuscules sans accents, « _ »), unique ;
//  - libellés uniques dans la liste (casse et accents ignorés), 40 caractères
//    au plus ;
//  - pas de caractère invisible ou de contrôle (doublons trompeurs, sens
//    d'écriture inversé dans le registre) ;
//  - au moins une valeur active : la fiche exige standing et gamme ;
//    30 actives au plus, 100 en tout (les archivées restent) ;
//  - une nouvelle valeur ne se crée pas archivée ;
//  - l'écran envoie aussi la liste telle qu'il l'a chargée : si elle a
//    changé depuis, refus (409) plutôt que d'écraser le travail d'un autre.

export const LIBELLE_LISTE: Record<ListeCrm, string> = { standing: 'Standing', gamme: 'Gamme' };
export const LIBELLE_MAX = 40;
export const ACTIVES_MAX = 30;
export const VALEURS_MAX = 100;

export type ValeurExistante = { cle: string; libelle: string; ordre: number; archivee: boolean };
export type ValeurSaisie = { cle?: string; libelle: string; archivee: boolean };
export type ValeurAttendue = { cle: string; libelle: string; archivee: boolean };
export type ValeurPlanifiee = ValeurExistante & { nouvelle: boolean; modifiee: boolean };
export type LigneJournal = { cle: string; libelle: string; avant: unknown; apres: unknown };

export class ErreurListe extends Error {}
// La liste a changé depuis que l'écran l'a chargée (409).
export class ConflitListe extends Error {}

// Ordre en base : `ordre`, puis la clé, comparée octet par octet comme le
// tri de PostgreSQL en collation C (pas de localeCompare).
export function trierValeurs<T extends { cle: string; ordre: number }>(valeurs: T[]): T[] {
  return [...valeurs].sort((a, b) => a.ordre - b.ordre || (a.cle < b.cle ? -1 : a.cle > b.cle ? 1 : 0));
}

const empreinte = (vs: { cle: string; libelle: string; archivee: boolean }[]) =>
  JSON.stringify(vs.map((v) => [v.cle, v.libelle, v.archivee]));

// L'écran a-t-il travaillé sur la liste telle qu'elle est en base ?
export function verifierAttendu(liste: ListeCrm, actuelles: ValeurExistante[], attendu: ValeurAttendue[]): void {
  if (empreinte(trierValeurs(actuelles)) !== empreinte(attendu)) {
    throw new ConflitListe(
      `La liste ${LIBELLE_LISTE[liste]} a été modifiée entre-temps par quelqu’un d’autre : recharge-la avant d’enregistrer.`,
    );
  }
}

// Caractères de contrôle ou de mise en forme (espaces sans chasse, marques
// de sens d'écriture…), invisibles à l'écran.
const INVISIBLE = /[\p{Cc}\p{Cf}]/u;

const comparable = (s: string) => stripAccents(s).toLowerCase();

export function normaliserLibelle(brut: string): string {
  return brut.normalize('NFC').trim().replace(/\s+/g, ' ');
}

// Clé d'une nouvelle valeur : « Très grand » → tres_grand ; unique parmi
// `prises` (suffixe _2, _3…). Format accepté par la fiche : [a-z0-9_]{1,40}.
export function cleDepuisLibelle(libelle: string, prises: Set<string>): string {
  const base =
    stripAccents(libelle)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 36)
      .replace(/_+$/, '') || 'valeur';
  let cle = base;
  for (let n = 2; prises.has(cle); n++) cle = `${base}_${n}`;
  return cle;
}

export function planifierListe(
  liste: ListeCrm,
  actuelles: ValeurExistante[],
  saisies: ValeurSaisie[],
): { valeurs: ValeurPlanifiee[]; journal: LigneJournal[] } {
  if (saisies.length > VALEURS_MAX) throw new ErreurListe(`${VALEURS_MAX} valeurs au plus par liste.`);
  if (saisies.filter((s) => !s.archivee).length > ACTIVES_MAX) {
    throw new ErreurListe(`${ACTIVES_MAX} valeurs actives au plus par liste : archives-en une.`);
  }
  const nom = LIBELLE_LISTE[liste];
  const parCle = new Map(actuelles.map((v) => [v.cle, v]));

  // Valeurs existantes : toutes présentes, une seule fois.
  const vues = new Set<string>();
  for (const s of saisies) {
    if (s.cle === undefined) continue;
    if (!parCle.has(s.cle)) throw new ErreurListe(`Valeur inconnue dans la liste ${nom} : « ${s.cle} ».`);
    if (vues.has(s.cle)) throw new ErreurListe(`Valeur en double dans la liste ${nom} : « ${s.cle} ».`);
    vues.add(s.cle);
  }
  const absentes = actuelles.filter((v) => !vues.has(v.cle));
  if (absentes.length) {
    throw new ErreurListe(
      `Une valeur ne se supprime pas, elle s’archive (${absentes.map((v) => v.libelle).join(', ')}). Si tu ne l’as pas retirée, la liste a changé entre-temps : recharge la page.`,
    );
  }

  // Libellés.
  const libelles = new Set<string>();
  for (const s of saisies) {
    const libelle = normaliserLibelle(s.libelle);
    if (!libelle) throw new ErreurListe(`Libellé vide dans la liste ${nom}.`);
    if (INVISIBLE.test(libelle)) throw new ErreurListe(`« ${libelle} » contient un caractère invisible.`);
    if (libelle.length > LIBELLE_MAX) throw new ErreurListe(`« ${libelle} » : ${LIBELLE_MAX} caractères au plus.`);
    if (libelles.has(comparable(libelle))) {
      const archivee = saisies.find(
        (x) => x.archivee && comparable(normaliserLibelle(x.libelle)) === comparable(libelle),
      );
      throw new ErreurListe(
        archivee
          ? `« ${libelle} » existe déjà dans la liste ${nom}, archivée : rétablis-la plutôt.`
          : `« ${libelle} » figure deux fois dans la liste ${nom}.`,
      );
    }
    libelles.add(comparable(libelle));
    if (s.cle === undefined && s.archivee)
      throw new ErreurListe(`« ${libelle} » : une nouvelle valeur ne se crée pas archivée.`);
  }
  if (!saisies.some((s) => !s.archivee)) {
    throw new ErreurListe(`La liste ${nom} garde au moins une valeur active : la fiche du dossier l’exige.`);
  }

  // Valeurs planifiées, dans l'ordre reçu.
  const prises = new Set(actuelles.map((v) => v.cle));
  const valeurs: ValeurPlanifiee[] = saisies.map((s, i) => {
    const libelle = normaliserLibelle(s.libelle);
    const ordre = i + 1;
    const avant = s.cle === undefined ? undefined : parCle.get(s.cle)!;
    if (!avant) {
      const cle = cleDepuisLibelle(libelle, prises);
      prises.add(cle);
      return { cle, libelle, ordre, archivee: false, nouvelle: true, modifiee: true };
    }
    const modifiee = avant.libelle !== libelle || avant.ordre !== ordre || avant.archivee !== s.archivee;
    return { cle: avant.cle, libelle, ordre, archivee: s.archivee, nouvelle: false, modifiee };
  });

  // Journal : ajouts, renommages, archivages, rétablissements, puis l'ordre.
  const journal: LigneJournal[] = [];
  for (const v of valeurs) {
    const avant = parCle.get(v.cle);
    if (!avant) {
      journal.push({
        cle: `${liste}.${v.cle}`,
        libelle: `${nom} · ajout : ${v.libelle}`,
        avant: null,
        apres: v.libelle,
      });
      continue;
    }
    if (avant.libelle !== v.libelle) {
      journal.push({
        cle: `${liste}.${v.cle}`,
        libelle: `${nom} · ${avant.libelle} → ${v.libelle}`,
        avant: avant.libelle,
        apres: v.libelle,
      });
    }
    if (avant.archivee !== v.archivee) {
      journal.push({
        cle: `${liste}.${v.cle}`,
        libelle: `${nom} · ${v.archivee ? 'valeur archivée' : 'valeur rétablie'} : ${v.libelle}`,
        avant: avant.archivee ? 'archivee' : 'active',
        apres: v.archivee ? 'archivee' : 'active',
      });
    }
  }
  // Ordre relatif des valeurs existantes (une valeur ajoutée ne le change pas).
  const ordreAvant = trierValeurs(actuelles);
  const ordreApres = valeurs.filter((v) => !v.nouvelle);
  if (ordreAvant.map((v) => v.cle).join() !== ordreApres.map((v) => v.cle).join()) {
    journal.push({
      // « # » : ne peut pas être une clé de valeur ([a-z0-9_]).
      cle: `${liste}.#ordre`,
      libelle: `${nom} · ordre : ${ordreAvant.map((v) => v.libelle).join(', ')} → ${ordreApres.map((v) => v.libelle).join(', ')}`,
      avant: ordreAvant.map((v) => v.cle),
      apres: ordreApres.map((v) => v.cle),
    });
  }
  if (!journal.length) throw new ErreurListe('Aucune modification à enregistrer.');
  return { valeurs, journal };
}
