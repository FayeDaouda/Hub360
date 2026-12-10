'use client';

import { useCallback, useEffect, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { CalendarDays, ClipboardList, FileClock, MessageSquareWarning, Palmtree, Scale, Target } from 'lucide-react';
import { ApiError } from '@/lib/client-api';
import { useSessionCourante } from '@/lib/layout-contexte';
import {
  afficher,
  getReglages,
  libelleVersion,
  type ReglageConges,
  type Reglages as DonneesReglages,
} from '@/lib/reglages';
import { getSignalements, type Signalement } from '@/lib/signalements';
import { ATraiterAdministration } from './a-traiter-administration';
import { Administration } from './administration';
import { CongesPanel } from './conges-panel';
import { GabaritPanel } from './gabarit-panel';
import { JournalPanel } from './journal-panel';
import { SignalementsPanel } from './signalements-panel';
import { ValeursPanel } from './valeurs-panel';
import { Skeleton } from '@/components/ui/feedback';
import { FieldError } from '@/components/ui/field';
import { formatNumber, ROLE_CIO } from '@hub/domain';
import { confirmLeave } from '@/components/unsaved-changes-guard';

const SECTIONS = ['gabarit', 'regles', 'conges', 'objectifs', 'journal', 'signalements', 'administration'] as const;
type Section = (typeof SECTIONS)[number];
// Société sans gabarit : jours fériés et congés payés (communs à toutes les
// sociétés), journal et administration (10/12/2026).
const SECTIONS_SANS_GABARIT: Section[] = ['conges', 'regles', 'journal', 'administration'];

// Tuile « Congés payés » : taux et type de jours en service, report, et ce
// qui est déjà programmé.
function tuileConges(conges: ReglageConges[]) {
  const de = (cle: string) => conges.find((c) => c.cle === cle)!;
  const taux = de('jours_acquis_par_mois');
  const decompte = de('decompte_conges');
  const plafond = de('plafond_report_conges');
  const programmees = conges.reduce((n, c) => n + c.programmees.length, 0);
  return {
    s: 'conges' as const,
    icone: Palmtree,
    label: 'Congés payés',
    valeur: `${formatNumber(Number(taux.enService))} j/mois`,
    sous: programmees
      ? `${programmees} changement(s) programmé(s)`
      : `${decompte.enService === 'ouvres' ? 'jours ouvrés' : 'jours ouvrables'} · report ${afficher(plafond, plafond.enService)}`,
  };
}

// Réglages · HUB 360° (maquette du boss) : gabarit versionné, règles et
// délais, objectifs des indicateurs, journal — chaque modification exige un
// motif. « Administration » regroupe les autres paramètres (rôles,
// localités, contrats). Section dans l'URL (?section=).
export function Reglages({ slug }: { slug: string }) {
  const session = useSessionCourante();
  const router = useRouter();
  const pathname = usePathname();
  const demande = useSearchParams().get('section');
  const [donnees, setDonnees] = useState<DonneesReglages | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [signalements, setSignalements] = useState<Signalement[]>([]);

  const charger = useCallback(() => {
    getReglages(slug)
      .then(setDonnees)
      .catch((e) => setErreur(e instanceof ApiError ? e.message : 'Impossible de charger les réglages.'));
    getSignalements(slug)
      .then(setSignalements)
      .catch(() => setSignalements([]));
  }, [slug]);
  useEffect(charger, [charger]);

  if (erreur) return <FieldError>{erreur}</FieldError>;
  if (!donnees) {
    return (
      <div className="admin-skeleton" aria-hidden>
        <Skeleton />
      </div>
    );
  }

  const permises = donnees.disponible ? SECTIONS : SECTIONS_SANS_GABARIT;
  const section: Section = permises.includes(demande as Section)
    ? (demande as Section)
    : donnees.disponible
      ? 'gabarit'
      : 'conges';
  // Droits non enregistrés (Administration) : la fenêtre de garde demande d'abord.
  const choisir = async (s: Section) => {
    if (s === section) return;
    if (await confirmLeave()) router.replace(`${pathname}?section=${s}`, { scroll: false });
  };

  const entete = (
    <div className="reg-titre">
      <p className="reg-sous-titre">
        Administration du HUB. Chaque modification exige un motif, entre au journal et au registre des décisions.
        {donnees.disponible
          ? ' Le gabarit est versionné : un projet garde la version avec laquelle il a été ouvert.'
          : ' Les congés payés sont datés : chaque valeur s’applique à partir de sa date d’effet.'}
      </p>
      <span className="reg-badge">
        {session.adminHub
          ? 'Administrateur HUB : modification des réglages'
          : session.role === ROLE_CIO
            ? 'CIO : modification des réglages'
            : 'Administration de la société'}
      </span>
    </div>
  );

  // Autres paramètres (rôles, localités, contrats) : hors maquette,
  // accessibles par un lien discret en pied de page.
  const lienAdministration = section !== 'administration' && (
    <p className="reg-pied">
      <button type="button" className="lien-inline" onClick={() => choisir('administration')}>
        Autres paramètres : rôles, localités, contrats
      </button>
    </p>
  );

  const tuile = (t: {
    s: Section;
    icone: typeof Scale;
    label: string;
    valeur: string;
    sous: string;
    alerte?: boolean;
  }) => (
    <button
      key={t.s}
      type="button"
      role="tab"
      aria-selected={section === t.s}
      className={`reg-tuile glass-panel${section === t.s ? ' is-active' : ''}`}
      onClick={() => choisir(t.s)}
    >
      <span className="kpi-tuile-icone" aria-hidden>
        <t.icone size={17} />
      </span>
      <span className="reg-tuile-label">{t.label}</span>
      <span className={`reg-tuile-valeur${t.alerte ? ' is-alerte' : ''}`}>{t.valeur}</span>
      <span className="reg-tuile-sous">{t.sous}</span>
    </button>
  );
  const tuileJournal = {
    s: 'journal' as const,
    icone: FileClock,
    label: 'Modifications tracées',
    valeur: String(donnees.modifications),
    sous: donnees.modifications ? 'voir le journal des réglages' : 'aucune modification depuis la mise en service',
  };
  const congesPanel = <CongesPanel slug={slug} reglages={donnees.conges} onEnregistre={setDonnees} />;

  // Sans gabarit : pas de process Conception ni d'objectifs, mais les
  // réglages RH communes (jours fériés, congés payés) s'appliquent.
  if (!donnees.disponible) {
    const feries = donnees.regles.find((r) => r.cle === 'jours_feries');
    const nbFeries = Array.isArray(feries?.enService) ? feries.enService.length : 0;
    return (
      <>
        {entete}
        <div className="reg-tuiles" role="tablist" aria-label="Sections des réglages">
          {[
            tuileConges(donnees.conges),
            {
              s: 'regles' as const,
              icone: CalendarDays,
              label: 'Jours fériés',
              valeur: String(nbFeries),
              sous: 'jour(s) férié(s) déclaré(s)',
              alerte: nbFeries === 0,
            },
            tuileJournal,
          ].map(tuile)}
        </div>
        {section === 'conges' && congesPanel}
        {section === 'regles' && (
          <ValeursPanel
            slug={slug}
            section="regles"
            titre="Jours fériés"
            description="Jours fériés de la société : ils ne sont pas décomptés dans les congés. Chaque modification exige un motif et entre au journal."
            reglages={donnees.regles}
            onEnregistre={setDonnees}
          />
        )}
        {section === 'journal' && <JournalPanel key={donnees.modifications} slug={slug} versionInitiale={null} />}
        {section === 'administration' && <Administration slug={slug} />}
        {lienAdministration}
      </>
    );
  }

  const gabarit = donnees.gabarits[0];
  const parts = donnees.regles.find((r) => r.cle === 'parts_factures')!;
  const ceo = donnees.regles.find((r) => r.cle === 'seuil_contresignature_ceo')!;
  const ouverture = donnees.regles.find((r) => r.cle === 'ouverture_projet')!;
  const aFixer = donnees.objectifs.filter((o) => o.enService === null).length;
  const aTraiter = signalements.filter((x) => x.statut === 'a_traiter').length;
  const p = parts.enService as Record<string, number>;

  return (
    <>
      {entete}
      {/* CIO : sa page d'arrivée — ce qui attend l'administration (revue CIO). */}
      <ATraiterAdministration slug={slug} onSection={choisir} />
      <div className="reg-tuiles" role="tablist" aria-label="Sections des réglages">
        {[
          {
            s: 'gabarit' as const,
            icone: ClipboardList,
            label: 'Gabarit Conception',
            valeur: gabarit.libelle,
            sous: `${gabarit.projets} projet(s) en ${gabarit.libelle}`,
          },
          {
            s: 'regles' as const,
            icone: Scale,
            label: 'Règles et délais',
            valeur: `F1 ${p.F1} · F2 ${p.F2} · F3 ${p.F3}`,
            sous: `ouverture ${afficher(ouverture, ouverture.enService)} · contresignature CEO au-delà de ${(Number(ceo.enService) / 1_000_000).toLocaleString('fr-FR')} M FCFA`,
          },
          tuileConges(donnees.conges),
          {
            s: 'objectifs' as const,
            icone: Target,
            label: 'Objectifs à fixer',
            valeur: String(aFixer),
            sous: 'indicateur(s) sans objectif dans Pilotage',
            alerte: aFixer > 0,
          },
          tuileJournal,
          {
            s: 'signalements' as const,
            icone: MessageSquareWarning,
            label: 'Signalements à traiter',
            valeur: String(aTraiter),
            sous: `${signalements.length} retour(s) reçu(s) via « Aide »`,
            alerte: aTraiter > 0,
          },
        ].map(tuile)}
      </div>
      {section === 'gabarit' && (
        <GabaritPanel key={gabarit.numero} slug={slug} gabarit={gabarit} onEnregistre={setDonnees} />
      )}
      {section === 'regles' && (
        <ValeursPanel
          slug={slug}
          section="regles"
          titre="Règles et délais"
          description="Règles du process Conception et des circuits Finances. Chaque modification exige un motif et entre au registre des décisions."
          reglages={donnees.regles}
          onEnregistre={setDonnees}
        />
      )}
      {section === 'conges' && congesPanel}
      {section === 'objectifs' && (
        <ValeursPanel
          slug={slug}
          section="objectifs"
          titre="Objectifs des indicateurs"
          description="Objectifs affichés dans Pilotage › Indicateurs. Un objectif vide reste « à fixer » ; dès qu’il est renseigné, l’indicateur passe « dans l’objectif » ou « hors objectif »."
          reglages={donnees.objectifs}
          placeholderMotif="Motif, par exemple décision du CODIR du … (obligatoire)"
          onEnregistre={setDonnees}
        />
      )}
      {section === 'journal' && (
        <JournalPanel key={donnees.modifications} slug={slug} versionInitiale={libelleVersion(0)} />
      )}
      {section === 'signalements' && (
        <SignalementsPanel slug={slug} signalements={signalements} onMaj={setSignalements} />
      )}
      {section === 'administration' && <Administration slug={slug} />}
      {lienAdministration}
    </>
  );
}
