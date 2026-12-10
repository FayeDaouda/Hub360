import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Reglage, ReglageConges, Reglages as DonneesReglages } from '@/lib/reglages';
import { Reglages } from './reglages';

const api = vi.hoisted(() => ({ apiSociete: vi.fn() }));
vi.mock('@/lib/client-api', async (original) => ({
  ...(await original<typeof import('@/lib/client-api')>()),
  ...api,
}));
const navigation = vi.hoisted(() => ({ section: null as string | null, replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/coded/reglages',
  useRouter: () => ({ replace: navigation.replace }),
  useSearchParams: () => new URLSearchParams(navigation.section ? `section=${navigation.section}` : ''),
}));
vi.mock('@/lib/layout-contexte', () => ({ useSessionCourante: () => ({ role: 'RH', adminHub: false }) }));
vi.mock('@/components/unsaved-changes-guard', () => ({ confirmLeave: () => Promise.resolve(true) }));
// Chaque panneau a ses propres tests : ici, seulement lequel s'affiche.
vi.mock('./conges-panel', () => ({ CongesPanel: () => <p>panneau congés payés</p> }));
vi.mock('./valeurs-panel', async (original) => ({
  ...(await original<typeof import('./valeurs-panel')>()),
  ValeursPanel: ({ titre }: { titre: string }) => <p>panneau valeurs : {titre}</p>,
}));
vi.mock('./journal-panel', () => ({ JournalPanel: () => <p>panneau journal</p> }));
vi.mock('./administration', () => ({ Administration: () => <p>panneau administration</p> }));
vi.mock('./gabarit-panel', () => ({ GabaritPanel: () => <p>panneau gabarit</p> }));
vi.mock('./signalements-panel', () => ({ SignalementsPanel: () => <p>panneau signalements</p> }));
vi.mock('./a-traiter-administration', () => ({ ATraiterAdministration: () => null }));

const conges = (cle: string, valeur: ReglageConges['valeur'], enService: unknown, programmees = 0): ReglageConges => ({
  cle,
  libelle: cle,
  valeur,
  aide: '',
  appliquee: true,
  source: null,
  alerteSous: null,
  enService,
  depuisLe: null,
  defaut: enService,
  versions: [],
  programmees: Array.from({ length: programmees }, (_, i) => ({
    id: `P${i}`,
    valeur: enService,
    effetLe: '2027-07-01',
    motif: 'Accord',
  })),
});
const CHOIX_DECOMPTE: ReglageConges['valeur'] = {
  type: 'choix',
  options: [
    { valeur: 'ouvrables', libelle: 'Jours ouvrables' },
    { valeur: 'ouvres', libelle: 'Jours ouvrés' },
  ],
};
const FERIES: Reglage = {
  cle: 'jours_feries',
  libelle: 'Jours fériés',
  valeur: { type: 'dates' },
  aide: '',
  appliquee: true,
  propose: null,
  enService: ['2026-12-25', '2027-01-01'],
};

// Société sans gabarit (CODE'D…) : congés payés, jours fériés et journal.
const sansGabarit = (
  o: Partial<{ taux: number; decompte: string; plafond: number; programmees: number; modifications: number }> = {},
): DonneesReglages => ({
  disponible: false,
  regles: [FERIES],
  conges: [
    conges('jours_acquis_par_mois', { type: 'decimal', min: 0, max: 5, unite: 'j/mois' }, o.taux ?? 2, o.programmees),
    conges('decompte_conges', CHOIX_DECOMPTE, o.decompte ?? 'ouvrables'),
    conges('plafond_report_conges', { type: 'entier', min: 0, max: 60, unite: 'j' }, o.plafond ?? 10),
  ],
  modifications: o.modifications ?? 3,
});

const monter = (donnees: DonneesReglages) => {
  api.apiSociete.mockImplementation((_slug: string, chemin: string) =>
    Promise.resolve(chemin === '/reglages' ? donnees : []),
  );
  render(<Reglages slug="coded" />);
};
const tuile = (label: string) => screen.getByRole('tab', { name: new RegExp(`^${label}`) });

// Réglages d'une société sans gabarit (10/12/2026) : les règles RH communes
// (congés payés, jours fériés) et le journal, ouvert sur les congés payés.
describe('Reglages · société sans gabarit', () => {
  beforeEach(() => {
    api.apiSociete.mockReset();
    navigation.section = null;
    navigation.replace.mockReset();
  });

  it('montre trois tuiles : Congés payés, Jours fériés, Modifications tracées', async () => {
    monter(sansGabarit());
    expect(await screen.findByRole('tablist', { name: 'Sections des réglages' })).toBeInTheDocument();
    const tuiles = screen.getAllByRole('tab');
    expect(tuiles).toHaveLength(3);
    expect(tuiles[0]).toHaveTextContent('Congés payés2 j/moisjours ouvrables · report 10 j');
    expect(tuiles[1]).toHaveTextContent('Jours fériés2jour(s) férié(s) déclaré(s)');
    expect(tuiles[2]).toHaveTextContent('Modifications tracées3voir le journal des réglages');
    expect(screen.getByText(/Les congés payés sont datés/)).toBeInTheDocument();
  });

  it('s’ouvre par défaut sur les congés payés', async () => {
    monter(sansGabarit());
    expect(await screen.findByText('panneau congés payés')).toBeInTheDocument();
    expect(tuile('Congés payés')).toHaveAttribute('aria-selected', 'true');
    expect(tuile('Jours fériés')).toHaveAttribute('aria-selected', 'false');
  });

  it.each(['gabarit', 'objectifs', 'signalements', 'inconnue'])(
    'retombe sur les congés payés quand l’adresse demande « %s »',
    async (section) => {
      navigation.section = section;
      monter(sansGabarit());
      expect(await screen.findByText('panneau congés payés')).toBeInTheDocument();
      expect(screen.queryByText(/panneau gabarit|panneau signalements/)).not.toBeInTheDocument();
      expect(tuile('Congés payés')).toHaveAttribute('aria-selected', 'true');
    },
  );

  it('ouvre les jours fériés quand l’adresse le demande', async () => {
    navigation.section = 'regles';
    monter(sansGabarit());
    expect(await screen.findByText('panneau valeurs : Jours fériés')).toBeInTheDocument();
    expect(tuile('Jours fériés')).toHaveAttribute('aria-selected', 'true');
  });

  it('ouvre le journal quand l’adresse le demande', async () => {
    navigation.section = 'journal';
    monter(sansGabarit());
    expect(await screen.findByText('panneau journal')).toBeInTheDocument();
  });

  it('un clic sur une tuile change la section dans l’adresse', async () => {
    monter(sansGabarit());
    await userEvent.click(await screen.findByRole('tab', { name: /^Jours fériés/ }));
    expect(navigation.replace).toHaveBeenCalledWith('/admin/coded/reglages?section=regles', { scroll: false });
  });

  it('le lien « Autres paramètres » mène à l’administration', async () => {
    monter(sansGabarit());
    await userEvent.click(
      await screen.findByRole('button', { name: 'Autres paramètres : rôles, localités, contrats' }),
    );
    expect(navigation.replace).toHaveBeenCalledWith('/admin/coded/reglages?section=administration', {
      scroll: false,
    });
  });

  it('tuile Congés payés : taux décimal en français, jours ouvrés', async () => {
    monter(sansGabarit({ taux: 2.5, decompte: 'ouvres', plafond: 0 }));
    expect(await screen.findByRole('tab', { name: /^Congés payés/ })).toHaveTextContent(
      'Congés payés2,5 j/moisjours ouvrés · report 0 j',
    );
  });

  it('tuile Congés payés : annonce les changements programmés', async () => {
    monter(sansGabarit({ programmees: 2 }));
    expect(await screen.findByRole('tab', { name: /^Congés payés/ })).toHaveTextContent('2 changement(s) programmé(s)');
  });

  it('tuile Modifications tracées : aucune modification depuis la mise en service', async () => {
    monter(sansGabarit({ modifications: 0 }));
    expect(await screen.findByRole('tab', { name: /^Modifications tracées/ })).toHaveTextContent(
      'Modifications tracées0aucune modification depuis la mise en service',
    );
  });
});
