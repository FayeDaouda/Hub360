import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_DIR_GC } from '@hub/domain';
import { ApiError } from '@/lib/client-api';
import type { ReportingRecu } from '@/lib/pilotage';
import { ADecider } from './a-decider';

// « À décider aujourd'hui » (Dir. GC, CTO ; diagnostic du 10/12/2026) : une
// source refusée faute de droit disparaît sans bruit ; une panne (serveur,
// réseau) est annoncée avec « Réessayer », jamais « Rien en attente » à tort.
const api = vi.hoisted(() => ({
  getToDecide: vi.fn(),
  getReportingsRecus: vi.fn(),
  getAbsencesAValider: vi.fn(),
  getProjets: vi.fn(),
  getTeamsView: vi.fn(),
}));
const session = vi.hoisted(() => ({ role: 'Dir. GC', utilisateur: { id: 'U-DIR' }, permissions: {} }));
vi.mock('@/features/projects/api', () => ({ getToDecide: api.getToDecide }));
vi.mock('@/lib/pilotage', () => ({ getReportingsRecus: api.getReportingsRecus }));
vi.mock('@/lib/demandes', async (orig) => ({
  ...(await orig<typeof import('@/lib/demandes')>()),
  getAbsencesAValider: api.getAbsencesAValider,
}));
vi.mock('@/lib/crm', () => ({ getProjets: api.getProjets }));
vi.mock('@/features/teams/api', () => ({ getTeamsView: api.getTeamsView }));
vi.mock('@/lib/layout-contexte', () => ({ useSessionCourante: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
// Fenêtre de décision d'un TS : hors sujet.
vi.mock('./decision-ts', () => ({ DecisionTs: () => null }));

type Source = keyof typeof api;
const SOURCES = Object.keys(api) as Source[];
// Sources lues par le CTO (sans dossiers CRM ni arrivants).
const SOURCES_CTO: Source[] = ['getToDecide', 'getReportingsRecus', 'getAbsencesAValider'];
const VIDES: Record<Source, unknown> = {
  getToDecide: { remises: [], prolongations: [], visas: [], ts: [] },
  getReportingsRecus: [],
  getAbsencesAValider: [],
  getProjets: [],
  getTeamsView: { salariesAAffecter: [] },
};
const RECU: ReportingRecu = {
  type: 'direction',
  mois: '2026-11',
  periode: 'novembre 2026',
  deposeLe: '2026-12-03',
  emetteur: 'Moussa Diop',
  lu: false,
};
const RIEN = /Rien en attente/;
const PANNE = /n’a pas pu être chargée/;
const jamais = () => new Promise<never>(() => {});

beforeEach(() => {
  session.role = ROLE_DIR_GC;
  for (const s of SOURCES) {
    api[s].mockReset();
    api[s].mockResolvedValue(VIDES[s]);
  }
});

describe('ADecider · chargement', () => {
  it('Dir. GC, tout est chargé et vide : « Rien en attente », aucun message d’erreur', async () => {
    render(<ADecider slug="gc" />);
    expect(await screen.findByText(RIEN)).toHaveTextContent('remises, prolongations, dossiers');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    for (const s of SOURCES) expect(api[s]).toHaveBeenCalledWith('gc');
  });

  it('CTO : ni dossiers CRM ni arrivants demandés, « Rien en attente » à sa façon', async () => {
    session.role = 'CTO (transverse)';
    render(<ADecider slug="gc" />);
    expect(await screen.findByText(RIEN)).toHaveTextContent('travail du Dir. GC');
    expect(api.getProjets).not.toHaveBeenCalled();
    expect(api.getTeamsView).not.toHaveBeenCalled();
  });

  it('pendant le premier chargement : un squelette, pas de « Rien en attente »', async () => {
    api.getAbsencesAValider.mockReturnValue(jamais());
    const { container } = render(<ADecider slug="gc" />);
    await waitFor(() => expect(api.getTeamsView).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText(RIEN)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(container.querySelector('.skeleton')).not.toBeNull();
  });

  // getToDecide (remises, prolongations, visas, TS, le cœur de la liste)
  // compte aussi : tant qu'il est en route, pas de « Rien en attente ».
  it('remises et TS encore en chargement : pas de « Rien en attente »', async () => {
    api.getToDecide.mockReturnValue(jamais());
    render(<ADecider slug="gc" />);
    await waitFor(() => expect(api.getTeamsView).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText(RIEN)).not.toBeInTheDocument();
  });
});

describe('ADecider · source refusée faute de droit', () => {
  it.each(SOURCES)('%s en 403 : la source disparaît sans message d’erreur', async (source) => {
    api[source].mockRejectedValue(new ApiError('Accès refusé', 403));
    render(<ADecider slug="gc" />);
    expect(await screen.findByText(RIEN)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Réessayer' })).not.toBeInTheDocument();
  });

  it('une source en 403, une autre avec un élément : l’élément s’affiche, sans erreur', async () => {
    api.getToDecide.mockRejectedValue(new ApiError('Accès refusé', 403));
    api.getReportingsRecus.mockResolvedValue([RECU]);
    render(<ADecider slug="gc" />);
    expect(await screen.findByText('Reporting de la direction · novembre 2026')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('ADecider · source en panne', () => {
  it.each(SOURCES)(
    '%s en erreur 500 : message d’erreur avec « Réessayer », pas de « Rien en attente »',
    async (source) => {
      api[source].mockRejectedValue(new ApiError('Erreur 500', 500));
      render(<ADecider slug="gc" />);
      expect(await screen.findByRole('alert')).toHaveTextContent(PANNE);
      expect(screen.getByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
      expect(screen.queryByText(RIEN)).not.toBeInTheDocument();
    },
  );

  it.each(SOURCES_CTO)(
    'CTO, %s réseau coupé (TypeError) : message d’erreur, pas de « Rien en attente »',
    async (source) => {
      session.role = 'CTO (transverse)';
      api[source].mockRejectedValue(new TypeError('Failed to fetch'));
      render(<ADecider slug="gc" />);
      expect(await screen.findByRole('alert')).toHaveTextContent(PANNE);
      expect(screen.queryByText(RIEN)).not.toBeInTheDocument();
    },
  );

  it('panne d’une source, éléments des autres : les éléments restent affichés avec l’avertissement', async () => {
    api.getProjets.mockRejectedValue(new ApiError('Erreur 502', 502));
    api.getReportingsRecus.mockResolvedValue([RECU]);
    render(<ADecider slug="gc" />);
    expect(await screen.findByText('Reporting de la direction · novembre 2026')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('la liste peut être incomplète');
  });

  it('« Réessayer » relance toutes les sources ; la panne passée, le message disparaît', async () => {
    api.getAbsencesAValider.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(<ADecider slug="gc" />);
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
    api.getToDecide.mockRejectedValue(new ApiError('Erreur 500', 500));
    render(<ADecider slug="gc" />);
    await screen.findByRole('alert');
    await userEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(api.getToDecide).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('alert')).toHaveTextContent(PANNE);
    expect(screen.queryByText(RIEN)).not.toBeInTheDocument();
  });

  // Comme pour « À valider » du CFO : pendant le nouveau chargement lancé
  // par « Réessayer », pas de « Rien en attente ».
  it('pendant le nouveau chargement lancé par « Réessayer » : pas de « Rien en attente »', async () => {
    api.getAbsencesAValider.mockRejectedValueOnce(new ApiError('Erreur 500', 500)).mockReturnValueOnce(jamais());
    render(<ADecider slug="gc" />);
    await screen.findByRole('alert');
    await userEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(api.getAbsencesAValider).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(RIEN)).not.toBeInTheDocument();
  });
});
