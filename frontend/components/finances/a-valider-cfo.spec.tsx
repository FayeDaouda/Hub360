import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/client-api';
import type { ReportingRecu } from '@/lib/pilotage';
import { AValiderCfo } from './a-valider-cfo';

// « À valider aujourd'hui » du CFO (diagnostic du 10/12/2026) : une source
// refusée faute de droit disparaît sans bruit ; une panne (serveur, réseau)
// est annoncée avec « Réessayer », jamais « Rien en attente » à tort.
const api = vi.hoisted(() => ({
  getProjets: vi.fn(),
  getAbsencesAValider: vi.fn(),
  getSalairesAValider: vi.fn(),
  getReportingsRecus: vi.fn(),
  getAvoirsAValider: vi.fn(),
  getClotures: vi.fn(),
  getCommissions: vi.fn(),
}));
vi.mock('@/lib/crm', () => ({ getProjets: api.getProjets }));
vi.mock('@/lib/demandes', async (orig) => ({
  ...(await orig<typeof import('@/lib/demandes')>()),
  getAbsencesAValider: api.getAbsencesAValider,
}));
vi.mock('@/lib/rh', async (orig) => ({
  ...(await orig<typeof import('@/lib/rh')>()),
  getSalairesAValider: api.getSalairesAValider,
}));
vi.mock('@/lib/pilotage', () => ({ getReportingsRecus: api.getReportingsRecus }));
vi.mock('@/lib/facturation', async (orig) => ({
  ...(await orig<typeof import('@/lib/facturation')>()),
  getAvoirsAValider: api.getAvoirsAValider,
  getClotures: api.getClotures,
}));
vi.mock('@/lib/commissions', () => ({ getCommissions: api.getCommissions }));
// Seuil de contresignature : le CFO voit tout (hors sujet ici).
vi.mock('@/lib/seuil-ceo', () => ({
  useContresignature: () => ({ seuil: null, delegue: false }),
  contresigneAffaire: () => true,
}));
vi.mock('@/lib/auth', () => ({ niveauSuffisant: () => false }));
vi.mock('@/lib/layout-contexte', () => ({
  useSessionCourante: () => ({ role: 'CFO', utilisateur: { id: 'U-CFO' }, permissions: {} }),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
// Fenêtres ouvertes depuis la liste : hors sujet.
vi.mock('@/components/finances/decision-avoir', () => ({ DecisionAvoir: () => null }));
vi.mock('@/components/finances/payer-commission', () => ({ PayerCommission: () => null }));

type Source = keyof typeof api;
const SOURCES = Object.keys(api) as Source[];
const VIDES: Record<Source, unknown> = {
  getProjets: [],
  getAbsencesAValider: [],
  getSalairesAValider: [],
  getReportingsRecus: [],
  getAvoirsAValider: [],
  getClotures: [],
  getCommissions: { peutPayer: true, lignes: [] },
};
const REPORTING: ReportingRecu = {
  type: 'rh',
  mois: '2026-11',
  periode: 'novembre 2026',
  deposeLe: '2026-12-03',
  emetteur: 'Awa Sarr',
  lu: false,
};
const RIEN = /Rien en attente/;
const PANNE = /n’a pas pu être chargée/;
const jamais = () => new Promise<never>(() => {});

function rendre() {
  return render(
    <AValiderCfo
      slug="gc"
      factures={[]}
      bureaux={[]}
      onOuvrirFacture={vi.fn()}
      onOuvrirClotures={vi.fn()}
      version={0}
    />,
  );
}

beforeEach(() => {
  for (const s of SOURCES) {
    api[s].mockReset();
    api[s].mockResolvedValue(VIDES[s]);
  }
});

describe('AValiderCfo · chargement', () => {
  it('tout est chargé et vide : « Rien en attente », aucun message d’erreur', async () => {
    rendre();
    expect(await screen.findByText(RIEN)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('pendant le premier chargement : un squelette, pas de « Rien en attente »', async () => {
    api.getProjets.mockReturnValue(jamais());
    const { container } = rendre();
    // Les autres sources ont répondu : on attend qu'elles soient lues.
    await waitFor(() => expect(api.getCommissions).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.queryByText(RIEN)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(container.querySelector('.skeleton')).not.toBeNull();
  });

  // Toutes les sources comptent : tant que les avoirs, la clôture ou les
  // commissions sont en route, « Rien en attente » ne s'affiche pas.
  it('avoirs encore en chargement : pas de « Rien en attente »', async () => {
    api.getAvoirsAValider.mockReturnValue(jamais());
    rendre();
    await waitFor(() => expect(api.getReportingsRecus).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText(RIEN)).not.toBeInTheDocument();
  });
});

describe('AValiderCfo · source refusée faute de droit', () => {
  it.each(SOURCES)('%s en 403 : la source disparaît sans message d’erreur', async (source) => {
    api[source].mockRejectedValue(new ApiError('Accès refusé', 403));
    rendre();
    expect(await screen.findByText(RIEN)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Réessayer' })).not.toBeInTheDocument();
  });

  it.each([401, 404])('refus %i : pas de message d’erreur non plus', async (status) => {
    api.getSalairesAValider.mockRejectedValue(new ApiError('Refusé', status));
    rendre();
    expect(await screen.findByText(RIEN)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('une source en 403, une autre avec un élément : l’élément s’affiche, sans erreur', async () => {
    api.getSalairesAValider.mockRejectedValue(new ApiError('Accès refusé', 403));
    api.getReportingsRecus.mockResolvedValue([REPORTING]);
    rendre();
    expect(await screen.findByText('Reporting RH · novembre 2026')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /À valider aujourd’hui · 1/ })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('AValiderCfo · source en panne', () => {
  it.each(SOURCES)(
    '%s en erreur 500 : message d’erreur avec « Réessayer », pas de « Rien en attente »',
    async (source) => {
      api[source].mockRejectedValue(new ApiError('Erreur 500', 500));
      rendre();
      expect(await screen.findByRole('alert')).toHaveTextContent(PANNE);
      expect(screen.getByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
      expect(screen.queryByText(RIEN)).not.toBeInTheDocument();
    },
  );

  it.each(['getProjets', 'getClotures'] as const)(
    '%s, réseau coupé (TypeError) : message d’erreur, pas de « Rien en attente »',
    async (source) => {
      api[source].mockRejectedValue(new TypeError('Failed to fetch'));
      rendre();
      expect(await screen.findByRole('alert')).toHaveTextContent(PANNE);
      expect(screen.queryByText(RIEN)).not.toBeInTheDocument();
    },
  );

  it('panne d’une source, éléments des autres : les éléments restent affichés avec l’avertissement', async () => {
    api.getAbsencesAValider.mockRejectedValue(new ApiError('Erreur 503', 503));
    api.getReportingsRecus.mockResolvedValue([REPORTING]);
    rendre();
    expect(await screen.findByText('Reporting RH · novembre 2026')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('la liste peut être incomplète');
  });

  it('« Réessayer » relance toutes les sources ; la panne passée, le message disparaît', async () => {
    api.getSalairesAValider.mockRejectedValueOnce(new ApiError('Erreur 500', 500));
    rendre();
    await screen.findByRole('alert');
    for (const s of SOURCES) expect(api[s]).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole('button', { name: 'Réessayer' }));

    await waitFor(() => {
      for (const s of SOURCES) expect(api[s]).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText(RIEN)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('« Réessayer » alors que la panne dure : le message revient', async () => {
    api.getReportingsRecus.mockRejectedValue(new TypeError('Failed to fetch'));
    rendre();
    await screen.findByRole('alert');
    await userEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(api.getReportingsRecus).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('alert')).toHaveTextContent(PANNE);
    expect(screen.queryByText(RIEN)).not.toBeInTheDocument();
  });

  // « Réessayer » relance les sources : pendant ce nouveau chargement, pas de
  // « Rien en attente ».
  it('pendant le nouveau chargement lancé par « Réessayer » : pas de « Rien en attente »', async () => {
    api.getSalairesAValider.mockRejectedValueOnce(new ApiError('Erreur 500', 500)).mockReturnValueOnce(jamais());
    rendre();
    await screen.findByRole('alert');
    await userEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(api.getSalairesAValider).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(RIEN)).not.toBeInTheDocument();
  });
});
