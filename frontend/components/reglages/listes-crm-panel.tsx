'use client';

import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Plus } from 'lucide-react';
import { ApiError } from '@/lib/client-api';
import {
  getListesCrmReglages,
  majListeCrm,
  type ListeCrm,
  type ListesCrm,
  type ValeurListeSaisie,
} from '@/lib/listes-crm';
import { BarreMotif } from './barre-motif';
import { Pill } from '@/components/ui/pill';
import { EmptyState, Skeleton } from '@/components/ui/feedback';
import { FieldError } from '@/components/ui/field';

const LISTES: { cle: ListeCrm; libelle: string; aide: string }[] = [
  { cle: 'standing', libelle: 'Standing', aide: 'Le potentiel de l’ouvrage en termes de commodités.' },
  { cle: 'gamme', libelle: 'Gamme', aide: 'Le potentiel de l’ouvrage en termes de finitions.' },
];

// Ligne en cours d'édition : `id` stable pour React (la clé, ou un numéro
// pour une valeur pas encore enregistrée).
type Ligne = ValeurListeSaisie & { id: string };

const versLignes = (listes: ListesCrm, liste: ListeCrm): Ligne[] =>
  listes[liste].map((v) => ({ id: v.cle, cle: v.cle, libelle: v.libelle, archivee: v.archivee }));

// Modifications en attente, à la manière du journal : ajouts, renommages,
// archivages ou rétablissements, et un nouvel ordre compte pour une.
export function compterModifications(serveur: ListesCrm, liste: ListeCrm, lignes: Ligne[]): number {
  const avant = new Map(serveur[liste].map((v) => [v.cle, v]));
  let n = 0;
  for (const l of lignes) {
    const v = l.cle ? avant.get(l.cle) : undefined;
    if (!v) {
      n++;
      continue;
    }
    if (v.libelle !== l.libelle.trim().replace(/\s+/g, ' ')) n++;
    if (v.archivee !== l.archivee) n++;
  }
  const ordreAvant = serveur[liste].map((v) => v.cle).join();
  const ordreApres = lignes.flatMap((l) => (l.cle ? [l.cle] : [])).join();
  if (ordreAvant !== ordreApres) n++;
  return n;
}

// Réglages › Administration › Listes du CRM (lot 1b du CRM modulaire,
// 10/12/2026) : les valeurs proposées sur la fiche d'un dossier. Réservé au
// CIO et à l'Administrateur HUB ; chaque enregistrement exige un motif et
// entre au journal des réglages.
export function ListesCrmPanel({ slug, onModifie }: { slug: string; onModifie?: () => void }) {
  const [serveur, setServeur] = useState<ListesCrm | null>(null);
  // Liste changée entre-temps par quelqu'un d'autre (409) : à recharger.
  const [perimee, setPerimee] = useState<ListeCrm | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [liste, setListe] = useState<ListeCrm>('standing');
  const [brouillons, setBrouillons] = useState<Partial<Record<ListeCrm, Ligne[]>>>({});
  const [nouvelle, setNouvelle] = useState('');
  const [compteur, setCompteur] = useState(0);

  useEffect(() => {
    let annule = false;
    getListesCrmReglages(slug)
      .then((l) => !annule && setServeur(l))
      .catch((e) => !annule && setErreur(e instanceof ApiError ? e.message : 'Impossible de charger les listes.'));
    return () => {
      annule = true;
    };
  }, [slug]);

  if (erreur) return <FieldError>{erreur}</FieldError>;
  if (!serveur) {
    return (
      <div className="admin-skeleton" aria-hidden>
        <Skeleton />
      </div>
    );
  }

  const def = LISTES.find((l) => l.cle === liste)!;
  const lignes = brouillons[liste] ?? versLignes(serveur, liste);
  const majLignes = (f: (ls: Ligne[]) => Ligne[]) => setBrouillons((b) => ({ ...b, [liste]: f(lignes) }));
  const nombre = compterModifications(serveur, liste, lignes);
  const libelleServeur = (cle?: string) => (cle ? serveur[liste].find((v) => v.cle === cle)?.libelle : undefined);

  const deplacer = (i: number, sens: -1 | 1) =>
    majLignes((ls) => {
      const copie = [...ls];
      [copie[i], copie[i + sens]] = [copie[i + sens], copie[i]];
      return copie;
    });

  async function recharger() {
    const frais = await getListesCrmReglages(slug);
    setServeur(frais);
    // Le brouillon portait sur l'ancienne liste : l'enregistrer tel quel
    // écraserait le travail de l'autre.
    setBrouillons((b) => ({ ...b, [liste]: undefined }));
    setPerimee(null);
  }

  function ajouter() {
    const libelle = nouvelle.trim();
    if (!libelle) return;
    majLignes((ls) => [...ls, { id: `nouvelle-${compteur}`, libelle, archivee: false }]);
    setCompteur((c) => c + 1);
    setNouvelle('');
  }

  return (
    <section className="panel glass-panel dmd-section reg-panel">
      <h2 className="dmd-titre">Listes du dossier CRM</h2>
      <p className="dmd-note">
        Valeurs proposées sur la fiche d’un dossier. Une valeur ne se supprime pas : archivée, elle n’est plus proposée
        mais reste affichée sur les dossiers qui la portent. Chaque modification exige un motif et entre au journal des
        réglages.
      </p>

      <div className="admin-periode reg-admin-onglets" style={{ marginBottom: '1rem' }}>
        <div className="admin-periode-toggle" role="group" aria-label="Liste à modifier">
          {LISTES.map((l) => (
            <button
              key={l.cle}
              type="button"
              className={l.cle === liste ? 'is-active' : ''}
              aria-pressed={l.cle === liste}
              onClick={() => setListe(l.cle)}
            >
              {l.libelle}
              {brouillons[l.cle] && compterModifications(serveur, l.cle, brouillons[l.cle]!) > 0 ? ' •' : ''}
            </button>
          ))}
        </div>
      </div>
      <p className="dmd-note">{def.aide}</p>

      {lignes.length === 0 ? (
        <EmptyState>Aucune valeur : ajoutes-en une ci-dessous.</EmptyState>
      ) : (
        <ul className="dmd-liste">
          {lignes.map((l, i) => {
            const enService = libelleServeur(l.cle);
            return (
              <li key={l.id} className="reg-valeur">
                <span className="reg-valeur-libelle">
                  <strong>{enService ?? 'Nouvelle valeur'}</strong>
                  <span className="cell-sub">
                    {l.cle ? `Clé enregistrée sur les dossiers : ${l.cle}` : 'Clé tirée du libellé à l’enregistrement'}
                  </span>
                  {l.archivee && <Pill tone="neutre">Archivée</Pill>}
                </span>
                <span className="reg-valeur-champ">
                  <input
                    className="field-input"
                    aria-label={`Libellé de ${enService ?? 'la nouvelle valeur'}`}
                    maxLength={40}
                    value={l.libelle}
                    onChange={(e) =>
                      majLignes((ls) => ls.map((x) => (x.id === l.id ? { ...x, libelle: e.target.value } : x)))
                    }
                  />
                </span>
                <span className="reg-multi">
                  <button
                    type="button"
                    className="btn-ghost btn-ghost--sm"
                    aria-label={`Monter ${l.libelle}`}
                    disabled={i === 0}
                    onClick={() => deplacer(i, -1)}
                  >
                    <ArrowUp size={14} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-ghost--sm"
                    aria-label={`Descendre ${l.libelle}`}
                    disabled={i === lignes.length - 1}
                    onClick={() => deplacer(i, 1)}
                  >
                    <ArrowDown size={14} aria-hidden />
                  </button>
                  {l.cle ? (
                    <button
                      type="button"
                      className="btn-ghost btn-ghost--sm"
                      onClick={() =>
                        majLignes((ls) => ls.map((x) => (x.id === l.id ? { ...x, archivee: !x.archivee } : x)))
                      }
                    >
                      {l.archivee ? 'Rétablir' : 'Archiver'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn-ghost btn-ghost--sm"
                      onClick={() => majLignes((ls) => ls.filter((x) => x.id !== l.id))}
                    >
                      Retirer
                    </button>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      <div className="reg-motif-ligne" style={{ marginTop: '0.8rem' }}>
        <input
          className="field-input"
          aria-label={`Nouvelle valeur de ${def.libelle.toLowerCase()}`}
          placeholder={`Nouvelle valeur de ${def.libelle.toLowerCase()}`}
          maxLength={40}
          value={nouvelle}
          onChange={(e) => setNouvelle(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && ajouter()}
        />
        <button type="button" className="btn-ghost" disabled={!nouvelle.trim()} onClick={ajouter}>
          <Plus size={14} aria-hidden /> Ajouter
        </button>
      </div>

      {perimee === liste && (
        <p className="dmd-note">
          <button type="button" className="btn-ghost btn-ghost--sm" onClick={() => void recharger()}>
            Recharger la liste
          </button>{' '}
          Tes modifications en cours sur cette liste seront perdues.
        </p>
      )}

      <BarreMotif
        key={liste}
        nombre={nombre}
        onAnnuler={() => setBrouillons((b) => ({ ...b, [liste]: undefined }))}
        onEnregistrer={async (motif) => {
          let maj: ListesCrm;
          try {
            maj = await majListeCrm(slug, liste, {
              motif,
              attendu: serveur[liste].map(({ cle, libelle, archivee }) => ({ cle, libelle, archivee })),
              valeurs: lignes.map(({ cle, libelle, archivee }) => ({ ...(cle && { cle }), libelle, archivee })),
            });
          } catch (e) {
            if (e instanceof ApiError && e.status === 409) setPerimee(liste);
            throw e;
          }
          setServeur(maj);
          setBrouillons((b) => ({ ...b, [liste]: undefined }));
          onModifie?.();
        }}
      />
    </section>
  );
}
