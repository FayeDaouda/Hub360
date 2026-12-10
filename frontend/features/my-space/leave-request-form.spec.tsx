import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SoldeConges } from '@/lib/types';
import { LeaveRequestForm } from './leave-request-form';

const api = vi.hoisted(() => ({ apiSociete: vi.fn() }));
vi.mock('@/lib/client-api', async (original) => ({
  ...(await original<typeof import('@/lib/client-api')>()),
  ...api,
}));

// Aujourd'hui (heure de Dakar) : 10/12/2026.
const MAINTENANT = new Date('2026-12-10T10:00:00Z');

const SOLDE: SoldeConges = {
  annee: 2026,
  report: 0,
  plafondReport: 0,
  acquis: 14,
  pris: 1.5,
  enAttente: 0,
  disponible: 12.5,
  regle: '2 j ouvrables par mois de service',
  regleAVenir: null,
  decompte: { code: 'ouvrables', libelle: 'jours ouvrables' },
  posable: { aPartirDu: null, raison: null },
};
const avecPose = (posable: SoldeConges['posable']): SoldeConges => ({ ...SOLDE, posable });

const monter = (balance: SoldeConges) => {
  const onDone = vi.fn();
  render(<LeaveRequestForm slug="gc" balance={balance} onDone={onDone} />);
  return onDone;
};
const envoyer = () => screen.getByRole('button', { name: 'Envoyer à mon N+1' });
const saisirDates = async (du: string, au: string) => {
  await userEvent.type(screen.getByRole('textbox', { name: 'Du' }), du);
  await userEvent.type(screen.getByRole('textbox', { name: 'Au (inclus)' }), au);
};
const choisirType = (libelle: string) =>
  userEvent.selectOptions(
    screen.getByRole('combobox', { name: 'Type' }),
    screen.getByRole('option', { name: libelle }),
  );
const bandeau = () => screen.queryByText(/Vos congés payés peuvent commencer à partir du/);

// Demande d'absence (Mon espace) et délai de pose des congés payés
// (Réglages › Congés payés, 10/12/2026) : le serveur refuse aussi ; ici, le
// salarié est prévenu avant l'envoi. Une maladie n'est jamais bloquée.
describe('LeaveRequestForm', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: MAINTENANT });
    api.apiSociete.mockReset();
    api.apiSociete.mockImplementation((_slug: string, chemin: string) =>
      Promise.resolve(chemin === '/mon-espace/suppleants' ? [] : { id: 'A1' }),
    );
  });
  afterEach(() => vi.useRealTimers());

  describe('solde et décompte', () => {
    it('affiche le restant en français et le type de jours décomptés', () => {
      monter({ ...SOLDE, enAttente: 2.5 });
      expect(screen.getByText('12,5 j')).toBeInTheDocument();
      expect(screen.getByText(/dont 2,5 j en attente de décision, réservés/)).toBeInTheDocument();
      expect(screen.getByText(/Décompte en jours ouvrables, hors jours fériés\./)).toBeInTheDocument();
    });
  });

  describe('congés payés posables à partir d’une date future', () => {
    const APRES_ESSAI = avecPose({ aPartirDu: '2027-02-01', raison: 'essai' });

    it('affiche le bandeau « Vos congés payés peuvent commencer à partir du … » après la période d’essai', () => {
      monter(APRES_ESSAI);
      expect(bandeau()).toHaveTextContent(
        'Vos congés payés peuvent commencer à partir du 01/02/2027 (après votre période d’essai).',
      );
    });

    it('précise « 12 mois après votre entrée » quand la règle est de 12 mois de service', () => {
      monter(avecPose({ aPartirDu: '2027-09-01', raison: 'douze_mois' }));
      expect(bandeau()).toHaveTextContent('à partir du 01/09/2027 (12 mois après votre entrée)');
    });

    it('désactive l’envoi d’un congé payé commençant avant cette date et l’explique', async () => {
      monter(APRES_ESSAI);
      await saisirDates('25012027', '29012027');
      expect(screen.getByText(/Un congé payé ne peut pas commencer avant le 01\/02\/2027\./)).toBeInTheDocument();
      expect(envoyer()).toBeDisabled();
    });

    it('permet un congé payé qui commence le jour même où il devient posable', async () => {
      const onDone = monter(APRES_ESSAI);
      await saisirDates('01022027', '05022027');
      expect(screen.queryByText(/ne peut pas commencer avant/)).not.toBeInTheDocument();
      await userEvent.click(envoyer());
      expect(api.apiSociete).toHaveBeenCalledWith('gc', '/mon-espace/absences', {
        method: 'POST',
        body: expect.objectContaining({ type: 'conge_paye', dateDebut: '2027-02-01', dateFin: '2027-02-05' }),
      });
      expect(onDone).toHaveBeenCalled();
    });

    it('permet une absence « Maladie » sur les mêmes dates', async () => {
      const onDone = monter(APRES_ESSAI);
      await saisirDates('25012027', '29012027');
      await choisirType('Maladie');
      await userEvent.type(screen.getByRole('textbox', { name: 'Motif' }), 'Grippe');
      expect(screen.queryByText(/ne peut pas commencer avant/)).not.toBeInTheDocument();
      expect(envoyer()).toBeEnabled();
      await userEvent.click(envoyer());
      expect(api.apiSociete).toHaveBeenCalledWith('gc', '/mon-espace/absences', {
        method: 'POST',
        body: expect.objectContaining({ type: 'maladie', dateDebut: '2027-01-25', commentaire: 'Grippe' }),
      });
      expect(onDone).toHaveBeenCalled();
    });

    it('n’affiche ni bandeau ni blocage quand la date est déjà passée', async () => {
      monter(avecPose({ aPartirDu: '2026-11-01', raison: 'essai' }));
      expect(bandeau()).not.toBeInTheDocument();
      await saisirDates('14122026', '18122026');
      expect(envoyer()).toBeEnabled();
    });

    it('n’affiche ni bandeau ni blocage quand la date est aujourd’hui', async () => {
      monter(avecPose({ aPartirDu: '2026-12-10', raison: 'essai' }));
      expect(bandeau()).not.toBeInTheDocument();
      await saisirDates('10122026', '11122026');
      expect(envoyer()).toBeEnabled();
    });
  });

  describe('date d’entrée non renseignée', () => {
    const SANS_ENTREE = avecPose({ aPartirDu: null, raison: 'sans_entree' });

    it('explique qu’aucun congé payé n’est possible et bloque son envoi', async () => {
      monter(SANS_ENTREE);
      expect(screen.getByText(/Votre date d’entrée n’est pas renseignée/)).toBeInTheDocument();
      expect(bandeau()).not.toBeInTheDocument();
      await saisirDates('14122026', '18122026');
      expect(envoyer()).toBeDisabled();
      // Le message « avant le … » ne concerne que le délai de pose.
      expect(screen.queryByText(/ne peut pas commencer avant/)).not.toBeInTheDocument();
    });

    it('laisse envoyer une autre absence (Maladie)', async () => {
      monter(SANS_ENTREE);
      await saisirDates('14122026', '15122026');
      await choisirType('Maladie');
      await userEvent.type(screen.getByRole('textbox', { name: 'Motif' }), 'Fièvre');
      expect(envoyer()).toBeEnabled();
      await userEvent.click(envoyer());
      expect(api.apiSociete).toHaveBeenCalledWith('gc', '/mon-espace/absences', {
        method: 'POST',
        body: expect.objectContaining({ type: 'maladie' }),
      });
    });
  });

  describe('sans restriction', () => {
    it('envoie un congé payé dès que les dates sont saisies', async () => {
      monter(SOLDE);
      expect(bandeau()).not.toBeInTheDocument();
      expect(envoyer()).toBeDisabled();
      await saisirDates('14122026', '18122026');
      expect(envoyer()).toBeEnabled();
    });
  });
});
