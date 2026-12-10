import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DossierPersonnel, FeuillesTemps } from '@/lib/types';
import { ATraiterRh, type DonneesRh } from './a-traiter-rh';

const api = vi.hoisted(() => ({ apiSociete: vi.fn() }));
vi.mock('@/lib/client-api', async (original) => ({
  ...(await original<typeof import('@/lib/client-api')>()),
  ...api,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

// Rien d'autre à traiter : seules les lignes tirées des dossiers apparaissent.
const RIEN: DonneesRh = {
  demandes: { absences: [], remboursements: [], attestations: [] },
  feuilles: { mois: '2026-12', periodes: [], feuilles: [] } as unknown as FeuillesTemps,
  integrations: [],
  alertes: [],
  reportings: [],
  questions: [],
};

const dossier = (id: string, prenom: string, nom: string, dateEntree: string | null, pourcentage = 100) =>
  ({
    id,
    prenom,
    nom,
    dateEntree,
    completude: { pourcentage, manquants: pourcentage < 100 ? 1 : 0 },
    paiementDemandeMode: null,
    paiementDemandeLe: null,
  }) as unknown as DossierPersonnel;

const monter = (dossiers: DossierPersonnel[]) => {
  const onOuvrir = vi.fn();
  render(<ATraiterRh slug="gc" donnees={RIEN} dossiers={dossiers} onOuvrir={onOuvrir} />);
  return onOuvrir;
};
const ligne = (texte: string | RegExp) => screen.getByText(texte).closest('li') as HTMLElement;

// « À traiter aujourd'hui » de la RH (10/12/2026) : un dossier sans date
// d'entrée n'a ni solde de congés ni congé payé possible.
describe('ATraiterRh · dossiers sans date d’entrée', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-10T10:00:00Z') }));
  afterEach(() => vi.useRealTimers());

  it('nomme le salarié quand un seul dossier n’a pas de date d’entrée, et « Ouvrir » ouvre son dossier', async () => {
    const awa = dossier('D1', 'Awa', 'Diop', null, 90);
    const onOuvrir = monter([awa, dossier('D2', 'Moussa', 'Sow', '2025-09-01')]);
    const l = ligne('Awa Diop : date d’entrée à renseigner');
    expect(l).toHaveTextContent('aucun solde de congés ni congé payé possible tant qu’elle manque');
    await userEvent.click(within(l).getByRole('button', { name: 'Ouvrir' }));
    expect(onOuvrir).toHaveBeenCalledWith('personnel', { dossier: awa });
  });

  it('compte les dossiers quand il y en a plusieurs, et « Voir » ouvre la liste des incomplets', async () => {
    const onOuvrir = monter([
      dossier('D1', 'Awa', 'Diop', null, 90),
      dossier('D2', 'Moussa', 'Sow', null, 90),
      dossier('D3', 'Fatou', 'Ba', '', 90),
      dossier('D4', 'Ibrahima', 'Fall', '2025-09-01'),
    ]);
    const l = ligne('3 dossiers sans date d’entrée');
    await userEvent.click(within(l).getByRole('button', { name: 'Voir' }));
    expect(onOuvrir).toHaveBeenCalledWith('personnel', { filtre: 'incomplets' });
  });

  it('place la ligne avant celle des dossiers incomplets', () => {
    monter([dossier('D1', 'Awa', 'Diop', null, 90), dossier('D2', 'Moussa', 'Sow', null, 90)]);
    const titres = screen.getAllByRole('listitem').map((li) => li.querySelector('strong')?.textContent);
    expect(titres).toEqual(['2 dossiers sans date d’entrée', '2 dossiers incomplets']);
  });

  it('n’affiche aucune ligne quand tous les dossiers ont une date d’entrée', () => {
    monter([dossier('D1', 'Awa', 'Diop', '2025-09-01'), dossier('D2', 'Moussa', 'Sow', '2026-03-02')]);
    expect(screen.queryByText(/date d’entrée/)).not.toBeInTheDocument();
    expect(screen.getByText(/Rien en attente/)).toBeInTheDocument();
  });
});
