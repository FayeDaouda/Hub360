import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/client-api';
import type { ReglageConges, Reglages, VersionConges } from '@/lib/reglages';
import { CongesPanel } from './conges-panel';

const api = vi.hoisted(() => ({ apiSociete: vi.fn() }));
vi.mock('@/lib/client-api', async (original) => ({
  ...(await original<typeof import('@/lib/client-api')>()),
  ...api,
}));

// Aujourd'hui (heure de Dakar), sauf mention contraire.
const AUJOURDHUI = '2026-12-15';

type Base = Omit<ReglageConges, 'enService' | 'depuisLe' | 'versions' | 'programmees'>;

// Réglage tel que le renvoie le serveur (congesEnService) : valeur en service
// et date d'effet du jour, versions actives, valeurs programmées (futures).
function reglage(base: Base, versions: VersionConges[] = [], aujourdhui = AUJOURDHUI): ReglageConges {
  const passees = versions.filter((v) => (v.effetLe ?? '') <= aujourdhui);
  const enVigueur = passees.sort((a, b) => (a.effetLe ?? '').localeCompare(b.effetLe ?? '')).at(-1);
  return {
    ...base,
    enService: enVigueur ? enVigueur.valeur : base.defaut,
    depuisLe: enVigueur?.effetLe ?? null,
    versions,
    programmees: versions
      .filter((v) => v.effetLe !== null && v.effetLe > aujourdhui)
      .map((v) => ({ id: v.id, valeur: v.valeur, effetLe: v.effetLe!, motif: 'Accord' })),
  };
}

const BASE_TAUX: Base = {
  cle: 'jours_acquis_par_mois',
  libelle: 'Jours acquis par mois de service',
  valeur: { type: 'decimal', min: 0, max: 5, unite: 'j/mois' },
  aide: 'Acquis dès l’entrée, période d’essai comprise.',
  appliquee: true,
  source: 'Code du travail sénégalais (à vérifier)',
  alerteSous: { valeur: 2, message: 'En dessous de la référence légale sénégalaise.' },
  defaut: 2,
};
const BASE_DECOMPTE: Base = {
  cle: 'decompte_conges',
  libelle: 'Jours comptés dans un congé',
  valeur: {
    type: 'choix',
    options: [
      { valeur: 'ouvrables', libelle: 'Jours ouvrables, lundi → samedi (défaut)', enService: 'jours ouvrables' },
      { valeur: 'ouvres', libelle: 'Jours ouvrés, lundi → vendredi', enService: 'jours ouvrés' },
    ],
  },
  aide: 'Les jours fériés ne sont jamais décomptés.',
  appliquee: true,
  source: null,
  alerteSous: null,
  defaut: 'ouvrables',
};
const BASE_PLAFOND: Base = {
  cle: 'plafond_report_conges',
  libelle: 'Plafond de report des congés (jours)',
  valeur: { type: 'entier', min: 0, max: 60, unite: 'j' },
  aide: '0 = aucun report.',
  appliquee: true,
  source: null,
  alerteSous: null,
  defaut: 0,
};
const TAUX = reglage(BASE_TAUX);
const DECOMPTE = reglage(BASE_DECOMPTE);
const PLAFOND = reglage(BASE_PLAFOND);
const REPONSE = { disponible: false, regles: [], conges: [], modifications: 1 } as Reglages;

const figerA = (instant: string) => vi.useFakeTimers({ toFake: ['Date'], now: new Date(instant) });

const monter = (reglages: ReglageConges[] = [TAUX, DECOMPTE, PLAFOND]) => {
  const onEnregistre = vi.fn();
  render(<CongesPanel slug="gc" reglages={reglages} onEnregistre={onEnregistre} />);
  return onEnregistre;
};
const dateEffet = () => screen.getByRole('combobox', { name: 'Date d’effet' });
const choisirEffet = (mois: string) => userEvent.selectOptions(dateEffet(), mois);
const champTaux = () => screen.getByRole('textbox', { name: 'Jours acquis par mois de service' });
const champPlafond = () => screen.getByRole('textbox', { name: 'Plafond de report des congés (jours)' });
const selectDecompte = () => screen.getByRole('combobox', { name: 'Jours comptés dans un congé' });
const saisir = async (champ: HTMLElement, valeur: string) => {
  await userEvent.clear(champ);
  if (valeur) await userEvent.type(champ, valeur);
};
const motif = () => screen.getByRole('textbox', { name: 'Motif de la modification' });
const enregistrer = (n: number) => screen.getByRole('button', { name: new RegExp(`^Enregistrer · ${n}`) });
const aucuneModification = () => screen.getByRole('button', { name: 'Aucune modification' });

// Réglages · Congés payés (10/12/2026) : valeurs versionnées, chacune avec
// sa date d'effet (1er d'un mois). La saisie se compare à la valeur en
// vigueur À LA DATE D'EFFET choisie, comme le serveur.
describe('CongesPanel', () => {
  beforeEach(() => {
    api.apiSociete.mockReset();
    api.apiSociete.mockResolvedValue(REPONSE);
  });
  afterEach(() => vi.useRealTimers());

  describe('date d’effet', () => {
    it('propose par défaut le 1er du mois suivant', () => {
      figerA('2026-06-15T10:00:00Z');
      monter();
      expect(dateEffet()).toHaveValue('2026-07');
      expect(screen.getByRole('option', { name: '1er juillet 2026', selected: true })).toBeInTheDocument();
      expect(screen.queryByText(/Date passée/)).not.toBeInTheDocument();
    });

    it('en décembre, propose le 1er janvier de l’année suivante', () => {
      figerA('2026-12-15T10:00:00Z');
      monter();
      expect(dateEffet()).toHaveValue('2027-01');
      expect(screen.getByRole('option', { name: '1er janvier 2027', selected: true })).toBeInTheDocument();
    });

    it('le 31 décembre au soir à Dakar, propose encore le 1er janvier suivant (heure de Dakar, pas de l’appareil)', () => {
      // 23 h 30 à Dakar = déjà le 1er janvier 13 h 30 sur l'appareil (UTC+14).
      figerA('2026-12-31T23:30:00Z');
      monter();
      expect(dateEffet()).toHaveValue('2027-01');
    });

    it('offre 36 dates, du 1er janvier de l’année en cours au 1er décembre de l’année + 2', () => {
      figerA('2026-12-15T10:00:00Z');
      monter();
      const options = within(dateEffet()).getAllByRole('option');
      expect(options).toHaveLength(36);
      expect(options[0]).toHaveValue('2026-01');
      expect(options[0]).toHaveTextContent('1er janvier 2026');
      expect(options[35]).toHaveValue('2028-12');
      expect(options[35]).toHaveTextContent('1er décembre 2028');
    });

    it('avertit « Date passée » pour un mois passé de l’année, et pour le 1er du mois en cours', async () => {
      figerA('2026-06-15T10:00:00Z');
      monter();
      await choisirEffet('2026-03');
      expect(
        screen.getByText('Date passée : les soldes de 2026 seront recalculés depuis le 01/03/2026.'),
      ).toBeInTheDocument();
      await choisirEffet('2026-06');
      expect(screen.getByText(/recalculés depuis le 01\/06\/2026/)).toBeInTheDocument();
      await choisirEffet('2027-03');
      expect(screen.queryByText(/Date passée/)).not.toBeInTheDocument();
    });
  });

  describe('valeur en vigueur à la date d’effet', () => {
    beforeEach(() => figerA('2026-12-15T10:00:00Z'));
    // Aujourd'hui 2 j/mois (défaut) ; 2,5 programmé au 01/07/2027.
    const TAUX_PROGRAMME = reglage(BASE_TAUX, [{ id: 'V7', valeur: 2.5, effetLe: '2027-07-01' }]);

    it('le champ démarre sur la valeur en vigueur à la date choisie, avec une virgule', async () => {
      monter([TAUX_PROGRAMME]);
      expect(champTaux()).toHaveValue('2');
      await choisirEffet('2027-07');
      expect(champTaux()).toHaveValue('2,5');
      await choisirEffet('2027-06');
      expect(champTaux()).toHaveValue('2');
    });

    it('un choix démarre aussi sur la valeur en vigueur à la date choisie', async () => {
      monter([reglage(BASE_DECOMPTE, [{ id: 'D1', valeur: 'ouvres', effetLe: '2027-07-01' }])]);
      expect(selectDecompte()).toHaveValue('ouvrables');
      await choisirEffet('2027-07');
      expect(selectDecompte()).toHaveValue('ouvres');
    });

    it('n’envoie pas une valeur égale à celle en vigueur à la date choisie, même si elle diffère de celle d’aujourd’hui', async () => {
      monter([TAUX_PROGRAMME]);
      await saisir(champTaux(), '2,5');
      // Au 01/01/2027, 2,5 change la valeur (2) : une modification.
      expect(enregistrer(1)).toBeInTheDocument();
      // Au 01/07/2027, 2,5 est déjà la valeur en vigueur : rien à envoyer.
      await choisirEffet('2027-07');
      expect(aucuneModification()).toBeDisabled();
    });

    it('envoie une valeur égale à celle d’aujourd’hui si elle diffère de celle en vigueur à la date choisie', async () => {
      const onEnregistre = monter([TAUX_PROGRAMME]);
      await choisirEffet('2027-07');
      await saisir(champTaux(), '2');
      expect(screen.getByText('Remplace la valeur déjà enregistrée au 01/07/2027.')).toBeInTheDocument();
      await userEvent.type(motif(), 'Retour au taux légal');
      await userEvent.click(enregistrer(1));
      expect(api.apiSociete).toHaveBeenCalledWith('gc', '/reglages/conges', {
        method: 'PUT',
        body: { motif: 'Retour au taux légal', effetLe: '2027-07-01', valeurs: { jours_acquis_par_mois: 2 } },
      });
      expect(onEnregistre).toHaveBeenCalledWith(REPONSE);
    });

    it('n’indique pas « Remplace » à une date sans valeur enregistrée', async () => {
      monter([TAUX_PROGRAMME]);
      await choisirEffet('2027-08');
      await saisir(champTaux(), '3');
      expect(screen.queryByText(/Remplace la valeur déjà enregistrée/)).not.toBeInTheDocument();
    });

    it('indique « Remplace » quand la valeur en vigueur aujourd’hui date de ce même jour', async () => {
      monter([reglage(BASE_TAUX, [{ id: 'V5', valeur: 2.5, effetLe: '2026-07-01' }])]);
      await choisirEffet('2026-07');
      await saisir(champTaux(), '2,4');
      expect(screen.getByText('Remplace la valeur déjà enregistrée au 01/07/2026.')).toBeInTheDocument();
    });
  });

  describe('enregistrement', () => {
    beforeEach(() => figerA('2026-12-15T10:00:00Z'));

    it('envoie PUT /reglages/conges avec le motif, la date d’effet et les seules valeurs modifiées', async () => {
      const onEnregistre = monter();
      await saisir(champTaux(), '2,5');
      // Valeur retapée à l'identique : pas une modification, donc pas envoyée.
      await saisir(champPlafond(), '0');
      await userEvent.type(motif(), 'Accord d’entreprise');
      await userEvent.click(enregistrer(1));

      expect(api.apiSociete).toHaveBeenCalledTimes(1);
      expect(api.apiSociete).toHaveBeenCalledWith('gc', '/reglages/conges', {
        method: 'PUT',
        body: { motif: 'Accord d’entreprise', effetLe: '2027-01-01', valeurs: { jours_acquis_par_mois: 2.5 } },
      });
      expect(onEnregistre).toHaveBeenCalledWith(REPONSE);
      expect(champTaux()).toHaveValue('2');
      expect(aucuneModification()).toBeDisabled();
    });

    it('envoie la date d’effet choisie et chaque valeur modifiée (taux et type de jours)', async () => {
      monter();
      await choisirEffet('2027-07');
      await saisir(champTaux(), '2,08');
      await userEvent.selectOptions(selectDecompte(), 'ouvres');
      await userEvent.type(motif(), 'Passage aux jours ouvrés');
      await userEvent.click(enregistrer(2));
      expect(api.apiSociete).toHaveBeenCalledWith('gc', '/reglages/conges', {
        method: 'PUT',
        body: {
          motif: 'Passage aux jours ouvrés',
          effetLe: '2027-07-01',
          valeurs: { jours_acquis_par_mois: 2.08, decompte_conges: 'ouvres' },
        },
      });
    });

    it('n’envoie rien sans motif d’au moins 3 caractères', async () => {
      monter();
      await saisir(champTaux(), '2,5');
      expect(enregistrer(1)).toBeDisabled();
      await userEvent.type(motif(), 'ok');
      expect(enregistrer(1)).toBeDisabled();
      expect(api.apiSociete).not.toHaveBeenCalled();
    });

    it('affiche l’erreur du serveur sans perdre la saisie', async () => {
      api.apiSociete.mockRejectedValue(new ApiError('Les années closes ne changent plus.', 400));
      const onEnregistre = monter();
      await saisir(champTaux(), '2,5');
      await userEvent.type(motif(), 'Accord');
      await userEvent.click(enregistrer(1));
      expect(await screen.findByText('Les années closes ne changent plus.')).toBeInTheDocument();
      expect(onEnregistre).not.toHaveBeenCalled();
      expect(champTaux()).toHaveValue('2,5');
    });
  });

  describe('saisie invalide', () => {
    beforeEach(() => figerA('2026-12-15T10:00:00Z'));

    it('plus de deux décimales : erreur affichée, enregistrement bloqué même avec un motif', async () => {
      monter();
      await saisir(champTaux(), '2,083');
      expect(screen.getByText('deux décimales au plus')).toBeInTheDocument();
      await userEvent.type(motif(), 'Accord d’entreprise');
      const bloque = screen.getByRole('button', { name: 'Saisie à corriger' });
      expect(bloque).toBeDisabled();
      expect(bloque).toHaveAttribute('title', 'Saisie à corriger');
    });

    it('bloque aussi les autres valeurs valides du même enregistrement', async () => {
      monter();
      await saisir(champPlafond(), '10');
      await saisir(champTaux(), '6');
      expect(screen.getByText('entre 0 et 5')).toBeInTheDocument();
      await userEvent.type(motif(), 'Accord d’entreprise');
      expect(screen.getByRole('button', { name: 'Saisie à corriger' })).toBeDisabled();
      expect(api.apiSociete).not.toHaveBeenCalled();
    });

    it('« Annuler les modifications » reste possible et remet les valeurs en vigueur', async () => {
      monter();
      await saisir(champTaux(), '2,083');
      // Nom calculé par jsdom sans l'espace du <span> masqué sur mobile.
      const annuler = screen.getByRole('button', { name: /^Annuler\s*les modifications$/ });
      expect(annuler).toBeEnabled();
      await userEvent.click(annuler);
      expect(champTaux()).toHaveValue('2');
      expect(screen.queryByText('deux décimales au plus')).not.toBeInTheDocument();
      expect(aucuneModification()).toBeDisabled();
    });
  });

  describe('avertissements', () => {
    beforeEach(() => figerA('2026-12-15T10:00:00Z'));
    const reduit = /Cette modification réduit des jours déjà acquis/;
    const notePlafond = /Ce plafond s’appliquera au report de fin/;

    it('date passée + baisse du taux : « réduit des jours déjà acquis »', async () => {
      monter();
      await choisirEffet('2026-03');
      await saisir(champTaux(), '1,5');
      expect(
        screen.getByText(
          'Cette modification réduit des jours déjà acquis par les salariés depuis le 01/03/2026 ; elle peut rendre des soldes négatifs.',
        ),
      ).toBeInTheDocument();
    });

    it('date passée + baisse du plafond : même avertissement', async () => {
      monter([TAUX, DECOMPTE, reglage(BASE_PLAFOND, [{ id: 'P0', valeur: 24, effetLe: null }])]);
      await choisirEffet('2026-01');
      await saisir(champPlafond(), '10');
      expect(screen.getByText(reduit)).toBeInTheDocument();
    });

    it('pas d’avertissement de baisse pour une hausse, ni pour une baisse datée dans le futur', async () => {
      monter();
      await choisirEffet('2026-03');
      await saisir(champTaux(), '2,5');
      expect(screen.queryByText(reduit)).not.toBeInTheDocument();
      await saisir(champTaux(), '1,5');
      await choisirEffet('2027-03');
      expect(screen.queryByText(reduit)).not.toBeInTheDocument();
    });

    it('la baisse se mesure par rapport à la valeur en vigueur à la date choisie', async () => {
      // 2,5 depuis le 01/07/2026 : au 01/03/2026, la valeur était 2.
      monter([reglage(BASE_TAUX, [{ id: 'V5', valeur: 2.5, effetLe: '2026-07-01' }]), DECOMPTE]);
      await choisirEffet('2026-03');
      await saisir(champTaux(), '2,2');
      expect(screen.queryByText(reduit)).not.toBeInTheDocument();
      await choisirEffet('2026-08');
      expect(screen.getByText(reduit)).toBeInTheDocument();
    });

    it('plafond modifié à une date autre qu’un 1er janvier : il s’applique au report de fin d’année', async () => {
      monter();
      await choisirEffet('2027-07');
      expect(screen.queryByText(notePlafond)).not.toBeInTheDocument();
      await saisir(champPlafond(), '10');
      expect(
        screen.getByText(
          'Ce plafond s’appliquera au report de fin 2027, pas au report de 2026. Pour ce dernier, choisir le 1er janvier 2027.',
        ),
      ).toBeInTheDocument();
      await choisirEffet('2027-01');
      expect(screen.queryByText(notePlafond)).not.toBeInTheDocument();
    });

    it('alerte sous la référence quand le taux passe sous 2 en jours ouvrables, sans bloquer', async () => {
      monter();
      const alerte = 'En dessous de la référence légale sénégalaise.';
      expect(screen.queryByText(alerte)).not.toBeInTheDocument();
      await saisir(champTaux(), '1,5');
      expect(screen.getByText(alerte)).toBeInTheDocument();
      expect(enregistrer(1)).toBeInTheDocument();
      await saisir(champTaux(), '2');
      expect(screen.queryByText(alerte)).not.toBeInTheDocument();
    });

    it('pas d’alerte sous la référence quand le type de jours saisi est « ouvrés »', async () => {
      monter();
      await saisir(champTaux(), '1,67');
      expect(screen.getByText('En dessous de la référence légale sénégalaise.')).toBeInTheDocument();
      await userEvent.selectOptions(selectDecompte(), 'ouvres');
      expect(screen.queryByText('En dessous de la référence légale sénégalaise.')).not.toBeInTheDocument();
    });

    it('pas d’alerte sous la référence quand les jours ouvrés sont en vigueur à la date choisie', async () => {
      monter([TAUX, reglage(BASE_DECOMPTE, [{ id: 'D1', valeur: 'ouvres', effetLe: '2027-01-01' }])]);
      await saisir(champTaux(), '1,67');
      expect(screen.queryByText('En dessous de la référence légale sénégalaise.')).not.toBeInTheDocument();
      // Au 01/12/2026, encore en jours ouvrables : l'alerte revient.
      await choisirEffet('2026-12');
      expect(screen.getByText('En dessous de la référence légale sénégalaise.')).toBeInTheDocument();
    });

    it('alerte dès l’affichage quand le taux en vigueur à la date est déjà sous la référence', () => {
      monter([reglage(BASE_TAUX, [{ id: 'V0', valeur: 1.83, effetLe: null }]), DECOMPTE]);
      expect(screen.getByText('En dessous de la référence légale sénégalaise.')).toBeInTheDocument();
    });

    it('prévient quand le type de jours change sans que le taux soit revu', async () => {
      monter();
      await userEvent.selectOptions(selectDecompte(), 'ouvres');
      expect(screen.getByText(/Le type de jours change/)).toBeInTheDocument();
      await saisir(champTaux(), '2,17');
      expect(screen.queryByText(/Le type de jours change/)).not.toBeInTheDocument();
    });
  });

  describe('annulation d’une valeur', () => {
    beforeEach(() => figerA('2026-12-15T10:00:00Z'));
    const TAUX_PROGRAMME = reglage(BASE_TAUX, [{ id: 'V9', valeur: 2.5, effetLe: '2027-07-01' }]);
    const modale = () => screen.getByRole('alertdialog', { name: 'Annuler cette valeur ?' });
    const motifAnnulation = () => within(modale()).getByRole('textbox', { name: 'Motif de l’annulation' });
    const confirmer = () => within(modale()).getByRole('button', { name: 'Annuler la valeur' });
    const boutonEnVigueur = () => screen.queryByRole('button', { name: 'Annuler cette valeur' });

    it('affiche la valeur programmée avec sa date d’effet', () => {
      monter([TAUX_PROGRAMME]);
      expect(screen.getByText(/Programmé : 2,5 j\/mois à compter du 01\/07\/2027/)).toBeInTheDocument();
    });

    it('valeur programmée : modale sans effet rétroactif, motif d’au moins 3 caractères, puis POST …/annulation', async () => {
      const onEnregistre = monter([TAUX_PROGRAMME]);
      await userEvent.click(screen.getByRole('button', { name: 'Annuler' }));
      expect(modale()).toHaveTextContent('Jours acquis par mois de service : 2,5 j/mois à compter du 01/07/2027');
      expect(modale()).not.toHaveTextContent('Effet rétroactif');
      expect(confirmer()).toBeDisabled();
      // Espaces autour non comptés.
      await userEvent.type(motifAnnulation(), '  ab  ');
      expect(confirmer()).toBeDisabled();
      await userEvent.clear(motifAnnulation());
      await userEvent.type(motifAnnulation(), ' Erreur de saisie ');
      expect(confirmer()).toBeEnabled();
      await userEvent.click(confirmer());

      expect(api.apiSociete).toHaveBeenCalledWith('gc', '/reglages/conges/versions/V9/annulation', {
        method: 'POST',
        body: { motif: 'Erreur de saisie' },
      });
      expect(onEnregistre).toHaveBeenCalledWith(REPONSE);
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });

    it('valeur en vigueur datée de l’année : « Annuler cette valeur » prévient de l’effet rétroactif', async () => {
      monter([reglage(BASE_TAUX, [{ id: 'V5', valeur: 2.5, effetLe: '2026-07-01' }])]);
      await userEvent.click(boutonEnVigueur()!);
      expect(modale()).toHaveTextContent('Jours acquis par mois de service : 2,5 j/mois à compter du 01/07/2026');
      expect(modale()).toHaveTextContent(
        'Effet rétroactif : les soldes de 2026 seront recalculés depuis le 01/07/2026 et peuvent baisser.',
      );
      await userEvent.type(motifAnnulation(), 'Décision revue');
      await userEvent.click(confirmer());
      expect(api.apiSociete).toHaveBeenCalledWith('gc', '/reglages/conges/versions/V5/annulation', {
        method: 'POST',
        body: { motif: 'Décision revue' },
      });
    });

    it('borne : une valeur en vigueur depuis le 1er janvier de l’année est annulable', () => {
      monter([reglage(BASE_TAUX, [{ id: 'VJ', valeur: 2.5, effetLe: '2026-01-01' }])]);
      expect(boutonEnVigueur()).toBeInTheDocument();
    });

    it('borne : une valeur en vigueur depuis le 1er du mois en cours est annulable', () => {
      monter([reglage(BASE_TAUX, [{ id: 'VD', valeur: 2.5, effetLe: '2026-12-01' }])]);
      expect(boutonEnVigueur()).toBeInTheDocument();
    });

    it('une valeur d’une année close (01/12 de l’an dernier) n’est pas annulable', () => {
      monter([reglage(BASE_TAUX, [{ id: 'VC', valeur: 2.5, effetLe: '2025-12-01' }])]);
      expect(screen.getByText(/En service : 2,5 j\/mois depuis le 01\/12\/2025/)).toBeInTheDocument();
      expect(boutonEnVigueur()).not.toBeInTheDocument();
    });

    it('une valeur « depuis l’origine » n’est pas annulable', () => {
      monter([reglage(BASE_TAUX, [{ id: 'V0', valeur: 2.5, effetLe: null }])]);
      expect(boutonEnVigueur()).not.toBeInTheDocument();
    });

    it('sans aucune version, aucun bouton d’annulation', () => {
      monter([TAUX]);
      expect(boutonEnVigueur()).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Annuler' })).not.toBeInTheDocument();
    });

    it('seule la version en vigueur aujourd’hui est proposée, pas une version plus ancienne de l’année', async () => {
      monter([
        reglage(BASE_TAUX, [
          { id: 'VM', valeur: 2.2, effetLe: '2026-03-01' },
          { id: 'VS', valeur: 2.5, effetLe: '2026-09-01' },
        ]),
      ]);
      expect(screen.getAllByRole('button', { name: 'Annuler cette valeur' })).toHaveLength(1);
      await userEvent.click(boutonEnVigueur()!);
      expect(modale()).toHaveTextContent('2,5 j/mois à compter du 01/09/2026');
    });

    it('reste possible avec une saisie invalide dans le formulaire', async () => {
      monter([TAUX_PROGRAMME]);
      await saisir(champTaux(), '2,083');
      await userEvent.click(screen.getByRole('button', { name: 'Annuler' }));
      await userEvent.type(motifAnnulation(), 'Erreur de saisie');
      await userEvent.click(confirmer());
      expect(api.apiSociete).toHaveBeenCalledWith('gc', '/reglages/conges/versions/V9/annulation', {
        method: 'POST',
        body: { motif: 'Erreur de saisie' },
      });
    });

    it('« Garder » ferme la modale sans rien envoyer et vide le motif', async () => {
      monter([TAUX_PROGRAMME]);
      await userEvent.click(screen.getByRole('button', { name: 'Annuler' }));
      await userEvent.type(motifAnnulation(), 'Erreur');
      await userEvent.click(within(modale()).getByRole('button', { name: 'Garder' }));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(api.apiSociete).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole('button', { name: 'Annuler' }));
      expect(motifAnnulation()).toHaveValue('');
    });

    it('un refus du serveur garde la modale ouverte avec son message', async () => {
      api.apiSociete.mockRejectedValue(new ApiError('Cette valeur ne peut plus être annulée.', 409));
      const onEnregistre = monter([TAUX_PROGRAMME]);
      await userEvent.click(screen.getByRole('button', { name: 'Annuler' }));
      await userEvent.type(motifAnnulation(), 'Erreur de saisie');
      await userEvent.click(confirmer());
      expect(await within(modale()).findByText('Cette valeur ne peut plus être annulée.')).toBeInTheDocument();
      expect(onEnregistre).not.toHaveBeenCalled();
    });
  });
});
