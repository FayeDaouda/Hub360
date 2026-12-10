'use client';

import { useState } from 'react';
import {
  afficher,
  annulerConges,
  enregistrerConges,
  valeurCongesAu,
  versionCongesAu,
  type ReglageConges,
  type Reglages,
} from '@/lib/reglages';
import { BarreMotif } from './barre-motif';
import { versSaisie, versValeur, type Saisie } from './valeurs-panel';
import { ConfirmModal } from '@/components/ui/confirm-modal';
import { addMonths, formatDate, formatMonthYear, todayIso } from '@hub/domain';

// Réglages dont une baisse rétroactive retire des jours déjà acquis.
const CLES_EN_JOURS = ['jours_acquis_par_mois', 'plafond_report_conges'];

// Réglages · Congés payés (10/12/2026). Chaque valeur prend effet le 1er
// d'un mois choisi : l'historique reste, les soldes se calculent mois par
// mois avec la valeur en vigueur. Bornes (serveur) : du 01/01 de l'année en
// cours au 01/12 de l'année + 2 ; les années closes ne changent plus. Une
// saisie se compare à la valeur en vigueur À LA DATE D'EFFET choisie, comme
// le serveur à l'enregistrement.
export function CongesPanel({
  slug,
  reglages,
  onEnregistre,
}: {
  slug: string;
  reglages: ReglageConges[];
  onEnregistre: (r: Reglages) => void;
}) {
  const aujourdhui = todayIso();
  const anneeCourante = Number(aujourdhui.slice(0, 4));
  const debutAnnee = `${anneeCourante}-01-01`;
  // 36 dates possibles : le 1er de chaque mois, de janvier de l'année en
  // cours à décembre de l'année + 2 ; par défaut le 1er du mois suivant.
  const mois = Array.from({ length: 36 }, (_, i) => addMonths(`${anneeCourante}-01`, i));
  const [effetMois, setEffetMois] = useState(() => addMonths(aujourdhui.slice(0, 7), 1));
  const [saisies, setSaisies] = useState<Record<string, Saisie>>({});
  const [aAnnuler, setAAnnuler] = useState<{ id: string; texte: string; effetLe: string } | null>(null);
  const [motifAnnulation, setMotifAnnulation] = useState('');

  const effetLe = `${effetMois}-01`;
  const retroactif = effetLe <= aujourdhui;
  const avant = (r: ReglageConges) => valeurCongesAu(r, effetLe);

  const lecture = reglages.map((r) => ({ r, res: r.cle in saisies ? versValeur(r, saisies[r.cle]) : null }));
  const erreurs = lecture.filter((x) => x.res && 'erreur' in x.res);
  const modifiees = lecture.filter(
    (x) => x.res && 'valeur' in x.res && JSON.stringify(x.res.valeur) !== JSON.stringify(avant(x.r) ?? null),
  );
  const modifiee = (cle: string) => modifiees.some((x) => x.r.cle === cle);
  // Changer de type de jours sans revoir le taux : le solde n'est pas converti.
  const decompteSansTaux = modifiee('decompte_conges') && !modifiee('jours_acquis_par_mois');

  // Valeur à la date d'effet, saisie comprise.
  const valeurApres = (cle: string) => {
    const l = lecture.find((x) => x.r.cle === cle);
    if (!l) return undefined;
    return l.res && 'valeur' in l.res ? l.res.valeur : avant(l.r);
  };
  // Une valeur déjà enregistrée à la même date est remplacée (correction).
  const remplace = (r: ReglageConges) => r.versions.some((v) => v.effetLe === effetLe);
  // Baisse datée dans le passé : des jours déjà acquis disparaissent.
  const baisseRetroactive = (r: ReglageConges) => {
    const apres = valeurApres(r.cle);
    const ancien = avant(r);
    return (
      retroactif &&
      modifiee(r.cle) &&
      CLES_EN_JOURS.includes(r.cle) &&
      typeof apres === 'number' &&
      typeof ancien === 'number' &&
      apres < ancien
    );
  };

  const champ = (r: ReglageConges) => {
    const s = (saisies[r.cle] ?? versSaisie({ valeur: r.valeur, enService: avant(r) })) as string;
    const maj = (v: string) => setSaisies((x) => ({ ...x, [r.cle]: v }));
    if (r.valeur.type === 'choix') {
      return (
        <select
          className="field-input reg-choix"
          aria-label={r.libelle}
          value={s}
          onChange={(e) => maj(e.target.value)}
        >
          {r.valeur.options.map((o) => (
            <option key={o.valeur} value={o.valeur}>
              {o.libelle}
            </option>
          ))}
        </select>
      );
    }
    return (
      <span className="reg-multi">
        <input
          className={`field-input reg-num${modifiee(r.cle) ? ' is-modifie' : ''}`}
          aria-label={r.libelle}
          inputMode="decimal"
          value={s}
          onChange={(e) => maj(e.target.value)}
        />
        {'unite' in r.valeur && r.valeur.unite && <span className="cell-sub">{r.valeur.unite}</span>}
      </span>
    );
  };

  const annuler = (r: ReglageConges, v: { id: string; valeur: unknown; effetLe: string }) =>
    setAAnnuler({
      id: v.id,
      effetLe: v.effetLe,
      texte: `${r.libelle} : ${afficher(r, v.valeur)} à compter du ${formatDate(v.effetLe)}`,
    });

  return (
    <section className="panel glass-panel dmd-section reg-panel">
      <h2 className="dmd-titre">Congés payés</h2>
      <p className="dmd-note">
        Chaque valeur s’applique à partir du 1er d’un mois. Les mois déjà acquis gardent la valeur de leur époque ; une
        date passée de l’année en cours recalcule les soldes de l’année. Les années closes ne changent plus.
      </p>

      <div className="reg-conges-effet">
        <span className="reg-valeur-libelle">
          <strong>À compter du</strong>
          <span className="cell-sub">Date d’effet des valeurs modifiées ci-dessous</span>
        </span>
        <select
          className="field-input reg-choix"
          aria-label="Date d’effet"
          value={effetMois}
          onChange={(e) => setEffetMois(e.target.value)}
        >
          {mois.map((m) => (
            <option key={m} value={m}>
              1er {formatMonthYear(m)}
            </option>
          ))}
        </select>
        {retroactif && (
          <span className="dmd-note temps-alerte">
            Date passée : les soldes de {anneeCourante} seront recalculés depuis le {formatDate(effetLe)}.
          </span>
        )}
      </div>

      <ul className="dmd-liste">
        {lecture.map(({ r, res }) => {
          const v = valeurApres(r.cle);
          const sousLaReference =
            r.alerteSous &&
            typeof v === 'number' &&
            v < r.alerteSous.valeur &&
            valeurApres('decompte_conges') !== 'ouvres';
          const enVigueur = versionCongesAu(r, aujourdhui);
          return (
            <li key={r.cle} className="reg-valeur">
              <span className="reg-valeur-libelle">
                <strong>{r.libelle}</strong>
                <span className="cell-sub">
                  En service : {afficher(r, r.enService)}
                  {r.depuisLe ? ` depuis le ${formatDate(r.depuisLe)}` : ''}
                </span>
                {enVigueur?.effetLe && enVigueur.effetLe >= debutAnnee && (
                  <button
                    type="button"
                    className="lien-inline"
                    onClick={() => annuler(r, { ...enVigueur, effetLe: enVigueur.effetLe! })}
                  >
                    Annuler cette valeur
                  </button>
                )}
                {r.programmees.map((p) => (
                  <span key={p.id} className="cell-sub reg-conges-programmee">
                    Programmé : {afficher(r, p.valeur)} à compter du {formatDate(p.effetLe)}
                    <button type="button" className="lien-inline" onClick={() => annuler(r, p)}>
                      Annuler
                    </button>
                  </span>
                ))}
              </span>
              <span className="reg-valeur-champ">
                {champ(r)}
                {res && 'erreur' in res && <span className="field-erreur">{res.erreur}</span>}
                {modifiee(r.cle) && remplace(r) && (
                  <span className="cell-sub">Remplace la valeur déjà enregistrée au {formatDate(effetLe)}.</span>
                )}
                {baisseRetroactive(r) && (
                  <span className="dmd-note temps-alerte">
                    Cette modification réduit des jours déjà acquis par les salariés depuis le {formatDate(effetLe)} ;
                    elle peut rendre des soldes négatifs.
                  </span>
                )}
                {r.cle === 'plafond_report_conges' && modifiee(r.cle) && !effetLe.endsWith('-01-01') && (
                  <span className="dmd-note temps-alerte">
                    Ce plafond s’appliquera au report de fin {effetLe.slice(0, 4)}, pas au report de{' '}
                    {Number(effetLe.slice(0, 4)) - 1}. Pour ce dernier, choisir le 1er janvier {effetLe.slice(0, 4)}.
                  </span>
                )}
                {sousLaReference && <span className="dmd-note temps-alerte">{r.alerteSous!.message}</span>}
                {r.cle === 'decompte_conges' && decompteSansTaux && (
                  <span className="dmd-note temps-alerte">
                    Le type de jours change : vérifier dans le même enregistrement le nombre de jours acquis par mois.
                  </span>
                )}
              </span>
              <span className="dmd-note">
                {r.aide}
                {r.source && <span className="reg-conges-source">Source : {r.source}</span>}
              </span>
            </li>
          );
        })}
      </ul>
      <BarreMotif
        nombre={modifiees.length + erreurs.length}
        bloque={erreurs.length > 0}
        placeholder="Motif, par exemple accord d’entreprise du … (obligatoire)"
        onAnnuler={() => setSaisies({})}
        onEnregistrer={async (motif) => {
          const valeurs = Object.fromEntries(modifiees.map((x) => [x.r.cle, (x.res as { valeur: unknown }).valeur]));
          onEnregistre(await enregistrerConges(slug, { motif, effetLe, valeurs }));
          setSaisies({});
        }}
      />
      {aAnnuler && (
        <ConfirmModal
          title="Annuler cette valeur ?"
          danger
          confirmLabel="Annuler la valeur"
          cancelLabel="Garder"
          confirmDisabled={motifAnnulation.trim().length < 3}
          message={
            <>
              {aAnnuler.texte}. La valeur précédente s’appliquera de nouveau ; l’annulation entre au journal.
              {aAnnuler.effetLe <= aujourdhui &&
                ` Effet rétroactif : les soldes de ${anneeCourante} seront recalculés depuis le ${formatDate(aAnnuler.effetLe)} et peuvent baisser.`}
              <input
                className="field-input reg-conges-motif"
                maxLength={500}
                placeholder="Motif de l’annulation (obligatoire)"
                aria-label="Motif de l’annulation"
                value={motifAnnulation}
                onChange={(e) => setMotifAnnulation(e.target.value)}
              />
            </>
          }
          onClose={() => {
            setAAnnuler(null);
            setMotifAnnulation('');
          }}
          onConfirm={async () => {
            onEnregistre(await annulerConges(slug, aAnnuler.id, motifAnnulation.trim()));
            setAAnnuler(null);
            setMotifAnnulation('');
          }}
        />
      )}
    </section>
  );
}
